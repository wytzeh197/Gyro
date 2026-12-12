//! Numeric observations of generation requests and native provider attempts. The collector follows a
//! blocking turn worker and survives error paths; it never retains request text.
use crate::{
    chat_http::{ChatField, ChatPayload, ChatTools, PreparedToolCatalog},
    efficiency::context::Attribution,
    timing, UsageTokens,
};
use serde::Serialize;
use serde_json::Value;
use std::cell::{OnceCell, RefCell};
use std::collections::BTreeMap;

thread_local! { static ACTIVE: RefCell<Option<Summary>> = const { RefCell::new(None) }; }

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub requests: u32,
    pub context_attribution: crate::efficiency::context::Attribution,
    pub completed: u32,
    pub rejected: u32,
    pub retries: u32,
    pub tokens: Option<UsageTokens>,
    /// Images and provider-owned context cannot be priced from JSON characters.
    pub unmeasured_content: bool,
    pub provider_attempts: u32,
    /// Fixed tool classes only; never tool arguments, paths, or result data.
    pub tool_class_counts: BTreeMap<String, u64>,
    /// Bounded adapter receipts retain the runtime contract without prompt text.
    pub usage_observations: Vec<crate::acp_usage::AcpUsageObservation>,
    #[serde(skip)]
    native: NativeAttempt,
    #[serde(skip)]
    prepared_context: crate::efficiency::context::Attribution,
    #[serde(skip)]
    pending_retired_bytes: u64,
    #[serde(skip)]
    pending_retirement_observed: bool,
    #[serde(skip)]
    previous_native: Option<UsageTokens>,
    /// A local decision stopped dispatch before the next request was started.
    #[serde(skip)]
    pub owned_request_blocked: bool,
    #[serde(skip)]
    billed_micros: u64,
    #[serde(skip)]
    billed_requests: u32,
    #[serde(skip)]
    unbilled_requests: u32,
}
impl Summary {
    /// The provider-reported charge, only when every accepted request carried one.
    pub fn reported_cost_micros(&self) -> Option<u64> {
        (self.billed_requests > 0 && self.unbilled_requests == 0).then_some(self.billed_micros)
    }
}

#[derive(Clone, Debug, Default)]
struct NativeAttempt {
    prompt_chars: usize,
    output_chars: usize,
    reported: Option<UsageTokens>,
    observation: Option<crate::acp_usage::AcpUsageObservation>,
}
impl NativeAttempt {
    fn tokens(&self) -> Option<UsageTokens> {
        self.reported.or_else(|| {
            (self.prompt_chars > 0 || self.output_chars > 0)
                .then(|| UsageTokens::estimated(self.prompt_chars, self.output_chars))
        })
    }
}
pub fn attempt() {
    ACTIVE.with(|slot| {
        if let Some(summary) = slot.borrow_mut().as_mut() {
            if summary.provider_attempts > 0 {
                summary.retries += 1;
            }
            summary.provider_attempts += 1;
            if let Some(tokens) = summary.native.tokens() {
                add_usage(&mut summary.previous_native, tokens);
            }
            if let Some(observation) = summary.native.observation.take() {
                if summary.usage_observations.len() < 128 {
                    summary.usage_observations.push(observation);
                }
            }
            summary.native = NativeAttempt::default();
        }
    });
}
/// Only the prompt actually dispatched to the native agent belongs here.
/// Its own history, schemas and internal tool loops remain provider-owned.
pub fn native_prompt(payload: &Value) {
    record_native_prompt(|| {
        (
            text_size(payload).0,
            crate::efficiency::context::Attribution::from_request(payload),
        )
    });
}

pub(crate) fn native_text_prompt(text: &str) {
    record_native_prompt(|| (text_string_size(text).0, Default::default()));
}

pub(crate) fn native_prompt_parts(parts: &[Value]) {
    record_native_prompt(|| (text_array_size(parts).0, Default::default()));
}

fn record_native_prompt(
    measure: impl FnOnce() -> (usize, crate::efficiency::context::Attribution),
) {
    ACTIVE.with(|slot| {
        if let Some(summary) = slot.borrow_mut().as_mut() {
            let (chars, attribution) = measure();
            summary.native.prompt_chars = chars;
            let mut attribution = categorize_prompt(attribution, &summary.prepared_context);
            attribution.hidden_content = true;
            if attribution.estimated_tokens == 0 {
                attribution.other_text = summary.native.prompt_chars as u64;
                attribution.estimated_tokens = attribution.other_text.div_ceil(4);
            }
            summary.context_attribution.combine(&attribution);
        }
    });
}
pub fn native_delta(text: &str) {
    ACTIVE.with(|slot| {
        if let Some(summary) = slot.borrow_mut().as_mut() {
            summary.native.output_chars = summary
                .native
                .output_chars
                .saturating_add(text.chars().count());
        }
    });
}
pub fn native_usage(tokens: UsageTokens) {
    // An explicit zero is still a reading, not permission to estimate a prompt.
    ACTIVE.with(|slot| {
        if let Some(summary) = slot.borrow_mut().as_mut() {
            summary.native.reported = Some(tokens);
        }
    });
}
pub fn native_acp_usage(observation: &crate::acp_usage::AcpUsageObservation) {
    native_usage(observation.tokens);
    ACTIVE.with(|slot| {
        if let Some(summary) = slot.borrow_mut().as_mut() {
            let mut receipt = observation.clone();
            receipt.model_usage.truncate(128);
            summary.native.observation = Some(receipt);
        }
    });
}
/// Categories are supplied by the prompt builder, never inferred from user/source text.
pub fn prepared_context(attribution: crate::efficiency::context::Attribution) {
    ACTIVE.with(|slot| {
        if let Some(summary) = slot.borrow_mut().as_mut() {
            summary.prepared_context = attribution;
        }
    });
}
/// Record each rewrite once, even if the prepared request is retried. Pending
/// values become observable only if an owned request is actually attempted.
pub fn retired_context(bytes: usize) {
    ACTIVE.with(|slot| {
        if let Some(summary) = slot.borrow_mut().as_mut() {
            summary.pending_retirement_observed = true;
            summary.pending_retired_bytes =
                summary.pending_retired_bytes.saturating_add(bytes as u64);
        }
    });
}
/// Count a schema-valid capability request by a fixed, bounded class. It may
/// still be denied by policy or blocked before execution. Unknown class names
/// collapse into `other`, so this surface cannot persist arbitrary user data.
pub fn observe_tool_class(class: &str) {
    let class = normalize_tool_class(class);
    ACTIVE.with(|slot| {
        if let Some(summary) = slot.borrow_mut().as_mut() {
            let count = summary
                .tool_class_counts
                .entry(class.to_owned())
                .or_default();
            *count = count.saturating_add(1);
        }
    });
}

/// Numeric, fixed-field local observations. Call on the owned runner thread;
/// collectors never receive tool arguments or output text.
pub fn efficiency_event(update: impl FnOnce(&mut crate::efficiency::context::EfficiencyEvents)) {
    ACTIVE.with(|slot| {
        if let Some(summary) = slot.borrow_mut().as_mut() {
            update(
                summary
                    .context_attribution
                    .efficiency_events
                    .get_or_insert_with(Default::default),
            );
        }
    });
}

pub(crate) fn normalize_tool_class(class: &str) -> &str {
    let class = match class {
        "workspace-read" | "workspace-search" | "workspace-list" | "workspace-write"
        | "terminal" | "browser" | "git" | "web" | "code" | "agent" | "memory" => class,
        _ => "other",
    };
    class
}
fn categorize_prompt(
    mut attribution: crate::efficiency::context::Attribution,
    prepared: &crate::efficiency::context::Attribution,
) -> crate::efficiency::context::Attribution {
    let available = attribution.other_text;
    let classified = prepared.instructions
        + prepared.history
        + prepared.task_state
        + prepared.source_excerpts
        + prepared.tool_results;
    if classified <= available {
        attribution.other_text -= classified;
        attribution.instructions += prepared.instructions;
        attribution.history += prepared.history;
        attribution.task_state += prepared.task_state;
        attribution.source_excerpts += prepared.source_excerpts;
        attribution.tool_results += prepared.tool_results;
    }
    attribution
}
pub struct Scope(Option<Summary>);
impl Scope {
    pub fn start() -> Self {
        Self(ACTIVE.with(|slot| slot.replace(Some(Summary::default()))))
    }
}
impl Drop for Scope {
    fn drop(&mut self) {
        ACTIVE.with(|slot| slot.replace(self.0.take()));
    }
}
pub fn snapshot() -> Option<Summary> {
    ACTIVE.with(|slot| {
        slot.borrow().clone().map(|mut summary| {
            if let Some(observation) = summary.native.observation.take() {
                if summary.usage_observations.len() < 128 {
                    summary.usage_observations.push(observation);
                }
            }
            if summary.requests == 0 {
                summary.tokens = summary.previous_native;
                if let Some(tokens) = summary.native.tokens() {
                    add_usage(&mut summary.tokens, tokens);
                }
                summary.unmeasured_content = summary.tokens.is_some_and(|tokens| !tokens.measured);
            }
            if summary.tokens.is_none()
                && (summary.owned_request_blocked
                    || (summary.requests > 0 && summary.requests == summary.rejected))
            {
                // No generation was observed. Keep this explicit so the ledger
                // does not fall back to charging an estimate of the user prompt.
                summary.tokens = Some(UsageTokens::unavailable(
                    crate::usage::UsageReason::MissingUsage,
                ));
            }
            summary.tokens = summary
                .tokens
                .map(|tokens| tokens.with_scope(crate::usage::UsageScope::Turn));
            summary
        })
    })
}

pub(crate) fn before_owned_request(
    check: &mut impl FnMut() -> anyhow::Result<()>,
) -> anyhow::Result<()> {
    check().inspect_err(|_| {
        ACTIVE.with(|slot| {
            if let Some(summary) = slot.borrow_mut().as_mut() {
                summary.owned_request_blocked = true;
            }
        });
    })
}

/// Read live numeric usage without cloning adapter receipts on every frame.
pub fn current_usage() -> Option<(u32, Option<UsageTokens>)> {
    ACTIVE.with(|slot| {
        let slot = slot.borrow();
        let summary = slot.as_ref()?;
        let mut tokens = summary.tokens;
        if summary.requests == 0 {
            tokens = summary.previous_native;
            if let Some(native) = summary.native.tokens() {
                add_usage(&mut tokens, native);
            }
        } else if summary.requests == summary.rejected && tokens.is_none() {
            tokens = Some(UsageTokens::unavailable(
                crate::usage::UsageReason::MissingUsage,
            ));
        }
        Some((
            summary.requests,
            tokens.map(|tokens| tokens.with_scope(crate::usage::UsageScope::Turn)),
        ))
    })
}
pub fn retry() {
    ACTIVE.with(|slot| {
        if let Some(summary) = slot.borrow_mut().as_mut() {
            summary.retries = summary.retries.saturating_add(1);
        }
    });
}

pub struct Request {
    index: u32,
    input_chars: usize,
    output_chars: usize,
    input_tokens: Option<u64>,
    output_tokens: Option<u64>,
    total_tokens: Option<u64>,
    complete: bool,
    rejected: bool,
    unmeasured_content: bool,
    cached: Option<u64>,
    reasoning: Option<u64>,
    cache_write: Option<u64>,
    accounted_receipt: Option<UsageTokens>,
    cost_micros: Option<u64>,
}

/// The arrays are immutable for one model round, including its retries.
/// Each wire attempt still gets its own receipt and envelope measurement.
pub(crate) struct ChatObservation<'a> {
    messages: &'a [Value],
    tools: Option<&'a [Value]>,
    prepared_tools: Option<&'a PreparedToolCatalog>,
    array_size: OnceCell<ChatArraySize>,
    attribution: OnceCell<Attribution>,
}

struct ChatArraySize {
    content_chars: usize,
    payload_chars: usize,
    unmeasured_content: bool,
}

impl<'a> ChatObservation<'a> {
    pub(crate) fn new(payload: &ChatPayload<'a>) -> Self {
        Self::new_with_catalog(
            payload.array("messages").unwrap_or_default(),
            payload.array("tools"),
            payload.prepared_tools(),
        )
    }

    pub(crate) fn for_tools(messages: &'a [Value], tools: &'a impl ChatTools) -> Self {
        Self::new_with_catalog(messages, Some(tools.values()), tools.prepared())
    }

    fn new_with_catalog(
        messages: &'a [Value],
        tools: Option<&'a [Value]>,
        prepared_tools: Option<&'a PreparedToolCatalog>,
    ) -> Self {
        Self {
            messages,
            tools,
            prepared_tools,
            array_size: OnceCell::new(),
            attribution: OnceCell::new(),
        }
    }

    /// Ollama's allocation heuristic adds its own overhead per message and tool.
    pub(crate) fn content_chars(&self) -> usize {
        self.array_size().content_chars
    }

    fn array_size(&self) -> &ChatArraySize {
        self.array_size.get_or_init(|| {
            let mut size = ChatArraySize {
                content_chars: 0,
                payload_chars: 2,
                unmeasured_content: false,
            };
            for (key, values) in [
                Some(("messages", self.messages)),
                self.tools.map(|tools| ("tools", tools)),
            ]
            .into_iter()
            .flatten()
            {
                let (chars, hidden) =
                    if let Some(prepared) = self.prepared_tools.filter(|_| key == "tools") {
                        prepared.content_size()
                    } else {
                        array_elements_size(values)
                    };
                size.content_chars = size.content_chars.saturating_add(chars);
                // Quoted key, separator and array brackets, then one separator
                // per entry, matching the existing usage estimate.
                size.payload_chars = size
                    .payload_chars
                    .saturating_add(key.len() + 6)
                    .saturating_add(values.len())
                    .saturating_add(chars);
                size.unmeasured_content |= hidden;
            }
            size
        })
    }

    pub(crate) fn start(&self, payload: &ChatPayload<'a>) -> Request {
        Request::start_observed(
            || {
                let size = self.array_size();
                payload.fields.iter().fold(
                    (size.payload_chars, size.unmeasured_content),
                    |(chars, unknown), (key, field)| {
                        let ChatField::Value(value) = field else {
                            return (chars, unknown);
                        };
                        let (size, hidden) = text_size(value);
                        (
                            chars.saturating_add(key.len() + 4).saturating_add(size),
                            unknown || hidden,
                        )
                    },
                )
            },
            || {
                self.attribution
                    .get_or_init(|| match self.prepared_tools {
                        Some(prepared) => Attribution::from_parts_with_tool_chars(
                            self.messages,
                            prepared.schema_chars(),
                        ),
                        None => Attribution::from_parts(self.messages, self.tools),
                    })
                    .clone()
            },
        )
    }
}

impl Request {
    pub fn start(payload: &Value) -> Self {
        Self::start_observed(|| text_size(payload), || Attribution::from_request(payload))
    }

    fn start_observed(
        size: impl FnOnce() -> (usize, bool),
        attribute: impl FnOnce() -> Attribution,
    ) -> Self {
        let index = ACTIVE.with(|slot| {
            slot.borrow_mut().as_mut().map_or(0, |summary| {
                summary.requests = summary.requests.saturating_add(1);
                if summary.pending_retirement_observed {
                    let attribution = &mut summary.context_attribution;
                    attribution.retirement_accounting_version = Some(2);
                    attribution.retired_bytes = attribution
                        .retired_bytes
                        .saturating_add(summary.pending_retired_bytes);
                    summary.pending_retired_bytes = 0;
                    summary.pending_retirement_observed = false;
                }
                let attribution = categorize_prompt(attribute(), &summary.prepared_context);
                summary.context_attribution.combine(&attribution);
                summary.requests
            })
        });
        let (input_chars, unmeasured_content) = size();
        timing::request(timing::Stage::RequestStart, index);
        Self {
            index,
            input_chars,
            output_chars: 0,
            input_tokens: None,
            output_tokens: None,
            total_tokens: None,
            complete: false,
            rejected: false,
            unmeasured_content,
            cached: None,
            reasoning: None,
            cache_write: None,
            accounted_receipt: None,
            cost_micros: None,
        }
    }
    pub fn delta(&mut self, text: &str) {
        self.output_chars = self.output_chars.saturating_add(text.chars().count());
        if !text.is_empty() {
            timing::mark(timing::Stage::FirstToken);
        }
    }
    pub(crate) fn input_chars(&self) -> usize {
        self.input_chars
    }
    pub fn complete(&mut self, input: Option<u64>, output: Option<u64>, output_chars: usize) {
        self.complete = true;
        self.output_chars = self.output_chars.max(output_chars);
        self.reported(input, output);
    }
    pub fn details(&mut self, cached: Option<u64>, reasoning: Option<u64>) {
        self.cached = cached.or(self.cached);
        self.reasoning = reasoning.or(self.reasoning);
    }
    pub fn reported(&mut self, input: Option<u64>, output: Option<u64>) {
        // Providers may send the two sides in separate frames. Fill any missing
        // side only at the end, after all observable output has arrived.
        self.input_tokens = input.or(self.input_tokens);
        self.output_tokens = output.or(self.output_tokens);
    }
    pub fn reported_total(&mut self, total: Option<u64>) {
        self.total_tokens = total.or(self.total_tokens);
    }
    pub fn cache_write_details(&mut self, count: Option<u64>) {
        self.cache_write = count.or(self.cache_write);
    }
    /// The adapter has reconciled final usage independently of answer success.
    pub fn accounted_usage(&mut self, tokens: UsageTokens) {
        self.accounted_receipt = Some(tokens.with_scope(crate::usage::UsageScope::Request));
    }
    pub fn rejected(&mut self) {
        self.rejected = true;
    }
    pub fn reported_cost(&mut self, micros: Option<u64>) {
        self.cost_micros = micros.or(self.cost_micros);
    }
}
impl Drop for Request {
    fn drop(&mut self) {
        timing::request(timing::Stage::RequestEnd, self.index);
        ACTIVE.with(|slot| {
            let mut slot = slot.borrow_mut();
            let Some(summary) = slot.as_mut() else { return };
            summary.completed += u32::from(self.complete);
            summary.rejected += u32::from(self.rejected);
            if self.rejected {
                return;
            }
            match self.cost_micros {
                Some(micros) => {
                    summary.billed_micros = summary.billed_micros.saturating_add(micros);
                    summary.billed_requests += 1;
                }
                None => summary.unbilled_requests += 1,
            }
            let estimate = UsageTokens::estimated(self.input_chars, self.output_chars);
            // A reported total wins over character estimates of missing halves.
            // Infer a missing side only when subtraction is well-defined.
            let input = self
                .input_tokens
                .or_else(|| self.total_tokens?.checked_sub(self.output_tokens?));
            let output = self
                .output_tokens
                .or_else(|| self.total_tokens?.checked_sub(self.input_tokens?));
            let reported = self.total_tokens.is_some()
                || input.is_some()
                || output.is_some()
                || self.cached.is_some()
                || self.cache_write.is_some()
                || self.reasoning.is_some();
            let mut tokens = self.accounted_receipt.unwrap_or_else(|| {
                if reported {
                    UsageTokens::measured(
                        input,
                        self.cached,
                        output,
                        self.reasoning,
                        self.total_tokens,
                    )
                    .with_cache_write(self.cache_write)
                } else {
                    estimate
                }
            });
            if self.accounted_receipt.is_none() && !self.complete {
                tokens = tokens.partial(crate::usage::UsageReason::Interrupted);
            }
            summary.unmeasured_content |= self.unmeasured_content && !tokens.measured;
            add_usage(&mut summary.tokens, tokens);
        });
    }
}

pub fn add_usage(total: &mut Option<UsageTokens>, tokens: UsageTokens) {
    *total = Some(match *total {
        Some(previous) => previous.combine(tokens),
        None => tokens,
    });
}

/// Estimate text and schema characters without serializing or cloning images.
/// The flag indicates image content whose token cost is unknown; its encoded
/// bytes are excluded rather than treated as text tokens.
pub fn text_size(value: &Value) -> (usize, bool) {
    match value {
        Value::String(text) => text_string_size(text),
        Value::Array(items) => text_array_size(items),
        Value::Object(fields) => fields.iter().fold((2usize, false), |(n, u), (key, value)| {
            let (size, unknown) = if matches!(key.as_str(), "images" | "image_url")
                || (matches!(key.as_str(), "data" | "blob")
                    && fields.get("type").and_then(Value::as_str) == Some("image"))
            {
                (0, true)
            } else {
                text_size(value)
            };
            (
                n.saturating_add(key.len() + 4).saturating_add(size),
                u || unknown,
            )
        }),
        Value::Null | Value::Bool(true) => (4, false),
        Value::Bool(false) => (5, false),
        Value::Number(number) => (
            crate::json_bytes::serialized_json_bytes(number)
                .unwrap_or_else(|_| value.to_string().len()),
            false,
        ),
    }
}

fn text_string_size(text: &str) -> (usize, bool) {
    if text.starts_with("data:image/") {
        (0, true)
    } else {
        (text_chars(text).saturating_add(2), false)
    }
}

fn text_array_size(items: &[Value]) -> (usize, bool) {
    let (chars, unknown) = array_elements_size(items);
    (chars.saturating_add(items.len()).saturating_add(2), unknown)
}

pub(crate) fn array_elements_size(items: &[Value]) -> (usize, bool) {
    items
        .iter()
        .map(text_size)
        .fold((0usize, false), |(n, u), (s, v)| {
            (n.saturating_add(s), u || v)
        })
}

/// Same estimate as the messages and tools JSON object, without copying it.
pub(crate) fn messages_and_tools_chars(messages: &[Value], tools: &[Value]) -> usize {
    [("messages", messages), ("tools", tools)]
        .iter()
        .fold(2usize, |chars, (key, values)| {
            chars
                .saturating_add(key.len() + 4)
                .saturating_add(text_array_size(values).0)
        })
}

/// Character count used as the token estimate.
///
/// Tool output and source files are almost always ASCII. `str::is_ascii` is a
/// byte scan, and for ASCII the byte length is the character length, so a
/// multi-megabyte result does not pay for scalar decoding. Non-ASCII text
/// still counts scalars, which is what the four-characters-per-token estimate
/// means.
fn text_chars(text: &str) -> usize {
    if text.is_ascii() {
        text.len()
    } else {
        text.chars().count()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retirement_counts_new_rewrites_once_even_on_retry_and_cancel() {
        let _scope = Scope::start();
        let payload =
            serde_json::json!({"messages":[{"role":"user","content":"private prompt sentinel"}]});
        retired_context(0);
        retired_context(2_048);
        {
            let mut first = Request::start(&payload);
            first.rejected();
        }
        retry();
        drop(Request::start(&payload));
        retired_context(512);
        drop(Request::start(&payload));
        let summary = snapshot().unwrap();
        assert_eq!(summary.context_attribution.retired_bytes, 2_560);
        assert_eq!(
            summary.context_attribution.retirement_accounting_version,
            Some(2)
        );
        assert_eq!(summary.requests, 3);
        assert_eq!(summary.rejected, 1);
        assert!(!serde_json::to_string(&summary)
            .unwrap()
            .contains("private prompt sentinel"));
    }

    #[test]
    fn retirement_without_an_attempt_stays_unavailable() {
        let _scope = Scope::start();
        retired_context(3_000);
        let summary = snapshot().unwrap();
        assert_eq!(summary.requests, 0);
        assert_eq!(summary.context_attribution.retired_bytes, 0);
        assert_eq!(
            summary.context_attribution.retirement_accounting_version,
            None
        );
    }

    #[test]
    fn attempted_owned_request_can_report_observed_zero() {
        let _scope = Scope::start();
        retired_context(0);
        drop(Request::start(&serde_json::json!({"messages": []})));
        let attribution = snapshot().unwrap().context_attribution;
        assert_eq!(attribution.retired_bytes, 0);
        assert_eq!(attribution.retirement_accounting_version, Some(2));
    }

    #[test]
    fn tool_class_counts_are_bounded_private_and_scoped() {
        let _outer = Scope::start();
        observe_tool_class("workspace-read");
        observe_tool_class("private/path/sentinel");
        observe_tool_class("another arbitrary value");
        {
            let _inner = Scope::start();
            observe_tool_class("terminal");
            let inner = snapshot().unwrap();
            assert_eq!(inner.tool_class_counts.get("terminal"), Some(&1));
            assert!(!inner.tool_class_counts.contains_key("workspace-read"));
        }
        let outer = snapshot().unwrap();
        assert_eq!(outer.tool_class_counts.get("workspace-read"), Some(&1));
        assert_eq!(outer.tool_class_counts.get("other"), Some(&2));
        assert!(!serde_json::to_string(&outer)
            .unwrap()
            .contains("private/path/sentinel"));
    }

    #[test]
    fn lightweight_live_usage_preserves_native_restarts_http_retries_and_rejections() {
        let _scope = Scope::start();
        attempt();
        native_prompt(&serde_json::json!("prompt"));
        native_usage(UsageTokens::measured(
            Some(100),
            Some(80),
            Some(20),
            None,
            None,
        ));
        attempt();
        native_usage(UsageTokens::measured(Some(50), None, Some(10), None, None));
        assert_eq!(current_usage().unwrap().1, snapshot().unwrap().tokens);
        {
            let mut request = Request::start(&serde_json::json!({"messages":"request"}));
            request.complete(Some(25), Some(5), 0);
        }
        {
            let mut rejected = Request::start(&serde_json::json!({"messages":"not generated"}));
            rejected.rejected();
        }
        let (requests, tokens) = current_usage().unwrap();
        assert_eq!(requests, 2);
        assert_eq!(tokens, snapshot().unwrap().tokens);
        assert_eq!(tokens.unwrap().total_tokens, 30);
    }

    #[test]
    fn acp_receipts_keep_only_latest_observation_per_attempt() {
        use crate::acp_usage::{normalize_prompt_usage, AcpProvider, AcpRuntimeInfo};
        let _scope = Scope::start();
        attempt();
        let mut receipt = normalize_prompt_usage(
            AcpProvider::Grok,
            &serde_json::json!({"usage": {"inputTokens": 100, "outputTokens": 20, "modelCalls": 2}}),
            AcpRuntimeInfo {
                agent_version: Some("fixture".into()),
                ..Default::default()
            },
        );
        native_acp_usage(&receipt);
        receipt.interrupted();
        native_acp_usage(&receipt);
        let summary = snapshot().unwrap();
        assert_eq!(summary.usage_observations.len(), 1);
        assert_eq!(
            summary.usage_observations[0]
                .runtime
                .agent_version
                .as_deref(),
            Some("fixture")
        );
        assert_eq!(summary.usage_observations[0].model_calls, Some(2));
        assert_eq!(summary.tokens.unwrap().total_tokens, 120);
        attempt();
        native_acp_usage(&normalize_prompt_usage(
            AcpProvider::Kimi,
            &Value::Null,
            Default::default(),
        ));
        let summary = snapshot().unwrap();
        assert_eq!(summary.usage_observations.len(), 2);
        assert_eq!(summary.tokens.unwrap().total_tokens, 120);
        assert_eq!(
            summary.tokens.unwrap().effective_accounting().coverage,
            crate::usage::UsageCoverage::Partial
        );
    }

    #[test]
    fn explicit_zero_native_usage_survives_prompt_estimation_and_retries() {
        let _scope = Scope::start();
        attempt();
        native_prompt(&serde_json::json!("x".repeat(4000)));
        native_usage(UsageTokens::measured(Some(0), None, Some(0), None, Some(0)));
        let zero = snapshot().unwrap().tokens.unwrap();
        assert_eq!(zero.total_tokens, 0);
        assert!(zero.measured);
        attempt();
        native_usage(UsageTokens::measured(Some(10), None, Some(5), None, None));
        assert_eq!(snapshot().unwrap().tokens.unwrap().total_tokens, 15);
    }

    #[test]
    fn reported_totals_survive_partial_duplicate_and_total_only_frames() {
        for (input, output) in [(Some(100), Some(20)), (Some(100), None), (None, None)] {
            let _scope = Scope::start();
            {
                let mut request = Request::start(&serde_json::json!("x".repeat(80_000)));
                request.reported(input, output);
                request.reported_total(Some(150));
                request.reported_total(Some(150));
                request.complete(None, None, 4000);
            }
            let tokens = snapshot().unwrap().tokens.unwrap();
            assert_eq!(tokens.total_tokens, 150);
            assert_eq!(tokens.measured, input.is_none() || output.is_none());
            if !tokens.measured {
                assert_eq!(
                    tokens.effective_accounting().reason,
                    Some(crate::usage::UsageReason::InconsistentCounts)
                );
            }
        }
    }

    #[test]
    fn mixed_rounds_and_failed_requests_keep_spend_without_claiming_measurement() {
        let _scope = Scope::start();
        {
            let mut request =
                Request::start(&serde_json::json!({"messages": ["instructions", "tool result"]}));
            request.complete(Some(100), Some(20), 80);
        }
        {
            let mut request = Request::start(
                &serde_json::json!({"messages": ["instructions", "tool result", "more context"]}),
            );
            request.delta("partial answer");
        }
        let summary = snapshot().unwrap();
        assert_eq!((summary.requests, summary.completed), (2, 1));
        let tokens = summary.tokens.unwrap();
        assert!(tokens.input_tokens > 100 && tokens.output_tokens > 20);
        assert!(!tokens.measured);
    }
    #[test]
    fn rejected_requests_and_image_bytes_do_not_inflate_usage() {
        let _scope = Scope::start();
        {
            let mut request = Request::start(&serde_json::json!({"messages": "bad request"}));
            request.rejected();
        }
        let rejected = snapshot().unwrap().tokens.unwrap();
        assert!(rejected.is_empty() && !rejected.measured);
        {
            let _request = Request::start(&serde_json::json!({"images": ["x".repeat(100_000)]}));
        }
        let summary = snapshot().unwrap();
        assert!(summary.tokens.unwrap().total_tokens < 20);
        assert!(summary.unmeasured_content);
        assert!(!serde_json::to_string(&summary)
            .unwrap()
            .contains("bad request"));
        let (chars, unknown) = text_size(&serde_json::json!({
            "type": "image", "data": "x".repeat(100_000), "mimeType": "image/png"
        }));
        assert!(unknown && chars < 100);
    }
    #[test]
    fn text_size_counts_ascii_bytes_and_unicode_scalars_the_same_way() {
        let ascii = "fn main() {\n    println!(\"ok\");\n}\n".repeat(200);
        let mixed = format!("{ascii}café 🦀");
        for text in [ascii, mixed] {
            let (chars, unknown) = text_size(&Value::String(text.clone()));
            assert!(!unknown);
            assert_eq!(chars, text.chars().count() + 2);
        }
        let content = "a".repeat(4_096);
        let note = "line — two";
        let (object_chars, unknown) = text_size(&serde_json::json!({
            "content": content,
            "note": note
        }));
        assert!(!unknown);
        // Object overhead is the same walk `text_size` uses: 2 for `{}`, then
        // key length + 4 and the string's own quoted character count per field.
        let expected = 2
            + ("content".len() + 4 + content.chars().count() + 2)
            + ("note".len() + 4 + note.chars().count() + 2);
        assert_eq!(object_chars, expected);
    }

    #[test]
    fn text_size_counts_numbers_as_compact_json() {
        for literal in [
            "0",
            "-0.0",
            "-9223372036854775808",
            "18446744073709551615",
            "0.125",
            "-0.125",
            "1.2e-200",
            "1.2e200",
        ] {
            let value: Value = serde_json::from_str(literal).unwrap();
            assert_eq!(text_size(&value), (value.to_string().len(), false));
        }
    }

    #[test]
    fn borrowed_prompt_accounting_matches_json_accounting() {
        let parts = vec![
            serde_json::json!({"type":"text","text":"Inspect café 🦀."}),
            serde_json::json!({"type":"image","data":"x".repeat(16384),"mimeType":"image/png"}),
        ];
        let messages = vec![serde_json::json!({"role":"user","content":parts})];
        let tools = vec![serde_json::json!({"name":"lookup","description":"example schema"})];
        let payload = serde_json::json!({"messages":messages,"tools":tools});
        assert!(text_size(&payload).1);
        assert_eq!(
            messages_and_tools_chars(&messages, &tools),
            text_size(&payload).0
        );

        let summary = |record: &dyn Fn()| {
            let _scope = Scope::start();
            attempt();
            record();
            serde_json::to_value(snapshot().unwrap()).unwrap()
        };
        assert_eq!(
            summary(&|| native_prompt_parts(&parts)),
            summary(&|| native_prompt(&serde_json::json!(parts)))
        );
        let text = "Inspect café 🦀.";
        assert_eq!(
            summary(&|| native_text_prompt(text)),
            summary(&|| native_prompt(&serde_json::json!(text)))
        );
    }

    #[test]
    fn borrowed_chat_payload_preserves_wire_bytes_and_usage_estimates() {
        let messages = vec![serde_json::json!({"role":"user","content":[
            {"type":"text","text":"Inspect café 🦀."},
            {"type":"image_url","image_url":{"url":"data:image/png;base64,fixture"}}
        ]})];
        let tools = vec![serde_json::json!({"type":"function", "function":{
            "name":"read", "description":"Read a value such as \"café 🦀\".\nUse the original text.", "parameters":{"additionalProperties":false,"default":null,
                "properties":{"limit":{"type":"integer","maximum":10}}}
        }})];
        let prepared = PreparedToolCatalog::new(tools.clone());
        for (schemas, tool_field) in [
            (None, None),
            (Some(tools.as_slice()), Some(ChatField::Array(&tools))),
            (
                Some(tools.as_slice()),
                Some(ChatField::PreparedTools(&prepared)),
            ),
        ] {
            let mut payload = ChatPayload::new(&messages, tool_field);
            payload.insert("stream", true.into());
            payload.insert("model", "fixture".into());
            let stream_options = serde_json::json!({"include_usage":true});
            payload.insert("stream_options", stream_options.clone());
            let mut legacy =
                serde_json::json!({"model":"fixture","stream":true,"messages":messages});
            legacy["stream_options"] = stream_options;
            if let Some(schemas) = schemas {
                legacy["tools"] = serde_json::json!(schemas);
            }
            assert_eq!(
                serde_json::to_vec(&payload).unwrap(),
                serde_json::to_vec(&legacy).unwrap()
            );
            let baseline = {
                let _scope = Scope::start();
                Request::start(&legacy).rejected();
                legacy.as_object_mut().unwrap().remove("stream_options");
                drop(Request::start(&legacy));
                serde_json::to_value(snapshot().unwrap()).unwrap()
            };
            let borrowed = {
                let _scope = Scope::start();
                let observation = ChatObservation::new(&payload);
                let expected_content_chars = messages
                    .iter()
                    .chain(schemas.into_iter().flatten())
                    .map(|value| text_size(value).0)
                    .sum::<usize>();
                assert_eq!(observation.content_chars(), expected_content_chars);
                observation.start(&payload).rejected();
                payload.fields.remove("stream_options");
                let retry = observation.start(&payload);
                assert_eq!(retry.input_chars(), text_size(&legacy).0);
                drop(retry);
                serde_json::to_value(snapshot().unwrap()).unwrap()
            };
            assert_eq!(borrowed, baseline);
            assert_eq!(borrowed["requests"], 2);
            assert_eq!(borrowed["rejected"], 1);
            assert_eq!(borrowed["unmeasuredContent"], true);
        }
        assert_eq!(
            crate::efficiency::cache_plan::openai_prefix_key_for(&messages, &Some(&prepared)),
            crate::efficiency::cache_plan::openai_prefix_key_for(&messages, &Some(&tools)),
        );
    }

    #[test]
    fn native_restarts_keep_prior_attempts_and_reported_cache_counts() {
        let _scope = Scope::start();
        attempt();
        native_prompt(&serde_json::json!("first dispatched prompt"));
        native_delta("partial answer");
        let first = snapshot().unwrap().tokens.unwrap();
        attempt();
        native_prompt(&serde_json::json!("retry dispatched prompt"));
        let measured = UsageTokens::measured(Some(100), Some(80), Some(25), Some(10), None);
        native_usage(measured);
        native_usage(measured);
        let summary = snapshot().unwrap();
        let tokens = summary.tokens.unwrap();
        assert_eq!(tokens.total_tokens, first.total_tokens + 125);
        assert_eq!(
            (tokens.cached_input_tokens, tokens.reasoning_output_tokens),
            (80, 10)
        );
        assert!(!tokens.measured);
        assert_eq!((summary.provider_attempts, summary.retries), (2, 1));
        assert!(summary.unmeasured_content);
    }
    #[test]
    fn interrupted_subset_only_receipts_keep_provider_counts_without_text_estimation() {
        let _scope = Scope::start();
        {
            let mut request = Request::start(&serde_json::json!("x".repeat(4000)));
            request.cache_write_details(Some(5));
            request.details(None, Some(2));
        }
        let tokens = snapshot().unwrap().tokens.unwrap();
        assert_eq!(
            (
                tokens.input_tokens,
                tokens.output_tokens,
                tokens.total_tokens
            ),
            (5, 2, 7)
        );
        assert_eq!(
            tokens.effective_accounting().source,
            crate::usage::UsageSource::Provider
        );
        assert_eq!(
            tokens.effective_accounting().coverage,
            crate::usage::UsageCoverage::Partial
        );
        assert!(
            !tokens.effective_accounting().known.input
                && !tokens.effective_accounting().known.output
        );
    }
    #[test]
    fn partial_usage_preserves_reported_buckets_without_inventing_output() {
        for finished in [false, true] {
            let _scope = Scope::start();
            {
                let mut request = Request::start(&serde_json::json!({"messages": "prompt"}));
                request.reported(Some(100), None);
                request.delta(&"a".repeat(80));
                request.details(Some(60), Some(5));
                if finished {
                    request.complete(None, Some(30), 80);
                }
            }
            let tokens = snapshot().unwrap().tokens.unwrap();
            assert_eq!(tokens.input_tokens, 100);
            assert_eq!(tokens.output_tokens, if finished { 30 } else { 5 });
            assert_eq!(tokens.effective_accounting().known.output, finished);
            assert_eq!(
                tokens.effective_accounting().coverage,
                if finished {
                    crate::usage::UsageCoverage::Complete
                } else {
                    crate::usage::UsageCoverage::Partial
                }
            );
            assert_eq!(tokens.cached_input_tokens, 60);
            assert_eq!(tokens.reasoning_output_tokens, 5);
            assert_eq!(tokens.measured, finished);
        }
    }
}

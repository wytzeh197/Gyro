use super::{
    ensure_loopback_response_url, normalize_digest, ollama_endpoint, read_metadata,
    OllamaChatResponse, OllamaToolChatRequest,
};
use crate::{chat_http::ChatTools, CancellationToken};
use anyhow::Result;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{io, time::Duration};

const GENERATION_HEADROOM_TOKENS: u64 = 2048;
const MESSAGE_OVERHEAD_TOKENS: u64 = 64;
const MAX_MEASURED_PREFIX_BYTES: usize = 64 * 1024;
const TOOL_GROWTH_WINDOW: u64 = 12_288;

#[derive(Debug, Default)]
pub(crate) struct OllamaContextOverflow {
    prompt_tokens: Option<u64>,
    pub(crate) rejected_allocation: Option<u64>,
}
impl std::fmt::Display for OllamaContextOverflow {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("Ollama context cannot fit this request without discarding content. Compact history or select a model with a larger window.")
    }
}
impl std::error::Error for OllamaContextOverflow {}

impl OllamaContextOverflow {
    pub(super) fn from_response_error(value: &Value) -> Option<Self> {
        let Some(message) = value.as_str().map(str::trim) else {
            return Self::from_structured_error(value);
        };
        if message == "the input length exceeds the context length"
            || message.starts_with("the prompt is longer than the context length")
        {
            return Some(Self::default());
        }
        // Some Ollama versions forward llama-server's error envelope as a
        // string inside their own error field.
        let envelope: Value = serde_json::from_str(message).ok()?;
        Self::from_structured_error(envelope.get("error")?)
    }

    fn from_structured_error(value: &Value) -> Option<Self> {
        if value["type"] != "exceed_context_size_error" {
            return None;
        }
        let prompt_tokens = value["n_prompt_tokens"]
            .as_u64()
            .zip(value["n_ctx"].as_u64())
            .and_then(|(prompt, context)| (context > 0 && prompt >= context).then_some(prompt));
        Some(Self {
            prompt_tokens,
            rejected_allocation: None,
        })
    }

    pub(super) fn recovery_window(
        &self,
        allocated: Option<u64>,
        maximum: Option<u64>,
    ) -> Option<u64> {
        let (allocated, maximum) = allocated
            .zip(maximum)
            .filter(|(allocated, maximum)| allocated < maximum)?;
        let Some(prompt) = self.prompt_tokens else {
            return Some(maximum);
        };
        // The tokenizer already established that the unchanged prompt would
        // fill or exceed even the model's maximum allocation.
        if prompt >= maximum {
            return None;
        }
        Some(allocation_step(
            prompt
                .saturating_add(GENERATION_HEADROOM_TOKENS)
                .max(allocated + 1),
            maximum,
        ))
    }
}

fn allocation_step(tokens: u64, maximum: u64) -> u64 {
    tokens
        .checked_next_power_of_two()
        .unwrap_or(maximum)
        .min(maximum)
}

/// The estimate chooses an allocation, never which history to discard. Ollama's
/// tokenizer remains authoritative: truncate/shift are disabled, and only an
/// explicit context rejection permits a bounded retry with a larger window.
pub(super) fn request_context_window(
    request: &OllamaToolChatRequest<'_, impl ChatTools>,
    content_chars: impl FnOnce() -> usize,
) -> Result<Option<u64>> {
    let Some(maximum) = request.context_window_tokens else {
        return Ok(None);
    };
    anyhow::ensure!(
        maximum > 0 && maximum <= i32::MAX as u64,
        "Ollama model returned an invalid context window"
    );
    let minimum = request.minimum_context_window_tokens.unwrap_or(0);
    anyhow::ensure!(
        minimum <= maximum,
        "Ollama minimum context exceeds the model window"
    );
    let overhead = GENERATION_HEADROOM_TOKENS
        .saturating_add((request.messages.len() as u64).saturating_mul(MESSAGE_OVERHEAD_TOKENS))
        .saturating_add((request.tools.values().len() as u64).saturating_mul(32));
    // Keep the existing steps for a fresh prompt and most growth. A tool loop
    // already using 8K can grow to 12K when the text and generation headroom
    // fit. Images keep the existing steps because the text estimate omits them.
    let allocate = |estimate: u64| {
        let demand = estimate.max(4096).max(minimum);
        if matches!(minimum, 8_192 | TOOL_GROWTH_WINDOW)
            && demand > 8_192
            && demand <= TOOL_GROWTH_WINDOW
            && maximum >= TOOL_GROWTH_WINDOW
            && request
                .messages
                .iter()
                .all(|message| message.get("images").is_none())
        {
            return TOOL_GROWTH_WINDOW;
        }
        allocation_step(demand, maximum)
    };
    if allocate(overhead) == maximum {
        return Ok(Some(maximum));
    }
    let tokens = (content_chars() as u64).div_ceil(3);
    Ok(Some(allocate(overhead.saturating_add(tokens))))
}

/// A measured, small prefix can keep its allocation on a later tool round.
/// Evidence retirement, catalog fallback, and context rewrites invalidate the
/// fingerprint. Only numeric measurements and the digest live between rounds.
#[derive(Default)]
pub(crate) struct OllamaContextReuse(Option<MeasuredPrefix>);

struct MeasuredPrefix {
    window: u64,
    prompt_tokens: u64,
    messages: usize,
    fingerprint: [u8; 32],
}

impl OllamaContextReuse {
    pub(super) fn reusable_window(
        &self,
        request: &OllamaToolChatRequest<'_, impl ChatTools>,
        estimated: Option<u64>,
    ) -> Option<u64> {
        let previous = self.0.as_ref()?;
        if previous.window >= estimated?
            || Some(previous.window) != request.minimum_context_window_tokens
        {
            return None;
        }
        let suffix = request.messages.get(previous.messages..)?;
        if suffix.is_empty() || suffix.iter().any(|message| message.get("images").is_some()) {
            return None;
        }
        // Budget the new text conservatively in UTF-8 bytes, including JSON
        // escapes and role framing, without changing generation headroom.
        let suffix_overhead = (suffix.len() as u64).saturating_mul(MESSAGE_OVERHEAD_TOKENS);
        let remaining = previous.window.checked_sub(
            previous
                .prompt_tokens
                .saturating_add(GENERATION_HEADROOM_TOKENS)
                .saturating_add(suffix_overhead),
        )?;
        let limit = remaining.min(MAX_MEASURED_PREFIX_BYTES as u64) as usize;
        if !message_content_fits(suffix, limit) {
            return None;
        }
        bounded_json_size(suffix, limit, None)?;
        let prefix = &request.messages[..previous.messages];
        (prompt_fingerprint(&request.tools, prefix)? == previous.fingerprint)
            .then_some(previous.window)
    }

    pub(super) fn observe(
        &mut self,
        request: &OllamaToolChatRequest<'_, impl ChatTools>,
        response: &OllamaChatResponse,
    ) {
        self.0 = None;
        let Some((window, prompt_tokens)) =
            response.context_window_tokens.zip(response.input_tokens)
        else {
            return;
        };
        if response.tool_calls.is_empty()
            || !response.accounted_usage.measured
            || prompt_tokens == 0
            || prompt_tokens.saturating_add(GENERATION_HEADROOM_TOKENS) >= window
            || request
                .context_window_tokens
                .is_none_or(|maximum| window >= maximum)
            || request
                .messages
                .iter()
                .any(|message| message.get("images").is_some())
        {
            return;
        }
        if let Some(fingerprint) = prompt_fingerprint(&request.tools, &request.messages) {
            self.0 = Some(MeasuredPrefix {
                window,
                prompt_tokens,
                messages: request.messages.len(),
                fingerprint,
            });
        }
    }
}

fn prompt_fingerprint(tools: &impl Serialize, messages: &[Value]) -> Option<[u8; 32]> {
    if !message_content_fits(messages, MAX_MEASURED_PREFIX_BYTES) {
        return None;
    }
    let mut digest = Sha256::new();
    bounded_json_size(
        &(tools, messages),
        MAX_MEASURED_PREFIX_BYTES,
        Some(&mut digest),
    )?;
    Some(digest.finalize().into())
}

// Compact JSON keeps every UTF-8 content byte or replaces it with a longer
// escape. serde_json can scan a whole string for escapes before writing any
// content, so reject obviously oversized text with its stored byte length.
fn message_content_fits(messages: &[Value], mut remaining: usize) -> bool {
    for content in messages
        .iter()
        .filter_map(|message| message.get("content").and_then(Value::as_str))
    {
        let Some(left) = remaining.checked_sub(content.len()) else {
            return false;
        };
        remaining = left;
    }
    true
}

fn bounded_json_size(
    value: &(impl Serialize + ?Sized),
    limit: usize,
    digest: Option<&mut Sha256>,
) -> Option<usize> {
    struct Counter<'a> {
        remaining: usize,
        digest: Option<&'a mut Sha256>,
    }
    impl io::Write for Counter<'_> {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            self.remaining = self
                .remaining
                .checked_sub(bytes.len())
                .ok_or(io::ErrorKind::InvalidData)?;
            if let Some(digest) = &mut self.digest {
                digest.update(bytes);
            }
            Ok(bytes.len())
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }
    let mut counter = Counter {
        remaining: limit,
        digest,
    };
    serde_json::to_writer(&mut counter, value).ok()?;
    Some(limit - counter.remaining)
}

#[derive(Deserialize)]
struct RunningModels {
    models: Vec<RunningModel>,
}

#[derive(Deserialize)]
struct RunningModel {
    name: String,
    digest: Option<String>,
    context_length: Option<u64>,
    expires_at: Option<DateTime<Utc>>,
}

/// A smaller allocation would unload a working runner. Only reuse a live
/// allocation that belongs to the selected local manifest and that Gyro can
/// keep requesting on later rounds. Status is optional on older daemons.
pub(super) fn resident_context_window(
    request: &OllamaToolChatRequest<'_, impl ChatTools>,
    estimated: Option<u64>,
    model_digest: Option<&str>,
    cancellation: &CancellationToken,
) -> Option<u64> {
    let (estimated, maximum, digest) = (estimated?, request.context_window_tokens?, model_digest?);
    if estimated >= maximum
        || request.minimum_context_window_tokens.is_some()
        || cancellation.is_cancelled()
    {
        return None;
    }
    let endpoint = ollama_endpoint(request.base_url).ok()?;
    let url = endpoint.join("ps").ok()?;
    let response = crate::chat_http::get(&url, cancellation, Duration::from_millis(40)).ok()?;
    ensure_loopback_response_url(response.get_url(), &endpoint).ok()?;
    let running: RunningModels = read_metadata(response.into_reader()).ok()?;
    let soon = Utc::now() + chrono::Duration::seconds(1);
    running.models.into_iter().find_map(|model| {
        let window = model.context_length?;
        (model.name == request.model
            && normalize_digest(model.digest.as_deref()?).eq_ignore_ascii_case(digest)
            && model.expires_at? > soon
            && (estimated < window && window <= maximum)
            && (window == maximum || window == TOOL_GROWTH_WINDOW || window.is_power_of_two()))
        .then_some(window)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn request(text: Value) -> OllamaToolChatRequest<'static> {
        OllamaToolChatRequest {
            base_url: None,
            model: "fixture",
            messages: vec![text],
            tools: Vec::new(),
            context_window_tokens: Some(40960),
            minimum_context_window_tokens: None,
        }
    }

    fn measured_window(request: &OllamaToolChatRequest<'_>) -> Result<Option<u64>> {
        let observation = crate::provider_observation::ChatObservation::for_tools(
            &request.messages,
            &request.tools,
        );
        request_context_window(request, || observation.content_chars())
    }

    #[test]
    fn small_prompts_do_not_allocate_the_entire_model_window() {
        assert_eq!(
            measured_window(&request(json!({"content":"Hello"}))).unwrap(),
            Some(4096)
        );
        let larger = measured_window(&request(json!({"content":"x".repeat(27000)})))
            .unwrap()
            .unwrap();
        assert!(larger >= 11000 && larger < 40960);
        assert!(larger.is_power_of_two(), "{larger} is not a stable step");
        // Growing history inside one step keeps num_ctx, so no model reload.
        let grown = measured_window(&request(json!({"content":"x".repeat(30000)})))
            .unwrap()
            .unwrap();
        assert_eq!(grown, larger);
        assert_eq!(
            measured_window(&request(json!({"content":"x".repeat(500000)}))).unwrap(),
            Some(40960)
        );
    }
    #[test]
    fn images_do_not_allocate_context_from_base64_bytes_and_tools_are_counted() {
        let mut value = request(json!({"content":"Hello", "images":["x".repeat(1000000)]}));
        assert_eq!(measured_window(&value).unwrap(), Some(4096));
        value
            .tools
            .push(json!({"description":"schema".repeat(10000)}));
        assert!(measured_window(&value).unwrap().unwrap() > 4096);
    }
    #[test]
    fn a_tool_loop_keeps_its_allocated_window_until_the_turn_ends() {
        let mut value = request(json!({"content":"Hello"}));
        value.minimum_context_window_tokens = Some(16384);
        assert_eq!(measured_window(&value).unwrap(), Some(16384));
        // A minimum between steps rounds up to the next step, never down.
        value.minimum_context_window_tokens = Some(20000);
        assert_eq!(measured_window(&value).unwrap(), Some(32768));
        value.minimum_context_window_tokens = Some(81920);
        assert!(measured_window(&value).is_err());
        value.context_window_tokens = None;
        assert_eq!(measured_window(&value).unwrap(), None);
    }

    #[test]
    fn tool_growth_can_use_and_keep_an_intermediate_window() {
        let mut value = request(json!({"content":"x".repeat(27_000)}));
        assert_eq!(measured_window(&value).unwrap(), Some(16_384));
        value.minimum_context_window_tokens = Some(8_192);
        assert_eq!(measured_window(&value).unwrap(), Some(12_288));
        let mut with_image = value.clone();
        with_image.messages[0]["images"] = json!(["fixture"]);
        assert_eq!(measured_window(&with_image).unwrap(), Some(16_384));
        value.minimum_context_window_tokens = Some(12_288);
        assert_eq!(measured_window(&value).unwrap(), Some(12_288));
        value.messages[0]["content"] = "x".repeat(33_000).into();
        assert_eq!(measured_window(&value).unwrap(), Some(16_384));
        value.minimum_context_window_tokens = Some(16_384);
        value.messages[0]["content"] = "shortened evidence".into();
        assert_eq!(measured_window(&value).unwrap(), Some(16_384));
    }

    #[test]
    fn allocation_at_the_model_limit_does_not_need_prompt_measurement() {
        let mut value = request(json!({"content":"Hello"}));
        value.context_window_tokens = Some(4096);
        let measure = || panic!("the window is already fixed");
        assert_eq!(request_context_window(&value, measure).unwrap(), Some(4096));
        value.context_window_tokens = Some(5000);
        value.minimum_context_window_tokens = Some(4097);
        assert_eq!(request_context_window(&value, measure).unwrap(), Some(5000));
    }

    #[test]
    fn a_measured_prefix_only_reuses_window_for_matching_text_and_tools() {
        let mut value = request(json!({"role":"user", "content":"a".repeat(16_000)}));
        value.tools.push(json!({"function":{"name":"read_file"}}));
        let mut reuse = OllamaContextReuse::default();
        reuse.observe(
            &value,
            &OllamaChatResponse {
                content: String::new(),
                input_tokens: Some(3_500),
                output_tokens: Some(20),
                accounted_usage: crate::UsageTokens::measured(
                    Some(3_500),
                    None,
                    Some(20),
                    None,
                    None,
                ),
                tool_calls: vec![crate::ollama::OllamaToolCall {
                    name: "read_file".into(),
                    arguments: json!({}),
                }],
                truncated: false,
                context_window_tokens: Some(8192),
            },
        );
        value.minimum_context_window_tokens = Some(8192);
        value
            .messages
            .push(json!({"role":"tool", "content":"b".repeat(1600)}));
        let eligible =
            |request: &OllamaToolChatRequest<'_>| reuse.reusable_window(request, Some(16384));
        assert_eq!(eligible(&value), Some(8192));

        let mut changed = value.clone();
        changed.messages[0]["content"] = "z".repeat(16_000).into();
        assert_eq!(eligible(&changed), None);
        changed = value.clone();
        changed.tools[0]["function"]["name"] = "rerun_it".into();
        assert_eq!(eligible(&changed), None);
        changed = value.clone();
        changed.messages[1]["images"] = json!(["fixture"]);
        assert_eq!(eligible(&changed), None);
        changed = value;
        changed.messages[1]["content"] = "試".repeat(1000).into();
        assert_eq!(eligible(&changed), None);
    }

    #[test]
    fn raw_message_lengths_are_only_a_lower_bound_on_serialized_size() {
        let messages = [
            json!({"role":"user", "content":"日\n"}),
            json!({"role":"tool", "content":"字\""}),
        ];
        assert!(!message_content_fits(&messages, 7));
        assert!(message_content_fits(&messages, 8));
        assert!(bounded_json_size(&messages, 8, None).is_none());
        let encoded = serde_json::to_vec(&(&[] as &[Value], &messages)).unwrap();
        assert_eq!(
            prompt_fingerprint(&Vec::<Value>::new(), &messages),
            Some(Sha256::digest(encoded).into())
        );

        let oversized =
            [json!({"role":"tool", "content":"日".repeat(MAX_MEASURED_PREFIX_BYTES / 3 + 1)})];
        assert!(!message_content_fits(&oversized, MAX_MEASURED_PREFIX_BYTES));
        assert!(prompt_fingerprint(&Vec::<Value>::new(), &oversized).is_none());
    }
}

//! Direct HTTPS access to OpenAI-compatible chat-completion endpoints.
//!
//! [`crate::ollama`] deliberately refuses anything that is not loopback HTTP,
//! because it talks to a service the user runs on their own machine. This module
//! is the opposite case: it exists so a user can point Gyro at *any* provider
//! that speaks the OpenAI wire format — DeepSeek, Mistral, OpenRouter, Together,
//! Groq, LM Studio, or a private gateway — so it has to accept public hosts.
//!
//! The loopback restriction is replaced by a transport rule rather than dropped:
//! plain HTTP stays available for loopback (LM Studio, vLLM, llama.cpp), and
//! every other host must be HTTPS. Credentials travel in an `Authorization`
//! header, never in the URL, and redirects are refused so a Bearer token cannot
//! be walked to a host the user did not configure.

use crate::CancellationToken;
use crate::{
    chat_http::ChatTools,
    usage::{UsageReason, UsageTokens},
};
use anyhow::{anyhow, Context, Result};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::io::Read;
use std::time::Duration;
use url::{Host, Url};

pub const OPENAI_COMPAT_CANCELLED_MESSAGE: &str = "Provider chat cancelled";
const CHAT_PATH: &str = "chat/completions";
const MODELS_PATH: &str = "models";
// A cold TLS handshake to a distant gateway is not a local socket connect; the
// 5s Ollama budget reported healthy providers as unreachable.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
// A reasoning model can think for minutes before its first token, so this is
// the longest silence tolerated between bytes, not a limit on the whole answer.
const CHAT_IDLE_TIMEOUT: Duration = Duration::from_secs(10 * 60);
const MAX_DISCOVERED_MODELS: usize = 500;
const MAX_ERROR_BODY_BYTES: u64 = 8192;
const MAX_ERROR_BODY_CHARS: usize = 400;

#[derive(Debug, thiserror::Error)]
#[error("provider returned HTTP 400: {0}")]
pub(crate) struct OpenAiCompatContextOverflow(String);

/// The model ended its reply with no text and no tool call. Typed so the
/// runner can re-ask instead of failing a turn that already did work.
#[derive(Debug, thiserror::Error)]
#[error("the provider finished without a text response")]
pub(crate) struct OpenAiCompatEmptyResponse;

/// Finishing generation and receiving its final usage are separate events.
/// A private transport cancellation lets us bound the receipt phase without
/// cancelling the user's turn. The watchdog is joined on every exit.
pub(crate) struct UsageReceipt {
    pub(crate) transport: CancellationToken,
    control: std::sync::mpsc::Sender<bool>,
    worker: Option<std::thread::JoinHandle<()>>,
    draining: bool,
}
pub(crate) const MAX_USAGE_RECEIPT_BYTES: usize = 64 * 1024;
const USAGE_RECEIPT_TIMEOUT: Duration = Duration::from_secs(2);

impl UsageReceipt {
    pub(crate) fn start(cancellation: &CancellationToken) -> Self {
        let transport = CancellationToken::default();
        let signal = transport.clone();
        let parent = cancellation.clone();
        let (control, commands) = std::sync::mpsc::channel();
        let worker = std::thread::spawn(move || {
            let mut deadline = None;
            loop {
                if parent.is_cancelled()
                    || deadline.is_some_and(|until| std::time::Instant::now() >= until)
                {
                    signal.cancel();
                    break;
                }
                match commands.recv_timeout(Duration::from_millis(10)) {
                    Ok(true) => {
                        deadline.get_or_insert(std::time::Instant::now() + USAGE_RECEIPT_TIMEOUT);
                    }
                    Ok(false) | Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                    Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
                }
            }
        });
        Self {
            transport,
            control,
            worker: Some(worker),
            draining: false,
        }
    }
    pub(crate) fn begin(&mut self, remaining: &mut usize) {
        if !self.draining {
            self.draining = true;
            *remaining = (*remaining).min(MAX_USAGE_RECEIPT_BYTES);
            let _ = self.control.send(true);
        }
    }
    pub(crate) fn draining(&self) -> bool {
        self.draining
    }
}
impl Drop for UsageReceipt {
    fn drop(&mut self) {
        let _ = self.control.send(false);
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

#[derive(Clone, Debug)]
pub struct OpenAiCompatChatRequest<'a, Tools = Vec<serde_json::Value>> {
    pub base_url: &'a str,
    /// Bearer token. Empty is allowed so a keyless loopback server (LM Studio)
    /// works; the header is simply omitted.
    pub api_key: &'a str,
    pub model: &'a str,
    pub messages: Vec<serde_json::Value>,
    pub tools: Tools,
    /// False requests prose only. Verified endpoints can retain the definitions
    /// for prefix reuse with `tool_choice: none`; unknown endpoints omit them.
    /// Callers must still reject unexpected tool calls before executing them.
    pub allow_tool_calls: bool,
    /// Thinking budget, sent as `reasoning_effort` when the selected model
    /// publishes an effort ramp. Endpoints that do not take the field are why
    /// unsupported explicit effort remains an actionable provider error.
    pub reasoning_effort: Option<&'a str>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OpenAiCompatChatResponse {
    pub content: String,
    /// Transport-only reasoning state. Thinking models such as DeepSeek require
    /// this on the assistant message when continuing after a tool result. Keep
    /// it inside the active tool loop, separate from visible text and history.
    pub reasoning_content: Option<String>,
    pub input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
    /// Request-scoped counts and their provenance, including provider subsets.
    pub accounted_usage: UsageTokens,
    pub tool_calls: Vec<OpenAiCompatToolCall>,
    /// The provider stopped at its output-token cap. `content` is the text the
    /// model managed to write; tool calls from that answer were dropped because
    /// their arguments may be cut off.
    pub truncated: bool,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OpenAiCompatToolCall {
    /// Provider-assigned call id. OpenAI requires the matching `tool_call_id` on
    /// the tool result message, so a multi-round loop must carry this through.
    pub id: Option<String>,
    pub name: String,
    /// Parsed arguments. The wire format carries these as a JSON *string* split
    /// across streaming frames; fragments are concatenated and parsed here so
    /// callers see the object shape Ollama already returns.
    pub arguments: serde_json::Value,
}

/// A confirmed native-tool rejection is remembered briefly for this endpoint,
/// model and credential. Callers can retain tools through their structured
/// bridge without paying for the same rejected native request on every turn.
pub fn openai_compat_native_tools_available(
    base_url: &str,
    model: &str,
    api_key: &str,
) -> Result<bool> {
    let endpoint = openai_compat_endpoint(base_url)?;
    Ok(crate::api_compatibility::native_tools_available(
        crate::api_compatibility::identity(endpoint.as_str(), model.trim(), api_key.trim()),
    ))
}

/// Only call after the provider explicitly rejects native tool support. A
/// malformed schema, unrelated option error, or interrupted stream is not a
/// compatibility verdict.
pub fn remember_openai_compat_native_tool_rejection(
    base_url: &str,
    model: &str,
    api_key: &str,
) -> Result<()> {
    let endpoint = openai_compat_endpoint(base_url)?;
    crate::api_compatibility::remember_tools_rejection(crate::api_compatibility::identity(
        endpoint.as_str(),
        model.trim(),
        api_key.trim(),
    ));
    Ok(())
}

#[cfg(test)]
mod tool_compatibility_tests {
    use super::*;

    #[test]
    fn confirmed_tool_rejection_survives_later_turns_without_another_native_probe() {
        let model = uuid::Uuid::new_v4().to_string();
        let endpoint = "https://native-tool-cache-fixture.invalid/v1";
        assert!(openai_compat_native_tools_available(endpoint, &model, "key-a").unwrap());
        remember_openai_compat_native_tool_rejection(endpoint, &model, "key-a").unwrap();
        for _ in 0..3 {
            assert!(!openai_compat_native_tools_available(endpoint, &model, "key-a").unwrap());
        }
        assert!(
            !openai_compat_native_tools_available(endpoint, &format!(" {model} "), " key-a ")
                .unwrap()
        );
        assert!(openai_compat_native_tools_available(endpoint, &model, "key-b").unwrap());
        assert!(openai_compat_native_tools_available(
            "https://other-native-tool-cache-fixture.invalid/v1",
            &model,
            "key-a"
        )
        .unwrap());
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenAiCompatDiscovery {
    pub base_url: String,
    pub models: Vec<OpenAiCompatModel>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenAiCompatModel {
    pub id: String,
    pub display_name: String,
    pub description: String,
    /// The model endpoint's published limit, never inferred from its name.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context_window_tokens: Option<u64>,
}

/// Normalize and validate a user-supplied OpenAI-compatible base URL.
///
/// The base URL is used exactly as configured (including any `/v1` or gateway
/// path prefix); Gyro appends `/chat/completions` and `/models` to it. A query
/// string is preserved because some gateways version their API through it.
pub fn openai_compat_endpoint(base_url: &str) -> Result<Url> {
    let raw = base_url.trim();
    if raw.is_empty() {
        return Err(anyhow!("set a base URL for this provider before sending"));
    }
    let url = Url::parse(raw).context("invalid provider base URL")?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err(anyhow!(
            "provider base URL must not embed credentials; Gyro sends the API key as a Bearer header"
        ));
    }
    if url.fragment().is_some() {
        return Err(anyhow!("provider base URL must not include a fragment"));
    }
    match url.scheme() {
        "https" => {}
        "http" => {
            if !openai_compat_host_is_loopback(&url) {
                return Err(anyhow!(
                    "provider base URL must use https; plain http is allowed only for localhost or a loopback address"
                ));
            }
        }
        _ => {
            return Err(anyhow!(
                "provider base URL must use https (plain http is allowed only for loopback)"
            ))
        }
    }
    if url.host().is_none() {
        return Err(anyhow!("provider base URL must include a host"));
    }
    Ok(url)
}

/// True when the endpoint points at the local machine. Health, the model probe,
/// and the "is a key required" decision all hinge on this.
pub fn openai_compat_host_is_loopback(url: &Url) -> bool {
    match url.host() {
        Some(Host::Domain(host)) => host.eq_ignore_ascii_case("localhost"),
        Some(Host::Ipv4(host)) => host.is_loopback(),
        Some(Host::Ipv6(host)) => host.is_loopback(),
        None => false,
    }
}

pub fn openai_compat_tool_chat(
    request: OpenAiCompatChatRequest<'_>,
) -> Result<OpenAiCompatChatResponse> {
    openai_compat_tool_chat_with_progress(request, &CancellationToken::default(), |_| {})
}

/// Stream one chat turn, forwarding text deltas as they arrive.
///
/// Cancellation interrupts pending headers and body reads, including quiet
/// streams. A non-stream JSON body is accepted too: some gateways ignore
/// `stream: true` and answer with a single completion object.
pub fn openai_compat_tool_chat_with_progress<F>(
    request: OpenAiCompatChatRequest<'_>,
    cancellation: &CancellationToken,
    on_delta: F,
) -> Result<OpenAiCompatChatResponse>
where
    F: FnMut(&str),
{
    openai_compat_tool_chat_with_updates(request, cancellation, on_delta, |_| {})
}

/// Forward reported request counts as soon as a stream frame supplies them.
/// Missing counts stay missing; text deltas are never converted into occupancy.
pub fn openai_compat_tool_chat_with_updates<F, U>(
    request: OpenAiCompatChatRequest<'_>,
    cancellation: &CancellationToken,
    on_delta: F,
    on_usage: U,
) -> Result<OpenAiCompatChatResponse>
where
    F: FnMut(&str),
    U: FnMut(UsageTokens),
{
    openai_compat_tool_chat_ref(&request, cancellation, false, on_delta, on_usage, || Ok(()))
}

pub(crate) fn openai_compat_tool_chat_ref<F, U>(
    request: &OpenAiCompatChatRequest<'_, impl ChatTools>,
    cancellation: &CancellationToken,
    preserve_whitespace: bool,
    on_delta: F,
    mut on_usage: U,
    mut before_attempt: impl FnMut() -> Result<()>,
) -> Result<OpenAiCompatChatResponse>
where
    F: FnMut(&str),
    U: FnMut(UsageTokens),
{
    crate::provider_retry::stream_response(
        cancellation,
        |emit| {
            openai_compat_tool_chat_once_with_updates(
                request,
                cancellation,
                preserve_whitespace,
                emit,
                &mut on_usage,
                recover_openrouter_usage,
                &mut before_attempt,
            )
        },
        on_delta,
    )
}

#[cfg(test)]
fn openai_compat_tool_chat_once<F>(
    request: &OpenAiCompatChatRequest<'_>,
    cancellation: &CancellationToken,
    on_delta: F,
) -> Result<OpenAiCompatChatResponse>
where
    F: FnMut(&str),
{
    openai_compat_tool_chat_once_with_recovery(
        request,
        cancellation,
        on_delta,
        recover_openrouter_usage,
    )
}

#[cfg(test)]
fn openai_compat_tool_chat_once_with_recovery<F, R>(
    request: &OpenAiCompatChatRequest<'_>,
    cancellation: &CancellationToken,
    on_delta: F,
    recover_usage: R,
) -> Result<OpenAiCompatChatResponse>
where
    F: FnMut(&str),
    R: FnOnce(&Url, &str, &str, &CancellationToken) -> Option<OpenRouterUsageReceipt>,
{
    openai_compat_tool_chat_once_with_updates(
        request,
        cancellation,
        false,
        on_delta,
        |_| {},
        recover_usage,
        || Ok(()),
    )
}

fn openai_compat_tool_chat_once_with_updates<F, U, R>(
    request: &OpenAiCompatChatRequest<'_, impl ChatTools>,
    cancellation: &CancellationToken,
    preserve_whitespace: bool,
    mut on_delta: F,
    mut on_usage: U,
    recover_usage: R,
    mut before_attempt: impl FnMut() -> Result<()>,
) -> Result<OpenAiCompatChatResponse>
where
    F: FnMut(&str),
    U: FnMut(UsageTokens),
    R: FnOnce(&Url, &str, &str, &CancellationToken) -> Option<OpenRouterUsageReceipt>,
{
    let mut last_live_usage = None;
    let mut publish_usage = |state: &ChatAccumulator| {
        if !state.saw_usage {
            return;
        }
        let tokens = state.accounted_usage(|| 0, 0, false);
        if last_live_usage != Some(tokens) {
            last_live_usage = Some(tokens);
            on_usage(tokens);
        }
    };
    if cancellation.is_cancelled() {
        return Err(anyhow!(OPENAI_COMPAT_CANCELLED_MESSAGE));
    }
    let model = request.model.trim();
    if model.is_empty() {
        return Err(anyhow!("select a model for this provider before sending"));
    }
    let endpoint = openai_compat_endpoint(request.base_url)?;
    let url = endpoint_child(&endpoint, CHAT_PATH)?;
    let api_key = request.api_key.trim();

    let identity = crate::api_compatibility::identity(url.as_str(), model, api_key);
    let mut include_usage = crate::api_compatibility::include_usage(identity);
    let initially_include_usage = include_usage;
    let mut observation = None;
    let mut receipt = UsageReceipt::start(cancellation);
    let mut post = crate::chat_http::ChatPost::new(
        &url,
        api_key,
        chat_payload(request, &endpoint, include_usage),
        CHAT_IDLE_TIMEOUT,
        openai_compat_host_is_loopback(&url),
    );
    let prompt_observation = crate::provider_observation::ChatObservation::new(post.payload());
    let send = || {
        // Settle the previous attempt before checking the live spend.
        drop(observation.take());
        crate::provider_observation::before_owned_request(&mut before_attempt)?;
        observation = Some(prompt_observation.start(post.payload()));
        let result = match post.send(&receipt.transport) {
            Err(ureq::Error::Status(400, response)) => {
                observation.as_mut().unwrap().rejected();
                let mut body = String::new();
                let _ = response
                    .into_reader()
                    .take(MAX_ERROR_BODY_BYTES)
                    .read_to_string(&mut body);
                // Preserve explicitly selected effort and native tools. A generic
                // 400 is not evidence that either option is unsupported.
                if include_usage
                    && crate::api_compatibility::rejects_usage_field(&body)
                    && crate::provider_retry::compatibility_retry()
                {
                    include_usage = false;
                    post.remove_field("stream_options");
                    drop(observation.take());
                    crate::provider_observation::before_owned_request(&mut before_attempt)?;
                    observation = Some(prompt_observation.start(post.payload()));
                    post.send(&receipt.transport)
                } else {
                    Err(ureq::Error::Status(
                        400,
                        ureq::Response::new(400, "Bad Request", &body)
                            .expect("valid error response"),
                    ))
                }
            }
            result => result,
        };
        if matches!(&result, Err(ureq::Error::Status(400..=499, _))) {
            observation.as_mut().unwrap().rejected();
        }
        Ok(result)
    };
    let response =
        crate::provider_retry::http_response_checked(cancellation, send, openai_compat_http_error)?;
    if initially_include_usage && !include_usage {
        crate::api_compatibility::remember_usage_rejection(identity);
    }
    let mut observation = observation.expect("a completed HTTP exchange was observed");
    if (300..400).contains(&response.status()) {
        return Err(anyhow!(
            "the provider endpoint redirected; configure the canonical base URL instead"
        ));
    }

    let mut state = ChatAccumulator::default();
    let mut reader = response.into_reader();
    let mut line = String::new();
    let mut saw_stream_frames = false;
    let mut completed = false;
    let mut receipt_completed = false;
    let mut final_usage = false;
    let mut last_frame_had_usage = false;
    let mut terminal_error = None;
    let mut pending_data = String::new();
    // Gateways that ignore `stream: true` answer with one JSON object, which may
    // be pretty-printed across lines; collect it until EOF.
    let mut buffered_body = String::new();
    let mut remaining = crate::provider_retry::MAX_CHAT_RESPONSE_BYTES;
    loop {
        if cancellation.is_cancelled() {
            return Err(anyhow!(OPENAI_COMPAT_CANCELLED_MESSAGE));
        }
        let read =
            match crate::provider_retry::read_chat_line(&mut reader, &mut line, &mut remaining) {
                Ok(read) => read,
                Err(_) if receipt.draining() && !cancellation.is_cancelled() => break,
                Err(error) => return Err(error).context("invalid provider chat stream"),
            };
        let mut eof = false;
        if read == 0 {
            eof = true;
            if pending_data.is_empty() {
                receipt_completed = true;
                break;
            }
        }
        let trimmed = if eof { "" } else { line.trim() };
        let assembled_data;
        let data = if let Some(payload) = trimmed.strip_prefix("data:") {
            saw_stream_frames = true;
            let payload = payload.trim();
            if payload == "[DONE]" {
                Some(payload)
            } else if !pending_data.is_empty() {
                pending_data.push('\n');
                pending_data.push_str(payload);
                continue;
            } else {
                Some(payload)
            }
        } else if trimmed.is_empty() && !pending_data.is_empty() {
            assembled_data = std::mem::take(&mut pending_data);
            Some(assembled_data.as_str())
        } else {
            None
        };
        if let Some(payload) = data {
            if payload == "[DONE]" {
                // The transport marker alone cannot certify a tool generation.
                completed |= state.tool_calls.is_empty();
                receipt_completed = true;
                final_usage |= last_frame_had_usage;
                break;
            }
            if payload.is_empty() {
                continue;
            }
            let frame: WireCompletion = match serde_json::from_str(payload) {
                Ok(frame) => frame,
                // Common gateways emit one complete JSON object per line.
                // SSE also permits several data fields in one event, joined
                // with newlines and dispatched by a blank line.
                Err(error) if !trimmed.is_empty() && error.is_eof() => {
                    pending_data.push_str(payload);
                    continue;
                }
                Err(_) if receipt.draining() => break,
                Err(error) => return Err(error).context("invalid provider chat response"),
            };
            let already_completed = completed;
            completed |= frame
                .choices
                .iter()
                .any(|choice| choice.index == 0 && choice.finish_reason.is_some());
            last_frame_had_usage = frame.usage.as_ref().is_some_and(WireUsage::has_counts)
                || frame
                    .x_groq
                    .as_ref()
                    .and_then(|groq| groq.usage.as_ref())
                    .is_some_and(WireUsage::has_counts);
            final_usage |= last_frame_had_usage
                && (completed
                    || terminal_error.is_some()
                    || frame.error.is_some()
                    || frame
                        .x_groq
                        .as_ref()
                        .is_some_and(|groq| groq.error.is_some()));
            state.record_usage(&frame);
            state.usage.observe(&mut observation);
            publish_usage(&state);
            if frame.error.is_some()
                || frame
                    .x_groq
                    .as_ref()
                    .is_some_and(|groq| groq.error.is_some())
            {
                terminal_error.get_or_insert_with(|| {
                    anyhow!("the provider reported a generation error; no tool calls were executed")
                });
            }
            if terminal_error.is_none() && !already_completed {
                for choice in frame.choices.iter().filter(|choice| choice.index == 0) {
                    let message = choice.effective_message();
                    if let Some(reasoning) = &message.reasoning_content {
                        observation.delta(reasoning);
                    }
                    for call in &message.tool_calls {
                        if let Some(function) = &call.function {
                            if let Some(name) = &function.name {
                                observation.delta(name);
                            }
                            if let Some(arguments) = &function.arguments {
                                observation.delta(arguments);
                            }
                        }
                    }
                }
                if let Err(error) = state.apply(frame, &mut |text| {
                    observation.delta(text);
                    on_delta(text);
                }) {
                    terminal_error = Some(error);
                }
            }
            if completed || terminal_error.is_some() {
                receipt.begin(&mut remaining);
            }
        } else if !trimmed.is_empty() && !trimmed.starts_with(':') && !saw_stream_frames {
            if !buffered_body.is_empty() {
                buffered_body.push('\n');
            }
            buffered_body.push_str(trimmed);
        }
        // Ignore SSE comments and fields other than data.
        if eof {
            receipt_completed = true;
            break;
        }
    }

    if cancellation.is_cancelled() {
        return Err(anyhow!(OPENAI_COMPAT_CANCELLED_MESSAGE));
    }
    if saw_stream_frames && !completed && terminal_error.is_none() {
        return Err(anyhow!(
            "provider stream ended before completion; partial tool calls were not executed"
        ));
    }
    if !saw_stream_frames {
        let body = buffered_body.trim();
        if body.is_empty() {
            return Err(anyhow!("the provider returned an empty response"));
        }
        let parsed: WireCompletion =
            serde_json::from_str(body).context("invalid provider chat response")?;
        state.record_usage(&parsed);
        state.usage.observe(&mut observation);
        publish_usage(&state);
        if let Err(error) = state.apply(parsed, &mut |text| {
            observation.delta(text);
            on_delta(text);
        }) {
            terminal_error = Some(error);
        }
        receipt_completed = true;
        final_usage = state.saw_usage;
    }

    // The completed answer survives a missing receipt. Release the original
    // stream/watchdog before a separate, bounded metadata lookup; it is not a
    // new generation and must not enter retry or observation collectors.
    drop(reader);
    drop(receipt);
    if saw_stream_frames
        && completed
        && terminal_error.is_none()
        && !(receipt_completed && final_usage)
        && !state.conflicting_generation_id
    {
        if let Some(id) = state.generation_id.as_deref() {
            if let Some(recovered) = recover_usage(&endpoint, api_key, id, cancellation) {
                receipt_completed = recovered.complete;
                final_usage = recovered.complete;
                state.record_usage(&WireCompletion {
                    usage: Some(recovered.usage),
                    ..Default::default()
                });
                state.usage.observe(&mut observation);
                publish_usage(&state);
            }
        }
    }
    if cancellation.is_cancelled() {
        return Err(anyhow!(OPENAI_COMPAT_CANCELLED_MESSAGE));
    }

    let has_content = !state.content.trim().is_empty();
    let reasoning_content = state.reasoning_content.clone();
    let input_tokens = state.input_tokens;
    let output_tokens = state.output_tokens;
    let output_chars = state.content.chars().count()
        + reasoning_content.as_deref().unwrap_or("").chars().count()
        + state
            .tool_calls
            .iter()
            .map(|call| call.name.chars().count() + call.arguments.chars().count())
            .sum::<usize>();
    let accounted_usage = state.accounted_usage(
        || {
            crate::provider_observation::messages_and_tools_chars(
                &request.messages,
                request.tools.values(),
            )
        },
        output_chars,
        receipt_completed && final_usage,
    );
    observation.accounted_usage(accounted_usage);
    // Accounting completion can precede a failed generation. Preserve the
    // final provider counts before returning an output-limit/error result.
    if receipt_completed && state.saw_usage {
        observation.complete(input_tokens, output_tokens, output_chars);
    } else if terminal_error.is_none() {
        observation.complete(input_tokens, output_tokens, output_chars);
    }
    if let Some(error) = terminal_error {
        return Err(error);
    }
    let truncated = state.truncated;
    // A cap that cut tool calls is unsafe to execute. Text alone is an
    // unfinished answer: the runner joins a continuation instead of failing.
    if truncated && (state.incomplete_tools || !has_content) {
        return Err(anyhow!(
            "the provider reached its output token limit; no tool calls from this response were executed"
        ));
    }
    let content = if preserve_whitespace {
        std::mem::take(&mut state.content)
    } else {
        state.content.trim().to_owned()
    };
    let tool_calls = state.tool_calls()?;
    if !has_content && tool_calls.is_empty() {
        return Err(OpenAiCompatEmptyResponse.into());
    }
    Ok(OpenAiCompatChatResponse {
        content,
        reasoning_content,
        input_tokens,
        output_tokens,
        accounted_usage,
        tool_calls,
        truncated,
    })
}

/// List the models an endpoint advertises, for the health probe and the
/// Settings "Fetch models" button.
pub fn openai_compat_list_models(base_url: &str, api_key: &str) -> Result<OpenAiCompatDiscovery> {
    openai_compat_list_model_metadata(base_url, api_key, &[])
}

/// Filter before bounding the result, so a selected model beyond the first
/// page of a large routed catalog still receives its actual metadata.
pub fn openai_compat_list_model_metadata(
    base_url: &str,
    api_key: &str,
    model_ids: &[String],
) -> Result<OpenAiCompatDiscovery> {
    let endpoint = openai_compat_endpoint(base_url)?;
    let url = endpoint_child(&endpoint, MODELS_PATH)?;
    let api_key = api_key.trim();
    let mut request = agent()
        .get(url.as_str())
        .set("Accept", "application/json")
        .set("User-Agent", USER_AGENT);
    if !api_key.is_empty() {
        request = request.set("Authorization", &format!("Bearer {api_key}"));
    }
    let response = request.call().map_err(openai_compat_http_error)?;
    refuse_redirect(&response, &url)?;
    let body: WireModelList = response
        .into_json()
        .context("invalid provider model list")?;
    // The documented shape is `data`; a few gateways answer with `models`.
    let entries = if body.data.is_empty() {
        body.models
    } else {
        body.data
    };
    let host = endpoint.host_str().unwrap_or("the endpoint").to_string();
    let mut seen = BTreeSet::new();
    let mut models = Vec::new();
    for entry in entries {
        let context_window_tokens = entry.context_window_tokens();
        let aliases = entry
            .metadata
            .get("aliases")
            .and_then(|value| value.as_array())
            .map(|values| {
                values
                    .iter()
                    .filter_map(|value| value.as_str())
                    .map(str::to_string)
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        let id = entry
            .id
            .or(entry.name)
            .unwrap_or_default()
            .trim()
            .to_string();
        if id.is_empty() {
            continue;
        }
        let requested = if model_ids.is_empty() {
            vec![id]
        } else {
            model_ids
                .iter()
                .filter(|wanted| *wanted == &id || aliases.contains(wanted))
                .cloned()
                .collect()
        };
        for id in requested {
            if !seen.insert(id.clone()) {
                continue;
            }
            models.push(OpenAiCompatModel {
                display_name: id.clone(),
                description: format!("Model served by {host}."),
                id,
                context_window_tokens,
            });
            if models.len() >= MAX_DISCOVERED_MODELS {
                break;
            }
        }
        if models.len() >= MAX_DISCOVERED_MODELS {
            break;
        }
    }
    Ok(OpenAiCompatDiscovery {
        base_url: endpoint.as_str().trim_end_matches('/').to_string(),
        models,
    })
}

const USER_AGENT: &str = concat!("gyro/", env!("CARGO_PKG_VERSION"));

fn chat_payload<'a>(
    request: &'a OpenAiCompatChatRequest<'_, impl ChatTools>,
    endpoint: &Url,
    include_optional_fields: bool,
) -> crate::chat_http::ChatPayload<'a> {
    let model = request.model.trim();
    let tools = (!request.tools.values().is_empty()
        && (request.allow_tool_calls || supports_disabled_tool_catalog(endpoint)))
    .then_some(&request.tools);
    let mut payload = crate::chat_http::ChatPayload::with_tools(&request.messages, tools);
    payload.insert("model", model.into());
    payload.insert("stream", true.into());
    if tools.is_some() && !request.allow_tool_calls {
        payload.insert("tool_choice", "none".into());
    }
    if include_optional_fields {
        payload.insert(
            "stream_options",
            serde_json::json!({ "include_usage": true }),
        );
    }
    if let Some(effort) = request
        .reasoning_effort
        .map(str::trim)
        .filter(|effort| !effort.is_empty())
    {
        payload.insert("reasoning_effort", effort.into());
    }
    let shape =
        crate::efficiency::cache::cache_shape(endpoint, model, true, &request.messages, || {
            crate::efficiency::cache_plan::openai_prefix_key_for(&request.messages, &tools)
        });
    for (key, value) in shape.fields {
        payload.insert(key, value);
    }
    if shape.mark_instructions {
        // The working transcript stays plain text. Only this request body
        // carries the breakpoint, and the next round marks the same instructions.
        payload.fields.insert(
            "messages",
            crate::chat_http::ChatField::MarkedInstructions(
                crate::efficiency::cache_plan::MarkedInstructions(&request.messages),
            ),
        );
    }
    payload
}

/// Documented Chat Completions routes only. Do not guess for a gateway or local
/// server merely because it accepts OpenAI-style tools. No probing call is made.
fn supports_disabled_tool_catalog(endpoint: &Url) -> bool {
    endpoint.scheme() == "https"
        && endpoint.port_or_known_default() == Some(443)
        && endpoint.query().is_none()
        && match (endpoint.host_str(), endpoint.path().trim_end_matches('/')) {
            (Some("api.openai.com"), "/v1") => true,
            (Some("api.deepseek.com"), "" | "/v1") => true,
            _ => false,
        }
}

/// Append a path segment to the configured base path, preserving any gateway
/// prefix and query string.
fn endpoint_child(base: &Url, suffix: &str) -> Result<Url> {
    let mut url = base.clone();
    let base_path = url.path().trim_end_matches('/').to_string();
    url.set_path(&format!("{base_path}/{}", suffix.trim_start_matches('/')));
    Ok(url)
}

/// A Bearer token must never follow a redirect to a host the user did not
/// configure, so a 3xx is reported instead of followed.
fn refuse_redirect(response: &ureq::Response, url: &Url) -> Result<()> {
    let status = response.status();
    if (300..400).contains(&status) {
        let location = response
            .header("location")
            .map(|value| format!(" to {}", crate::security::redact_secrets(value)))
            .unwrap_or_default();
        let safe_url = crate::security::redact_secrets(url.as_str());
        return Err(anyhow!(
            "the provider endpoint {safe_url} redirected{location}; configure the canonical base URL instead"
        ));
    }
    Ok(())
}

/// One pooled agent per process: an `Agent` owns its connection pool, so
/// building one per probe paid a fresh TCP and TLS handshake every time — and a
/// handshake is one more way a reachable gateway reads as unreachable.
fn agent() -> ureq::Agent {
    static AGENT: std::sync::OnceLock<ureq::Agent> = std::sync::OnceLock::new();
    AGENT
        .get_or_init(|| {
            ureq::AgentBuilder::new()
                .timeout_connect(CONNECT_TIMEOUT)
                .timeout_read(REQUEST_TIMEOUT)
                .timeout_write(REQUEST_TIMEOUT)
                .timeout(REQUEST_TIMEOUT)
                .redirects(0)
                .build()
        })
        .clone()
}

#[derive(Debug, thiserror::Error)]
#[error("{message}")]
pub(crate) struct OpenAiCompatHttpStatus {
    pub(crate) status: u16,
    message: String,
}

/// Keep the provider's status and bounded explanation in actionable errors.
fn openai_compat_http_error(error: ureq::Error) -> anyhow::Error {
    match error {
        ureq::Error::Status(status, response) => {
            let mut body = String::new();
            let _ = response
                .into_reader()
                .take(MAX_ERROR_BODY_BYTES)
                .read_to_string(&mut body);
            let envelope = serde_json::from_str::<serde_json::Value>(&body).ok();
            let detail = error_message_from_body(&body, envelope.as_ref());
            if status == 400
                && envelope.is_some_and(|value| value["error"]["code"] == "context_length_exceeded")
            {
                return OpenAiCompatContextOverflow(if detail.is_empty() {
                    "The request exceeds the model's context window.".into()
                } else {
                    detail
                })
                .into();
            }
            let message = if detail.is_empty() {
                format!("provider returned HTTP {status}")
            } else {
                format!("provider returned HTTP {status}: {detail}")
            };
            OpenAiCompatHttpStatus { status, message }.into()
        }
        ureq::Error::Transport(error) => {
            anyhow!("could not reach the provider endpoint: {error}")
        }
    }
}

/// Pull the human-readable part out of an OpenAI-style error envelope. Keys are
/// never echoed back: the body came from the provider, but a misconfigured
/// gateway can reflect request headers into its errors.
fn error_message_from_body(body: &str, envelope: Option<&serde_json::Value>) -> String {
    let message = envelope
        .and_then(|value| {
            value
                .get("error")
                .and_then(|error| {
                    error
                        .get("message")
                        .and_then(|message| message.as_str())
                        .or_else(|| error.as_str())
                })
                .or_else(|| value.get("message").and_then(|message| message.as_str()))
        })
        .unwrap_or(body);
    let collapsed = message.split_whitespace().collect::<Vec<_>>().join(" ");
    let redacted = crate::security::redact_secrets(&collapsed);
    redacted.chars().take(MAX_ERROR_BODY_CHARS).collect()
}

#[derive(Default)]
struct ToolCallAccumulator {
    id: Option<String>,
    name: String,
    arguments: String,
}

#[derive(Default)]
struct ChatAccumulator {
    generation_id: Option<String>,
    conflicting_generation_id: bool,
    content: String,
    reasoning_content: Option<String>,
    tool_calls: Vec<ToolCallAccumulator>,
    truncated: bool,
    /// Length arrived with tool calls. Those calls were cleared and must not run.
    incomplete_tools: bool,
    input_tokens: Option<u64>,
    output_tokens: Option<u64>,
    usage: WireUsage,
    saw_usage: bool,
}

impl ChatAccumulator {
    fn record_usage(&mut self, frame: &WireCompletion) {
        if let Some(id) = &frame.id {
            if let Some(previous) = &self.generation_id {
                self.conflicting_generation_id |= previous != id;
            } else {
                self.generation_id = Some(id.clone());
            }
        }
        // Reconcile both envelopes as snapshots of the same request.
        if let Some(usage) = frame.x_groq.as_ref().and_then(|groq| groq.usage.clone()) {
            self.usage.merge(usage);
            self.saw_usage = true;
        }
        if let Some(usage) = frame.usage.clone() {
            self.usage.merge(usage);
            self.saw_usage = true;
        }
        self.saw_usage &= self.usage.has_counts();
        self.input_tokens = self.usage.input();
        self.output_tokens = self.usage.completion_tokens;
    }

    fn accounted_usage(
        &self,
        estimate_input_chars: impl FnOnce() -> usize,
        output_chars: usize,
        receipt_complete: bool,
    ) -> UsageTokens {
        if !self.saw_usage {
            return UsageTokens::estimated(estimate_input_chars(), output_chars)
                .partial(UsageReason::MissingUsage);
        }
        let mut tokens = self.usage.tokens();
        let inconsistent =
            tokens.effective_accounting().reason == Some(UsageReason::InconsistentCounts);
        // A partial receipt is an observed lower bound. Do not replace its
        // missing buckets with character guesses: tools, images and hidden
        // reasoning have no reliable character-to-token conversion.
        if inconsistent {
            tokens = estimated_inconsistent_usage(tokens);
        } else if !receipt_complete {
            tokens = tokens.partial(UsageReason::ProviderIncomplete);
        }
        tokens
    }

    fn apply<F>(&mut self, frame: WireCompletion, on_delta: &mut F) -> Result<()>
    where
        F: FnMut(&str),
    {
        anyhow::ensure!(
            frame.error.is_none()
                && !frame
                    .x_groq
                    .as_ref()
                    .is_some_and(|groq| groq.error.is_some()),
            "the provider reported a generation error; no tool calls were executed"
        );
        self.record_usage(&frame);

        // Choices are alternative answers, not parallel work. Mixing them can
        // execute mutually exclusive edits and corrupt tool-call indexes.
        for choice in frame.choices.into_iter().filter(|choice| choice.index == 0) {
            // A terminal marker can still represent an incomplete generation.
            // Even syntactically valid arguments in that answer are unsafe to
            // execute: later tool calls or parameters may have been cut off.
            match choice.finish_reason.as_deref() {
                Some("length") => {
                    // The cap can fall between tool calls. Drop every call from
                    // this answer. Text with no calls is unfinished and the
                    // runner may continue it; a cut call is not safe to run.
                    self.truncated = true;
                    self.incomplete_tools |= !self.tool_calls.is_empty();
                    self.tool_calls.clear();
                },
                Some("content_filter") => anyhow::bail!(
                    "the provider filtered the response; no tool calls from this response were executed"
                ),
                Some("error" | "cancelled" | "canceled") => anyhow::bail!(
                    "the provider reported an interrupted generation; no tool calls from this response were executed"
                ),
                _ => {}
            }
            let message = choice.effective_message();
            if self.truncated && !message.tool_calls.is_empty() {
                self.incomplete_tools = true;
            }
            if let Some(reasoning) = &message.reasoning_content {
                self.reasoning_content
                    .get_or_insert_with(String::new)
                    .push_str(reasoning);
            }
            if let Some(content) = message.text().filter(|text| !text.is_empty()) {
                on_delta(&content);
                self.content.push_str(&content);
            }
            let keep_tool_calls = !self.truncated;
            for call in message.tool_calls.iter().filter(|_| keep_tool_calls) {
                let slot = self.slot_for(call)?;
                if let Some(id) = call.id.as_deref().filter(|id| !id.trim().is_empty()) {
                    anyhow::ensure!(
                        slot.id.as_deref().map_or(true, |previous| previous == id),
                        "provider changed a tool call identity; no tool calls were executed"
                    );
                    slot.id = Some(id.to_string());
                }
                if let Some(function) = &call.function {
                    if let Some(name) = function
                        .name
                        .as_deref()
                        .filter(|name| !name.trim().is_empty())
                    {
                        // Function names can be streamed in fragments too.
                        // Some compatible gateways repeat the complete name.
                        if slot.name != name {
                            slot.name.push_str(name);
                        }
                    }
                    if let Some(arguments) = &function.arguments {
                        slot.arguments.push_str(arguments);
                    }
                }
            }
        }
        Ok(())
    }

    /// Streaming frames address tool calls by `index`. A gateway that omits the
    /// index can still correlate fragments by id. Only a new id (or a named
    /// call without an id) starts a new slot.
    fn slot_for(&mut self, call: &WireToolCall) -> Result<&mut ToolCallAccumulator> {
        match call.index {
            Some(index) => {
                anyhow::ensure!(
                    index < crate::provider_retry::MAX_CHAT_TOOL_CALLS,
                    "provider returned too many tool calls; no tool calls were executed"
                );
                while self.tool_calls.len() <= index {
                    self.tool_calls.push(ToolCallAccumulator::default());
                }
                Ok(&mut self.tool_calls[index])
            }
            None => {
                if let Some(index) = call
                    .id
                    .as_deref()
                    .filter(|id| !id.trim().is_empty())
                    .and_then(|id| {
                        self.tool_calls
                            .iter()
                            .position(|slot| slot.id.as_deref() == Some(id))
                    })
                {
                    return Ok(&mut self.tool_calls[index]);
                }
                let names_call = call.id.is_some()
                    || call
                        .function
                        .as_ref()
                        .and_then(|function| function.name.as_deref())
                        .is_some_and(|name| !name.trim().is_empty());
                if names_call || self.tool_calls.is_empty() {
                    anyhow::ensure!(
                        self.tool_calls.len() < crate::provider_retry::MAX_CHAT_TOOL_CALLS,
                        "provider returned too many tool calls; no tool calls were executed"
                    );
                    self.tool_calls.push(ToolCallAccumulator::default());
                }
                Ok(self
                    .tool_calls
                    .last_mut()
                    .expect("a tool call slot was just ensured"))
            }
        }
    }

    fn tool_calls(self) -> Result<Vec<OpenAiCompatToolCall>> {
        let mut tool_calls = Vec::new();
        let mut ids = BTreeSet::new();
        for call in self.tool_calls {
            let name = call.name.trim().to_string();
            anyhow::ensure!(
                !name.is_empty(),
                "provider returned an unnamed tool call; no tool calls were executed"
            );
            if let Some(id) = call.id.as_deref().filter(|id| !id.trim().is_empty()) {
                anyhow::ensure!(
                    ids.insert(id.to_string()),
                    "provider reused a tool call identity; no tool calls were executed"
                );
            }
            tool_calls.push(OpenAiCompatToolCall {
                id: call.id.filter(|id| !id.trim().is_empty()),
                name,
                arguments: parse_tool_arguments(&call.arguments),
            });
        }
        Ok(tool_calls)
    }
}

/// An empty argument string means "no arguments"; unparseable fragments are kept
/// verbatim so the caller can report them rather than silently running a tool
/// with dropped input.
fn parse_tool_arguments(raw: &str) -> serde_json::Value {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return serde_json::json!({});
    }
    serde_json::from_str(trimmed).unwrap_or_else(|_| serde_json::Value::String(trimmed.to_string()))
}

#[derive(Default, Deserialize)]
struct WireCompletion {
    // Non-string ids remain ignorable for custom OpenAI-compatible gateways.
    #[serde(default, deserialize_with = "optional_generation_id")]
    id: Option<String>,
    #[serde(default)]
    error: Option<serde_json::Value>,
    #[serde(default, deserialize_with = "nullable_vec")]
    choices: Vec<WireChoice>,
    #[serde(default)]
    usage: Option<WireUsage>,
    #[serde(default)]
    x_groq: Option<WireGroq>,
}

#[derive(Default, Deserialize)]
struct WireGroq {
    #[serde(default)]
    usage: Option<WireUsage>,
    #[serde(default)]
    error: Option<serde_json::Value>,
}

fn nullable_vec<'de, D, T>(deserializer: D) -> std::result::Result<Vec<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    Ok(Option::<Vec<T>>::deserialize(deserializer)?.unwrap_or_default())
}
fn nullable_message<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> std::result::Result<WireMessage, D::Error> {
    Ok(Option::<WireMessage>::deserialize(deserializer)?.unwrap_or_default())
}

#[derive(Default, Deserialize)]
struct WireChoice {
    #[serde(default)]
    index: usize,
    #[serde(default)]
    finish_reason: Option<String>,
    /// Streaming frames carry the text under `delta`.
    #[serde(default, deserialize_with = "nullable_message")]
    delta: WireMessage,
    /// A non-streamed completion carries the same shape under `message`.
    #[serde(default, deserialize_with = "nullable_message")]
    message: WireMessage,
}

impl WireChoice {
    fn effective_message(&self) -> &WireMessage {
        if self.message.is_empty() {
            &self.delta
        } else {
            &self.message
        }
    }
}

#[derive(Default, Deserialize)]
struct WireMessage {
    #[serde(default)]
    content: Option<WireContent>,
    #[serde(default)]
    reasoning_content: Option<String>,
    #[serde(default, deserialize_with = "nullable_vec")]
    tool_calls: Vec<WireToolCall>,
}

impl WireMessage {
    fn is_empty(&self) -> bool {
        self.content.is_none() && self.reasoning_content.is_none() && self.tool_calls.is_empty()
    }

    /// The answer text, with any thinking trace left out.
    fn text(&self) -> Option<String> {
        self.content.as_ref().map(WireContent::text)
    }
}

/// What a completion puts in `content`.
///
/// Plain endpoints send a string. A model answering with a thinking budget
/// sends an array of typed chunks instead — Mistral switches shape the moment
/// `reasoning_effort` is `high` — and a `content: Option<String>` field failed
/// to deserialize the whole frame, so the answer silently vanished. Accept both
/// and keep only the text: the thinking trace is the model's scratch space, not
/// part of the reply Gyro renders or feeds back as history.
#[derive(Deserialize)]
#[serde(untagged)]
enum WireContent {
    Text(String),
    Chunks(Vec<WireContentChunk>),
}

impl WireContent {
    fn text(&self) -> String {
        match self {
            Self::Text(text) => text.clone(),
            Self::Chunks(chunks) => chunks
                .iter()
                .filter_map(|chunk| chunk.text.as_deref())
                .collect(),
        }
    }
}

/// One entry of a chunked `content` array. A thinking chunk carries its trace
/// under another key, so ignoring everything but `text` drops it by shape
/// rather than by naming each vendor's spelling of "thinking".
#[derive(Deserialize)]
struct WireContentChunk {
    #[serde(default)]
    text: Option<String>,
}

#[derive(Default, Deserialize)]
struct WireToolCall {
    #[serde(default)]
    index: Option<usize>,
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    function: Option<WireFunction>,
}

#[derive(Default, Deserialize)]
struct WireFunction {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    arguments: Option<String>,
}

// Generation receipts use the model's native tokenizer, matching stream usage.
// The legacy tokens_prompt/tokens_completion and monetary cache_discount/usage
// fields are deliberately ignored.
// https://openrouter.ai/docs/api/api-reference/generations/get-request-&-usage-metadata-for-a-generation
const OPENROUTER_RECEIPT_TIMEOUT: Duration = Duration::from_secs(2);

fn valid_openrouter_generation_id(id: &str) -> bool {
    id.len() <= 128
        && id.strip_prefix("gen-").is_some_and(|suffix| {
            !suffix.is_empty()
                && suffix
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        })
}

fn optional_generation_id<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> std::result::Result<Option<String>, D::Error> {
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(value
        .as_str()
        .filter(|id| valid_openrouter_generation_id(id))
        .map(str::to_owned))
}

fn optional_receipt_count<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> std::result::Result<Option<u64>, D::Error> {
    Ok(serde_json::Value::deserialize(deserializer)?.as_u64())
}

fn openrouter_generation_endpoint(endpoint: &Url, id: &str) -> Option<Url> {
    // An OpenRouter-looking model/id on a custom gateway grants no permission
    // to send its credentials to OpenRouter or to invent a gateway endpoint.
    if endpoint.scheme() != "https"
        || endpoint.host_str() != Some("openrouter.ai")
        || endpoint.port_or_known_default() != Some(443)
        || endpoint.path().trim_end_matches('/') != "/api/v1"
        || !valid_openrouter_generation_id(id)
    {
        return None;
    }
    let mut url = endpoint_child(endpoint, "generation").ok()?;
    let query: Vec<_> = url
        .query_pairs()
        .filter(|(key, _)| key != "id")
        .map(|(key, value)| (key.into_owned(), value.into_owned()))
        .collect();
    url.query_pairs_mut()
        .clear()
        .extend_pairs(query)
        .append_pair("id", id);
    Some(url)
}

struct OpenRouterUsageReceipt {
    usage: WireUsage,
    complete: bool,
}

#[derive(Deserialize)]
struct WireOpenRouterGenerationResponse {
    data: WireOpenRouterGeneration,
}

#[derive(Deserialize)]
struct WireOpenRouterGeneration {
    id: String,
    cancelled: Option<bool>,
    finish_reason: Option<String>,
    #[serde(default, deserialize_with = "optional_receipt_count")]
    native_tokens_prompt: Option<u64>,
    #[serde(default, deserialize_with = "optional_receipt_count")]
    native_tokens_completion: Option<u64>,
    #[serde(default, deserialize_with = "optional_receipt_count")]
    native_tokens_cached: Option<u64>,
    #[serde(default, deserialize_with = "optional_receipt_count")]
    native_tokens_reasoning: Option<u64>,
    #[serde(default)]
    total_cost: Option<f64>,
}

impl WireOpenRouterGeneration {
    fn receipt(self, expected_id: &str) -> Option<OpenRouterUsageReceipt> {
        if self.id != expected_id
            || (self.native_tokens_prompt.is_none() && self.native_tokens_completion.is_none())
        {
            return None;
        }
        let total_tokens = self
            .native_tokens_prompt
            .zip(self.native_tokens_completion)
            .and_then(|(input, output)| input.checked_add(output));
        let complete = self.cancelled == Some(false)
            && matches!(self.finish_reason.as_deref(), Some("stop" | "tool_calls"))
            && total_tokens.is_some();
        Some(OpenRouterUsageReceipt {
            complete,
            usage: WireUsage {
                prompt_tokens: self.native_tokens_prompt,
                completion_tokens: self.native_tokens_completion,
                total_tokens,
                prompt_tokens_details: self.native_tokens_cached.map(|cached_tokens| {
                    WireTokenDetails {
                        cached_tokens: Some(cached_tokens),
                        ..Default::default()
                    }
                }),
                completion_tokens_details: self.native_tokens_reasoning.map(|reasoning_tokens| {
                    WireTokenDetails {
                        reasoning_tokens: Some(reasoning_tokens),
                        ..Default::default()
                    }
                }),
                cost: self.total_cost,
                ..Default::default()
            },
        })
    }
}

fn recover_openrouter_usage(
    endpoint: &Url,
    key: &str,
    id: &str,
    cancellation: &CancellationToken,
) -> Option<OpenRouterUsageReceipt> {
    let url = openrouter_generation_endpoint(endpoint, id)?;
    read_openrouter_receipt(&url, key, id, cancellation, OPENROUTER_RECEIPT_TIMEOUT)
}

fn receipt_runtime() -> Option<&'static tokio::runtime::Runtime> {
    static RUNTIME: std::sync::OnceLock<Option<tokio::runtime::Runtime>> =
        std::sync::OnceLock::new();
    RUNTIME
        .get_or_init(|| {
            tokio::runtime::Builder::new_multi_thread()
                .worker_threads(1)
                .max_blocking_threads(1)
                .thread_name("gyro-usage-receipt")
                .enable_all()
                .build()
                .ok()
        })
        .as_ref()
}

/// One TLS client per destination class. Building a reqwest client constructs
/// a rustls config; receipts used to pay that on every lookup. The caller's
/// deadline still bounds the request. Loopback stays off the system proxy.
pub(crate) fn receipt_client(loopback: bool) -> Option<&'static reqwest::Client> {
    static LOCAL: std::sync::OnceLock<Option<reqwest::Client>> = std::sync::OnceLock::new();
    static REMOTE: std::sync::OnceLock<Option<reqwest::Client>> = std::sync::OnceLock::new();
    let slot = if loopback { &LOCAL } else { &REMOTE };
    slot.get_or_init(|| {
        let runtime = receipt_runtime()?;
        let _entered = runtime.enter();
        let _ = rustls::crypto::ring::default_provider().install_default();
        let builder = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .connect_timeout(OPENROUTER_RECEIPT_TIMEOUT)
            .timeout(OPENROUTER_RECEIPT_TIMEOUT);
        let builder = if loopback {
            builder.no_proxy()
        } else {
            builder
        };
        builder.build().ok()
    })
    .as_ref()
}

#[cfg(test)]
pub(crate) fn build_receipt_client(loopback: bool) -> Option<reqwest::Client> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let builder = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .connect_timeout(OPENROUTER_RECEIPT_TIMEOUT)
        .timeout(OPENROUTER_RECEIPT_TIMEOUT);
    let builder = if loopback {
        builder.no_proxy()
    } else {
        builder
    };
    builder.build().ok()
}

fn read_openrouter_receipt(
    url: &Url,
    key: &str,
    id: &str,
    cancellation: &CancellationToken,
    timeout: Duration,
) -> Option<OpenRouterUsageReceipt> {
    if cancellation.is_cancelled() {
        return None;
    }
    // Reuse a bounded runtime pool: dropping a per-lookup runtime can wait
    // indefinitely for platform DNS. No reader/watchdog is spawned per receipt;
    // dropping the lookup future cancels its headers/body and closes the client.
    let runtime = receipt_runtime()?;
    let client = receipt_client(openai_compat_host_is_loopback(url))?;
    runtime.block_on(async {
        let lookup = async {
            let mut request = client
                .get(url.as_str())
                .header("Accept", "application/json")
                .header("Accept-Encoding", "identity")
                .header("User-Agent", USER_AGENT);
            if !key.is_empty() {
                request = request.bearer_auth(key);
            }
            let mut response = request.send().await.ok()?;
            if response.status() != reqwest::StatusCode::OK
                || response
                    .content_length()
                    .is_some_and(|length| length > MAX_USAGE_RECEIPT_BYTES as u64)
            {
                return None;
            }
            let mut body = Vec::new();
            while let Some(chunk) = response.chunk().await.ok()? {
                if chunk.len() > MAX_USAGE_RECEIPT_BYTES - body.len() {
                    return None;
                }
                body.extend_from_slice(&chunk);
            }
            let parsed: WireOpenRouterGenerationResponse = serde_json::from_slice(&body).ok()?;
            parsed.data.receipt(id)
        };
        tokio::select! {
            biased;
            _ = cancellation.wait_cancelled() => None,
            result = tokio::time::timeout(timeout, lookup) => result.ok().flatten(),
        }
    })
}

#[derive(Clone, Default, Deserialize)]
struct WireUsage {
    // Contradictory snapshots remain unverified even after later increases.
    #[serde(skip)]
    regressed: bool,
    #[serde(default)]
    prompt_tokens: Option<u64>,
    #[serde(default)]
    completion_tokens: Option<u64>,
    #[serde(default)]
    total_tokens: Option<u64>,
    #[serde(default)]
    prompt_cache_hit_tokens: Option<u64>,
    #[serde(default)]
    prompt_cache_miss_tokens: Option<u64>,
    #[serde(default)]
    prompt_tokens_details: Option<WireTokenDetails>,
    #[serde(default)]
    completion_tokens_details: Option<WireTokenDetails>,
    /// OpenRouter's billed charge for this request, in USD.
    #[serde(default)]
    cost: Option<f64>,
}
#[derive(Clone, Default, Deserialize)]
struct WireTokenDetails {
    cached_tokens: Option<u64>,
    cache_write_tokens: Option<u64>,
    reasoning_tokens: Option<u64>,
}
/// Keep the largest observed snapshot, never add it twice or erase it with a
/// smaller receipt. An absent field supplies no evidence of a regression.
fn retain_usage_lower_bound(current: &mut Option<u64>, incoming: Option<u64>) -> bool {
    match (*current, incoming) {
        (Some(previous), Some(next)) => {
            *current = Some(previous.max(next));
            next < previous
        }
        (None, Some(next)) => {
            *current = Some(next);
            false
        }
        _ => false,
    }
}

fn estimated_inconsistent_usage(mut tokens: UsageTokens) -> UsageTokens {
    tokens = tokens.partial(UsageReason::InconsistentCounts);
    if let Some(accounting) = tokens.accounting.as_mut() {
        accounting.coverage = crate::usage::UsageCoverage::Estimated;
    }
    tokens
}

impl WireTokenDetails {
    fn merge(&mut self, other: Self) -> bool {
        let cached = retain_usage_lower_bound(&mut self.cached_tokens, other.cached_tokens);
        let written =
            retain_usage_lower_bound(&mut self.cache_write_tokens, other.cache_write_tokens);
        let reasoning =
            retain_usage_lower_bound(&mut self.reasoning_tokens, other.reasoning_tokens);
        cached || written || reasoning
    }
}
impl WireUsage {
    fn has_counts(&self) -> bool {
        self.input().is_some()
            || self.completion_tokens.is_some()
            || self.total_tokens.is_some()
            || self.cached().is_some()
            || self.cache_write().is_some()
            || self.reasoning().is_some()
    }
    fn merge(&mut self, other: Self) {
        self.cost = other.cost.or(self.cost);
        // Compare normalized aliases too: switching from DeepSeek's cache split
        // to prompt_tokens/cached_tokens must not hide a smaller snapshot.
        self.regressed |= other.regressed
            || [
                (self.input(), other.input()),
                (self.cached(), other.cached()),
                (self.snapshot_total(), other.snapshot_total()),
            ]
            .into_iter()
            .any(|(previous, next)| previous.zip(next).is_some_and(|(a, b)| b < a));
        // These are request snapshots, never additive deltas.
        for (current, incoming) in [
            (&mut self.prompt_tokens, other.prompt_tokens),
            (&mut self.completion_tokens, other.completion_tokens),
            (&mut self.total_tokens, other.total_tokens),
            (
                &mut self.prompt_cache_hit_tokens,
                other.prompt_cache_hit_tokens,
            ),
            (
                &mut self.prompt_cache_miss_tokens,
                other.prompt_cache_miss_tokens,
            ),
        ] {
            self.regressed |= retain_usage_lower_bound(current, incoming);
        }
        for (current, incoming) in [
            (&mut self.prompt_tokens_details, other.prompt_tokens_details),
            (
                &mut self.completion_tokens_details,
                other.completion_tokens_details,
            ),
        ] {
            if let Some(incoming) = incoming {
                self.regressed |= current
                    .get_or_insert_with(WireTokenDetails::default)
                    .merge(incoming);
            }
        }
    }
    fn snapshot_total(&self) -> Option<u64> {
        let sum = self
            .input()
            .zip(self.completion_tokens)
            .and_then(|(a, b)| a.checked_add(b));
        self.total_tokens.into_iter().chain(sum).max()
    }
    fn input(&self) -> Option<u64> {
        let cache_split = self
            .prompt_cache_hit_tokens
            .zip(self.prompt_cache_miss_tokens)
            .and_then(|(hit, miss)| hit.checked_add(miss));
        self.prompt_tokens.into_iter().chain(cache_split).max()
    }
    fn cached(&self) -> Option<u64> {
        self.prompt_tokens_details
            .as_ref()
            .and_then(|detail| detail.cached_tokens)
            .into_iter()
            .chain(self.prompt_cache_hit_tokens)
            .max()
    }
    fn reasoning(&self) -> Option<u64> {
        self.completion_tokens_details
            .as_ref()
            .and_then(|detail| detail.reasoning_tokens)
    }
    fn cache_write(&self) -> Option<u64> {
        self.prompt_tokens_details
            .as_ref()
            .and_then(|detail| detail.cache_write_tokens)
    }
    fn tokens(&self) -> UsageTokens {
        let input = self
            .input()
            .or_else(|| self.total_tokens?.checked_sub(self.completion_tokens?));
        let output = self
            .completion_tokens
            .or_else(|| self.total_tokens?.checked_sub(self.input()?));
        let tokens = UsageTokens::measured(
            input,
            self.cached(),
            output,
            self.reasoning(),
            self.total_tokens,
        )
        .with_cache_write(self.cache_write());
        let cache_split = self
            .prompt_cache_hit_tokens
            .zip(self.prompt_cache_miss_tokens)
            .and_then(|(hit, miss)| hit.checked_add(miss));
        if self.regressed
            || self
                .prompt_tokens
                .zip(cache_split)
                .is_some_and(|(prompt, split)| prompt != split)
            || self
                .cached()
                .zip(self.prompt_cache_hit_tokens)
                .is_some_and(|(a, b)| a != b)
            || self
                .prompt_cache_hit_tokens
                .zip(self.prompt_cache_miss_tokens)
                .is_some_and(|(hit, miss)| hit.checked_add(miss).is_none())
            || input
                .zip(self.cached())
                .is_some_and(|(input, cached)| cached > input)
            || input
                .zip(self.cache_write())
                .is_some_and(|(input, written)| written > input)
            || output
                .zip(self.reasoning())
                .is_some_and(|(output, reasoning)| reasoning > output)
        {
            estimated_inconsistent_usage(tokens)
        } else {
            tokens
        }
    }
    fn cost_micros(&self) -> Option<u64> {
        let micros = (self.cost? * 1_000_000.0).round();
        // shortcut: a charge above $1,000 for one request is treated as malformed.
        (micros.is_finite() && (0.0..=1e9).contains(&micros)).then_some(micros as u64)
    }
    fn observe(&self, observation: &mut crate::provider_observation::Request) {
        observation.details(self.cached(), self.reasoning());
        observation.reported(self.input(), self.completion_tokens);
        observation.reported_total(self.total_tokens);
        observation.cache_write_details(self.cache_write());
        observation.reported_cost(self.cost_micros());
        if self.regressed {
            // Early cancellation/parse errors still retain both the lower bound
            // and the contradiction; they must not reconstruct Complete usage.
            observation.accounted_usage(self.tokens());
        }
    }
}

#[derive(Default, Deserialize)]
struct WireModelList {
    #[serde(default)]
    data: Vec<WireModelEntry>,
    #[serde(default)]
    models: Vec<WireModelEntry>,
}

#[derive(Default, Deserialize)]
struct WireModelEntry {
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    name: Option<String>,
    #[serde(flatten)]
    metadata: serde_json::Map<String, serde_json::Value>,
}

impl WireModelEntry {
    fn context_window_tokens(&self) -> Option<u64> {
        let positive =
            |value: &serde_json::Value| value.as_u64().filter(|n| (1..=100_000_000).contains(n));
        let advertised = [
            "context_length",
            "max_context_length",
            "context_window",
            "contextWindow",
            "contextWindowTokens",
            "max_model_len",
        ]
        .iter()
        .filter_map(|key| self.metadata.get(*key).and_then(positive))
        .min();
        let routed = self
            .metadata
            .get("top_provider")
            .and_then(|provider| provider.get("context_length"))
            .and_then(positive);
        // Routing may provision less than the model's advertised maximum.
        advertised.into_iter().chain(routed).min()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::usage::UsageSource;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::{SocketAddr, TcpListener, TcpStream};

    fn checkpoint_request(base_url: &str) -> OpenAiCompatChatRequest<'_> {
        OpenAiCompatChatRequest {
            base_url,
            api_key: "",
            model: " gpt-6 ",
            messages: vec![
                serde_json::json!({"role":"system","content":"stable instructions"}),
                serde_json::json!({"role":"user","content":"make a verified edit"}),
            ],
            tools: vec![serde_json::json!({"type":"function","function":{
                "name":"gyro_workspace_edit","description":"Edit one file",
                "parameters":{"type":"object","properties":{"path":{"type":"string"}},"required":["path"]}
            }})],
            allow_tool_calls: true,
            reasoning_effort: Some("high"),
        }
    }

    fn payload_json(
        request: &OpenAiCompatChatRequest<'_>,
        endpoint: &Url,
        include_usage: bool,
    ) -> serde_json::Value {
        serde_json::to_value(chat_payload(request, endpoint, include_usage)).unwrap()
    }

    #[test]
    fn checkpoint_catalog_preserves_definitions_and_openai_cache_key() {
        for base in [
            "https://api.openai.com/v1",
            "https://api.openai.com:443/v1/",
            "https://api.deepseek.com",
            "https://api.deepseek.com/v1",
        ] {
            let endpoint = openai_compat_endpoint(base).unwrap();
            let mut request = checkpoint_request(base);
            let working = payload_json(&request, &endpoint, true);
            let original_messages = request.messages.clone();
            request.allow_tool_calls = false;
            request.messages.push(serde_json::json!({"role":"user","content":"Give the checkpoint; no further tools."}));
            let checkpoint = payload_json(&request, &endpoint, true);
            assert_eq!(checkpoint["tools"], working["tools"], "{base}");
            assert_eq!(checkpoint["tool_choice"], "none");
            assert!(working.get("tool_choice").is_none());
            assert_eq!(checkpoint["model"], working["model"]);
            assert_eq!(checkpoint["reasoning_effort"], working["reasoning_effort"]);
            assert_eq!(
                &request.messages[..original_messages.len()],
                original_messages
            );
            if endpoint.host_str() == Some("api.openai.com") {
                // GPT-6 writes the instruction text once. The user text stays
                // ordinary input; wrapping it would bill the cache-write rate.
                assert_eq!(checkpoint["prompt_cache_options"]["mode"], "explicit");
                assert_eq!(
                    checkpoint["messages"][0]["content"][0]["text"],
                    "stable instructions"
                );
                assert_eq!(
                    checkpoint["messages"][0]["content"][0]["prompt_cache_breakpoint"]["mode"],
                    "explicit"
                );
                assert_eq!(
                    checkpoint["messages"][1],
                    serde_json::json!({"role":"user","content":"make a verified edit"})
                );
                assert_eq!(
                    checkpoint["messages"][2]["content"],
                    "Give the checkpoint; no further tools."
                );
            } else {
                assert_eq!(checkpoint["messages"], serde_json::json!(request.messages));
            }
            if endpoint.host_str() == Some("api.openai.com") {
                assert!(working["prompt_cache_key"].is_string());
                assert_eq!(checkpoint["prompt_cache_key"], working["prompt_cache_key"]);
                let mut old_checkpoint = checkpoint.clone();
                old_checkpoint.as_object_mut().unwrap().remove("tools");
                crate::efficiency::cache::apply(
                    &mut old_checkpoint,
                    &endpoint,
                    request.model.trim(),
                    true,
                );
                assert_ne!(
                    old_checkpoint["prompt_cache_key"],
                    working["prompt_cache_key"]
                );
            } else {
                assert!(checkpoint.get("prompt_cache_key").is_none());
            }
        }
    }

    #[test]
    fn checkpoint_usage_fallback_keeps_prose_only_policy_and_effort() {
        let mut request = checkpoint_request("https://api.openai.com/v1");
        request.allow_tool_calls = false;
        let endpoint = openai_compat_endpoint(request.base_url).unwrap();
        let with_usage = payload_json(&request, &endpoint, true);
        let without_usage = payload_json(&request, &endpoint, false);
        assert!(without_usage.get("stream_options").is_none());
        for key in [
            "tools",
            "tool_choice",
            "model",
            "messages",
            "reasoning_effort",
            "stream",
        ] {
            assert_eq!(without_usage[key], with_usage[key], "{key}");
        }
        assert_eq!(without_usage["tool_choice"], "none");
        assert_eq!(without_usage["reasoning_effort"], "high");
    }

    #[test]
    fn checkpoint_catalog_is_not_assumed_for_gateways_or_lookalike_routes() {
        for base in [
            "https://gateway.example/v1",
            "http://127.0.0.1:11434/v1",
            "https://api.openai.com.example/v1",
            "https://api.openai.com:8443/v1",
            "https://api.openai.com/private/v1",
            "https://api.openai.com/v1?tenant=custom",
            "https://api.deepseek.com.example/v1",
            "https://api.deepseek.com/private/v1",
            "https://api.deepseek.com/beta",
            "https://openrouter.ai/api/v1",
        ] {
            let endpoint = openai_compat_endpoint(base).unwrap();
            let mut request = checkpoint_request(base);
            let working = payload_json(&request, &endpoint, true);
            assert_eq!(working["tools"], serde_json::json!(request.tools), "{base}");
            assert!(working.get("tool_choice").is_none());
            request.allow_tool_calls = false;
            let checkpoint = payload_json(&request, &endpoint, true);
            assert!(checkpoint.get("tools").is_none(), "{base}");
            assert!(checkpoint.get("tool_choice").is_none(), "{base}");
            assert_eq!(checkpoint["reasoning_effort"], "high");
        }
    }

    #[test]
    fn checkpoint_without_definitions_adds_no_tool_control() {
        let mut request = checkpoint_request("https://api.openai.com/v1");
        request.tools.clear();
        let endpoint = openai_compat_endpoint(request.base_url).unwrap();
        for allow_calls in [false, true] {
            request.allow_tool_calls = allow_calls;
            let payload = payload_json(&request, &endpoint, true);
            assert!(payload.get("tools").is_none());
            assert!(payload.get("tool_choice").is_none());
        }
    }

    #[test]
    fn openrouter_receipt_endpoint_preserves_origin_and_rejects_custom_gateways() {
        let endpoint =
            openai_compat_endpoint("https://openrouter.ai:443/api/v1/?tenant=test&id=old").unwrap();
        let receipt = openrouter_generation_endpoint(&endpoint, "gen-example-123").unwrap();
        assert_eq!(receipt.origin(), endpoint.origin());
        assert_eq!(receipt.path(), "/api/v1/generation");
        assert_eq!(receipt.query(), Some("tenant=test&id=gen-example-123"));
        for base in [
            "https://openrouter.ai.example/api/v1",
            "https://gateway.example/api/v1",
            "https://openrouter.ai:8443/api/v1",
            "https://openrouter.ai/private/api/v1",
            "http://127.0.0.1/api/v1",
        ] {
            assert!(openrouter_generation_endpoint(
                &openai_compat_endpoint(base).unwrap(),
                "gen-example"
            )
            .is_none());
        }
        for id in ["", "gen-", "chatcmpl-example", "gen-a?other=1", "gen-a/b"] {
            assert!(openrouter_generation_endpoint(&endpoint, id).is_none());
        }
        assert!(
            openrouter_generation_endpoint(&endpoint, &format!("gen-{}", "a".repeat(125)))
                .is_none()
        );
        // A non-string gateway id must not change its formerly valid response.
        let frame: WireCompletion = serde_json::from_value(serde_json::json!({
            "id": {"private": 1}, "choices": []
        }))
        .unwrap();
        assert!(frame.id.is_none());
    }

    fn normalized_openrouter_receipt(value: serde_json::Value) -> Option<OpenRouterUsageReceipt> {
        serde_json::from_value::<WireOpenRouterGenerationResponse>(value)
            .ok()?
            .data
            .receipt("gen-fixture")
    }

    #[test]
    fn openrouter_receipt_normalizes_only_native_numeric_counts_and_preserves_zero() {
        let recovered = normalized_openrouter_receipt(serde_json::json!({"data": {
            "id": "gen-fixture", "cancelled": false, "finish_reason": "stop",
            "native_tokens_prompt": 100, "native_tokens_completion": 25,
            "native_tokens_cached": 60, "native_tokens_reasoning": 5,
            "tokens_prompt": 999, "tokens_completion": 888,
            "usage": 0.01, "cache_discount": 0.005
        }}))
        .unwrap();
        let tokens = recovered.usage.tokens();
        assert!(recovered.complete);
        assert_eq!(
            (
                tokens.input_tokens,
                tokens.output_tokens,
                tokens.total_tokens
            ),
            (100, 25, 125)
        );
        assert_eq!(
            (tokens.cached_input_tokens, tokens.reasoning_output_tokens),
            (60, 5)
        );
        assert!(!tokens.accounting.unwrap().known.cache_write);

        let zero = normalized_openrouter_receipt(serde_json::json!({"data": {
            "id": "gen-fixture", "cancelled": false, "finish_reason": "tool_calls",
            "native_tokens_prompt": 0, "native_tokens_completion": 0,
            "native_tokens_cached": 0, "native_tokens_reasoning": 0
        }}))
        .unwrap();
        assert!(zero.complete);
        assert!(zero.usage.tokens().measured);
        assert_eq!(zero.usage.tokens().total_tokens, 0);
        assert!(zero.usage.tokens().accounting.unwrap().known.cache_read);

        let partial = normalized_openrouter_receipt(serde_json::json!({"data": {
            "id": "gen-fixture", "cancelled": false, "finish_reason": "stop",
            "native_tokens_prompt": 10, "native_tokens_completion": null,
            "native_tokens_cached": "8", "native_tokens_reasoning": -1,
            "tokens_completion": 999, "cache_discount": 0.1
        }}))
        .unwrap();
        assert!(!partial.complete);
        assert_eq!(partial.usage.completion_tokens, None);
        assert_eq!(partial.usage.total_tokens, None);
        assert_eq!(partial.usage.cached(), None);
        assert_eq!(partial.usage.reasoning(), None);
        for cancelled in [true, false] {
            let receipt = normalized_openrouter_receipt(serde_json::json!({"data": {
                "id": "gen-fixture", "cancelled": cancelled, "finish_reason": "length",
                "native_tokens_prompt": 10, "native_tokens_completion": 2
            }}))
            .unwrap();
            assert!(!receipt.complete);
        }
        for data in [
            serde_json::json!({"id":"gen-other","native_tokens_prompt":10}),
            serde_json::json!({"id":"gen-fixture","tokens_prompt":10,"tokens_completion":2}),
            serde_json::json!({"id":"gen-fixture","native_tokens_cached":2}),
        ] {
            assert!(normalized_openrouter_receipt(serde_json::json!({"data":data})).is_none());
        }
    }

    fn openrouter_stream_fixture(
        stream_body: &str,
        metadata_status: &str,
        metadata_body: &str,
    ) -> (Result<OpenAiCompatChatResponse>, Vec<RecordedRequest>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        listener.set_nonblocking(true).unwrap();
        let responses = [
            http_response("200 OK", "text/event-stream", stream_body),
            http_response(metadata_status, "application/json", metadata_body),
        ];
        let server = std::thread::spawn(move || {
            let mut requests = Vec::new();
            for response in responses {
                let deadline = std::time::Instant::now() + Duration::from_secs(5);
                let mut stream = loop {
                    match listener.accept() {
                        Ok((stream, _)) => break stream,
                        Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                            assert!(
                                std::time::Instant::now() < deadline,
                                "fixture request missing"
                            );
                            std::thread::sleep(Duration::from_millis(2));
                        }
                        Err(error) => panic!("{error}"),
                    }
                };
                // macOS copies the listening socket's nonblocking flag onto the
                // accepted connection. The request is not written yet, so a
                // nonblocking read returns WouldBlock instead of waiting.
                stream.set_nonblocking(false).unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(3)))
                    .unwrap();
                requests.push(read_request(&mut stream));
                let _ = stream.write_all(response.as_bytes());
            }
            requests
        });
        let result = openai_compat_tool_chat_once_with_recovery(
            &OpenAiCompatChatRequest {
                allow_tool_calls: true,
                base_url: &format!("http://{address}/api/v1?tenant=test"),
                api_key: " receipt-test-key ",
                model: "test",
                messages: vec![serde_json::json!({"role":"user","content":"prompt"})],
                tools: vec![],
                reasoning_effort: None,
            },
            &CancellationToken::default(),
            |_| {},
            // Fixture transport only: production always checks the configured
            // canonical OpenRouter origin before allowing this bounded GET.
            |endpoint, key, id, cancellation| {
                let mut url = endpoint_child(endpoint, "generation").unwrap();
                url.query_pairs_mut().append_pair("id", id);
                read_openrouter_receipt(&url, key, id, cancellation, OPENROUTER_RECEIPT_TIMEOUT)
            },
        );
        (result, server.join().unwrap())
    }

    const OPENROUTER_PARTIAL_STREAM: &str = concat!(
        "data: {\"id\":\"gen-fixture\",\"choices\":[{\"delta\":{\"content\":\"answer\",\"reasoning_content\":\"state\",\"tool_calls\":[{\"index\":0,\"id\":\"call\",\"function\":{\"name\":\"read_file\",\"arguments\":\"{}\"}}]}}],\"usage\":{\"prompt_tokens\":9,\"completion_tokens\":1}}\n",
        "data: {\"id\":\"gen-fixture\",\"choices\":[{\"finish_reason\":\"tool_calls\"}]}\n",
        "data: [DONE]\n"
    );

    #[test]
    fn openrouter_receipt_recovers_completed_stream_without_a_second_generation_or_double_counting()
    {
        let _scope = crate::provider_observation::Scope::start();
        let (result, sent) = openrouter_stream_fixture(
            OPENROUTER_PARTIAL_STREAM,
            "200 OK",
            r#"{"data":{"id":"gen-fixture","cancelled":false,"finish_reason":"tool_calls","native_tokens_prompt":50,"native_tokens_completion":10,"native_tokens_cached":8,"native_tokens_reasoning":3}}"#,
        );
        let response = result.unwrap();
        assert_eq!(response.content, "answer");
        assert_eq!(response.reasoning_content.as_deref(), Some("state"));
        assert_eq!(response.tool_calls.len(), 1);
        assert_eq!(response.tool_calls[0].arguments, serde_json::json!({}));
        assert_eq!(
            (response.input_tokens, response.output_tokens),
            (Some(50), Some(10))
        );
        assert_eq!(response.accounted_usage.total_tokens, 60);
        assert_eq!(response.accounted_usage.cached_input_tokens, 8);
        assert_eq!(response.accounted_usage.reasoning_output_tokens, 3);
        assert!(response.accounted_usage.measured);
        assert_eq!(
            response.accounted_usage.accounting.unwrap().scope,
            crate::usage::UsageScope::Request
        );
        assert_eq!(sent.len(), 2);
        assert_eq!(
            sent[1].request_line,
            "GET /api/v1/generation?tenant=test&id=gen-fixture HTTP/1.1"
        );
        assert!(sent[1].body.is_empty());
        assert_eq!(
            sent[0].header("authorization"),
            sent[1].header("authorization")
        );
        assert_eq!(
            sent[1].header("authorization").as_deref(),
            Some("Bearer receipt-test-key")
        );
        let observed = crate::provider_observation::snapshot().unwrap();
        assert_eq!(
            (observed.requests, observed.completed, observed.retries),
            (1, 1, 0)
        );
        assert_eq!(
            observed.tokens.unwrap(),
            response
                .accounted_usage
                .with_scope(crate::usage::UsageScope::Turn)
        );
    }

    #[test]
    fn openrouter_receipt_failure_preserves_response_and_existing_partial_counts() {
        for (status, body) in [
            ("404 Not Found", r#"{"error":{"message":"not ready"}}"#),
            ("500 Internal Server Error", "{}"),
            ("200 OK", "invalid json"),
            (
                "200 OK",
                r#"{"data":{"id":"gen-other","native_tokens_prompt":999}}"#,
            ),
        ] {
            let (result, sent) = openrouter_stream_fixture(OPENROUTER_PARTIAL_STREAM, status, body);
            let response = result.unwrap();
            assert_eq!(response.content, "answer");
            assert_eq!(response.tool_calls.len(), 1);
            assert_eq!(
                (response.input_tokens, response.output_tokens),
                (Some(9), Some(1))
            );
            assert_eq!(response.accounted_usage.total_tokens, 10);
            assert!(!response.accounted_usage.measured);
            assert_eq!(
                response.accounted_usage.accounting.unwrap().reason,
                Some(UsageReason::ProviderIncomplete)
            );
            assert_eq!(sent.len(), 2);
        }
        let (result, _) = openrouter_stream_fixture(
            OPENROUTER_PARTIAL_STREAM,
            "200 OK",
            r#"{"data":{"id":"gen-fixture","cancelled":false,"finish_reason":"stop","native_tokens_prompt":50}}"#,
        );
        let response = result.unwrap();
        assert_eq!(
            (response.input_tokens, response.output_tokens),
            (Some(50), Some(1))
        );
        assert!(!response.accounted_usage.measured);
    }

    #[test]
    fn openrouter_receipt_skips_final_usage_missing_ids_conflicting_ids_and_generation_errors() {
        for body in [
            "data: {\"id\":\"gen-fixture\",\"choices\":[{\"delta\":{\"content\":\"done\"},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":0,\"completion_tokens\":0}}\ndata: [DONE]\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"done\"},\"finish_reason\":\"stop\"}]}\ndata: [DONE]\n",
            "data: {\"id\":\"gen-one\",\"choices\":[{\"delta\":{\"content\":\"done\"}}]}\ndata: {\"id\":\"gen-two\",\"choices\":[{\"finish_reason\":\"stop\"}]}\ndata: [DONE]\n",
            "data: {\"id\":\"gen-fixture\",\"choices\":[{\"delta\":{\"content\":\"partial\"},\"finish_reason\":\"length\"}],\"usage\":{\"prompt_tokens\":7,\"completion_tokens\":1}}\ndata: [DONE]\n",
            "data: {\"id\":\"gen-fixture\",\"error\":{\"message\":\"failed\"},\"usage\":{\"prompt_tokens\":7,\"completion_tokens\":1}}\ndata: [DONE]\n",
            "{\"id\":\"gen-fixture\",\"choices\":[{\"message\":{\"content\":\"json answer\"}}]}",
        ] {
            let _scope = crate::provider_observation::Scope::start();
            let (address, server) = serve_once("200 OK", "text/event-stream", body);
            let result = openai_compat_tool_chat_once_with_recovery(
                &OpenAiCompatChatRequest {
                    allow_tool_calls: true,
                    base_url: &format!("http://{address}/v1"),
                    api_key: "",
                    model: "test",
                    messages: vec![],
                    tools: vec![],
                    reasoning_effort: None,
                },
                &CancellationToken::default(),
                |_| {},
                |_, _, _, _| panic!("this response must not fetch a generation receipt"),
            );
            server.join().unwrap();
            if body.contains("\"error\"") {
                assert!(result.is_err());
                let tokens = crate::provider_observation::snapshot().unwrap().tokens.unwrap();
                assert_eq!((tokens.input_tokens, tokens.output_tokens), (7, 1));
            } else if body.contains("finish_reason\":\"length\"") {
                // A text-only output cap is an unfinished answer. The runner
                // joins a continuation instead of failing the turn.
                let response =
                    result.expect("a text-only length finish returns the partial answer");
                assert_eq!(response.content, "partial");
                assert!(response.truncated);
                assert!(response.tool_calls.is_empty());
                let tokens = crate::provider_observation::snapshot().unwrap().tokens.unwrap();
                assert_eq!((tokens.input_tokens, tokens.output_tokens), (7, 1));
            } else {
                assert!(result.is_ok());
            }
        }
        // Exercise the production origin gate with an otherwise eligible id.
        let response = accounting_fixture(
            "data: {\"id\":\"gen-fixture\",\"choices\":[{\"delta\":{\"content\":\"gateway answer\"},\"finish_reason\":\"stop\"}]}\ndata: [DONE]\n"
        ).unwrap();
        assert_eq!(response.content, "gateway answer");
        assert_eq!(
            (response.input_tokens, response.output_tokens),
            (None, None)
        );
    }

    #[test]
    fn openrouter_receipt_refuses_redirects_and_bounds_body_bytes() {
        let sink = TcpListener::bind("127.0.0.1:0").unwrap();
        sink.set_nonblocking(true).unwrap();
        for response in [
            format!(
                "HTTP/1.1 302 Found\r\nLocation: http://{}/stolen\r\nContent-Length: 0\r\n\r\n",
                sink.local_addr().unwrap()
            ),
            format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n",
                MAX_USAGE_RECEIPT_BYTES + 1
            ),
            format!(
                "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n{:x}\r\n{}\r\n0\r\n\r\n",
                MAX_USAGE_RECEIPT_BYTES + 1,
                " ".repeat(MAX_USAGE_RECEIPT_BYTES + 1)
            ),
        ] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let url = Url::parse(&format!(
                "http://{}/generation?id=gen-fixture",
                listener.local_addr().unwrap()
            ))
            .unwrap();
            let server = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                let sent = read_request(&mut stream);
                let _ = stream.write_all(response.as_bytes());
                sent
            });
            assert!(read_openrouter_receipt(
                &url,
                "receipt-test-key",
                "gen-fixture",
                &CancellationToken::default(),
                Duration::from_secs(1)
            )
            .is_none());
            assert_eq!(
                server.join().unwrap().header("authorization").as_deref(),
                Some("Bearer receipt-test-key")
            );
            assert!(
                matches!(sink.accept(), Err(error) if error.kind() == std::io::ErrorKind::WouldBlock)
            );
        }
    }

    #[test]
    fn openrouter_receipt_deadline_and_cancellation_close_silent_headers_and_bodies() {
        for (headers, stop) in [(false, false), (true, false), (false, true), (true, true)] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let url = Url::parse(&format!(
                "http://{}/generation?id=gen-fixture",
                listener.local_addr().unwrap()
            ))
            .unwrap();
            let (started, ready) = std::sync::mpsc::channel();
            let server = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(3)))
                    .unwrap();
                let _ = read_request(&mut stream);
                if headers {
                    write!(stream, "HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\n").unwrap();
                }
                started.send(()).unwrap();
                let closed = stream.read(&mut [0]);
                assert!(matches!(closed, Ok(0)) || closed.is_err());
            });
            let cancellation = CancellationToken::default();
            let signal = cancellation.clone();
            let cancel = std::thread::spawn(move || {
                ready.recv().unwrap();
                if stop {
                    signal.cancel();
                }
            });
            let began = std::time::Instant::now();
            assert!(read_openrouter_receipt(
                &url,
                "",
                "gen-fixture",
                &cancellation,
                Duration::from_millis(100)
            )
            .is_none());
            assert!(began.elapsed() < Duration::from_secs(1));
            cancel.join().unwrap();
            server.join().unwrap();
        }
    }

    #[test]
    fn openrouter_receipt_cancelled_stream_retains_partial_usage_without_a_lookup() {
        let _scope = crate::provider_observation::Scope::start();
        let (address, server) = serve_once(
            "200 OK", "text/event-stream",
            "data: {\"id\":\"gen-fixture\",\"choices\":[{\"delta\":{\"content\":\"partial\"}}],\"usage\":{\"prompt_tokens\":7,\"completion_tokens\":1}}\n"
        );
        let cancellation = CancellationToken::default();
        let result = openai_compat_tool_chat_once_with_recovery(
            &OpenAiCompatChatRequest {
                allow_tool_calls: true,
                base_url: &format!("http://{address}/v1"),
                api_key: "",
                model: "test",
                messages: vec![],
                tools: vec![],
                reasoning_effort: None,
            },
            &cancellation,
            |_| cancellation.cancel(),
            |_, _, _, _| panic!("cancelled generation must not fetch a receipt"),
        );
        server.join().unwrap();
        assert_eq!(
            result.unwrap_err().to_string(),
            OPENAI_COMPAT_CANCELLED_MESSAGE
        );
        let tokens = crate::provider_observation::snapshot()
            .unwrap()
            .tokens
            .unwrap();
        assert_eq!((tokens.input_tokens, tokens.output_tokens), (7, 1));
        assert!(!tokens.measured);
        assert_eq!(
            tokens.accounting.unwrap().reason,
            Some(UsageReason::Interrupted)
        );
    }

    #[test]
    fn openrouter_billed_cost_counts_only_when_every_request_reports_one() {
        let _scope = crate::provider_observation::Scope::start();
        for frames in [
            vec![
                serde_json::json!({"prompt_tokens": 10}),
                serde_json::json!({"completion_tokens": 2, "cost": 0.001234}),
            ],
            vec![serde_json::json!({"prompt_tokens": 10, "cost": 0.001})],
        ] {
            let mut observation =
                crate::provider_observation::Request::start(&serde_json::json!([]));
            let mut usage = WireUsage::default();
            for frame in frames {
                usage.merge(serde_json::from_value(frame).unwrap());
            }
            usage.observe(&mut observation);
            observation.complete(None, None, 0);
        }
        let summary = crate::provider_observation::snapshot().unwrap();
        assert_eq!(summary.reported_cost_micros(), Some(2_234));
        {
            let mut observation =
                crate::provider_observation::Request::start(&serde_json::json!([]));
            observation.complete(None, None, 0);
        }
        let summary = crate::provider_observation::snapshot().unwrap();
        assert_eq!(summary.reported_cost_micros(), None);
    }

    #[test]
    fn wire_usage_preserves_totals_and_subset_counts_across_frames() {
        let _scope = crate::provider_observation::Scope::start();
        {
            let mut observation =
                crate::provider_observation::Request::start(&serde_json::json!([]));
            for frame in [
                serde_json::json!({"prompt_tokens": 100, "prompt_tokens_details": {"cached_tokens": 80}}),
                serde_json::json!({"completion_tokens": 20, "completion_tokens_details": {"reasoning_tokens": 5}, "total_tokens": 150}),
                serde_json::json!({"total_tokens": 150}),
            ] {
                serde_json::from_value::<WireUsage>(frame)
                    .unwrap()
                    .observe(&mut observation);
            }
            observation.complete(None, None, 0);
        }
        let tokens = crate::provider_observation::snapshot()
            .unwrap()
            .tokens
            .unwrap();
        assert_eq!(tokens.input_tokens, 100);
        assert_eq!(tokens.output_tokens, 20);
        assert_eq!(tokens.cached_input_tokens, 80);
        assert_eq!(tokens.reasoning_output_tokens, 5);
        assert_eq!(tokens.total_tokens, 150);
        assert!(
            !tokens.measured,
            "100 input plus 20 output does not reconcile with a 150 total"
        );
        assert_eq!(
            tokens.effective_accounting().reason,
            Some(UsageReason::InconsistentCounts)
        );
    }

    fn accounting_fixture(body: &str) -> Result<OpenAiCompatChatResponse> {
        let (address, server) = serve_once("200 OK", "text/event-stream", body);
        let result = openai_compat_tool_chat_once(
            &OpenAiCompatChatRequest {
                allow_tool_calls: true,
                base_url: &format!("http://{address}/v1"),
                api_key: "",
                model: "test",
                messages: vec![serde_json::json!({"role":"user","content":"prompt"})],
                tools: vec![],
                reasoning_effort: None,
            },
            &CancellationToken::default(),
            |_| {},
        );
        server.join().unwrap();
        result
    }

    #[test]
    fn reads_multiline_sse_events_and_preserves_legacy_single_line_frames() {
        let reply = accounting_fixture(concat!(
            "data: {\"choices\":[\n",
            ": keep-alive\n",
            "data: {\"delta\":{\"content\":\"hello\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\" world\"},\"finish_reason\":\"stop\"}]}\n",
            "data: [DONE]\n"
        ))
        .unwrap();
        assert_eq!(reply.content, "hello world");

        let error = accounting_fixture(concat!(
            "data: {\"choices\":[\n",
            "data: {\"delta\":{\"content\":\"unfinished\"}}]}\n"
        ))
        .unwrap_err();
        assert!(error.to_string().contains("stream ended before completion"));
    }

    #[test]
    fn wire_usage_regressions_retain_lower_bounds_and_stay_estimated() {
        let baseline = serde_json::json!({
            "prompt_tokens": 100, "completion_tokens": 20, "total_tokens": 120,
            "prompt_cache_hit_tokens": 60, "prompt_cache_miss_tokens": 40,
            "prompt_tokens_details": {"cached_tokens": 60, "cache_write_tokens": 30},
            "completion_tokens_details": {"reasoning_tokens": 5}
        });
        for incoming in [
            serde_json::json!({"prompt_tokens": 0}),
            serde_json::json!({"completion_tokens": 0}),
            serde_json::json!({"total_tokens": 0}),
            serde_json::json!({"prompt_cache_hit_tokens": 0}),
            serde_json::json!({"prompt_cache_miss_tokens": 0}),
            serde_json::json!({"prompt_tokens_details": {"cached_tokens": 0}}),
            serde_json::json!({"prompt_tokens_details": {"cache_write_tokens": 0}}),
            serde_json::json!({"completion_tokens_details": {"reasoning_tokens": 0}}),
        ] {
            let mut usage: WireUsage = serde_json::from_value(baseline.clone()).unwrap();
            usage.merge(serde_json::from_value(incoming).unwrap());
            let tokens = usage.tokens();
            assert_eq!(
                (
                    tokens.input_tokens,
                    tokens.output_tokens,
                    tokens.total_tokens
                ),
                (100, 20, 120)
            );
            assert_eq!(
                (
                    tokens.cached_input_tokens,
                    tokens.cache_write_tokens,
                    tokens.reasoning_output_tokens
                ),
                (60, 30, 5)
            );
            assert_eq!(
                (
                    usage.prompt_cache_hit_tokens,
                    usage.prompt_cache_miss_tokens
                ),
                (Some(60), Some(40))
            );
            assert!(!tokens.measured);
            assert_eq!(
                tokens.accounting.unwrap().coverage,
                crate::usage::UsageCoverage::Estimated
            );
            assert_eq!(
                tokens.accounting.unwrap().reason,
                Some(UsageReason::InconsistentCounts)
            );

            // Repeated/later snapshots cannot erase the contradiction.
            usage.merge(serde_json::from_value(baseline.clone()).unwrap());
            assert_eq!(usage.tokens(), tokens);
            let mut state = ChatAccumulator::default();
            state.record_usage(&WireCompletion {
                usage: Some(usage),
                ..Default::default()
            });
            for final_receipt in [true, false] {
                let accounted = state.accounted_usage(|| 0, 0, final_receipt);
                assert_eq!(accounted, tokens);
            }
        }
        let mut unchanged: WireUsage = serde_json::from_value(baseline).unwrap();
        unchanged.merge(WireUsage::default());
        assert!(unchanged.tokens().measured);
        assert_eq!(unchanged.tokens().accounting.unwrap().reason, None);
    }

    #[test]
    fn wire_usage_regressions_across_cache_aliases_cannot_reduce_inclusive_counts() {
        let mut usage: WireUsage = serde_json::from_value(serde_json::json!({
            "prompt_cache_hit_tokens": 60, "prompt_cache_miss_tokens": 40,
            "completion_tokens": 20
        }))
        .unwrap();
        usage.merge(
            serde_json::from_value(serde_json::json!({
                "prompt_tokens": 90, "prompt_tokens_details": {"cached_tokens": 40}
            }))
            .unwrap(),
        );
        let tokens = usage.tokens();
        assert_eq!(
            (
                tokens.input_tokens,
                tokens.cached_input_tokens,
                tokens.total_tokens
            ),
            (100, 60, 120)
        );
        assert!(!tokens.measured);
        assert_eq!(
            tokens.accounting.unwrap().coverage,
            crate::usage::UsageCoverage::Estimated
        );
        assert_eq!(
            tokens.accounting.unwrap().reason,
            Some(UsageReason::InconsistentCounts)
        );
    }

    #[test]
    fn wire_usage_regressions_in_final_stream_receipts_preserve_consumption_on_success_and_error() {
        let baseline = serde_json::json!({
            "prompt_tokens": 100, "completion_tokens": 20, "total_tokens": 120,
            "prompt_tokens_details": {"cached_tokens": 60, "cache_write_tokens": 30},
            "completion_tokens_details": {"reasoning_tokens": 5}
        });
        let zero = serde_json::json!({
            "prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0,
            "prompt_tokens_details": {"cached_tokens": 0, "cache_write_tokens": 0},
            "completion_tokens_details": {"reasoning_tokens": 0}
        });
        for (receipt, failed) in [
            (serde_json::json!({"usage":zero}), false),
            (serde_json::json!({"x_groq":{"usage":zero}}), false),
            (
                serde_json::json!({"usage":zero, "error":{"message":"failed"}}),
                true,
            ),
        ] {
            let _scope = crate::provider_observation::Scope::start();
            let response = accounting_fixture(&format!(
                "data: {}\ndata: {receipt}\ndata: [DONE]\n",
                serde_json::json!({
                    "choices":[{"delta":{"content":"answer"},"finish_reason":"stop"}],
                    "usage":baseline
                })
            ));
            let tokens = if failed {
                assert!(response.is_err());
                crate::provider_observation::snapshot()
                    .unwrap()
                    .tokens
                    .unwrap()
            } else {
                let response = response.unwrap();
                assert_eq!(response.content, "answer");
                assert_eq!(
                    (response.input_tokens, response.output_tokens),
                    (Some(100), Some(20))
                );
                response.accounted_usage
            };
            assert_eq!(
                (
                    tokens.input_tokens,
                    tokens.output_tokens,
                    tokens.total_tokens
                ),
                (100, 20, 120)
            );
            assert_eq!(
                (
                    tokens.cached_input_tokens,
                    tokens.cache_write_tokens,
                    tokens.reasoning_output_tokens
                ),
                (60, 30, 5)
            );
            assert!(!tokens.measured);
            assert_eq!(
                tokens.accounting.unwrap().coverage,
                crate::usage::UsageCoverage::Estimated
            );
            assert_eq!(
                tokens.accounting.unwrap().reason,
                Some(UsageReason::InconsistentCounts)
            );
        }
    }

    #[test]
    fn wire_usage_regressions_remain_estimated_when_the_stream_is_cancelled() {
        let _scope = crate::provider_observation::Scope::start();
        let (address, server) = serve_once(
            "200 OK", "text/event-stream",
            concat!(
                "data: {\"choices\":[{\"delta\":{\"content\":\"start\"}}],\"usage\":{\"prompt_tokens\":100,\"completion_tokens\":20,\"total_tokens\":120,\"prompt_tokens_details\":{\"cache_write_tokens\":30}}}\n",
                "data: {\"choices\":[{\"delta\":{\"content\":\"cancel\"}}],\"usage\":{\"prompt_tokens\":0,\"completion_tokens\":0,\"total_tokens\":0,\"prompt_tokens_details\":{\"cache_write_tokens\":0}}}\n"
            )
        );
        let cancellation = CancellationToken::default();
        let result = openai_compat_tool_chat_once(
            &OpenAiCompatChatRequest {
                allow_tool_calls: true,
                base_url: &format!("http://{address}/v1"),
                api_key: "",
                model: "test",
                messages: vec![],
                tools: vec![],
                reasoning_effort: None,
            },
            &cancellation,
            |text| {
                if text == "cancel" {
                    cancellation.cancel();
                }
            },
        );
        server.join().unwrap();
        assert_eq!(
            result.unwrap_err().to_string(),
            OPENAI_COMPAT_CANCELLED_MESSAGE
        );
        let tokens = crate::provider_observation::snapshot()
            .unwrap()
            .tokens
            .unwrap();
        assert_eq!(
            (
                tokens.input_tokens,
                tokens.output_tokens,
                tokens.total_tokens,
                tokens.cache_write_tokens
            ),
            (100, 20, 120, 30)
        );
        assert!(!tokens.measured);
        assert_eq!(
            tokens.accounting.unwrap().coverage,
            crate::usage::UsageCoverage::Estimated
        );
        assert_eq!(
            tokens.accounting.unwrap().reason,
            Some(UsageReason::InconsistentCounts)
        );
    }

    #[test]
    fn openrouter_receipt_regression_cannot_replace_observed_consumption_with_complete_zero() {
        let (result, _) = openrouter_stream_fixture(
            OPENROUTER_PARTIAL_STREAM,
            "200 OK",
            r#"{"data":{"id":"gen-fixture","cancelled":false,"finish_reason":"tool_calls","native_tokens_prompt":0,"native_tokens_completion":0}}"#,
        );
        let response = result.unwrap();
        assert_eq!(response.content, "answer");
        assert_eq!(
            (response.input_tokens, response.output_tokens),
            (Some(9), Some(1))
        );
        assert_eq!(response.accounted_usage.total_tokens, 10);
        assert!(!response.accounted_usage.measured);
        assert_eq!(
            response.accounted_usage.accounting.unwrap().coverage,
            crate::usage::UsageCoverage::Estimated
        );
        assert_eq!(
            response.accounted_usage.accounting.unwrap().reason,
            Some(UsageReason::InconsistentCounts)
        );
    }

    #[test]
    fn deepseek_cache_counts_are_inclusive_and_preserve_explicit_zero() {
        for value in [
            serde_json::json!({"prompt_tokens":100,"prompt_cache_hit_tokens":80,"prompt_cache_miss_tokens":20,"completion_tokens":25}),
            serde_json::json!({"prompt_cache_hit_tokens":80,"prompt_cache_miss_tokens":20,"completion_tokens":25}),
        ] {
            let usage: WireUsage = serde_json::from_value(value).unwrap();
            let tokens = usage.tokens();
            assert_eq!(
                (
                    tokens.input_tokens,
                    tokens.cached_input_tokens,
                    tokens.total_tokens
                ),
                (100, 80, 125)
            );
            assert!(tokens.accounting.unwrap().known.cache_read);
        }
        let zero: WireUsage = serde_json::from_value(serde_json::json!({
            "prompt_tokens":0,"prompt_cache_hit_tokens":0,"prompt_cache_miss_tokens":0,"completion_tokens":0,"total_tokens":0
        })).unwrap();
        assert!(zero.tokens().measured);
        assert_eq!(zero.tokens().total_tokens, 0);
        let inconsistent: WireUsage = serde_json::from_value(serde_json::json!({
            "prompt_tokens":90,"prompt_cache_hit_tokens":80,"prompt_cache_miss_tokens":20,"completion_tokens":25
        })).unwrap();
        assert_eq!(
            inconsistent.tokens().accounting.unwrap().reason,
            Some(UsageReason::InconsistentCounts)
        );
    }

    #[test]
    fn cumulative_cache_and_reasoning_frames_replace_then_tool_rounds_add() {
        let first = accounting_fixture(concat!(
            "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"name\":\"read_file\",\"arguments\":\"{}\"}}]},\"finish_reason\":\"tool_calls\"}]}\n",
            "data: {\"choices\":null,\"usage\":{\"prompt_tokens\":100,\"completion_tokens\":20,\"total_tokens\":120,\"prompt_tokens_details\":{\"cached_tokens\":60,\"cache_write_tokens\":20},\"completion_tokens_details\":{\"reasoning_tokens\":5}}}\n",
            "data: {\"usage\":{\"prompt_tokens\":100,\"completion_tokens\":20,\"total_tokens\":120,\"prompt_tokens_details\":{\"cached_tokens\":60,\"cache_write_tokens\":20}}}\n",
            "data: [DONE]\n"
        )).unwrap();
        assert_eq!(first.tool_calls.len(), 1);
        assert_eq!(
            (
                first.accounted_usage.total_tokens,
                first.accounted_usage.cache_write_tokens,
                first.accounted_usage.reasoning_output_tokens
            ),
            (120, 20, 5)
        );
        assert!(first.accounted_usage.accounting.unwrap().known.cache_write);
        let second = accounting_fixture(concat!(
            "data: {\"choices\":[{\"delta\":{\"content\":\"done\",\"tool_calls\":null},\"finish_reason\":\"stop\"}]}\n",
            "data: {\"x_groq\":{\"usage\":{\"prompt_tokens\":140,\"completion_tokens\":20,\"total_tokens\":160}}}\n",
            "data: [DONE]\n"
        )).unwrap();
        let turn = first
            .accounted_usage
            .combine(second.accounted_usage)
            .with_scope(crate::usage::UsageScope::Turn);
        assert_eq!(
            (turn.input_tokens, turn.output_tokens, turn.total_tokens),
            (240, 40, 280)
        );
        assert!(!turn.accounting.unwrap().known.cache_write);
    }

    #[test]
    fn terminal_errors_drain_provider_usage_and_refuse_partial_tools() {
        for terminal in [
            "data: {\"choices\":[{\"finish_reason\":\"length\"}]}\n",
            "data: {\"error\":{\"message\":\"failed\"}}\n",
            "data: {\"x_groq\":{\"error\":{\"message\":\"failed\"}}}\n",
        ] {
            let _scope = crate::provider_observation::Scope::start();
            let result = accounting_fixture(&format!(
                "data: {{\"choices\":[{{\"delta\":{{\"tool_calls\":[{{\"index\":0,\"function\":{{\"name\":\"write_file\",\"arguments\":\"{{}}\"}}}}]}}}}]}}\n{terminal}data: {{\"x_groq\":{{\"usage\":{{\"prompt_tokens\":40,\"completion_tokens\":5,\"total_tokens\":45}}}}}}\ndata: [DONE]\n"
            ));
            assert!(result.is_err());
            let tokens = crate::provider_observation::snapshot()
                .unwrap()
                .tokens
                .unwrap();
            assert_eq!(
                (
                    tokens.input_tokens,
                    tokens.output_tokens,
                    tokens.total_tokens
                ),
                (40, 5, 45)
            );
        }
    }

    #[test]
    fn partial_receipts_keep_only_reported_lower_bounds() {
        let mut state = ChatAccumulator::default();
        let frame: WireCompletion = serde_json::from_value(serde_json::json!({
            "usage": { "prompt_tokens_details": {"cached_tokens": 20, "cache_write_tokens": 5},
                "completion_tokens_details": {"reasoning_tokens": 9} }
        }))
        .unwrap();
        state.record_usage(&frame);
        let tokens =
            state.accounted_usage(|| panic!("provider counts need no estimate"), 40_000, true);
        assert_eq!(
            (
                tokens.input_tokens,
                tokens.output_tokens,
                tokens.total_tokens
            ),
            (25, 9, 34)
        );
        assert_eq!(
            tokens.effective_accounting().coverage,
            crate::usage::UsageCoverage::Partial
        );
        assert_eq!(tokens.effective_accounting().source, UsageSource::Provider);
        assert!(
            !tokens.effective_accounting().known.input
                && !tokens.effective_accounting().known.output
        );
        assert_eq!(
            (
                tokens.cached_input_tokens,
                tokens.cache_write_tokens,
                tokens.reasoning_output_tokens
            ),
            (20, 5, 9)
        );
    }

    #[test]
    fn a_partial_wire_receipt_and_the_request_collector_preserve_the_same_real_counts() {
        for (usage, expected) in [
            (serde_json::json!({"prompt_tokens": 7}), 7),
            (serde_json::json!({"completion_tokens": 3}), 3),
            (
                serde_json::json!({"prompt_tokens_details": {"cached_tokens": 5}}),
                5,
            ),
        ] {
            let _scope = crate::provider_observation::Scope::start();
            let response = accounting_fixture(&format!(
                "data: {{\"choices\":[{{\"delta\":{{\"content\":\"{}\"}},\"finish_reason\":\"stop\"}}],\"usage\":{usage}}}\ndata: [DONE]\n",
                "x".repeat(4000),
            )).unwrap();
            let tokens = response.accounted_usage;
            assert_eq!(tokens.total_tokens, expected);
            assert_eq!(
                tokens.effective_accounting().coverage,
                crate::usage::UsageCoverage::Partial
            );
            assert_eq!(tokens.effective_accounting().source, UsageSource::Provider);
            assert_eq!(
                crate::provider_observation::snapshot()
                    .unwrap()
                    .tokens
                    .unwrap(),
                tokens.with_scope(crate::usage::UsageScope::Turn)
            );
        }
    }

    #[test]
    fn missing_usage_is_estimated_and_a_zero_receipt_stays_zero() {
        let missing = accounting_fixture("data: {\"choices\":[{\"delta\":{\"content\":\"done\"},\"finish_reason\":\"stop\"}]}\ndata: [DONE]\n").unwrap();
        assert!(!missing.accounted_usage.measured);
        assert_eq!(
            missing.accounted_usage.accounting.unwrap().source,
            UsageSource::CharacterEstimate
        );
        assert_eq!(
            missing.accounted_usage.accounting.unwrap().reason,
            Some(UsageReason::MissingUsage)
        );
        let zero = accounting_fixture("data: {\"choices\":[{\"delta\":{\"content\":\"done\"},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":0,\"completion_tokens\":0,\"total_tokens\":0}}\ndata: [DONE]\n").unwrap();
        assert_eq!(zero.accounted_usage.total_tokens, 0);
        assert!(zero.accounted_usage.measured);
    }

    #[test]
    fn usage_receipt_is_time_bounded_and_stop_remains_responsive() {
        for stop in [false, true] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let address = listener.local_addr().unwrap();
            let (release, released) = std::sync::mpsc::channel();
            let (started, ready) = std::sync::mpsc::channel();
            let server = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                let _request = read_request(&mut stream);
                write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: 10000\r\n\r\ndata: {{\"choices\":[{{\"delta\":{{\"content\":\"partial\"}},\"finish_reason\":\"length\"}}]}}\n").unwrap();
                stream.flush().unwrap();
                started.send(()).unwrap();
                let _ = released.recv_timeout(Duration::from_secs(6));
            });
            let cancellation = CancellationToken::default();
            let signal = cancellation.clone();
            let cancel = std::thread::spawn(move || {
                ready.recv().unwrap();
                if stop {
                    signal.cancel();
                }
            });
            let began = std::time::Instant::now();
            let result = openai_compat_tool_chat_once(
                &OpenAiCompatChatRequest {
                    allow_tool_calls: true,
                    base_url: &format!("http://{address}/v1"),
                    api_key: "",
                    model: "test",
                    messages: vec![],
                    tools: vec![],
                    reasoning_effort: None,
                },
                &cancellation,
                |_| {},
            );
            release.send(()).unwrap();
            server.join().unwrap();
            cancel.join().unwrap();
            if stop {
                let error = result.unwrap_err().to_string();
                assert!(cancellation.is_cancelled());
                assert!(began.elapsed() < Duration::from_secs(1), "{error}");
            } else {
                let response =
                    result.expect("a text-only length finish returns the partial answer");
                assert_eq!(response.content, "partial");
                assert!(response.truncated);
                assert!(response.tool_calls.is_empty());
                assert!(began.elapsed() < Duration::from_secs(5));
            }
        }
    }

    #[test]
    fn a_preterminal_usage_snapshot_cannot_claim_final_coverage() {
        let response = accounting_fixture(concat!(
            "data: {\"choices\":[{\"delta\":{\"content\":\"start\"}}],\"usage\":{\"prompt_tokens\":10,\"completion_tokens\":1}}\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\" done\"},\"finish_reason\":\"stop\"}]}\n",
            "data: [DONE]\n"
        )).unwrap();
        assert_eq!(response.accounted_usage.total_tokens, 11);
        assert!(!response.accounted_usage.measured);
        assert_eq!(
            response.accounted_usage.accounting.unwrap().reason,
            Some(UsageReason::ProviderIncomplete)
        );
    }

    #[test]
    fn done_marker_without_generation_finish_cannot_authorize_tools() {
        let result = accounting_fixture(concat!(
            "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"name\":\"write_file\",\"arguments\":\"{}\"}}]}}]}\n",
            "data: [DONE]\n"
        ));
        assert!(result
            .unwrap_err()
            .to_string()
            .contains("before completion"));
    }

    struct RecordedRequest {
        request_line: String,
        headers: String,
        body: String,
    }

    impl RecordedRequest {
        fn header(&self, name: &str) -> Option<String> {
            self.headers.lines().find_map(|line| {
                let (key, value) = line.split_once(':')?;
                key.eq_ignore_ascii_case(name)
                    .then(|| value.trim().to_string())
            })
        }
    }

    fn read_request(stream: &mut TcpStream) -> RecordedRequest {
        let mut reader = BufReader::new(stream.try_clone().unwrap());
        let mut request_line = String::new();
        reader.read_line(&mut request_line).unwrap();
        let request_line = request_line.trim().to_string();
        let mut headers = String::new();
        let mut content_length = 0;
        loop {
            let mut header = String::new();
            reader.read_line(&mut header).unwrap();
            if header == "\r\n" || header.is_empty() {
                break;
            }
            if let Some((name, value)) = header.split_once(':') {
                if name.eq_ignore_ascii_case("content-length") {
                    content_length = value.trim().parse().unwrap();
                }
            }
            headers.push_str(&header);
        }
        let mut body = vec![0; content_length];
        reader.read_exact(&mut body).unwrap();
        RecordedRequest {
            request_line,
            headers,
            body: String::from_utf8(body).unwrap(),
        }
    }

    fn http_response(status: &str, content_type: &str, body: &str) -> String {
        format!(
            "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
    }

    /// Serve one request, returning the address plus a handle that yields what
    /// the client actually sent.
    fn serve_once(
        status: &'static str,
        content_type: &'static str,
        body: &str,
    ) -> (SocketAddr, std::thread::JoinHandle<RecordedRequest>) {
        let body = body.to_string();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let request = read_request(&mut stream);
            stream
                .write_all(http_response(status, content_type, &body).as_bytes())
                .unwrap();
            stream.flush().unwrap();
            request
        });
        (address, handle)
    }

    #[test]
    fn refuses_out_of_range_tool_indexes_without_allocating_slots() {
        for index in [crate::provider_retry::MAX_CHAT_TOOL_CALLS, usize::MAX] {
            let mut state = ChatAccumulator::default();
            let call = WireToolCall {
                index: Some(index),
                ..Default::default()
            };
            assert!(state.slot_for(&call).is_err());
            assert!(state.tool_calls.is_empty());
        }
    }

    #[test]
    fn caps_unindexed_tool_calls_but_accepts_argument_continuations() {
        let mut state = ChatAccumulator::default();
        let new_call = WireToolCall {
            id: Some("call".to_string()),
            ..Default::default()
        };
        for _ in 0..crate::provider_retry::MAX_CHAT_TOOL_CALLS {
            state.slot_for(&new_call).unwrap();
        }
        assert!(state.slot_for(&WireToolCall::default()).is_ok());
        assert!(state.slot_for(&new_call).is_err());
        assert_eq!(
            state.tool_calls.len(),
            crate::provider_retry::MAX_CHAT_TOOL_CALLS
        );
    }

    #[test]
    fn repeated_unindexed_call_ids_correlate_interleaved_argument_fragments() {
        let mut state = ChatAccumulator::default();
        for frame in [
            serde_json::json!({"choices":[{"delta":{"tool_calls":[
                {"id":"read-a","function":{"name":"read_file","arguments":"{\"path\":"}},
                {"id":"read-b","function":{"name":"read_file","arguments":"{\"path\":"}}
            ]}}]}),
            serde_json::json!({"choices":[{"delta":{"tool_calls":[
                {"id":"read-a","function":{"arguments":"\"a.txt\"}"}},
                {"id":"read-b","function":{"arguments":"\"b.txt\"}"}}
            ]}}]}),
        ] {
            state
                .apply(serde_json::from_value(frame).unwrap(), &mut |_| {})
                .unwrap();
        }
        let calls = state.tool_calls().unwrap();
        assert_eq!(calls.len(), 2);
        assert_eq!(calls[0].id.as_deref(), Some("read-a"));
        assert_eq!(calls[0].arguments, serde_json::json!({"path":"a.txt"}));
        assert_eq!(calls[1].id.as_deref(), Some("read-b"));
        assert_eq!(calls[1].arguments, serde_json::json!({"path":"b.txt"}));
    }

    #[test]
    fn alternative_completion_choices_cannot_add_or_replace_workspace_actions() {
        let mut state = ChatAccumulator::default();
        let frame = serde_json::json!({"choices":[
            {"index":0,"message":{"content":"Reading.","reasoning_content":"read state", "tool_calls":[
                {"index":0,"id":"read","function":{"name":"read_file","arguments":"{}"}}
            ]}},
            {"index":1,"message":{"content":"Writing.","reasoning_content":"write state", "tool_calls":[
                {"index":0,"id":"write","function":{"name":"write_file","arguments":"{}"}}
            ]}}
        ]});
        let mut deltas = Vec::new();
        state
            .apply(serde_json::from_value(frame).unwrap(), &mut |text| {
                deltas.push(text.to_owned())
            })
            .unwrap();
        assert_eq!(deltas, ["Reading."]);
        assert_eq!(state.reasoning_content.as_deref(), Some("read state"));
        let calls = state.tool_calls().unwrap();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].name, "read_file");
        assert_eq!(calls[0].id.as_deref(), Some("read"));
    }

    #[test]
    fn generation_error_after_tool_fragments_cannot_return_a_successful_turn() {
        let (address, server) = serve_once(
            "200 OK",
            "text/event-stream",
            concat!(
                "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"name\":\"write_file\",\"arguments\":\"{}\"}}]}}]}\n\n",
                "data: {\"error\":{\"message\":\"generation failed\"}}\n\n",
                "data: [DONE]\n",
            ),
        );
        let result = openai_compat_tool_chat(OpenAiCompatChatRequest {
            allow_tool_calls: true,
            base_url: &format!("http://{address}/v1"),
            api_key: "",
            model: "test",
            messages: Vec::new(),
            tools: Vec::new(),
            reasoning_effort: None,
        });
        server.join().unwrap();
        assert!(result.unwrap_err().to_string().contains("generation error"));
    }

    #[test]
    fn refuses_incomplete_terminal_reasons_even_with_valid_tool_arguments() {
        for (content_type, body, expected) in [
            (
                "text/event-stream",
                concat!(
                    "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"edit\",\"function\":{\"name\":\"write_file\",\"arguments\":\"{}\"}}]}}]}\n\n",
                    "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"length\"}]}\n\n",
                    "data: [DONE]\n",
                ),
                "output token limit",
            ),
            (
                "text/event-stream",
                concat!(
                    "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"name\":\"write_file\",\"arguments\":\"{}\"}}]}}]}\n\n",
                    "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"content_filter\"}]}\n\n",
                    "data: [DONE]\n",
                ),
                "filtered the response",
            ),
            (
                "application/json",
                r#"{"choices":[{"message":{"tool_calls":[{"id":"edit","function":{"name":"write_file","arguments":"{}"}}]},"finish_reason":"length"}]}"#,
                "output token limit",
            ),
            (
                "application/json",
                r#"{"choices":[{"message":{"content":"partial answer","tool_calls":[{"id":"edit","function":{"name":"write_file","arguments":"{}"}}]},"finish_reason":"length"}]}"#,
                "output token limit",
            ),
        ] {
            let (address, server) = serve_once("200 OK", content_type, body);
            let error = openai_compat_tool_chat(OpenAiCompatChatRequest {
                allow_tool_calls: true,
                base_url: &format!("http://{address}/v1"),
                api_key: "",
                model: "test",
                messages: Vec::new(),
                tools: Vec::new(),
                reasoning_effort: None,
            })
            .unwrap_err();
            server.join().unwrap();
            assert!(error.to_string().contains(expected), "{error}");
        }
    }

    #[test]
    fn a_text_only_length_finish_is_an_unfinished_answer() {
        let (address, server) = serve_once(
            "200 OK",
            "application/json",
            r#"{"choices":[{"message":{"content":"partial answer"},"finish_reason":"length"}]}"#,
        );
        let response = openai_compat_tool_chat(OpenAiCompatChatRequest {
            allow_tool_calls: true,
            base_url: &format!("http://{address}/v1"),
            api_key: "",
            model: "test",
            messages: Vec::new(),
            tools: Vec::new(),
            reasoning_effort: None,
        })
        .unwrap();
        server.join().unwrap();
        assert_eq!(response.content, "partial answer");
        assert!(response.truncated);
        assert!(response.tool_calls.is_empty());
    }

    #[test]
    fn accepts_successful_tool_completion_when_an_alternative_hits_its_limit() {
        let mut state = ChatAccumulator::default();
        state.apply(serde_json::from_value(serde_json::json!({
            "choices": [
                {"index": 0, "finish_reason": "tool_calls", "message": {
                    "tool_calls": [{"id": "read", "function": {"name": "read_file", "arguments": "{}"}}]
                }},
                {"index": 1, "finish_reason": "length", "message": {"content": "alternative"}}
            ]
        })).unwrap(), &mut |_| {}).unwrap();
        let calls = state.tool_calls().unwrap();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].name, "read_file");
    }

    #[test]
    fn requires_https_except_for_loopback_hosts() {
        assert_eq!(
            openai_compat_endpoint("https://api.deepseek.com/v1")
                .unwrap()
                .as_str(),
            "https://api.deepseek.com/v1"
        );
        for endpoint in [
            "https://openrouter.ai/api/v1",
            "http://localhost:1234/v1",
            "http://127.0.0.1:1234/v1",
            "http://[::1]:1234/v1",
        ] {
            assert!(openai_compat_endpoint(endpoint).is_ok(), "{endpoint}");
        }
        for endpoint in [
            // A public or LAN host over plain http would put the Bearer token on
            // the wire in clear text.
            "http://api.deepseek.com/v1",
            "http://192.168.1.10:1234/v1",
            "https://user:secret@example.com/v1",
            "https://example.com/v1#fragment",
            "ftp://example.com/v1",
            "   ",
        ] {
            assert!(openai_compat_endpoint(endpoint).is_err(), "{endpoint}");
        }
    }

    #[test]
    fn joins_paths_onto_the_configured_base_url() {
        let endpoint = openai_compat_endpoint("https://api.deepseek.com/v1/").unwrap();
        assert_eq!(
            endpoint_child(&endpoint, CHAT_PATH).unwrap().as_str(),
            "https://api.deepseek.com/v1/chat/completions"
        );
        // A bare host still lands the documented path rather than replacing it.
        let endpoint = openai_compat_endpoint("https://gateway.example.com").unwrap();
        assert_eq!(
            endpoint_child(&endpoint, CHAT_PATH).unwrap().as_str(),
            "https://gateway.example.com/chat/completions"
        );
        // A gateway that versions through the query string keeps it.
        let endpoint =
            openai_compat_endpoint("https://gateway.example.com/openai?api-version=2024-10-21")
                .unwrap();
        assert_eq!(
            endpoint_child(&endpoint, MODELS_PATH).unwrap().as_str(),
            "https://gateway.example.com/openai/models?api-version=2024-10-21"
        );
    }

    #[test]
    fn streamed_tool_names_reassemble_and_repeated_names_remain_compatible() {
        let mut state = ChatAccumulator::default();
        for (name, arguments) in [
            ("gyro_workspace_", "{\"path\":"),
            ("read", "\"README.md\"}"),
        ] {
            state
                .apply(
                    serde_json::from_value(serde_json::json!({
                        "choices":[{"delta":{"tool_calls":[{"index":0,"id":"read",
                            "function":{"name":name,"arguments":arguments}}]}}]
                    }))
                    .unwrap(),
                    &mut |_| {},
                )
                .unwrap();
        }
        let calls = state.tool_calls().unwrap();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].name, "gyro_workspace_read");
        assert_eq!(calls[0].arguments, serde_json::json!({"path":"README.md"}));
        let mut state = ChatAccumulator::default();
        for _ in 0..2 {
            state
                .apply(
                    serde_json::from_value(serde_json::json!({
                        "choices":[{"delta":{"tool_calls":[{"index":0,"id":"read",
                            "function":{"name":"gyro_workspace_read","arguments":""}}]}}]
                    }))
                    .unwrap(),
                    &mut |_| {},
                )
                .unwrap();
        }
        assert_eq!(state.tool_calls().unwrap()[0].name, "gyro_workspace_read");
    }

    #[test]
    fn incomplete_or_conflicting_tool_identity_rejects_the_whole_response() {
        for calls in [
            serde_json::json!([
                {"index":0,"id":"valid","function":{"name":"read_file","arguments":"{}"}},
                {"index":1,"id":"missing-name","function":{"arguments":"{}"}}
            ]),
            serde_json::json!([
                {"index":0,"id":"same","function":{"name":"read_file","arguments":"{}"}},
                {"index":1,"id":"same","function":{"name":"write_file","arguments":"{}"}}
            ]),
            serde_json::json!([
                {"index":0,"id":"first","function":{"name":"read_file","arguments":"{}"}},
                {"index":0,"id":"changed","function":{"arguments":""}}
            ]),
        ] {
            let mut state = ChatAccumulator::default();
            let result = state
                .apply(
                    serde_json::from_value(serde_json::json!({
                        "choices":[{"delta":{"tool_calls":calls}}]
                    }))
                    .unwrap(),
                    &mut |_| {},
                )
                .and_then(|_| state.tool_calls());
            assert!(
                result.is_err(),
                "ambiguous or incomplete tool batches must not run"
            );
        }
    }

    #[test]
    fn streams_deltas_and_accumulates_fragmented_tool_calls() {
        let (address, server) = serve_once(
            "200 OK",
            "text/event-stream",
            concat!(
                ": keep-alive\n",
                "\n",
                "data: {\"choices\":[{\"index\":0,\"delta\":{\"reasoning_content\":\"state \"}}]}\n",
                "data: {\"choices\":[{\"index\":0,\"delta\":{\"reasoning_content\":\"continued\"}}]}\n",
                "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"Hel\"}}]}\n",
                "\n",
                "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"lo\"}}]}\n",
                "\n",
                "data: {\"choices\":[{\"index\":0,\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_1\",\"type\":\"function\",\"function\":{\"name\":\"read_file\",\"arguments\":\"{\\\"pa\"}}]}}]}\n",
                "\n",
                "data: {\"choices\":[{\"index\":0,\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\"th\\\":\\\"a.txt\\\"}\"}}]}}]}\n",
                "\n",
                "data: {\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"tool_calls\"}]}\n",
                "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":11,\"completion_tokens\":7}}\n",
                "\n",
                "data: [DONE]\n",
            ),
        );
        let mut deltas = Vec::new();
        let response = openai_compat_tool_chat_with_progress(
            OpenAiCompatChatRequest {
                allow_tool_calls: true,
                base_url: &format!("http://{address}/v1"),
                api_key: "sk-test-key",
                model: "deepseek-chat",
                messages: vec![serde_json::json!({ "role": "user", "content": "Hi" })],
                tools: vec![serde_json::json!({ "type": "function" })],
                reasoning_effort: None,
            },
            &CancellationToken::default(),
            |delta| deltas.push(delta.to_string()),
        )
        .unwrap();
        let recorded = server.join().unwrap();

        assert_eq!(deltas, ["Hel", "lo"]);
        assert_eq!(response.content, "Hello");
        assert_eq!(
            response.reasoning_content.as_deref(),
            Some("state continued")
        );
        assert_eq!(response.input_tokens, Some(11));
        assert_eq!(response.output_tokens, Some(7));
        assert_eq!(response.tool_calls.len(), 1);
        assert_eq!(response.tool_calls[0].name, "read_file");
        assert_eq!(response.tool_calls[0].id.as_deref(), Some("call_1"));
        assert_eq!(
            response.tool_calls[0].arguments,
            serde_json::json!({ "path": "a.txt" })
        );

        assert_eq!(recorded.request_line, "POST /v1/chat/completions HTTP/1.1");
        assert_eq!(
            recorded.header("authorization").as_deref(),
            Some("Bearer sk-test-key")
        );
        let sent: serde_json::Value = serde_json::from_str(&recorded.body).unwrap();
        assert_eq!(sent["model"], "deepseek-chat");
        assert_eq!(sent["stream"], true);
        assert_eq!(sent["stream_options"]["include_usage"], true);
        assert_eq!(sent["tools"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn retries_without_stream_options_when_a_gateway_rejects_them() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let mut bodies = Vec::new();
            for attempt in 0..3 {
                let (mut stream, _) = listener.accept().unwrap();
                bodies.push(read_request(&mut stream).body);
                let response = if attempt == 0 {
                    http_response(
                        "400 Bad Request",
                        "application/json",
                        r#"{"error":{"message":"unknown field stream_options"}}"#,
                    )
                } else {
                    http_response(
                        "200 OK",
                        "text/event-stream",
                        "data: {\"choices\":[{\"delta\":{\"content\":\"ok\"}}]}\n\ndata: [DONE]\n",
                    )
                };
                stream.write_all(response.as_bytes()).unwrap();
                stream.flush().unwrap();
            }
            bodies
        });
        let response = openai_compat_tool_chat(OpenAiCompatChatRequest {
            allow_tool_calls: true,
            base_url: &format!("http://{address}/v1"),
            api_key: "",
            model: "local-model",
            messages: Vec::new(),
            tools: Vec::new(),
            reasoning_effort: Some("high"),
        })
        .unwrap();
        openai_compat_tool_chat(OpenAiCompatChatRequest {
            allow_tool_calls: true,
            base_url: &format!("http://{address}/v1"),
            api_key: "",
            model: "local-model",
            messages: Vec::new(),
            tools: Vec::new(),
            reasoning_effort: Some("high"),
        })
        .unwrap();
        let bodies = server.join().unwrap();
        assert_eq!(response.content, "ok");
        let first: serde_json::Value = serde_json::from_str(&bodies[0]).unwrap();
        let second: serde_json::Value = serde_json::from_str(&bodies[1]).unwrap();
        assert!(first.get("stream_options").is_some());
        assert!(second.get("stream_options").is_none());
        assert_eq!(second["reasoning_effort"], "high");
        let third: serde_json::Value = serde_json::from_str(&bodies[2]).unwrap();
        assert!(third.get("stream_options").is_none());
        assert_eq!(third["reasoning_effort"], "high");
        // A keyless loopback server must not be handed an empty Bearer header.
        assert!(second.get("tools").is_none());
    }

    #[test]
    fn local_spend_stop_prevents_http_and_stream_options_retries() {
        for (status, body, rejected) in [
            ("503 Service Unavailable", "Try again", false),
            ("400 Bad Request", "unknown field stream_options", true),
        ] {
            let (address, server) = serve_once(status, "text/plain", body);
            let _scope = crate::provider_observation::Scope::start();
            let mut checks = 0;
            let error = openai_compat_tool_chat_ref(
                &OpenAiCompatChatRequest {
                    base_url: &format!("http://{address}/v1"),
                    api_key: "",
                    model: "budget-fixture",
                    messages: vec![serde_json::json!({"role":"user", "content":"first prompt"})],
                    tools: Vec::new(),
                    allow_tool_calls: false,
                    reasoning_effort: None,
                },
                &CancellationToken::default(),
                false,
                |_| {},
                |_| {},
                || {
                    checks += 1;
                    if checks == 2 {
                        let (requests, tokens) =
                            crate::provider_observation::current_usage().unwrap();
                        assert_eq!(requests, 1);
                        assert_eq!(tokens.unwrap().total_tokens == 0, rejected);
                        anyhow::bail!("rolling token limit reached");
                    }
                    Ok(())
                },
            )
            .unwrap_err();
            assert!(server.join().unwrap().request_line.starts_with("POST "));
            assert_eq!(error.to_string(), "rolling token limit reached");
            assert_eq!(checks, 2);
            let summary = crate::provider_observation::snapshot().unwrap();
            assert_eq!(summary.requests, 1);
            assert_eq!(summary.rejected, u32::from(rejected));
            assert!(summary.owned_request_blocked);
        }
    }

    #[test]
    fn generic_bad_requests_fail_without_removing_selected_options() {
        let (address, server) = serve_once(
            "400 Bad Request",
            "application/json",
            r#"{"error":{"message":"unknown model"}}"#,
        );
        let error = openai_compat_tool_chat(OpenAiCompatChatRequest {
            allow_tool_calls: true,
            base_url: &format!("http://{address}/v1"),
            api_key: "",
            model: "missing-model",
            messages: Vec::new(),
            tools: Vec::new(),
            reasoning_effort: Some("high"),
        })
        .unwrap_err();
        let sent: serde_json::Value = serde_json::from_str(&server.join().unwrap().body).unwrap();
        assert_eq!(sent["reasoning_effort"], "high");
        assert!(error.to_string().contains("unknown model"));
    }

    #[test]
    fn accepts_a_gateway_that_ignores_streaming() {
        let (address, server) = serve_once(
            "200 OK",
            "application/json",
            r#"{"choices":[{"message":{"content":"plain answer"}}],"usage":{"prompt_tokens":3,"completion_tokens":2}}"#,
        );
        let mut deltas = Vec::new();
        let response = openai_compat_tool_chat_with_progress(
            OpenAiCompatChatRequest {
                allow_tool_calls: true,
                base_url: &format!("http://{address}/v1"),
                api_key: "k",
                model: "m",
                messages: Vec::new(),
                tools: Vec::new(),
                reasoning_effort: None,
            },
            &CancellationToken::default(),
            |delta| deltas.push(delta.to_string()),
        )
        .unwrap();
        server.join().unwrap();
        assert_eq!(deltas, ["plain answer"]);
        assert_eq!(response.content, "plain answer");
        assert_eq!(response.input_tokens, Some(3));
        assert_eq!(response.output_tokens, Some(2));
    }

    /// A thinking budget only means something if it reaches the endpoint, and
    /// only the request body can prove it did.
    #[test]
    fn retries_http_failure_with_completed_tool_results_intact() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let mut requests = Vec::new();
            for index in 0..2 {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                requests.push(read_request(&mut stream).body);
                let response = if index == 0 {
                    "HTTP/1.1 503 Busy\r\nRetry-After: 0\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_string()
                } else {
                    http_response(
                        "200 OK",
                        "application/json",
                        r#"{"choices":[{"message":{"content":"Recovered"}}]}"#,
                    )
                };
                stream.write_all(response.as_bytes()).unwrap();
            }
            requests
        });
        let response = openai_compat_tool_chat(OpenAiCompatChatRequest {
            allow_tool_calls: true,
            base_url: &format!("http://{address}/v1"), api_key: "", model: "test",
            messages: vec![serde_json::json!({"role":"tool","tool_call_id":"already-applied","content":"edit complete"})],
            tools: vec![], reasoning_effort: None,
        }).unwrap();
        let requests = server.join().unwrap();
        assert_eq!(response.content, "Recovered");
        assert_eq!(requests[0], requests[1]);
        assert!(requests[1].contains("already-applied"));
    }

    #[test]
    fn recovers_silent_stream_disconnect_with_tool_results_intact() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let mut requests = Vec::new();
            for index in 0..2 {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                requests.push(read_request(&mut stream).body);
                let response = if index == 0 {
                    http_response(
                        "200 OK",
                        "text/event-stream",
                        "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"thinking\"}}]}\n",
                    )
                } else {
                    http_response(
                        "200 OK",
                        "application/json",
                        r#"{"choices":[{"message":{"content":"Recovered"}}]}"#,
                    )
                };
                stream.write_all(response.as_bytes()).unwrap();
            }
            requests
        });
        let response = openai_compat_tool_chat(OpenAiCompatChatRequest {
            allow_tool_calls: true,
            base_url: &format!("http://{address}/v1"), api_key: "", model: "test",
            messages: vec![serde_json::json!({"role":"tool","tool_call_id":"already-applied","content":"edit complete"})],
            tools: vec![], reasoning_effort: None,
        }).unwrap();
        let requests = server.join().unwrap();
        assert_eq!(response.content, "Recovered");
        assert_eq!(requests[0], requests[1]);
        assert!(requests[1].contains("already-applied"));
    }

    #[test]
    fn rejects_truncated_tool_stream_and_accepts_finish_reason() {
        for (body, succeeds) in [
            ("data: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n", false),
            ("data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"partial\"}},{\"index\":1,\"finish_reason\":\"stop\"}]}\n", false),
            ("data: {\"choices\":[{\"delta\":{\"content\":\"complete\"},\"finish_reason\":\"stop\"}]}\n", true),
        ] {
            let (address, server) = serve_once("200 OK", "text/event-stream", body);
            let response = openai_compat_tool_chat(OpenAiCompatChatRequest {
                allow_tool_calls: true,
                base_url: &format!("http://{address}/v1"), api_key: "", model: "test",
                messages: vec![], tools: vec![], reasoning_effort: None,
            });
            server.join().unwrap();
            assert_eq!(response.is_ok(), succeeds);
            if let Err(error) = response { assert!(error.to_string().contains("before completion")); }
        }
    }

    #[test]
    fn nonstream_tool_completion_preserves_reasoning_state() {
        let (address, server) = serve_once(
            "200 OK",
            "application/json",
            r#"{"choices":[{"message":{"content":null,"reasoning_content":"opaque state","tool_calls":[{"id":"read","function":{"name":"read_file","arguments":"{\"path\":\"README.md\"}"}}]}}]}"#,
        );
        let mut deltas = Vec::new();
        let response = openai_compat_tool_chat_with_progress(
            OpenAiCompatChatRequest {
                allow_tool_calls: true,
                base_url: &format!("http://{address}/v1"),
                api_key: "",
                model: "test",
                messages: vec![],
                tools: vec![],
                reasoning_effort: None,
            },
            &CancellationToken::default(),
            |text| deltas.push(text.to_owned()),
        )
        .unwrap();
        server.join().unwrap();
        assert_eq!(response.reasoning_content.as_deref(), Some("opaque state"));
        assert!(response.content.is_empty());
        assert!(deltas.is_empty());
        assert_eq!(
            response.tool_calls[0].arguments,
            serde_json::json!({"path":"README.md"})
        );
    }

    #[test]
    fn sends_the_requested_reasoning_effort() {
        let (address, server) = serve_once(
            "200 OK",
            "text/event-stream",
            "data: {\"choices\":[{\"delta\":{\"content\":\"ok\"}}]}\n\ndata: [DONE]\n",
        );
        let response = openai_compat_tool_chat(OpenAiCompatChatRequest {
            allow_tool_calls: true,
            base_url: &format!("http://{address}/v1"),
            api_key: "k",
            model: "deepseek-flash",
            messages: Vec::new(),
            tools: Vec::new(),
            reasoning_effort: Some("max"),
        })
        .unwrap();
        let body = server.join().unwrap().body;
        assert_eq!(response.content, "ok");
        let sent: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert_eq!(sent["reasoning_effort"], "max");
    }

    /// An effort a model does not publish must not travel as an empty string,
    /// which some gateways reject outright rather than ignore.
    #[test]
    fn omits_reasoning_effort_when_none_is_selected() {
        let (address, server) = serve_once(
            "200 OK",
            "text/event-stream",
            "data: {\"choices\":[{\"delta\":{\"content\":\"ok\"}}]}\n\ndata: [DONE]\n",
        );
        openai_compat_tool_chat(OpenAiCompatChatRequest {
            allow_tool_calls: true,
            base_url: &format!("http://{address}/v1"),
            api_key: "k",
            model: "m",
            messages: Vec::new(),
            tools: Vec::new(),
            reasoning_effort: Some("   "),
        })
        .unwrap();
        let sent: serde_json::Value = serde_json::from_str(&server.join().unwrap().body).unwrap();
        assert!(sent.get("reasoning_effort").is_none());
    }

    /// Mistral answers a `reasoning_effort: high` turn with an array of typed
    /// chunks instead of a string. Before `WireContent` that frame failed to
    /// deserialize and the answer was dropped on the floor, so the turn came
    /// back empty with no error to explain it.
    #[test]
    fn reads_a_chunked_content_answer_and_drops_the_thinking_trace() {
        let (address, server) = serve_once(
            "200 OK",
            "application/json",
            r#"{"choices":[{"message":{"content":[{"type":"thinking","thinking":[{"type":"text","text":"let me count"}]},{"type":"text","text":"391"}]}}]}"#,
        );
        let mut deltas = Vec::new();
        let response = openai_compat_tool_chat_with_progress(
            OpenAiCompatChatRequest {
                allow_tool_calls: true,
                base_url: &format!("http://{address}/v1"),
                api_key: "k",
                model: "mistral-medium-latest",
                messages: Vec::new(),
                tools: Vec::new(),
                reasoning_effort: Some("high"),
            },
            &CancellationToken::default(),
            |delta| deltas.push(delta.to_string()),
        )
        .unwrap();
        server.join().unwrap();
        assert_eq!(response.content, "391");
        assert_eq!(deltas, ["391"]);
    }

    #[test]
    fn reports_provider_error_messages_without_the_key() {
        let (address, server) = serve_once(
            "401 Unauthorized",
            "application/json",
            r#"{"error":{"message":"Incorrect API key provided"}}"#,
        );
        let error = openai_compat_tool_chat(OpenAiCompatChatRequest {
            allow_tool_calls: true,
            base_url: &format!("http://{address}/v1"),
            api_key: "sk-secret-value",
            model: "m",
            messages: Vec::new(),
            tools: Vec::new(),
            reasoning_effort: None,
        })
        .unwrap_err()
        .to_string();
        server.join().unwrap();
        assert_eq!(
            error,
            "provider returned HTTP 401: Incorrect API key provided"
        );
        assert!(!error.contains("sk-secret-value"));
    }

    #[test]
    fn refuses_to_follow_redirects_with_a_bearer_token() {
        let (address, server) = serve_once("302 Found", "text/plain", "");
        let error = openai_compat_tool_chat(OpenAiCompatChatRequest {
            allow_tool_calls: true,
            base_url: &format!("http://{address}/v1"),
            api_key: "sk-test",
            model: "m",
            messages: Vec::new(),
            tools: Vec::new(),
            reasoning_effort: None,
        })
        .unwrap_err()
        .to_string();
        server.join().unwrap();
        assert!(error.contains("redirected"), "{error}");
    }

    #[test]
    fn model_metadata_uses_published_route_limits_and_rejects_invalid_counts() {
        for (raw, expected) in [
            (
                r#"{"id":"mistral","max_context_length":256000}"#,
                Some(256_000),
            ),
            (
                r#"{"id":"routed","context_length":1000000,"top_provider":{"context_length":128000}}"#,
                Some(128_000),
            ),
            (r#"{"id":"local","context_window":32768}"#, Some(32_768)),
            (r#"{"id":"unknown"}"#, None),
            (r#"{"id":"bad","context_length":0}"#, None),
            (r#"{"id":"bad","context_length":"500000"}"#, None),
            (r#"{"id":"bad","context_length":-1}"#, None),
        ] {
            let entry: WireModelEntry = serde_json::from_str(raw).unwrap();
            assert_eq!(entry.context_window_tokens(), expected);
        }
    }

    #[test]
    fn selected_model_metadata_is_not_lost_after_a_large_catalog_page() {
        let mut models = (0..MAX_DISCOVERED_MODELS + 1)
            .map(|i| serde_json::json!({"id":format!("other-{i}"),"context_length":8000}))
            .collect::<Vec<_>>();
        models.push(serde_json::json!({"id":"dated-model","aliases":["wanted"],"max_context_length":256000}));
        let body = serde_json::json!({"data":models}).to_string();
        let (address, server) = serve_once("200 OK", "application/json", &body);
        let discovery = openai_compat_list_model_metadata(
            &format!("http://{address}/v1"),
            "",
            &["wanted".to_string()],
        )
        .unwrap();
        server.join().unwrap();
        assert_eq!(discovery.models.len(), 1);
        assert_eq!(discovery.models[0].id, "wanted");
        assert_eq!(discovery.models[0].context_window_tokens, Some(256_000));
    }

    #[test]
    fn lists_models_and_tolerates_the_models_key() {
        let (address, server) = serve_once(
            "200 OK",
            "application/json",
            r#"{"data":[{"id":"deepseek-chat"},{"id":"deepseek-reasoner"},{"id":"deepseek-chat"},{"name":"legacy-name"}]}"#,
        );
        let discovery =
            openai_compat_list_models(&format!("http://{address}/v1"), "sk-test").unwrap();
        let recorded = server.join().unwrap();
        assert_eq!(recorded.request_line, "GET /v1/models HTTP/1.1");
        assert_eq!(
            recorded.header("authorization").as_deref(),
            Some("Bearer sk-test")
        );
        assert_eq!(
            discovery
                .models
                .iter()
                .map(|model| model.id.as_str())
                .collect::<Vec<_>>(),
            ["deepseek-chat", "deepseek-reasoner", "legacy-name"]
        );
        assert_eq!(discovery.base_url, format!("http://{address}/v1"));

        let (address, server) = serve_once(
            "200 OK",
            "application/json",
            r#"{"models":[{"id":"local-llama"}]}"#,
        );
        let discovery = openai_compat_list_models(&format!("http://{address}/v1"), "").unwrap();
        let recorded = server.join().unwrap();
        assert!(recorded.header("authorization").is_none());
        assert_eq!(discovery.models[0].id, "local-llama");
    }

    #[test]
    fn honors_cancellation_before_touching_the_network() {
        let cancellation = CancellationToken::default();
        cancellation.cancel();
        let error = openai_compat_tool_chat_with_progress(
            OpenAiCompatChatRequest {
                allow_tool_calls: true,
                base_url: "https://api.deepseek.com/v1",
                api_key: "sk-test",
                model: "deepseek-chat",
                messages: Vec::new(),
                tools: Vec::new(),
                reasoning_effort: None,
            },
            &cancellation,
            |_| {},
        )
        .unwrap_err()
        .to_string();
        assert_eq!(error, OPENAI_COMPAT_CANCELLED_MESSAGE);
    }

    #[test]
    fn rejects_an_empty_model_before_sending() {
        let error = openai_compat_tool_chat(OpenAiCompatChatRequest {
            allow_tool_calls: true,
            base_url: "https://api.deepseek.com/v1",
            api_key: "sk-test",
            model: "  ",
            messages: Vec::new(),
            tools: Vec::new(),
            reasoning_effort: None,
        })
        .unwrap_err()
        .to_string();
        assert!(error.contains("select a model"), "{error}");
    }

    #[test]
    fn parses_tool_arguments_that_arrive_unparseable() {
        assert_eq!(parse_tool_arguments(""), serde_json::json!({}));
        assert_eq!(
            parse_tool_arguments("{\"a\":1}"),
            serde_json::json!({ "a": 1 })
        );
        // Truncated fragments stay visible instead of becoming an empty object.
        assert_eq!(
            parse_tool_arguments("{\"a\":"),
            serde_json::Value::String("{\"a\":".into())
        );
    }
}

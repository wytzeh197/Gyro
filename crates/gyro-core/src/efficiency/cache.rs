//! Verified cache controls, confined to the official endpoints they are documented for.
//! https://developers.openai.com/api/docs/guides/prompt-caching (checked 2026-12-02).
//! https://openrouter.ai/docs/guides/best-practices/prompt-caching (checked 2026-12-02).
use serde_json::{json, Value};

/// What an owned request should put on the wire for a route that caches.
pub(crate) struct CacheShape {
    pub fields: Vec<(&'static str, Value)>,
    /// GPT-5.6 and later: pin the instruction text. The model still reads that
    /// text; the marker only stops a one-shot user message being written at
    /// the cache-write rate, and keeps the same instruction bytes on later rounds.
    pub mark_instructions: bool,
}

pub fn apply(payload: &mut Value, endpoint: &url::Url, model: &str, enabled: bool) {
    let messages = payload
        .get("messages")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let shape = cache_shape(endpoint, model, enabled, &messages, || {
        super::cache_plan::openai_prefix_key(payload)
    });
    for (key, value) in shape.fields {
        payload[key] = value;
    }
    if shape.mark_instructions {
        // The key above was hashed from the instruction text, not this wrapper.
        payload["messages"] =
            serde_json::to_value(super::cache_plan::MarkedInstructions(&messages))
                .expect("instruction breakpoint is local JSON");
    }
}

pub(crate) fn cache_shape(
    endpoint: &url::Url,
    model: &str,
    enabled: bool,
    messages: &[Value],
    openai_key: impl FnOnce() -> String,
) -> CacheShape {
    let mark_instructions = marks_openai_instruction_cache(endpoint, model, enabled, messages);
    // An opening turn's user text is replaced next turn, so it must not be a
    // cache write. A tool round appends, and implicit mode can reread that tail.
    let explicit_instruction_cache =
        mark_instructions && super::cache_plan::is_opening_transcript(messages);
    CacheShape {
        fields: chat_cache_fields(
            endpoint,
            model,
            enabled,
            explicit_instruction_cache,
            openai_key,
        ),
        mark_instructions,
    }
}

fn marks_openai_instruction_cache(
    endpoint: &url::Url,
    model: &str,
    enabled: bool,
    messages: &[Value],
) -> bool {
    enabled
        && endpoint.scheme() == "https"
        && super::cache_plan::host_of(endpoint) == "api.openai.com"
        && super::cache_plan::openai_cache_options(model).is_some()
        && super::cache_plan::has_instruction_text(messages)
}

pub(crate) fn chat_cache_fields(
    endpoint: &url::Url,
    model: &str,
    enabled: bool,
    explicit_instruction_cache: bool,
    openai_key: impl FnOnce() -> String,
) -> Vec<(&'static str, Value)> {
    if !enabled || endpoint.scheme() != "https" {
        return Vec::new();
    }
    let host = super::cache_plan::host_of(endpoint);
    let openrouter_claude = host == "openrouter.ai" && model.starts_with("anthropic/");
    if !openrouter_claude && !super::cache_plan::KEY_HOSTS.contains(&host) {
        return Vec::new();
    }
    let _measure =
        crate::timing::EfficiencyTimer::start(crate::timing::EfficiencyComponent::CacheControls);
    if openrouter_claude {
        // Claude routes cache nothing unless asked. OpenRouter keeps this one
        // breakpoint on the last cacheable block as the conversation grows.
        return vec![("cache_control", json!({"type": "ephemeral"}))];
    }
    let mut fields = vec![("prompt_cache_key", Value::String(openai_key()))];
    if let Some(mut options) = super::cache_plan::openai_cache_options(model) {
        if explicit_instruction_cache {
            // Explicit mode with no breakpoint on the user message: GPT-5.6 and
            // later bill a cache write at 1.25x input, and that user text is
            // not a prefix of the next turn.
            options["mode"] = json!("explicit");
        }
        fields.push(("prompt_cache_options", options));
    }
    fields
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unsupported_hosts_unchanged() {
        let mut p = json!({"messages":[]});
        apply(
            &mut p,
            &url::Url::parse("https://example.com/v1").unwrap(),
            "gpt-6",
            true,
        );
        assert!(p.get("prompt_cache_key").is_none());
    }
    #[test]
    fn task_does_not_change_key() {
        let mut a = json!({"messages":[{"role":"system","content":"stable"},{"role":"user","content":"first"}]});
        let mut b = a.clone();
        b["messages"][1]["content"] = json!("second");
        let url = url::Url::parse("https://api.openai.com/v1").unwrap();
        apply(&mut a, &url, "gpt-6", true);
        apply(&mut b, &url, "gpt-6", true);
        assert_eq!(a["prompt_cache_key"], b["prompt_cache_key"]);
        assert_eq!(a["prompt_cache_options"]["mode"], "explicit");
        assert_eq!(a["prompt_cache_options"]["ttl"], "30m");
        assert_eq!(a["messages"][0]["content"][0]["text"], "stable");
        assert_eq!(a["messages"][1]["content"], "first");
        assert_eq!(b["messages"][1]["content"], "second");
    }

    #[test]
    fn a_tool_round_keeps_implicit_caching_and_the_same_instruction_bytes() {
        let mut opening = json!({
            "messages": [
                {"role": "system", "content": "stable"},
                {"role": "user", "content": "task"}
            ]
        });
        let mut round = json!({
            "messages": [
                {"role": "system", "content": "stable"},
                {"role": "user", "content": "task"},
                {"role": "assistant", "content": "working"},
                {"role": "tool", "tool_call_id": "read", "content": "file"}
            ]
        });
        let url = url::Url::parse("https://api.openai.com/v1").unwrap();
        apply(&mut opening, &url, "gpt-6", true);
        apply(&mut round, &url, "gpt-6", true);
        assert_eq!(opening["prompt_cache_options"]["mode"], "explicit");
        assert_eq!(round["prompt_cache_options"]["mode"], "implicit");
        assert_eq!(
            opening["messages"][0]["content"],
            round["messages"][0]["content"]
        );
        assert_eq!(round["messages"][1]["content"], "task");
        assert_eq!(round["messages"][3]["content"], "file");
        assert_eq!(opening["prompt_cache_key"], round["prompt_cache_key"]);
    }

    /// Route-level proof that moving the derivation into `cache_plan` did not move the wire bytes.
    /// If this ever fails, every prompt cache the fleet holds goes cold on the next request.
    #[test]
    fn key_is_byte_identical_to_the_legacy_derivation() {
        use sha2::{Digest, Sha256};
        let mut p = json!({
            "messages": [
                {"role": "system", "content": "stable"},
                {"role": "developer", "content": "also stable"},
                {"role": "user", "content": "turn"}
            ],
            "tools": [{"type": "function", "function": {"name": "t"}}]
        });
        let url = url::Url::parse("https://api.openai.com/v1").unwrap();
        let original = p.clone();
        apply(&mut p, &url, "gpt-6", true);
        // The wrapper is not part of the key. Hashing the wrapped bytes would
        // cold-start every cache the next release.
        let stable: Vec<Value> = original["messages"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|v| matches!(v["role"].as_str(), Some("system" | "developer")))
            .cloned()
            .collect();
        let legacy = format!(
            "gyro:{:x}",
            Sha256::digest(
                serde_json::to_vec(&json!({"instructions":stable,"tools":original["tools"]}))
                    .unwrap_or_default()
            )
        );
        assert_eq!(p["prompt_cache_key"], json!(legacy));
    }

    #[test]
    fn options_keep_the_same_model_prefixes() {
        let url = url::Url::parse("https://api.openai.com/v1").unwrap();
        for (model, shaped) in [
            ("gpt-6", true),
            ("gpt-6-mini", true),
            ("gpt-5.6", true),
            ("gpt-5.6-turbo", true),
            ("gpt-6.1", true),
            ("gpt-6.1-sol", true),
            ("gpt-4o", false),
            ("gpt-5", false),
        ] {
            let mut p = json!({"messages": []});
            apply(&mut p, &url, model, true);
            assert_eq!(p.get("prompt_cache_options").is_some(), shaped, "{model}");
        }
    }

    #[test]
    fn plain_http_is_never_shaped() {
        let mut p = json!({"messages": []});
        apply(
            &mut p,
            &url::Url::parse("http://api.openai.com/v1").unwrap(),
            "gpt-6",
            true,
        );
        assert!(p.get("prompt_cache_key").is_none());
    }

    #[test]
    fn disabled_leaves_the_body_alone() {
        let mut p = json!({"messages": []});
        apply(
            &mut p,
            &url::Url::parse("https://api.openai.com/v1").unwrap(),
            "gpt-6",
            false,
        );
        assert!(p.get("prompt_cache_key").is_none());
        assert!(p.get("prompt_cache_options").is_none());
    }

    #[test]
    fn compatible_hosts_gain_no_cache_field() {
        for host in [
            "https://api.deepseek.com/v1",
            "https://api.mistral.ai/v1",
            "https://openrouter.ai/api/v1",
        ] {
            let mut p = json!({"messages": [{"role": "system", "content": "stable"}]});
            apply(&mut p, &url::Url::parse(host).unwrap(), "gpt-6", true);
            assert!(p.get("prompt_cache_key").is_none(), "{host}");
            assert!(p.get("prompt_cache_options").is_none(), "{host}");
            assert!(p.get("cache_control").is_none(), "{host}");
            assert_eq!(
                p["messages"][0],
                json!({"role": "system", "content": "stable"}),
                "{host}"
            );
        }
    }

    #[test]
    fn openrouter_claude_routes_ask_for_automatic_caching() {
        let url = url::Url::parse("https://openrouter.ai/api/v1").unwrap();
        let mut p = json!({"messages": [{"role": "system", "content": "stable"}]});
        apply(&mut p, &url, "anthropic/claude-sonnet-5.5", true);
        assert_eq!(p["cache_control"], json!({"type": "ephemeral"}));
        assert!(p.get("prompt_cache_key").is_none());
        assert!(p.get("prompt_cache_options").is_none());
        assert_eq!(
            p["messages"][0],
            json!({"role": "system", "content": "stable"})
        );
    }

    #[test]
    fn the_openrouter_marker_stays_on_verified_routes() {
        for (endpoint, model, enabled) in [
            (
                "https://openrouter.ai/api/v1",
                "deepseek/deepseek-v4-pro",
                true,
            ),
            ("https://openrouter.ai/api/v1", "openai/gpt-6", true),
            (
                "https://openrouter.ai/api/v1",
                "anthropic/claude-sonnet-5.5",
                false,
            ),
            (
                "http://openrouter.ai/api/v1",
                "anthropic/claude-sonnet-5.5",
                true,
            ),
            (
                "https://api.deepseek.com/v1",
                "anthropic/claude-sonnet-5.5",
                true,
            ),
            (
                "https://api.mistral.ai/v1",
                "anthropic/claude-sonnet-5.5",
                true,
            ),
            (
                "https://example.com/v1",
                "anthropic/claude-sonnet-5.5",
                true,
            ),
        ] {
            let mut p = json!({"messages": []});
            apply(&mut p, &url::Url::parse(endpoint).unwrap(), model, enabled);
            assert!(p.get("cache_control").is_none(), "{endpoint} {model}");
        }
    }
}

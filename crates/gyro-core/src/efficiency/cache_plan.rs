//! Per-route prefix-cache plan. Planning is local: no request is sent to discover it, no per-model
//! price table is consulted, and one route's answer never changes another route's cost.
//!
//! The distinction that matters is explicit vs implicit prefix caching:
//! * `Explicit` — the provider needs markers in the request (Anthropic-style `cache_control`).
//! * `Implicit` — the provider caches a stable prefix on its own, so the only thing that can break
//!   the cache is *us* rewriting early messages. That makes prefix stability our responsibility.
//! * `None` — nothing to cache; shaping would only add bytes.
use serde::ser::{SerializeMap, SerializeSeq};
use serde::Serialize;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use url::Url;

/// Hosts that accept an explicit `prompt_cache_key`. Kept narrow: only send a field to a provider
/// whose API is documented to accept it, because a rejected unknown field is a hard request error.
pub const KEY_HOSTS: [&str; 1] = ["api.openai.com"];
/// Models that additionally accept `prompt_cache_options`.
pub const OPTION_MODELS: [&str; 3] = ["gpt-5.6", "gpt-6", "gpt-6-mini"];
/// Hosts with documented automatic prefix caching. Sending nothing is correct here; rewriting the
/// prefix is what costs money.
pub const IMPLICIT_HOSTS: [&str; 4] = [
    "api.deepseek.com",
    "api.mistral.ai",
    // MiniMax caches repeated context automatically; nothing is sent to ask.
    "api.minimax.io",
    "generativelanguage.googleapis.com",
];
pub const CACHE_TTL: &str = "30m";

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum PrefixCaching {
    #[default]
    None,
    Implicit,
    Explicit,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Plan {
    pub caching: PrefixCaching,
    /// `prompt_cache_key` to place in the body, if this route takes one.
    pub key: Option<String>,
    /// `prompt_cache_options` to place in the body, if this route takes them.
    pub options: Option<Value>,
    /// How many `cache_control` breakpoints this route wants; 0 for OpenAI-style routes.
    pub breakpoints: usize,
    pub reason: &'static str,
}

impl Plan {
    /// True when the plan tells us the prefix must stay byte-identical to keep hitting the cache.
    pub fn wants_stable_prefix(&self) -> bool {
        !matches!(self.caching, PrefixCaching::None)
    }
    /// True when the plan actually changes the request body.
    pub fn shapes_request(&self) -> bool {
        self.key.is_some() || self.options.is_some() || self.breakpoints > 0
    }
}

/// The `prompt_cache_key` for an OpenAI Chat Completions body.
///
/// These bytes are deliberately the ones this route has always sent — `gyro:` followed by the
/// SHA-256 of the stable instruction prefix and the tool schema — because changing them, even to
/// something tidier, would invalidate every cache the fleet is currently holding. Anything that
/// rewrites an early message changes this key, which is exactly the churn
/// [`Plan::wants_stable_prefix`] exists to warn about.
pub fn openai_prefix_key(payload: &Value) -> String {
    openai_prefix_key_for(
        payload["messages"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_default(),
        &payload["tools"],
    )
}

pub(crate) fn openai_prefix_key_for<T: Serialize + ?Sized>(
    messages: &[Value],
    tools: &T,
) -> String {
    #[derive(Serialize)]
    struct Prefix<'a, T: ?Sized> {
        instructions: Vec<&'a Value>,
        tools: &'a T,
    }
    struct HashWriter(Sha256);
    impl std::io::Write for HashWriter {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            self.0.update(bytes);
            Ok(bytes.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let prefix = Prefix {
        instructions: messages
            .iter()
            .filter(|message| matches!(message["role"].as_str(), Some("system" | "developer")))
            .collect(),
        tools,
    };
    let mut writer = HashWriter(Sha256::new());
    if serde_json::to_writer(&mut writer, &prefix).is_err() {
        return format!("gyro:{:x}", Sha256::digest([]));
    }
    format!("gyro:{:x}", writer.0.finalize())
}

/// `prompt_cache_options` for a model that accepts them, or `None` for one that does not.
///
/// GPT-5.6 and every later GPT bill a cache write unless the request opts out.
/// `gpt-6.1` has no hyphen after `gpt-6`, so a `gpt-6-` prefix would miss it.
pub fn openai_cache_options(model: &str) -> Option<Value> {
    accepts_cache_options(model).then(|| json!({ "mode": "implicit", "ttl": CACHE_TTL }))
}

pub fn accepts_cache_options(model: &str) -> bool {
    let model = model.trim();
    model == "gpt-5.6" || model.starts_with("gpt-5.6-") || model.starts_with("gpt-6")
}

pub fn host_of(endpoint: &Url) -> &str {
    endpoint.host_str().unwrap_or_default()
}

pub fn prefix_caching(endpoint: &Url) -> PrefixCaching {
    let host = host_of(endpoint);
    if host == "api.openai.com" || host == "api.anthropic.com" {
        PrefixCaching::Explicit
    } else if IMPLICIT_HOSTS.contains(&host) {
        PrefixCaching::Implicit
    } else {
        PrefixCaching::None
    }
}

/// OpenRouter vendors whose prompt cache is automatic, or already requested.
/// Other vendors on that gateway are left alone: keeping their old tool output
/// would add tokens without a cache read to pay it back.
const OPENROUTER_CACHED_VENDORS: [&str; 7] = [
    "anthropic",
    "openai",
    "deepseek",
    "google",
    "x-ai",
    "moonshotai",
    "z-ai",
];

/// Whether this HTTPS route caches a stable prefix. Plain HTTP and unknown
/// gateways do not: retaining old tool output there would only cost more.
pub fn route_caches_prefix(endpoint: &Url, model: &str) -> bool {
    if endpoint.scheme() != "https" {
        return false;
    }
    if !matches!(prefix_caching(endpoint), PrefixCaching::None) {
        return true;
    }
    host_of(endpoint) == "openrouter.ai"
        && OPENROUTER_CACHED_VENDORS
            .iter()
            .any(|vendor| model.starts_with(&format!("{vendor}/")))
}

/// No assistant or tool message yet, so the user text will not be a prefix of
/// the next request. A tool round appends instead, and that transcript can be read back.
pub fn is_opening_transcript(messages: &[Value]) -> bool {
    !messages
        .iter()
        .any(|message| matches!(message["role"].as_str(), Some("assistant" | "tool")))
}

pub(crate) fn has_instruction_text(messages: &[Value]) -> bool {
    messages
        .iter()
        .any(|message| instruction_text(message).is_some())
}

fn instruction_text(message: &Value) -> Option<&str> {
    matches!(message["role"].as_str(), Some("system" | "developer"))
        .then(|| message.get("content").and_then(Value::as_str))
        .flatten()
}

/// Wire form of an owned message list for GPT-5.6 and later. Instruction text
/// is unchanged; the breakpoint is request metadata so the changing user
/// message is not written into the cache at the cache-write rate.
pub struct MarkedInstructions<'a>(pub &'a [Value]);

impl Serialize for MarkedInstructions<'_> {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut seq = serializer.serialize_seq(Some(self.0.len()))?;
        for message in self.0 {
            match instruction_text(message) {
                Some(text) => seq.serialize_element(&MarkedInstruction { message, text })?,
                None => seq.serialize_element(message)?,
            }
        }
        seq.end()
    }
}

struct MarkedInstruction<'a> {
    message: &'a Value,
    text: &'a str,
}

#[derive(Serialize)]
struct ExplicitBreakpoint {
    mode: &'static str,
}

#[derive(Serialize)]
struct CachedInstructionText<'a> {
    #[serde(rename = "type")]
    block_type: &'static str,
    text: &'a str,
    prompt_cache_breakpoint: ExplicitBreakpoint,
}

impl Serialize for MarkedInstruction<'_> {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let Some(object) = self.message.as_object() else {
            return self.message.serialize(serializer);
        };
        serialize_marked_instruction(object, self.text, serializer)
    }
}

fn serialize_marked_instruction<S: serde::Serializer>(
    object: &Map<String, Value>,
    text: &str,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    let mut map = serializer.serialize_map(Some(object.len()))?;
    for (key, value) in object {
        if key == "content" {
            map.serialize_entry(
                key,
                &[CachedInstructionText {
                    block_type: "text",
                    text,
                    prompt_cache_breakpoint: ExplicitBreakpoint { mode: "explicit" },
                }],
            )?;
        } else {
            map.serialize_entry(key, value)?;
        }
    }
    map.end()
}

/// Stable key for one cached prefix. Salted with a version tag so this key can never collide with a
/// key derived for another purpose from the same bytes.
pub fn digest(seed: &[&str]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"gyro-prefix-v1");
    for part in seed {
        hasher.update(part.as_bytes());
        hasher.update([0u8]);
    }
    let hex = format!("{:x}", hasher.finalize());
    hex[..32].to_owned()
}

/// Decide what this route needs. `seed` is the prefix-defining content (instructions, then tools) in
/// a stable order; it is only hashed when the route actually accepts a key.
pub fn plan(endpoint: &Url, model: &str, seed: &[&str], enabled: bool) -> Plan {
    if !enabled {
        return Plan::default();
    }
    let host = host_of(endpoint);
    let caching = prefix_caching(endpoint);
    let key = if KEY_HOSTS.contains(&host) && !seed.is_empty() {
        Some(digest(seed))
    } else {
        None
    };
    let options = if key.is_some() && OPTION_MODELS.contains(&model) {
        Some(json!({ "mode": "implicit", "ttl": CACHE_TTL }))
    } else {
        None
    };
    let breakpoints = if host == "api.anthropic.com" { 2 } else { 0 };
    let reason = if host == "api.anthropic.com" {
        "explicit cache_control breakpoints"
    } else {
        match (caching, key.is_some()) {
            (PrefixCaching::Explicit, true) => "explicit key",
            (PrefixCaching::Explicit, false) => "explicit route without a prefix seed",
            (PrefixCaching::Implicit, _) => "automatic prefix cache, keep the prefix stable",
            (PrefixCaching::None, _) => "no prefix cache on this route",
        }
    };
    Plan {
        caching,
        key,
        options,
        breakpoints,
        reason,
    }
}

/// Apply the plan to a request body and return it, so the caller can record what it did.
pub fn apply(
    payload: &mut Value,
    endpoint: &Url,
    model: &str,
    seed: &[&str],
    enabled: bool,
) -> Plan {
    let plan = plan(endpoint, model, seed, enabled);
    if let Some(key) = &plan.key {
        payload["prompt_cache_key"] = json!(key);
    }
    if let Some(options) = &plan.options {
        payload["prompt_cache_options"] = options.clone();
    }
    if plan.breakpoints > 0 {
        stamp_anthropic_cache_control(payload);
    }
    plan
}

/// Mark the stable system prefix and the last tool. A second call leaves the same bytes in place.
fn stamp_anthropic_cache_control(payload: &mut Value) {
    if let Some(system) = payload.get("system").cloned() {
        payload["system"] = anthropic_cached_system(system);
    }
    if let Some(tools) = payload.get_mut("tools").and_then(Value::as_array_mut) {
        if let Some(last) = tools.last_mut() {
            last["cache_control"] = json!({ "type": "ephemeral" });
        }
    }
}

fn anthropic_cached_system(system: Value) -> Value {
    let mut blocks = match system {
        Value::Array(blocks) => blocks,
        Value::String(text) => vec![json!({ "type": "text", "text": text })],
        other => vec![json!({ "type": "text", "text": other.to_string() })],
    };
    if let Some(last) = blocks.last_mut() {
        last["cache_control"] = json!({ "type": "ephemeral" });
    }
    Value::Array(blocks)
}

/// Length of the leading run of messages that is byte-identical between two rounds.
pub fn stable_prefix_len(previous: &[Value], current: &[Value]) -> usize {
    previous
        .iter()
        .zip(current.iter())
        .take_while(|(left, right)| left == right)
        .count()
}

/// True when the new round only appended: every earlier message survived untouched.
pub fn appended_only(previous: &[Value], current: &[Value]) -> bool {
    current.len() >= previous.len() && stable_prefix_len(previous, current) == previous.len()
}

/// Byte range that a provider could serve from cache, given how much of the prefix held still.
pub fn cacheable_bytes(previous: &[Value], current: &[Value]) -> usize {
    let stable = stable_prefix_len(previous, current);
    current
        .iter()
        .take(stable)
        .map(|message| message.to_string().len())
        .sum()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(raw: &str) -> Url {
        Url::parse(raw).expect("valid url")
    }

    fn message(role: &str, body: &str) -> Value {
        json!({ "role": role, "content": body })
    }

    #[test]
    fn openai_route_gets_a_key_and_options() {
        let plan = plan(
            &url("https://api.openai.com/v1/chat/completions"),
            "gpt-6",
            &["instructions", "tools"],
            true,
        );
        assert_eq!(plan.caching, PrefixCaching::Explicit);
        assert!(plan.key.is_some());
        assert_eq!(plan.options.as_ref().unwrap()["ttl"], CACHE_TTL);
        assert!(plan.shapes_request());
    }

    #[test]
    fn openai_route_without_options_model_still_gets_a_key() {
        let plan = plan(
            &url("https://api.openai.com/v1/chat/completions"),
            "gpt-4o",
            &["instructions"],
            true,
        );
        assert!(plan.key.is_some());
        assert!(plan.options.is_none());
    }

    #[test]
    fn implicit_route_sends_nothing_but_still_demands_a_stable_prefix() {
        let plan = plan(
            &url("https://api.deepseek.com/v1/chat/completions"),
            "deepseek-chat",
            &["instructions"],
            true,
        );
        assert_eq!(plan.caching, PrefixCaching::Implicit);
        assert!(plan.key.is_none(), "no undocumented field on the wire");
        assert!(plan.options.is_none());
        assert!(!plan.shapes_request());
        assert!(plan.wants_stable_prefix());
    }

    #[test]
    fn unknown_route_plans_nothing() {
        let plan = plan(
            &url("http://127.0.0.1:11434/v1/chat/completions"),
            "llama3",
            &["instructions"],
            true,
        );
        assert_eq!(plan.caching, PrefixCaching::None);
        assert!(!plan.shapes_request());
        assert!(!plan.wants_stable_prefix());
    }

    #[test]
    fn disabled_plan_touches_nothing() {
        let mut payload = json!({ "model": "gpt-6" });
        let plan = apply(
            &mut payload,
            &url("https://api.openai.com/v1/chat/completions"),
            "gpt-6",
            &["instructions"],
            false,
        );
        assert_eq!(plan, Plan::default());
        assert!(payload.get("prompt_cache_key").is_none());
        assert!(payload.get("prompt_cache_options").is_none());
    }

    #[test]
    fn apply_writes_the_same_fields_the_plan_names() {
        let mut payload = json!({ "model": "gpt-6" });
        let plan = apply(
            &mut payload,
            &url("https://api.openai.com/v1/chat/completions"),
            "gpt-6",
            &["instructions", "tools"],
            true,
        );
        assert_eq!(payload["prompt_cache_key"], json!(plan.key.unwrap()));
        assert_eq!(payload["prompt_cache_options"], plan.options.unwrap());
    }

    #[test]
    fn same_seed_same_key_different_seed_different_key() {
        let seed = ["instructions", "tools"];
        let first = digest(&seed);
        assert_eq!(first, digest(&seed));
        assert_ne!(first, digest(&["instructions", "other tools"]));
        assert_eq!(first.len(), 32);
    }

    #[test]
    fn appended_round_keeps_the_whole_prefix_cacheable() {
        let previous = vec![message("system", "sys"), message("user", "do it")];
        let mut current = previous.clone();
        current.push(message("assistant", "working"));
        current.push(message("tool", "result"));
        assert_eq!(stable_prefix_len(&previous, &current), 2);
        assert!(appended_only(&previous, &current));
        assert!(cacheable_bytes(&previous, &current) > 0);
    }

    #[test]
    fn rewriting_an_old_message_is_visible_as_prefix_churn() {
        let previous = vec![
            message("system", "sys"),
            message("tool", "the original long output"),
            message("user", "do it"),
        ];
        let current = vec![
            message("system", "sys"),
            message("tool", "[retired]"),
            message("user", "do it"),
        ];
        assert_eq!(stable_prefix_len(&previous, &current), 1);
        assert!(!appended_only(&previous, &current));
        assert_eq!(
            cacheable_bytes(&previous, &current),
            previous[0].to_string().len()
        );
    }

    fn prefix_digest(payload: &Value) -> String {
        let system = payload["system"].to_string();
        let tools = payload["tools"].to_string();
        digest(&[&system, &tools])
    }

    #[test]
    fn anthropic_breakpoints_keep_the_same_prefix_digest_across_turns() {
        let endpoint = url("https://api.anthropic.com/v1/messages");
        let tools = json!([
            {"name": "gyro_workspace_read", "input_schema": {"type": "object"}},
            {"name": "gyro_workspace_search", "input_schema": {"type": "object"}}
        ]);
        let mut first = json!({
            "system": "stable instructions",
            "tools": tools,
            "messages": [{"role": "user", "content": "turn 1"}]
        });
        let plan = apply(
            &mut first,
            &endpoint,
            "claude-sonnet",
            &["stable instructions", "tools"],
            true,
        );
        assert_eq!(plan.caching, PrefixCaching::Explicit);
        assert_eq!(plan.breakpoints, 2);
        assert!(plan.key.is_none());
        assert_eq!(plan.reason, "explicit cache_control breakpoints");
        assert_eq!(first["system"][0]["cache_control"]["type"], "ephemeral");
        assert_eq!(first["tools"][1]["cache_control"]["type"], "ephemeral");
        assert!(first.get("prompt_cache_key").is_none());

        let mut second = json!({
            "system": "stable instructions",
            "tools": tools,
            "messages": [
                {"role": "user", "content": "turn 1"},
                {"role": "assistant", "content": "working"}
            ]
        });
        apply(
            &mut second,
            &endpoint,
            "claude-sonnet",
            &["stable instructions", "tools"],
            true,
        );
        assert_eq!(prefix_digest(&first), prefix_digest(&second));
        apply(
            &mut second,
            &endpoint,
            "claude-sonnet",
            &["stable instructions", "tools"],
            true,
        );
        assert_eq!(prefix_digest(&first), prefix_digest(&second));

        let mut changed = json!({
            "system": "stable instructions",
            "tools": [{"name": "other", "input_schema": {"type": "object"}}]
        });
        apply(
            &mut changed,
            &endpoint,
            "claude-sonnet",
            &["stable instructions", "other"],
            true,
        );
        assert_ne!(prefix_digest(&first), prefix_digest(&changed));

        let mut disabled = json!({
            "system": "stable instructions",
            "tools": tools
        });
        let off = apply(
            &mut disabled,
            &endpoint,
            "claude-sonnet",
            &["stable instructions", "tools"],
            false,
        );
        assert_eq!(off.breakpoints, 0);
        assert!(disabled["system"].is_string());
        assert!(disabled["tools"][0].get("cache_control").is_none());
    }

    #[test]
    fn documented_cache_routes_keep_a_prefix_and_unknown_routes_do_not() {
        assert!(route_caches_prefix(
            &url("https://api.deepseek.com/v1"),
            "deepseek-v4"
        ));
        assert!(route_caches_prefix(
            &url("https://api.openai.com/v1"),
            "gpt-6"
        ));
        assert!(route_caches_prefix(
            &url("https://openrouter.ai/api/v1"),
            "anthropic/claude-sonnet-5"
        ));
        assert!(route_caches_prefix(
            &url("https://openrouter.ai/api/v1"),
            "z-ai/glm-5.3"
        ));
        assert!(!route_caches_prefix(
            &url("https://openrouter.ai/api/v1"),
            "meta-llama/llama-3.3-70b-instruct"
        ));
        assert!(!route_caches_prefix(
            &url("https://openrouter.ai/api/v1"),
            "qwen/qwen3.8-max"
        ));
        assert!(!route_caches_prefix(
            &url("http://api.deepseek.com/v1"),
            "deepseek-v4"
        ));
        assert!(!route_caches_prefix(
            &url("http://127.0.0.1:11434/v1"),
            "llama"
        ));
    }

    #[test]
    fn instruction_breakpoint_keeps_the_text_and_leaves_the_user_message() {
        let messages = vec![
            json!({"role":"system","content":"stable rules"}),
            json!({"role":"developer","content":"also stable","name":"gyro"}),
            json!({"role":"user","content":"the task, which changes"}),
        ];
        let wire = serde_json::to_value(MarkedInstructions(&messages)).unwrap();
        assert_eq!(wire[0]["content"][0]["type"], "text");
        assert_eq!(wire[0]["content"][0]["text"], "stable rules");
        assert_eq!(
            wire[0]["content"][0]["prompt_cache_breakpoint"]["mode"],
            "explicit"
        );
        assert_eq!(wire[1]["content"][0]["text"], "also stable");
        assert_eq!(wire[1]["name"], "gyro");
        assert_eq!(wire[2], messages[2]);
        assert!(is_opening_transcript(&messages));
        assert!(has_instruction_text(&messages));
    }
}

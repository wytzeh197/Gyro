//! Shared tool advertisement, bounded observations and ordered read batches.
use super::{
    catalog::{delegation_tool, ToolCatalog},
    host::{invoke_run_capability, RunnerHost},
    limits::PROVIDER_STOP_MARKER,
    reliability as provider_reliability,
    support::efficiency_config,
    types::{ChatMode, ProviderChatRequest},
};
use crate::{
    efficiency::progress::Decision, timing, CapabilityClass, CapabilityId, CapabilityResourceRef,
    CapabilityResponse, CapabilityRunMode, CapabilityStatus,
};
use serde::Serialize;
use std::borrow::Cow;
use std::collections::HashSet;
use uuid::Uuid;
// Explicit allowlist: these observe disk state without changing the workspace,
// opening an editor, running a command, or driving a shared browser session.
pub fn independent_read(id: CapabilityId) -> bool {
    matches!(
        id,
        CapabilityId::WorkspaceList
            | CapabilityId::WorkspaceSearch
            | CapabilityId::WorkspaceRead
            | CapabilityId::WorkspaceReadRange
    )
}

pub fn is_workspace_edit(id: CapabilityId) -> bool {
    matches!(
        id,
        CapabilityId::WorkspaceEdit | CapabilityId::WorkspaceProposeEdit
    )
}

pub(crate) const OWNED_WORK_CONTRACT: &str = "\nOn edits: read the file before writing it. Copy paths from the user or a tool result. After a command, report the exit code from the tool result. If a command failed, the next step is that failure. If a file changed since it was read, read it again before editing.";

/// Sentence block for a Normal owned turn that can edit. Empty for Council, Plan,
/// advisory calls, the read-only catalog, and the no-tools compatibility bridge.
pub(crate) fn owned_work_contract(
    mode: ChatMode,
    native_tools: bool,
    read_only: bool,
) -> &'static str {
    if mode == ChatMode::Normal && native_tools && !read_only {
        OWNED_WORK_CONTRACT
    } else {
        ""
    }
}

pub fn is_workspace_test(id: CapabilityId, arguments: &serde_json::Value) -> bool {
    id == CapabilityId::WorkspaceRunTest
        || (id == CapabilityId::WorkspaceRunCommand
            && crate::execution::is_foreground_test_command(
                arguments["program"].as_str().unwrap_or_default(),
                arguments["args"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(serde_json::Value::as_str),
            ))
}

fn roots_may_match(left: Option<&str>, right: Option<&str>) -> bool {
    left.is_none() || right.is_none() || left == right
}

/// Retain failed edits as ordering evidence even when schema validation keeps
/// them out of the executable batch.
#[derive(Default)]
pub(crate) struct RejectedWorkspaceEdits {
    roots: HashSet<Option<String>>,
    missing_paths: Vec<(usize, Option<String>)>,
}

impl RejectedWorkspaceEdits {
    pub(crate) fn is_empty(&self) -> bool {
        self.roots.is_empty()
    }

    pub(crate) fn has_missing_paths(&self) -> bool {
        !self.missing_paths.is_empty()
    }

    pub(crate) fn record(
        &mut self,
        slot: usize,
        name: &str,
        arguments: &serde_json::Value,
        compact: bool,
    ) {
        let (target, arguments) = if compact && name == COMPACT_INVOKE {
            (
                arguments["name"].as_str().unwrap_or_default(),
                &arguments["arguments"],
            )
        } else {
            (name, arguments)
        };
        let capability = CapabilityId::from_provider_tool_name(target);
        if capability.is_some_and(is_workspace_edit) {
            let root = arguments["rootId"].as_str().map(str::to_owned);
            if capability == Some(CapabilityId::WorkspaceEdit)
                && arguments.is_object()
                && arguments.get("path").is_none()
                && arguments["oldString"].is_string()
                && arguments["newString"].is_string()
            {
                self.missing_paths.push((slot, root.clone()));
            }
            self.roots.insert(root);
        }
    }

    pub(crate) fn add_confirmed_path_feedback<'a>(
        &self,
        user_message: &str,
        replies: &mut [Option<serde_json::Value>],
        observed: impl Iterator<Item = (usize, &'a serde_json::Value, &'a CapabilityResponse)> + Clone,
    ) -> bool {
        let mut confirmed = false;
        for (edit_slot, root) in &self.missing_paths {
            let paths = observed
                .clone()
                .filter_map(|(read_slot, args, response)| {
                    let result = response.result.as_ref()?;
                    if read_slot >= *edit_slot
                        || args["rootId"].as_str() != root.as_deref()
                        || response.status != CapabilityStatus::Completed
                        || result.capability_id != CapabilityId::WorkspaceRead
                    {
                        return None;
                    }
                    let path = result.data["path"].as_str()?;
                    (crate::normalize_capability_relative_path(path)
                        .ok()
                        .as_deref()
                        == Some(path)
                        && !crate::capability_path_is_sensitive(path)
                        && names_exact_workspace_path(user_message, path))
                    .then_some(path)
                })
                .collect::<HashSet<_>>();
            let Some(path) = paths.iter().next().filter(|_| paths.len() == 1) else {
                continue;
            };
            if let Some(reply) = replies[*edit_slot].as_mut() {
                if let Some(error) = reply["content"].as_str() {
                    reply["content"] = format!("{error} The user named {path:?}, and an earlier call in this batch read it successfully. If this edit targets that file, retry gyro_workspace_edit with path set to {path:?}. Include oldString and newString again.").into();
                    confirmed = true;
                }
            }
        }
        confirmed
    }

    pub(crate) fn test_reply(
        &self,
        id: CapabilityId,
        arguments: &serde_json::Value,
        name: &str,
        call_id: Option<&str>,
    ) -> anyhow::Result<Option<serde_json::Value>> {
        if self.is_empty() || !is_workspace_test(id, arguments) {
            return Ok(None);
        }
        let root = arguments["rootId"].as_str();
        // An omitted or malformed root could mean the same workspace. Two
        // different explicit roots can be verified independently.
        if !self
            .roots
            .iter()
            .any(|rejected| roots_may_match(rejected.as_deref(), root))
        {
            return Ok(None);
        }
        let response = CapabilityResponse::failed(
            env!("CARGO_PKG_VERSION"),
            Uuid::new_v4(),
            "verification-not-run",
            "No test was started. Gyro rejected an earlier edit in this batch. Correct that edit using its tool error, then submit the test after the change is applied.",
        );
        let mut reply =
            serde_json::json!({"role":"tool", "content":model_response_text(&response)?});
        if let Some(call_id) = call_id {
            reply["tool_call_id"] = call_id.into();
        } else {
            reply["tool_name"] = name.into();
        }
        Ok(Some(reply))
    }
}

fn names_exact_workspace_path(message: &str, path: &str) -> bool {
    fn boundary(character: char) -> bool {
        character.is_whitespace()
            || matches!(
                character,
                '`' | '\'' | '"' | '(' | ')' | '[' | ']' | ',' | ':' | ';' | '!' | '?'
            )
    }
    message.match_indices(path).any(|(start, _)| {
        let before = message[..start].chars().next_back();
        let after = &message[start + path.len()..];
        before.is_none_or(boundary)
            && (after.chars().next().is_none_or(boundary)
                || after
                    .strip_prefix('.')
                    .is_some_and(|rest| rest.chars().next().is_none_or(boundary)))
    })
}

pub(crate) const REQUESTED_VERIFICATION_FOLLOWUP: &str = "Workspace review applied the edits above. Finish the requested changes and run the test the user requested before replying. Report the actual tool result, including the exit code if available.";

pub(crate) fn requests_workspace_test(request: &ProviderChatRequest) -> bool {
    if request.mode != ChatMode::Normal
        || request.workspace_path.is_none()
        || request.internal_purpose.is_some()
    {
        return false;
    }
    let text = request
        .message
        .to_ascii_lowercase()
        .replace("don't", "do not");
    let mut requested = false;
    for clause in text.split(['.', ';', '\n', '!', '?']) {
        let words: Vec<_> = clause
            .split(|c: char| !c.is_ascii_alphanumeric() && c != '-')
            .filter(|word| !word.is_empty())
            .collect();
        for (index, word) in words.iter().enumerate() {
            if !matches!(*word, "run" | "rerun" | "re-run" | "execute") {
                continue;
            }
            let tail = &words[index + 1..];
            let Some(test) = tail.iter().take(6).position(|part| {
                matches!(*part, "test" | "tests" | "--test" | "pytest" | "unittest")
            }) else {
                continue;
            };
            if words[index.saturating_sub(4)..index]
                .iter()
                .chain(&tail[..test])
                .any(|part| {
                    matches!(
                        *part,
                        "not" | "never" | "without" | "avoid" | "skip" | "how" | "whether"
                    )
                })
            {
                return false;
            }
            requested = true;
        }
    }
    requested
}

#[test]
fn verification_review_requires_an_explicit_test_request() {
    let mut request: ProviderChatRequest = serde_json::from_value(serde_json::json!({
        "sessionId":"fixture", "providerId":"ollama", "workspacePath":"/fixture", "message":""
    }))
    .unwrap();
    for (message, expected) in [
        (
            "Fix the workspace code. Then run node --test sum.test.mjs.",
            true,
        ),
        (
            "Please rerun the unit tests after applying the patch.",
            true,
        ),
        ("Add a regression test and wait for review.", false),
        ("Fix the code, but don't run npm test.", false),
        ("Run lint, not the tests.", false),
        ("Show me how to run the tests.", false),
    ] {
        request.message = message.into();
        assert_eq!(requests_workspace_test(&request), expected, "{message}");
    }
    request.message = "Run cargo test after completing the changes.".into();
    request.mode = ChatMode::Plan;
    assert!(!requests_workspace_test(&request));
}

pub(crate) fn review_before_requested_test(
    host: &dyn RunnerHost,
    session_id: &str,
    batch: &[(CapabilityId, serde_json::Value)],
    results: &mut [CapabilityResponse],
    available: &mut bool,
) -> anyhow::Result<bool> {
    if !*available {
        return Ok(false);
    }
    let edits = batch
        .iter()
        .zip(results.iter())
        .enumerate()
        .filter(|(_, ((id, _), _))| is_workspace_edit(*id));
    let mut pending = false;
    for (index, ((_, arguments), response)) in edits {
        match (
            response.status,
            response
                .result
                .as_ref()
                .and_then(|result| result.data["status"].as_str()),
        ) {
            (CapabilityStatus::Completed, Some("pending")) => {
                let root = arguments["rootId"].as_str();
                if batch[index + 1..].iter().any(|(id, args)| {
                    roots_may_match(root, args["rootId"].as_str()) && is_workspace_test(*id, args)
                }) {
                    // A test ordered after this edit already had a chance to
                    // await its review. A baseline test cannot satisfy it.
                    return Ok(false);
                }
                pending = true;
            }
            (CapabilityStatus::Completed, Some("applied")) => {}
            _ => return Ok(false),
        }
    }
    if !pending {
        return Ok(false);
    }
    *available = false;
    host.resolve_workspace_edit_reviews(session_id, results)?;
    Ok(batch
        .iter()
        .zip(results.iter())
        .filter(|((id, _), _)| is_workspace_edit(*id))
        .all(|(_, response)| {
            response
                .result
                .as_ref()
                .is_some_and(|result| result.data["applied"] == true)
        }))
}

#[test]
fn rejected_edit_defers_verification_for_the_same_or_implicit_root() {
    use serde_json::json;
    let mut edits = RejectedWorkspaceEdits::default();
    let command = json!({"rootId":"app","program":"node","args":["--test","sum.test.mjs"]});
    let reply = |edits: &RejectedWorkspaceEdits, args: &serde_json::Value| {
        edits
            .test_reply(
                CapabilityId::WorkspaceRunCommand,
                args,
                "gyro_workspace_run_command",
                Some("test-id"),
            )
            .unwrap()
    };
    assert!(reply(&edits, &command).is_none());
    edits.record(0, "gyro_workspace_read", &json!({"rootId":"app"}), false);
    assert!(reply(&edits, &command).is_none());
    edits.record(
        0,
        COMPACT_INVOKE,
        &json!({"name":"gyro_workspace_edit","arguments":{"rootId":"app"}}),
        true,
    );
    let blocked = reply(&edits, &command).unwrap();
    assert_eq!(blocked["tool_call_id"], "test-id");
    let result: serde_json::Value =
        serde_json::from_str(blocked["content"].as_str().unwrap()).unwrap();
    assert_eq!(result["error"]["code"], "verification-not-run");
    assert!(reply(
        &edits,
        &json!({"rootId":"other","program":"node","args":["--test"]})
    )
    .is_none());
    assert!(reply(
        &edits,
        &json!({"rootId":"app","program":"node","args":["--version"]})
    )
    .is_none());
    assert!(edits
        .test_reply(
            CapabilityId::WorkspaceRunTest,
            &json!({"taskId":"test"}),
            "gyro_workspace_run_test",
            None
        )
        .unwrap()
        .is_some());
    edits.record(
        0,
        "gyro_workspace_propose_edit",
        &json!("malformed input"),
        false,
    );
    assert!(reply(
        &edits,
        &json!({"rootId":"other","program":"node","args":["--test"]})
    )
    .is_some());
}

#[test]
fn missing_edit_path_feedback_requires_one_earlier_user_named_file_in_the_same_root() {
    use serde_json::json;
    let mut rejected = RejectedWorkspaceEdits::default();
    rejected.record(
        2,
        "gyro_workspace_edit",
        &json!({"rootId":"app","oldString":"before","newString":"after"}),
        false,
    );
    let observed_read = |path: &str| {
        CapabilityResponse::completed(
            "fixture",
            crate::CapabilityResult {
                call_id: Uuid::new_v4(),
                capability_id: CapabilityId::WorkspaceRead,
                summary: "Read file".into(),
                data: json!({"path":path}),
                resource: None,
            },
        )
    };
    let primary = observed_read("src/main.mjs");
    let alternate = observed_read("src/other.mjs");
    let app = json!({"rootId":"app"});
    let other = json!({"rootId":"other"});
    let correction =
        |message, observations: Vec<(usize, &serde_json::Value, &CapabilityResponse)>| {
            let mut replies = vec![
                None,
                None,
                Some(json!({"role":"tool","content":"Missing path"})),
            ];
            rejected.add_confirmed_path_feedback(message, &mut replies, observations.into_iter());
            replies[2].as_ref().unwrap()["content"]
                .as_str()
                .unwrap()
                .to_owned()
        };
    assert!(correction("Edit src/main.mjs.", vec![(0, &app, &primary)])
        .contains("path set to \"src/main.mjs\""));
    for (message, observations) in [
        ("Edit src/main.mjs.backup.", vec![(0, &app, &primary)]),
        ("Edit /src/main.mjs.", vec![(0, &app, &primary)]),
        ("Edit src/main.mjs.", vec![(0, &other, &primary)]),
        ("Edit src/main.mjs.", vec![(3, &app, &primary)]),
        (
            "Edit src/main.mjs and src/other.mjs.",
            vec![(0, &app, &primary), (1, &app, &alternate)],
        ),
    ] {
        assert_eq!(correction(message, observations), "Missing path");
    }
}

pub fn model_tools(
    catalog: &dyn ToolCatalog,
    mode: CapabilityRunMode,
    allow_delegation: bool,
) -> Vec<serde_json::Value> {
    model_tools_for(catalog, mode, allow_delegation, &efficiency_config())
}

pub const RETAINED_CATALOG: &str = "Gyro retained tool schemas (local definitions): ";

/// Turn-local schemas only. No user arguments or tool output enter receipts.
#[derive(Default)]
pub struct CatalogMemory {
    pub schemas: std::collections::BTreeMap<String, serde_json::Value>,
    pub overflow: bool,
    compacted: bool,
}

impl CatalogMemory {
    pub fn observe(&mut self, response: &CapabilityResponse) {
        if let Some(result) = response
            .result
            .as_ref()
            .filter(|r| r.capability_id == CapabilityId::ToolCatalog)
        {
            self.page(&result.data);
        }
    }
    pub fn page(&mut self, page: &serde_json::Value) {
        if self.overflow {
            return;
        }
        let Some(entries) = page["tools"].as_array() else {
            return;
        };
        let mut repeated = false;
        for entry in entries {
            let Some(name) = entry["name"].as_str() else {
                continue;
            };
            repeated |= self.compacted && self.schemas.contains_key(name);
            self.schemas.insert(name.into(), entry.clone());
        }
        if repeated {
            crate::provider_observation::efficiency_event(|e| {
                e.catalog_rediscoveries = e.catalog_rediscoveries.saturating_add(1)
            });
        }
        if self.appendix().len() > crate::capabilities::MAX_CAPABILITY_RESULT_BYTES {
            self.overflow = true;
            self.schemas.clear();
        }
    }
    fn appendix(&self) -> String {
        format!(
            "{RETAINED_CATALOG}{}",
            serde_json::to_string(&self.schemas.values().collect::<Vec<_>>()).unwrap_or_default()
        )
    }
    pub fn after_compaction(&mut self, messages: &mut Vec<serde_json::Value>, retain: bool) {
        self.compacted = true;
        messages.retain(|m| {
            !m["content"]
                .as_str()
                .is_some_and(|s| s.starts_with(RETAINED_CATALOG))
        });
        if retain && !self.overflow && !self.schemas.is_empty() {
            // Insert outside tool call/result pairs; never replace the system/user head.
            messages.insert(
                2,
                serde_json::json!({"role":"user", "content":self.appendix()}),
            );
        }
    }
}

pub fn observe_response(response: &CapabilityResponse, spill_requested: bool) {
    crate::provider_observation::efficiency_event(|e| {
        if spill_requested && response.status != CapabilityStatus::Completed {
            e.spill_failures = e.spill_failures.saturating_add(1);
        }
        if let Some(result) = &response.result {
            if result.capability_id == CapabilityId::WorkspaceRead
                && result.data["source"] == "spill"
            {
                e.spill_recoveries = e.spill_recoveries.saturating_add(1);
            }
        }
        let progress_action = response
            .error
            .as_ref()
            .and_then(|error| error.progress_action)
            .or_else(
                || match response.result.as_ref()?.data["progressAction"].as_str() {
                    Some("correct") => Some(Decision::Correct),
                    Some("pause") => Some(Decision::Pause),
                    _ => None,
                },
            );
        match progress_action {
            Some(Decision::Correct) => {
                e.repeated_call_notices = e.repeated_call_notices.saturating_add(1)
            }
            Some(Decision::Pause) => {
                e.repeated_call_pauses = e.repeated_call_pauses.saturating_add(1)
            }
            _ => {}
        }
    });
}

/// Stop an unchanged retry after the broker has already warned about the same
/// invalid path. Count generations here so a parallel tool batch can finish.
pub(crate) fn repeated_rejected_path(
    warned: &mut Option<(CapabilityId, serde_json::Value)>,
    single_call: bool,
    calls: &[(CapabilityId, serde_json::Value)],
    responses: &[CapabilityResponse],
) -> bool {
    let previous = warned.take();
    let (true, [call], [response]) = (single_call, calls, responses) else {
        return false;
    };
    let Some(error) = response.error.as_ref().filter(|error| {
        response.status == CapabilityStatus::Failed
            && error.code == crate::efficiency::progress::OUTSIDE_WORKSPACE_INSPECTION_PATH
    }) else {
        return false;
    };
    if previous.as_ref() == Some(call) {
        crate::provider_observation::efficiency_event(|events| {
            events.repeated_call_pauses = events.repeated_call_pauses.saturating_add(1);
        });
        return true;
    }
    if error.progress_action == Some(Decision::Correct) {
        *warned = Some(call.clone());
    }
    false
}

/// A compatibility action dispatches one tool. Apply the same correction stop
/// as a one-tool native batch without copying arguments for unrelated tools.
pub(crate) fn invoke_compatibility_tool(
    host: &dyn RunnerHost,
    session_id: &str,
    id: CapabilityId,
    arguments: serde_json::Value,
    warned: &mut Option<(CapabilityId, serde_json::Value)>,
) -> anyhow::Result<CapabilityResponse> {
    let attempt = ((independent_read(id) || id == CapabilityId::WorkspaceReadEditor)
        && arguments["path"]
            .as_str()
            .is_some_and(|path| std::path::Path::new(path).is_absolute()))
    .then(|| (id, arguments.clone()));
    let result = invoke_run_capability(host, session_id, id, arguments)?;
    if repeated_rejected_path(
        warned,
        true,
        attempt.as_slice(),
        std::slice::from_ref(&result),
    ) {
        anyhow::bail!("{PROVIDER_STOP_MARKER}: repeated unchanged tool results after a workspace path correction");
    }
    Ok(result)
}

#[test]
fn unchanged_rejected_path_stops_only_after_a_single_call_correction() {
    use serde_json::json;

    let request = (CapabilityId::WorkspaceRead, json!({"path":"/src/main.rs"}));
    let one = std::slice::from_ref(&request);
    let failure = CapabilityResponse::failed(
        "test",
        Uuid::nil(),
        crate::efficiency::progress::OUTSIDE_WORKSPACE_INSPECTION_PATH,
        "Invalid absolute path",
    );
    let mut correction = failure.clone();
    correction.error.as_mut().unwrap().progress_action = Some(Decision::Correct);
    let failed = std::slice::from_ref(&failure);
    let corrected = std::slice::from_ref(&correction);
    let mut warned = None;

    assert!(!repeated_rejected_path(&mut warned, true, one, failed));
    assert!(!repeated_rejected_path(&mut warned, true, one, corrected));
    assert!(repeated_rejected_path(&mut warned, true, one, failed));
    assert!(!repeated_rejected_path(&mut warned, true, one, failed));

    assert!(!repeated_rejected_path(&mut warned, true, one, corrected));
    let changed = [(CapabilityId::WorkspaceRead, json!({"path":"src/main.rs"}))];
    assert!(!repeated_rejected_path(&mut warned, true, &changed, failed));
    assert!(!repeated_rejected_path(&mut warned, true, one, failed));

    assert!(!repeated_rejected_path(&mut warned, true, one, corrected));
    assert!(!repeated_rejected_path(&mut warned, false, one, failed));
    assert!(!repeated_rejected_path(&mut warned, true, one, failed));
}

pub const COMPACT_INVOKE: &str = "gyro_tool_invoke";

pub const COMPACT_INVOKE_DESCRIPTION: &str =
    "Call a Gyro tool discovered by gyro_tool_catalog. Existing policy and approvals still apply.";

/// Absent means the full list, so panes and older launchers fail closed.
pub const COMPACT_CATALOG_ENV: &str = "GYRO_CAPABILITY_COMPACT_CATALOG";

pub const COMPACT_GUIDANCE: &str = "For tools not in the direct list, call gyro_tool_catalog with a domain prefix or exact tool name, then call gyro_tool_invoke with the discovered name and its arguments object. The same Gyro approval and execution rules apply. Prefixes include gyro_workspace_, gyro_code_, gyro_terminal_, gyro_browser_, gyro_canvas_, gyro_git_, gyro_ide_, gyro_github_, gyro_memory_, gyro_research, gyro_agent_, and gyro_task_. Use gyro_ to browse the full catalog.";

pub const BASELINE_GUIDANCE: &str = "Deferred tools include a compact argument schema (names, types, and limits). Call them directly. Use gyro_tool_catalog with the tool's domain prefix only when an argument is still unclear or a call is rejected as invalid.";

pub fn apply_compact_guidance(system: &mut String) {
    if system.contains(BASELINE_GUIDANCE) {
        *system = system.replace(BASELINE_GUIDANCE, COMPACT_GUIDANCE);
    } else {
        system.push('\n');
        system.push_str(COMPACT_GUIDANCE);
    }
}

pub fn compact_invoke_parameters() -> serde_json::Value {
    serde_json::json!({"type":"object","properties":{
        "name":{"type":"string","description":"Exact discovered Gyro tool name."},
        "arguments":{"type":"object","description":"Arguments matching that tool's catalog schema."}
    },"required":["name","arguments"],"additionalProperties":false})
}

/// Only CLIs whose allowlist and approval handling for a new tool were read.
/// Request-owned routes use `compact_tool_catalog` instead.
pub fn compact_cli_catalog_active(provider_id: &str, config: &crate::efficiency::Config) -> bool {
    config.policies()
        && config.compact_cli_catalog
        && matches!(provider_id, "anthropic" | "openai" | "xai" | "kimi")
}

pub const BATCH_GUIDANCE: &str = "When several read-only lookups are already known, request them together in one response instead of one per response. Do not batch a call that depends on an earlier result, or any edit or command.";

pub fn apply_batch_guidance(system: &mut String) {
    system.push('\n');
    system.push_str(BATCH_GUIDANCE);
}

pub const FULL_CATALOG_FALLBACK_NOTICE: &str = "The compact tool catalog could not be retained or read. All permitted tools are now supplied directly; call them by their own names and schemas. Existing approval rules still apply.";

pub fn restore_catalog_guidance(messages: &mut Vec<serde_json::Value>) {
    messages.retain(|m| {
        !m["content"]
            .as_str()
            .is_some_and(|s| s.starts_with(RETAINED_CATALOG))
    });
    if let Some(system) = messages.first_mut().and_then(|m| m.get_mut("content")) {
        if let Some(text) = system.as_str() {
            *system = text.replace(COMPACT_GUIDANCE, BASELINE_GUIDANCE).into();
        }
    }
}

pub fn catalog_discovery_failed(
    compact: bool,
    id: CapabilityId,
    response: &CapabilityResponse,
) -> bool {
    compact && id == CapabilityId::ToolCatalog && response.status != CapabilityStatus::Completed
}

pub fn full_catalog_config(config: &crate::efficiency::Config) -> crate::efficiency::Config {
    let mut restored = config.clone();
    restored.compact_tool_catalog = false;
    restored
}

pub fn model_tools_for(
    catalog: &dyn ToolCatalog,
    mode: CapabilityRunMode,
    allow_delegation: bool,
    config: &crate::efficiency::Config,
) -> Vec<serde_json::Value> {
    model_tools_from_descriptors(catalog, catalog.descriptors(mode), allow_delegation, config)
}

pub(crate) fn model_tools_from_descriptors(
    catalog: &dyn ToolCatalog,
    descriptors: impl Iterator<Item = &'static crate::CapabilityDescriptor>,
    allow_delegation: bool,
    config: &crate::efficiency::Config,
) -> Vec<serde_json::Value> {
    let compact = config.policies() && config.compact_tool_catalog;
    let mut tools: Vec<serde_json::Value> = descriptors
        .filter(|descriptor| allow_delegation || !delegation_tool(descriptor.id))
        .filter(|descriptor| !compact || inline_tool_schema(descriptor.id))
        .map(|descriptor| {
            let mut tool = serde_json::json!({"type": "function"});
            tool["function"] = advertised_tool_definition(catalog, descriptor, "parameters");
            tool
        })
        .collect();
    if compact
        && tools
            .iter()
            .any(|tool| tool["function"]["name"] == "gyro_tool_catalog")
    {
        tools.push(serde_json::json!({"type":"function","function":{
            "name": COMPACT_INVOKE,
            "description": COMPACT_INVOKE_DESCRIPTION,
            "parameters": compact_invoke_parameters(),
        }}));
    }
    if config.policies() && config.cache_assembly {
        crate::efficiency::context::stable_tools(&mut tools);
    }
    tools
}

/// The list a CLI's capability server serves. It shortens the same way
/// `model_tools_for` does, and keeps the descriptor order otherwise.
pub fn mcp_tools_for(
    catalog: &dyn ToolCatalog,
    mode: CapabilityRunMode,
    allow_delegation: bool,
    compact: bool,
) -> Vec<serde_json::Value> {
    let mut tools: Vec<serde_json::Value> = catalog
        .descriptors(mode)
        .filter(|descriptor| allow_delegation || !delegation_tool(descriptor.id))
        .filter(|descriptor| !compact || inline_tool_schema(descriptor.id))
        .map(|descriptor| advertised_tool_definition(catalog, descriptor, "inputSchema"))
        .collect();
    if compact && tools.iter().any(|tool| tool["name"] == "gyro_tool_catalog") {
        tools.push(serde_json::json!({
            "name": COMPACT_INVOKE,
            "description": COMPACT_INVOKE_DESCRIPTION,
            "inputSchema": compact_invoke_parameters(),
        }));
    }
    tools
}

/// Resolve the experimental wrapper only to a capability currently advertised
/// for this mode and delegation posture. The actual broker remains responsible
/// for all workspace, approval, and mutation policy decisions.
pub fn resolve_tool_call(
    catalog: &dyn ToolCatalog,
    name: &str,
    arguments: &serde_json::Value,
    mode: CapabilityRunMode,
    allow_delegation: bool,
    compact: bool,
) -> Result<(CapabilityId, serde_json::Value), String> {
    resolve_tool_call_ref(catalog, name, arguments, mode, allow_delegation, compact)
        .map(|(id, arguments)| (id, arguments.clone()))
}

fn resolve_tool_call_ref<'a>(
    catalog: &dyn ToolCatalog,
    name: &str,
    arguments: &'a serde_json::Value,
    mode: CapabilityRunMode,
    allow_delegation: bool,
    compact: bool,
) -> Result<(CapabilityId, &'a serde_json::Value), String> {
    let (actual_name, actual_arguments) = if name == COMPACT_INVOKE {
        if !compact {
            return Err("Tool is not available in this run. No action was executed.".into());
        }
        let object = arguments
            .as_object()
            .ok_or("Tool arguments must be an object. No action was executed.")?;
        if object.len() != 2 || !object.contains_key("name") || !object.contains_key("arguments") {
            return Err("Provide only name and arguments. No action was executed.".into());
        }
        let target = object["name"]
            .as_str()
            .filter(|s| !s.is_empty() && s.len() <= 128)
            .ok_or("Provide the exact discovered tool name. No action was executed.")?;
        (target, &object["arguments"])
    } else {
        (name, arguments)
    };
    let id = provider_reliability::validate_tool_call(catalog, actual_name, actual_arguments)?;
    if compact
        && (!catalog.descriptors(mode).any(|d| d.id == id)
            || (!allow_delegation && delegation_tool(id))
            || (name != COMPACT_INVOKE && !inline_tool_schema(id)))
    {
        return Err("This tool is not offered in the current mode. Discover permitted tools with gyro_tool_catalog. No action was executed.".into());
    }
    Ok((id, actual_arguments))
}

pub fn prepare_routed_tool_call(
    catalog: &dyn ToolCatalog,
    messages: &mut Vec<serde_json::Value>,
    name: &str,
    arguments: &serde_json::Value,
    call_id: Option<&str>,
    mode: CapabilityRunMode,
    allow_delegation: bool,
    compact: bool,
) -> Option<(CapabilityId, serde_json::Value)> {
    prepare_routed_tool_call_ref(
        catalog,
        messages,
        name,
        arguments,
        call_id,
        mode,
        allow_delegation,
        compact,
    )
    .map(|(id, arguments)| (id, arguments.clone()))
}

pub(super) fn prepare_routed_tool_call_ref<'a>(
    catalog: &dyn ToolCatalog,
    messages: &mut Vec<serde_json::Value>,
    name: &str,
    arguments: &'a serde_json::Value,
    call_id: Option<&str>,
    mode: CapabilityRunMode,
    allow_delegation: bool,
    compact: bool,
) -> Option<(CapabilityId, &'a serde_json::Value)> {
    match resolve_tool_call_ref(catalog, name, arguments, mode, allow_delegation, compact) {
        Ok(result) => Some(result),
        Err(error) => {
            let mut reply = serde_json::json!({"role":"tool", "content":error});
            if let Some(id) = call_id {
                reply["tool_call_id"] = id.into();
            } else {
                reply["tool_name"] = name.into();
            }
            messages.push(reply);
            None
        }
    }
}

/// Count a schema-valid request on the provider thread before batching.
/// A later broker denial or failed earlier read may prevent execution; these
/// counts are requests, not evidence that an action happened.
pub fn observe_tool(id: CapabilityId) {
    if id == CapabilityId::ToolCatalog {
        crate::provider_observation::efficiency_event(|e| {
            e.catalog_discoveries = e.catalog_discoveries.saturating_add(1)
        });
    }
    let name = id.provider_tool_name();
    let class = if matches!(
        id,
        CapabilityId::WorkspaceRead
            | CapabilityId::WorkspaceReadRange
            | CapabilityId::WorkspaceReadEditor
    ) {
        "workspace-read"
    } else if id == CapabilityId::WorkspaceSearch {
        "workspace-search"
    } else if id == CapabilityId::WorkspaceList {
        "workspace-list"
    } else if matches!(
        id,
        CapabilityId::WorkspaceEdit | CapabilityId::WorkspaceProposeEdit
    ) || matches!(
        crate::capability_descriptor(id).class,
        CapabilityClass::WorkspaceWrite
    ) {
        "workspace-write"
    } else if name.starts_with("gyro_terminal_") {
        "terminal"
    } else if name.starts_with("gyro_browser_") {
        "browser"
    } else if name.starts_with("gyro_git_")
        || name.starts_with("gyro_workspace_git_")
        || name.starts_with("gyro_github_")
    {
        "git"
    } else if name.starts_with("gyro_web_") {
        "web"
    } else if name.starts_with("gyro_code_") {
        "code"
    } else if name.starts_with("gyro_agent_") || name.starts_with("gyro_research") {
        "agent"
    } else if name.starts_with("gyro_memory_") {
        "memory"
    } else {
        "other"
    };
    crate::provider_observation::observe_tool_class(class);
}

pub fn append_ordered_tool_messages(
    messages: &mut Vec<serde_json::Value>,
    replies: Vec<Option<serde_json::Value>>,
) -> anyhow::Result<()> {
    let mut replies = replies
        .into_iter()
        .enumerate()
        .map(|(index, reply)| {
            reply.ok_or_else(|| anyhow::anyhow!("missing tool reply at slot {index}"))
        })
        .collect::<anyhow::Result<Vec<_>>>()?;
    // Context pressure is estimated before the next provider request is
    // prepared. Fold the fresh replies here so duplicates cannot trigger
    // compaction or consume the retained tail budget.
    let saved = crate::efficiency::context::compact_duplicate_reads(&mut replies);
    if saved > 0 {
        crate::provider_observation::retired_context(saved);
    }
    messages.extend(replies);
    Ok(())
}

pub fn inline_tool_schema(id: CapabilityId) -> bool {
    matches!(
        id,
        CapabilityId::WorkspaceContext
            | CapabilityId::WorkspaceList
            | CapabilityId::WorkspaceSearch
            | CapabilityId::WorkspaceRead
            | CapabilityId::WorkspaceReadRange
            | CapabilityId::WorkspaceEdit
            | CapabilityId::WorkspaceProposeEdit
            | CapabilityId::TerminalOpen
            | CapabilityId::TerminalRead
            | CapabilityId::TerminalWait
            | CapabilityId::WebFetch
            | CapabilityId::WebSearch
            | CapabilityId::ToolCatalog
    )
}

pub fn catalog_prefix(id: CapabilityId) -> &'static str {
    let name = id.provider_tool_name();
    [
        "gyro_workspace_",
        "gyro_code_",
        "gyro_terminal_",
        "gyro_browser_",
        "gyro_canvas_",
        "gyro_git_",
        "gyro_ide_",
        "gyro_github_",
        "gyro_memory_",
        "gyro_research_",
        "gyro_agent_",
    ]
    .into_iter()
    .find(|prefix| name.starts_with(prefix))
    .unwrap_or("gyro_")
}

/// What the always-on tool list says.
///
/// Inlined tools keep their full description, because the model calls them
/// without a catalog page. Deferred tools keep the first sentence: enough to
/// choose the tool. The catalog page still carries the rest, and that page is
/// left in the request so the model does not pay a round trip to load it again.
pub fn advertised_description(id: CapabilityId, full: &'static str) -> &'static str {
    if inline_tool_schema(id) {
        full
    } else {
        first_sentence(full)
    }
}

/// The first sentence, so a deferred tool does not carry its whole manual on
/// every request. Abbreviations such as "e.g." are not sentence ends.
pub fn first_sentence(text: &str) -> &str {
    let bytes = text.as_bytes();
    let mut start = 0;
    while let Some(relative) = text[start..].find(['.', '!', '?']) {
        let index = start + relative;
        let next = bytes.get(index + 1).copied();
        let boundary = next.is_none_or(|byte| byte.is_ascii_whitespace());
        let previous_word_short = text[..index]
            .rsplit(|character: char| character.is_whitespace())
            .next()
            .is_some_and(|word| word.len() <= 2);
        if boundary && !previous_word_short {
            return &text[..=index];
        }
        start = index + 1;
    }
    text
}

pub fn advertised_tool_parameters(
    catalog: &dyn ToolCatalog,
    id: CapabilityId,
) -> serde_json::Value {
    // Deferred tools keep concise argument guidance so they are callable
    // without a discovery round. Catalog pages carry the full documentation.
    catalog
        .advertised_schema_ref(id, !inline_tool_schema(id))
        .into_owned()
}

fn advertised_tool_definition(
    catalog: &dyn ToolCatalog,
    descriptor: &crate::CapabilityDescriptor,
    schema_field: &str,
) -> serde_json::Value {
    let id = descriptor.id;
    let mut definition = serde_json::json!({
        "name": id.provider_tool_name(),
        "description": advertised_description(id, descriptor.description),
    });
    // Moving the owned schema into the object avoids serializing its JSON
    // tree back into another Value through the json! macro.
    definition[schema_field] = advertised_tool_parameters(catalog, id);
    definition
}

/// Keep the first sentence of schema documentation, without changing validation
/// or literal data such as defaults and enum values. Only recurse into schema
/// locations: a property named "description" is an argument, not documentation.
pub fn compact_parameter_schema(value: &serde_json::Value) -> serde_json::Value {
    let Some(map) = value.as_object() else {
        return value.clone();
    };
    let mut compact = serde_json::Map::new();
    for (key, child) in map {
        let shortened = match key.as_str() {
            "description" if child.is_string() => {
                serde_json::Value::String(first_sentence(child.as_str().unwrap()).to_string())
            }
            "properties" | "patternProperties" | "$defs" | "definitions" | "dependentSchemas" => {
                if let Some(schemas) = child.as_object() {
                    serde_json::Value::Object(
                        schemas
                            .iter()
                            .map(|(name, schema)| (name.clone(), compact_parameter_schema(schema)))
                            .collect(),
                    )
                } else {
                    child.clone()
                }
            }
            "allOf" | "anyOf" | "oneOf" | "prefixItems" | "items" if child.is_array() => {
                serde_json::Value::Array(
                    child
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(compact_parameter_schema)
                        .collect(),
                )
            }
            "items"
            | "additionalItems"
            | "additionalProperties"
            | "unevaluatedProperties"
            | "unevaluatedItems"
            | "contains"
            | "propertyNames"
            | "not"
            | "if"
            | "then"
            | "else" => compact_parameter_schema(child),
            _ => child.clone(),
        };
        compact.insert(key.clone(), shortened);
    }
    serde_json::Value::Object(compact)
}

pub const SPILL_TEXT_FIELDS: &[&str] = &["content", "stdout", "stderr", "output", "text"];

fn spill_minimum(window: Option<usize>) -> usize {
    use crate::efficiency::spill;
    window.map_or(spill::SPILL_MIN_BYTES, |bytes| {
        bytes.clamp(spill::FRESH_READ_MIN_BYTES, spill::FRESH_READ_MAX_BYTES) + 1
    })
}

fn is_paged_spill_read(capability: &str, data: &serde_json::Value) -> bool {
    matches!(
        capability,
        "workspace.read" | "workspace.read_range" | "workspace.read_editor"
    ) && data["source"] == "spill"
}

fn is_explicit_text_page(data: &serde_json::Value, field: &str) -> bool {
    let window = match field {
        "output" => "outputWindow",
        "stdout" => "stdoutWindow",
        "stderr" => "stderrWindow",
        "text" => "textWindow",
        _ => return false,
    };
    data[window]["requestedOffset"].is_u64()
}

fn spills_terminal_pane(capability: &str, data: &serde_json::Value) -> bool {
    matches!(
        capability,
        "terminal.open" | "terminal.read" | "terminal.wait" | "terminal.input" | "terminal.stop"
    ) && !is_explicit_text_page(data, "output")
}

fn spillable_text<'a>(data: &'a serde_json::Value, field: &str, minimum: usize) -> Option<&'a str> {
    data[field]
        .as_str()
        .filter(|text| text.len() >= minimum && !is_explicit_text_page(data, field))
}

fn may_spill_result(capability: &str, data: &serde_json::Value, minimum: usize) -> bool {
    !is_paged_spill_read(capability, data)
        && (SPILL_TEXT_FIELDS
            .iter()
            .any(|field| spillable_text(data, field, minimum).is_some())
            || (spills_terminal_pane(capability, data)
                && data
                    .get("pane")
                    .is_some_and(|pane| may_spill_result(capability, pane, minimum))))
}

fn model_spill_window(
    config: &crate::efficiency::Config,
    capability: &str,
    exact_workspace_page: bool,
) -> Option<usize> {
    let normal = config.fresh_read_window(capability)?;
    // Only the default read window yields to a caller's explicit page budget.
    // A saved inline window and the disabled policy retain their precedence.
    Some(
        if exact_workspace_page && config.fresh_read_inline_bytes == 0 {
            crate::efficiency::spill::FRESH_READ_MAX_BYTES
        } else {
            normal
        },
    )
}

/// Replace oversized string fields with a head/tail preview and a spill:// address.
/// A failed persist keeps the original text. Errors and image bytes are not passed here.
pub fn spill_result_data(
    capability: &str,
    tool: &str,
    data: &mut serde_json::Value,
    exact_workspace_page: bool,
) {
    // The default minimum is below every configured fresh-read window.
    if !may_spill_result(capability, data, spill_minimum(None)) {
        return;
    }
    let window = model_spill_window(&efficiency_config(), capability, exact_workspace_page);
    spill_result_data_within(capability, tool, data, window);
}

/// [`spill_result_data`] with the fresh-read window already resolved.
pub fn spill_result_data_within(
    capability: &str,
    tool: &str,
    data: &mut serde_json::Value,
    window: Option<usize>,
) {
    use crate::efficiency::spill;
    // A recovery read is already paged at the tool boundary. Re-spilling it
    // hides the requested middle and leaves offsets describing bytes the model
    // never received, causing recursive recovery calls or skipped evidence.
    if is_paged_spill_read(capability, data) {
        return;
    }
    // Terminal snapshots nest their output under pane, unlike command results.
    // Apply the same recoverable preview there; keep status, paging and revision
    // fields intact. Explicit output pages already fit the observation budget.
    if spills_terminal_pane(capability, data) {
        if let Some(pane) = data.get_mut("pane").filter(|pane| pane.is_object()) {
            spill_result_data_within(capability, tool, pane, window);
        }
    }
    let min_bytes = spill_minimum(window);
    for &field in SPILL_TEXT_FIELDS {
        let Some(text) = spillable_text(data, field, min_bytes) else {
            continue;
        };
        let preview = match window {
            Some(bytes) => spill::preview_within(capability, tool, text, bytes),
            None => spill::preview(capability, tool, text),
        };
        if preview.address.is_empty() {
            continue;
        }
        if !spill::persist(&preview.address, text) {
            crate::provider_observation::efficiency_event(|e| {
                e.spill_failures = e.spill_failures.saturating_add(1)
            });
            continue;
        }
        data[field] = serde_json::Value::String(preview.text);
    }
}

/// Native tools get the same single corrective retry as the JSON bridge.
/// Execution failures are observed results; only an all-invalid name/schema
/// batch spends this recovery budget.
pub fn check_native_tool_recovery(
    valid_calls: usize,
    malformed_responses: &mut usize,
) -> anyhow::Result<()> {
    if valid_calls > 0 {
        *malformed_responses = 0;
        return Ok(());
    }
    *malformed_responses += 1;
    anyhow::ensure!(
        *malformed_responses <= 1,
        "The model returned only invalid Gyro tool calls after one corrective retry; no invalid actions were executed. Check the tool names and arguments before continuing."
    );
    Ok(())
}

/// Annotate known outcomes without changing tool status, resource ownership, or evidence.
pub fn add_recovery_feedback(response: &mut CapabilityResponse) {
    if let Some(error) = response.error.as_mut() {
        if response.status == CapabilityStatus::Failed && error.code == "stale-edit-base" {
            error.message = crate::sanitize_capability_summary(&format!(
                "{}. Read the current file or exact affected range, then rebuild the edit against that version.",
                error.message.trim_end_matches('.'),
            ));
        }
        return;
    }
    if response.status != CapabilityStatus::Completed {
        return;
    }
    let Some(result) = response.result.as_mut() else {
        return;
    };
    let Some(resource) = result.resource.as_ref() else {
        return;
    };
    let data = &result.data;
    let hint = match (result.capability_id, resource.kind.as_str()) {
        (
            CapabilityId::TerminalOpen
            | CapabilityId::TerminalRead
            | CapabilityId::TerminalWait
            | CapabilityId::WorkspaceRunTask
            | CapabilityId::WorkspaceRunTest,
            "terminal",
        ) if data["pane"]["status"] == "running" => Some(if data["pane"]["outputCursor"].is_object() {
            " Wait with gyro_terminal_wait using resource.id as resourceId and pane.outputCursor as knownOutputCursor."
        } else {
            " Wait with gyro_terminal_wait using resource.id as resourceId."
        }),
        (CapabilityId::TerminalOpen | CapabilityId::TerminalRead | CapabilityId::TerminalWait, "terminal")
            if data["completed"] == true && data["exitCode"].as_i64().is_some_and(|code| code != 0) =>
        {
            Some(" Inspect the failure in pane.output. If needed, page it with gyro_terminal_read using outputOffset.")
        }
        (CapabilityId::WorkspaceRunTask | CapabilityId::WorkspaceRunTest | CapabilityId::WorkspaceRunCommand, "output")
            if data["status"] == "timed-out"
                || (data["exitCode"].as_i64().is_some_and(|code| code != 0)
                    && data["blockedDestinations"].as_array().is_none_or(Vec::is_empty)) =>
        {
            Some(" Read the failure list first. Page a spill address for the omitted log.")
        }
        _ => None,
    };
    if let Some(hint) = hint.filter(|hint| !result.summary.ends_with(hint)) {
        result.summary = crate::sanitize_capability_summary(&format!("{}{hint}", result.summary));
    }
}

#[test]
fn harness_feedback_preserves_evidence_and_respects_denials() {
    use crate::capabilities::CapabilityResult;
    use serde_json::json;

    let mut response = CapabilityResponse::completed(
        "test",
        CapabilityResult {
            call_id: Uuid::nil(),
            capability_id: CapabilityId::TerminalOpen,
            summary: "Running".into(),
            data: json!({"pane":{"status":"running","outputCursor":{"start":0,"end":4,"generation":"a"}}}),
            resource: Some(CapabilityResourceRef {
                id: "terminal:owned".into(),
                kind: "terminal".into(),
                label: "Command".into(),
            }),
        },
    );
    let original = response.result.as_ref().unwrap().clone();
    add_recovery_feedback(&mut response);
    add_recovery_feedback(&mut response);
    let result = response.result.unwrap();
    assert_eq!(result.data, original.data);
    assert_eq!(result.resource.unwrap().id, "terminal:owned");
    assert_eq!(result.summary.matches("gyro_terminal_wait").count(), 1);
    assert!(result.summary.contains("knownOutputCursor"));

    let mut denied = CapabilityResponse::failed("test", Uuid::nil(), "denied", "Approval denied");
    let original = denied.clone();
    add_recovery_feedback(&mut denied);
    assert_eq!(denied, original);
    let mut cancelled = CapabilityResponse::failed("test", Uuid::nil(), "cancelled", "Cancelled");
    let original = cancelled.clone();
    add_recovery_feedback(&mut cancelled);
    assert_eq!(cancelled, original);
    let mut stale = CapabilityResponse::failed("test", Uuid::nil(), "stale-edit-base", "Stale");
    add_recovery_feedback(&mut stale);
    assert!(model_response_text(&stale)
        .unwrap()
        .contains("exact affected range"));
}

const FAILURE_LIST_HINT: &str = " Read the failure list first.";
const FAILURE_SPILL_HINT: &str = " Page a spill address for the omitted log.";
const FAILURE_LIST_LIMIT: usize = 5;
const FAILURE_LIST_BYTES: usize = 2_000;

fn is_execution_capability(capability: &str) -> bool {
    matches!(
        capability,
        "workspace.run_command"
            | "workspace.run_task"
            | "workspace.run_test"
            | "workspace.read_output"
            | "terminal.open"
            | "terminal.read"
            | "terminal.wait"
            | "terminal.input"
            | "terminal.stop"
    )
}

fn execution_streams(data: &serde_json::Value) -> (&str, &str) {
    let stdout = data["stdout"].as_str().unwrap_or("");
    let stderr = data["stderr"].as_str().unwrap_or("");
    if !stdout.is_empty() || !stderr.is_empty() {
        return (stdout, stderr);
    }
    (
        data["pane"]["output"]
            .as_str()
            .or_else(|| data["output"].as_str())
            .unwrap_or(""),
        "",
    )
}

fn execution_is_failing(data: &serde_json::Value) -> Option<(Option<i64>, bool)> {
    let timed_out = data["status"] == "timed-out" || data["pane"]["status"] == "timed-out";
    let failed = data["status"] == "failed" || data["pane"]["status"] == "failed";
    let exit = data["exitCode"].as_i64();
    (timed_out || failed || exit.is_some_and(|code| code != 0)).then_some((exit, timed_out))
}

fn cite_failure_line(message: &str) -> Option<String> {
    let line = message
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty() && !line.starts_with("----") && *line != "failures:")?;
    let end = line.floor_char_boundary(160.min(line.len()));
    let line = &line[..end];
    (line.len() >= 12).then(|| line.to_owned())
}

fn bound_failure_list(failures: Vec<serde_json::Value>) -> serde_json::Value {
    let mut kept = Vec::new();
    let mut used = 0usize;
    for mut failure in failures.into_iter().take(FAILURE_LIST_LIMIT) {
        if let Some(message) = failure.get("message").and_then(serde_json::Value::as_str) {
            let remain = FAILURE_LIST_BYTES.saturating_sub(used);
            if remain < 16 {
                break;
            }
            let end = message.floor_char_boundary(remain.min(message.len()));
            let clipped = message[..end].to_owned();
            used += clipped.len();
            failure["message"] = serde_json::Value::String(clipped);
        }
        kept.push(failure);
    }
    serde_json::Value::Array(kept)
}

fn lead_with_outcome(data: &mut serde_json::Value, failures: Option<serde_json::Value>) {
    let Some(object) = data.as_object() else {
        return;
    };
    let mut ordered = serde_json::Map::new();
    for key in ["exitCode", "status"] {
        if let Some(value) = object.get(key) {
            ordered.insert(key.to_string(), value.clone());
        }
    }
    if let Some(failures) = failures {
        ordered.insert("failures".to_string(), failures);
    }
    for (key, value) in object {
        if !ordered.contains_key(key) {
            ordered.insert(key.clone(), value.clone());
        }
    }
    *data = serde_json::Value::Object(ordered);
}

fn spill_failure_field(
    capability: &str,
    tool: &str,
    data: &mut serde_json::Value,
    field: &str,
) -> bool {
    let Some(text) = data.get(field).and_then(serde_json::Value::as_str) else {
        return false;
    };
    // An explicit page already fits the budget; eliding it breaks offset paging.
    if text.len() < crate::efficiency::spill::SPILL_MIN_BYTES || is_explicit_text_page(data, field)
    {
        return false;
    }
    let owned = text.to_owned();
    let preview = crate::efficiency::spill::preview_failure(capability, tool, &owned);
    if preview.address.is_empty() || !crate::efficiency::spill::persist(&preview.address, &owned) {
        return false;
    }
    data[field] = serde_json::Value::String(preview.text);
    true
}

fn spill_failure_tails(capability: &str, tool: &str, data: &mut serde_json::Value) -> bool {
    let mut spilled = false;
    if data.get("pane").is_some_and(serde_json::Value::is_object)
        && !is_explicit_text_page(data, "output")
    {
        let pane = &mut data["pane"];
        spilled |= spill_failure_field(capability, tool, pane, "output");
    }
    for field in ["stdout", "stderr", "output"] {
        spilled |= spill_failure_field(capability, tool, data, field);
    }
    spilled
}

fn execution_text_is_large(data: &serde_json::Value) -> bool {
    let large = |value: &serde_json::Value, field: &str| {
        value
            .get(field)
            .and_then(serde_json::Value::as_str)
            .is_some_and(|text| text.len() >= crate::efficiency::spill::SPILL_MIN_BYTES)
    };
    SPILL_TEXT_FIELDS
        .iter()
        .any(|field| large(data, field) || large(&data["pane"], field))
}

/// Put a failing command's exit and parsed failures ahead of the log.
/// The returned hint is appended to the summary after this borrow ends.
fn promote_failure_evidence(capability: &str, tool: &str, data: &mut serde_json::Value) -> String {
    if !is_execution_capability(capability) {
        return String::new();
    }
    let Some((exit, _)) = execution_is_failing(data) else {
        return String::new();
    };
    let (stdout, stderr) = execution_streams(data);
    let failures = crate::efficiency::evidence::parse(stdout, stderr, exit).and_then(|evidence| {
        if evidence.failures.is_empty() {
            None
        } else {
            Some(bound_failure_list(evidence.failures))
        }
    });
    let recognized = failures.is_some();
    lead_with_outcome(data, failures);
    let spilled = if recognized {
        false
    } else {
        spill_failure_tails(capability, tool, data)
    };
    let mut hint = String::new();
    if recognized {
        hint.push_str(FAILURE_LIST_HINT);
    }
    if spilled || execution_text_is_large(data) {
        hint.push_str(FAILURE_SPILL_HINT);
    }
    hint
}

#[derive(Default)]
pub(crate) struct TurnLedger {
    items: Vec<Unresolved>,
    test_ran: bool,
}

struct Unresolved {
    line: String,
    exit_code: Option<i64>,
    cite: Option<String>,
    /// A later success of the same kind settles it: an edit names its file, a test fails as a test.
    edit: bool,
    test: bool,
}

impl TurnLedger {
    pub(crate) fn note(
        &mut self,
        id: CapabilityId,
        test_command: bool,
        response: &CapabilityResponse,
    ) {
        if is_workspace_edit(id) && response.status == CapabilityStatus::Failed {
            if self.items.len() < 8 {
                let message = response
                    .error
                    .as_ref()
                    .map(|error| error.message.as_str())
                    .unwrap_or("edit failed");
                let cite = cite_failure_line(message);
                self.items.push(Unresolved {
                    line: format!("{} failed: {message}", id.provider_tool_name()),
                    exit_code: None,
                    cite,
                    edit: true,
                    test: false,
                });
            }
            return;
        }
        let Some(result) = response.result.as_ref() else {
            return;
        };
        // A retried edit or a re-run test that now passes is no longer unresolved;
        // keeping it makes the finish check reopen a turn the model already closed.
        if is_workspace_edit(id) {
            if let Some(path) = result.data["path"].as_str().filter(|path| !path.is_empty()) {
                self.items
                    .retain(|item| !(item.edit && item.line.contains(path)));
            }
        }
        if test_command
            && execution_is_failing(&result.data).is_none()
            && result.data["exitCode"] == 0
        {
            self.items.retain(|item| !item.test);
        }
        if test_command
            && (result.data["exitCode"].is_i64()
                || result.data["status"] == "done"
                || result.data["status"] == "timed-out")
        {
            self.test_ran = true;
        }
        if self.items.len() >= 8 || !is_execution_capability(id.as_str()) {
            return;
        }
        let Some((exit, timed_out)) = execution_is_failing(&result.data) else {
            return;
        };
        let (stdout, stderr) = execution_streams(&result.data);
        let cite = crate::efficiency::evidence::parse(stdout, stderr, exit).and_then(|evidence| {
            evidence
                .failures
                .first()
                .and_then(|failure| failure["message"].as_str())
                .and_then(cite_failure_line)
        });
        let name = id.provider_tool_name();
        let line = if timed_out {
            format!("{name} timed out")
        } else if let (Some(code), Some(cite)) = (exit, cite.as_deref()) {
            format!("{name} exited {code}: {cite}")
        } else if let Some(code) = exit {
            format!("{name} exited {code}")
        } else {
            format!("{name} failed")
        };
        self.items.push(Unresolved {
            line,
            exit_code: exit,
            cite,
            edit: false,
            test: test_command,
        });
    }
}

pub(crate) struct FinishCheck<'a> {
    pub mode: ChatMode,
    pub tools_offered: bool,
    pub at_tool_budget: bool,
    pub already_repaired: bool,
    pub test_requested: bool,
    pub ledger: &'a TurnLedger,
    pub reply: &'a str,
}

fn reply_has_exit(reply: &str, code: i64) -> bool {
    let phrases = [format!("exit {code}"), format!("exit code {code}")];
    if phrases.iter().any(|phrase| {
        reply.match_indices(phrase.as_str()).any(|(start, _)| {
            reply[start + phrase.len()..]
                .chars()
                .next()
                .is_none_or(|character| !character.is_ascii_digit())
        })
    }) {
        return true;
    }
    code.abs() >= 10
        && reply
            .split(|character: char| !character.is_ascii_alphanumeric())
            .any(|token| token.eq(code.to_string().as_str()))
}

fn reply_cites(reply: &str, item: &Unresolved) -> bool {
    if item
        .cite
        .as_deref()
        .is_some_and(|cite| !cite.is_empty() && reply.contains(cite))
    {
        return true;
    }
    item.exit_code
        .is_some_and(|code| reply_has_exit(reply, code))
}

/// One repair before a done claim that skips an unresolved result from this turn.
pub(crate) fn finish_repair(check: FinishCheck<'_>) -> Option<String> {
    if check.already_repaired
        || check.at_tool_budget
        || check.mode != ChatMode::Normal
        || !check.tools_offered
    {
        return None;
    }
    let mut lines = Vec::new();
    for item in &check.ledger.items {
        if reply_cites(check.reply, item) {
            continue;
        }
        lines.push(item.line.as_str());
        if lines.len() == 8 {
            break;
        }
    }
    let test_missing = check.test_requested && !check.ledger.test_ran;
    let reply = check.reply.to_ascii_lowercase();
    let test_line = "The requested test did not run.";
    if test_missing
        && !reply.contains("did not run")
        && !reply.contains("not run")
        && !reply.contains("never ran")
    {
        lines.push(test_line);
    }
    if lines.is_empty() {
        return None;
    }
    let mut message = String::from("Before you finish, this turn has an unresolved result.\n");
    for line in lines {
        message.push_str("- ");
        message.push_str(line);
        message.push('\n');
    }
    message.push_str("Repair it or report it as unfinished.");
    Some(message)
}

/// Keep actionable capability evidence in provider context without repeatedly
/// sending the desktop IPC envelope, duplicate call ids, or absent fields.
pub fn model_response_text(response: &CapabilityResponse) -> anyhow::Result<String> {
    encode_model_response(Cow::Borrowed(response), None)
}

pub(crate) fn owned_model_response_text(
    response: CapabilityResponse,
    efficiency: Option<&crate::efficiency::Config>,
) -> anyhow::Result<String> {
    encode_model_response(Cow::Owned(response), efficiency)
}

fn encode_model_response(
    mut response: Cow<'_, CapabilityResponse>,
    efficiency: Option<&crate::efficiency::Config>,
) -> anyhow::Result<String> {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Evidence<'a> {
        capability_id: CapabilityId,
        summary: &'a str,
        data: &'a serde_json::Value,
        #[serde(skip_serializing_if = "Option::is_none")]
        resource: Option<&'a CapabilityResourceRef>,
    }
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Payload<'a> {
        status: CapabilityStatus,
        call_id: Uuid,
        #[serde(skip_serializing_if = "Option::is_none")]
        result: Option<Evidence<'a>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<&'a crate::capabilities::CapabilityError>,
        #[serde(skip_serializing_if = "Option::is_none")]
        compatible: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        schema: Option<&'a str>,
        #[serde(skip_serializing_if = "Option::is_none")]
        app_version: Option<&'a str>,
    }
    // The runners already own their results. A failing command leads with its
    // exit and parsed failures, then the same spill the rest of the result uses.
    if let Some(result) = response.result.as_ref() {
        let capability = result.capability_id.as_str();
        let failing =
            is_execution_capability(capability) && execution_is_failing(&result.data).is_some();
        if failing || may_spill_result(capability, &result.data, spill_minimum(None)) {
            let window = efficiency.map_or_else(
                || {
                    model_spill_window(
                        &efficiency_config(),
                        capability,
                        response.exact_workspace_page,
                    )
                },
                |efficiency| {
                    model_spill_window(efficiency, capability, response.exact_workspace_page)
                },
            );
            let result = response
                .to_mut()
                .result
                .as_mut()
                .expect("result to shorten");
            let capability_id = result.capability_id;
            let tool = capability_id.provider_tool_name();
            let hint = promote_failure_evidence(capability_id.as_str(), tool, &mut result.data);
            if !hint.is_empty() && !result.summary.contains(hint.trim()) {
                result.summary.push_str(&hint);
            }
            if may_spill_result(capability_id.as_str(), &result.data, spill_minimum(window)) {
                spill_result_data_within(capability_id.as_str(), tool, &mut result.data, window);
            }
        }
    }
    let payload = Payload {
        status: response.status,
        call_id: response.call_id,
        result: response.result.as_ref().map(|result| Evidence {
            capability_id: result.capability_id,
            summary: &result.summary,
            data: &result.data,
            resource: result.resource.as_ref(),
        }),
        error: response.error.as_ref(),
        compatible: (!response.compatible).then_some(false),
        schema: (!response.compatible).then_some(response.schema.as_str()),
        app_version: (!response.compatible).then_some(response.app_version.as_str()),
    };
    Ok(serde_json::to_string(&payload)?)
}

pub(super) fn execute_with_reused_tests(
    calls: &[(CapabilityId, serde_json::Value)],
    slots: impl Iterator<Item = usize>,
    instructions: &[&str],
    execute: impl FnOnce(
        &[(CapabilityId, serde_json::Value)],
    ) -> anyhow::Result<Vec<CapabilityResponse>>,
) -> anyhow::Result<Vec<CapabilityResponse>> {
    let mut duplicates = Vec::new();
    let mut previous_slot: Option<usize> = None;
    let mut first = 0;
    for (index, slot) in slots.enumerate() {
        if previous_slot.is_some_and(|previous| previous.checked_add(1) == Some(slot))
            && is_reusable_foreground_test(&calls[index])
            && same_test_with_defaults(&calls[index - 1], &calls[index])
        {
            duplicates.push((index, first));
        } else {
            first = index;
        }
        previous_slot = Some(slot);
    }
    if duplicates.is_empty()
        || instructions
            .iter()
            .any(|message| requests_repeated_tests(message))
    {
        return execute(calls);
    }

    let mut omitted = duplicates.iter().peekable();
    let unique = calls
        .iter()
        .enumerate()
        .filter_map(|(index, call)| {
            if omitted
                .next_if(|(duplicate, _)| *duplicate == index)
                .is_some()
            {
                None
            } else {
                Some(call.clone())
            }
        })
        .collect::<Vec<_>>();
    let mut executed = execute(&unique)?.into_iter();
    let mut omitted = duplicates.into_iter().peekable();
    let mut results = Vec::with_capacity(calls.len());
    for index in 0..calls.len() {
        if let Some((_, first)) = omitted.next_if(|(duplicate, _)| *duplicate == index) {
            results.push(reused_test_response(&results[first]));
        } else {
            results.push(
                executed
                    .next()
                    .ok_or_else(|| anyhow::anyhow!("missing executed test batch result"))?,
            );
        }
    }
    anyhow::ensure!(executed.next().is_none(), "unexpected test batch result");
    Ok(results)
}

fn same_test_with_defaults(
    (left_id, left): &(CapabilityId, serde_json::Value),
    (right_id, right): &(CapabilityId, serde_json::Value),
) -> bool {
    if left_id != right_id {
        return false;
    }
    if left == right {
        return true;
    }
    let (Some(left), Some(right)) = (left.as_object(), right.as_object()) else {
        return false;
    };
    // Execution arguments and output windows must match. Ignore only
    // representations that the workspace broker treats as the same default.
    let matches_arguments =
        |from: &serde_json::Map<String, serde_json::Value>,
         to: &serde_json::Map<String, serde_json::Value>| {
            from.iter().all(|(key, value)| {
                to.get(key) == Some(value)
                    || (is_default_test_argument(*left_id, key, value)
                        && to
                            .get(key)
                            .is_none_or(|other| is_default_test_argument(*left_id, key, other)))
            })
        };
    matches_arguments(left, right) && matches_arguments(right, left)
}

fn is_default_test_argument(id: CapabilityId, key: &str, value: &serde_json::Value) -> bool {
    match (id, key) {
        (_, "maxBytes") => {
            value.is_null()
                || value.as_u64()
                    == Some(crate::capabilities::DEFAULT_WORKSPACE_RESULT_BYTES as u64)
        }
        (CapabilityId::WorkspaceRunTest, "background") => value == false,
        (CapabilityId::WorkspaceRunCommand, "cwd") => value == ".",
        (CapabilityId::WorkspaceRunCommand, "args" | "networkDestinations") => {
            value.as_array().is_some_and(Vec::is_empty)
        }
        _ => false,
    }
}

fn is_reusable_foreground_test((id, arguments): &(CapabilityId, serde_json::Value)) -> bool {
    !arguments["background"].as_bool().unwrap_or(false)
        && arguments["networkDestinations"]
            .as_array()
            .is_none_or(Vec::is_empty)
        && is_workspace_test(*id, arguments)
}

fn requests_repeated_tests(message: &str) -> bool {
    let message = message.to_ascii_lowercase();
    message
        .split(|character: char| !character.is_ascii_alphabetic() && character != '-')
        .any(|word| {
            matches!(
                word,
                "again"
                    | "repeat"
                    | "repeated"
                    | "repeatedly"
                    | "repeating"
                    | "repetition"
                    | "rerun"
                    | "reruns"
                    | "re-run"
                    | "twice"
                    | "thrice"
                    | "multiple"
                    | "times"
                    | "iterations"
                    | "consecutive"
                    | "flaky"
                    | "flake"
                    | "flakiness"
            )
        })
        || message
            .split(|character: char| !character.is_ascii_alphanumeric() && character != '×')
            .any(|word| {
                word.strip_suffix(['x', '×'])
                    .and_then(|count| count.parse::<u64>().ok())
                    .is_some_and(|count| count > 1)
            })
}

fn reused_test_response(original: &CapabilityResponse) -> CapabilityResponse {
    let call_id = Uuid::new_v4();
    let mut response = CapabilityResponse {
        schema: original.schema.clone(),
        app_version: original.app_version.clone(),
        compatible: original.compatible,
        call_id,
        status: original.status,
        result: None,
        error: original.error.clone(),
        exact_workspace_page: false,
    };
    if let Some(result) = &original.result {
        let mut data = serde_json::json!({"reusedCallId": original.call_id, "executed": false});
        for field in ["status", "exitCode"] {
            if let Some(value) = result.data.get(field) {
                data[field] = value.clone();
            }
        }
        response.result = Some(crate::CapabilityResult {
            call_id,
            capability_id: result.capability_id,
            summary: "This identical test used the preceding tool result. Gyro started no additional test process.".into(),
            data,
            resource: None,
        });
    }
    if let Some(error) = &mut response.error {
        error.message = format!("This duplicate test did not start another process. Use the earlier test result ({}). {}", original.call_id, error.message);
    }
    response
}

#[test]
fn reuses_one_observed_result_for_adjacent_identical_tests() {
    use serde_json::json;
    let calls = [
        (
            CapabilityId::WorkspaceRunCommand,
            json!({"program":"node","args":["--test","sum.test.mjs"],"cwd":"."}),
        ),
        (
            CapabilityId::WorkspaceRunCommand,
            json!({"cwd":".","args":["--test","sum.test.mjs"],"program":"node"}),
        ),
        (
            CapabilityId::WorkspaceRunCommand,
            json!({"program":"node","args":["--test","sum.test.mjs"],"cwd":"."}),
        ),
    ];
    let source_id = Uuid::new_v4();
    let results = execute_with_reused_tests(&calls, 0..3, &["Run the test"], |unique| {
        assert_eq!(unique, &calls[..1]);
        Ok(vec![CapabilityResponse::completed(
            "fixture",
            crate::CapabilityResult {
                call_id: source_id,
                capability_id: CapabilityId::WorkspaceRunCommand,
                summary: "Test failed".into(),
                data: json!({"status":"failed","exitCode":1,"stdout":"Long test output"}),
                resource: None,
            },
        )])
    })
    .unwrap();
    assert_eq!(results.len(), 3);
    assert_eq!(results[0].call_id, source_id);
    assert_eq!(
        results[0].result.as_ref().unwrap().data["stdout"],
        "Long test output"
    );
    for result in &results[1..] {
        assert_ne!(result.call_id, source_id);
        assert_eq!(
            result.result.as_ref().unwrap().data,
            json!({"reusedCallId":source_id,"executed":false,"status":"failed","exitCode":1})
        );
    }
    assert_ne!(results[1].call_id, results[2].call_id);
}

#[test]
fn adjacent_tests_reuse_an_execution_when_only_defaults_differ() {
    use serde_json::json;
    let budget = crate::capabilities::DEFAULT_WORKSPACE_RESULT_BYTES;
    for calls in [
        [
            (
                CapabilityId::WorkspaceRunCommand,
                json!({"program":"pytest"}),
            ),
            (
                CapabilityId::WorkspaceRunCommand,
                json!({"program":"pytest","cwd":".","args":[],"networkDestinations":[],"maxBytes":budget}),
            ),
        ],
        [
            (
                CapabilityId::WorkspaceRunTest,
                json!({"taskId":"unit","maxBytes":null}),
            ),
            (
                CapabilityId::WorkspaceRunTest,
                json!({"taskId":"unit","background":false,"maxBytes":budget}),
            ),
        ],
    ] {
        for (instructions, dispatched) in [
            (["Run the test", ""], 1),
            (["Run the test 2x", ""], 2),
            (["Run the test 2×", ""], 2),
            (["Check the test", "I'll repeat it to check flakiness."], 2),
        ] {
            let original = CapabilityResponse::completed(
                "fixture",
                crate::CapabilityResult {
                    call_id: Uuid::new_v4(),
                    capability_id: calls[0].0,
                    summary: "Test passed".into(),
                    data: json!({"status":"done","exitCode":0,"stdout":"Full test evidence"}),
                    resource: None,
                },
            );
            let results = execute_with_reused_tests(&calls, 0..2, &instructions, |unique| {
                assert_eq!(unique, &calls[..dispatched]);
                Ok(vec![original.clone(); dispatched])
            })
            .unwrap();
            assert_eq!(results.len(), calls.len());
            assert_eq!(results[0], original);
            if dispatched == 1 {
                let data = &results[1].result.as_ref().unwrap().data;
                assert_eq!(data["reusedCallId"], json!(original.call_id));
                assert_eq!(data["executed"], false);
                assert_eq!(data["exitCode"], 0);
            }
        }
    }
}

#[test]
fn workspace_identity_commands_and_output_windows_are_not_defaults() {
    use serde_json::json;
    let base = (
        CapabilityId::WorkspaceRunTest,
        json!({"taskId":"unit","rootId":"first"}),
    );
    for (key, value) in [
        ("rootId", json!("second")),
        ("taskId", json!("integration")),
        ("background", json!(true)),
        ("maxBytes", json!(4096)),
        ("stdoutOffset", json!(0)),
        ("stderrOffset", json!(0)),
    ] {
        let mut other = base.clone();
        other.1[key] = value;
        assert!(!same_test_with_defaults(&base, &other), "{key}");
    }
    let command = (
        CapabilityId::WorkspaceRunCommand,
        json!({"program":"node","args":["--test"]}),
    );
    for (key, value) in [
        ("cwd", json!("sub-project")),
        ("program", json!("bun")),
        ("args", json!(["--test", "another.test.mjs"])),
        ("networkDestinations", json!(["example.com"])),
    ] {
        let mut other = command.clone();
        other.1[key] = value;
        assert!(!same_test_with_defaults(&command, &other), "{key}");
    }
}

#[test]
fn preserves_explicit_repeats_and_test_boundaries() {
    use serde_json::json;
    let test = (CapabilityId::WorkspaceRunTest, json!({"taskId":"test"}));
    let background = (
        CapabilityId::WorkspaceRunTest,
        json!({"taskId":"test","background":true}),
    );
    let network = (
        CapabilityId::WorkspaceRunCommand,
        json!({"program":"node","args":["--test"],"networkDestinations":["example.com"]}),
    );
    let other = (
        CapabilityId::WorkspaceRunCommand,
        json!({"program":"node","args":["--version"]}),
    );
    for (call, slots, prompt) in [
        (test.clone(), [0, 1], "Run the exact same test twice."),
        (test, [0, 2], "Run the test."),
        (background, [0, 1], "Run the test."),
        (network, [0, 1], "Run the test."),
        (other, [0, 1], "Run the command."),
    ] {
        let calls = [call.clone(), call];
        execute_with_reused_tests(&calls, slots.into_iter(), &[prompt], |unique| {
            assert_eq!(unique, calls);
            Ok(vec![])
        })
        .unwrap();
    }
}

#[test]
fn a_denied_test_is_not_resent_for_duplicate_approval() {
    let call = (
        CapabilityId::WorkspaceRunTest,
        serde_json::json!({"taskId":"test"}),
    );
    let denied = CapabilityResponse::failed("fixture", Uuid::new_v4(), "denied", "Approval denied");
    let calls = [call.clone(), call];
    let results = execute_with_reused_tests(&calls, 0..2, &["Run the test"], |unique| {
        assert_eq!(unique, &calls[..1]);
        Ok(vec![denied.clone()])
    })
    .unwrap();
    assert_eq!(results[0], denied);
    assert!(results[1].result.is_none());
    assert_eq!(results[1].status, denied.status);
    let error = results[1].error.as_ref().unwrap();
    assert_eq!(error.code, "denied");
    assert!(error.message.contains(&denied.call_id.to_string()));
}

pub fn ordered<T: Send>(
    calls: &[(CapabilityId, serde_json::Value)],
    invoke: impl Fn(CapabilityId, &serde_json::Value) -> anyhow::Result<T> + Sync,
) -> anyhow::Result<Vec<T>> {
    let mut results = Vec::with_capacity(calls.len());
    let mut offset = 0;
    while offset < calls.len() {
        if !independent_read(calls[offset].0) {
            results.push(invoke(calls[offset].0, &calls[offset].1)?);
            offset += 1;
            continue;
        }
        let count = calls[offset..]
            .iter()
            .take(4)
            .take_while(|(id, _)| independent_read(*id))
            .count();
        if count == 1 {
            results.push(invoke(calls[offset].0, &calls[offset].1)?);
            offset += 1;
            continue;
        }
        let trace = timing::capture();
        let batch = std::thread::scope(|scope| {
            // The existing runner worker handles one read while up to three
            // peers run beside it. This keeps the four-read limit without
            // paying for a thread that merely waits on the other readers.
            let workers = calls[offset..offset + count - 1]
                .iter()
                .map(|(id, arguments)| {
                    let invoke = &invoke;
                    let trace = trace.clone();
                    std::thread::Builder::new().spawn_scoped(scope, move || {
                        let _trace = timing::attach(trace);
                        invoke(*id, arguments)
                    })
                })
                .collect::<Vec<_>>();
            let last = &calls[offset + count - 1];
            let last_result = read_on_worker(|| invoke(last.0, &last.1));
            // Join all readers before crossing a write barrier, even on error.
            let mut batch = workers
                .into_iter()
                .enumerate()
                .map(|(index, worker)| match worker {
                    Ok(worker) => worker
                        .join()
                        .unwrap_or_else(|_| Err(anyhow::anyhow!("Gyro tool worker failed"))),
                    // A resource-limited host can still read on the existing
                    // worker, without failing the turn and replaying tools.
                    Err(_) => {
                        let (id, arguments) = &calls[offset + index];
                        read_on_worker(|| invoke(*id, arguments))
                    }
                })
                .collect::<Vec<_>>();
            batch.push(last_result);
            batch
        });
        for result in batch {
            results.push(result?);
        }
        offset += count;
    }
    Ok(results)
}

pub fn read_on_worker<T>(invoke: impl FnOnce() -> anyhow::Result<T>) -> anyhow::Result<T> {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(invoke))
        .unwrap_or_else(|_| Err(anyhow::anyhow!("Gyro tool worker failed")))
}

#[cfg(test)]
mod terminal_evidence_tests {
    use super::*;
    use crate::efficiency::spill;
    use serde_json::json;

    #[test]
    fn explicitly_sized_pages_yield_to_saved_windows() {
        use crate::efficiency::Config;

        let default = Config::default();
        assert_eq!(
            model_spill_window(&default, "workspace.read_range", true),
            Some(spill::FRESH_READ_MAX_BYTES)
        );
        assert_eq!(
            model_spill_window(&default, "workspace.read_range", false),
            Some(spill::FRESH_READ_DEFAULT_BYTES)
        );
        assert_eq!(model_spill_window(&default, "terminal.read", true), None);
        let saved = Config {
            fresh_read_inline_bytes: 4096,
            ..default.clone()
        };
        assert_eq!(
            model_spill_window(&saved, "workspace.read", true),
            Some(4096)
        );
        let disabled = Config {
            enabled: false,
            ..default
        };
        assert_eq!(model_spill_window(&disabled, "workspace.read", true), None);
    }

    #[test]
    fn owned_tool_reply_keeps_exact_bytes_and_the_configured_recovery_window() {
        let temp = tempfile::tempdir().unwrap();
        let paths = crate::GyroPaths::from_base_dir(temp.path().join("gyro"));
        let _scope = spill::SessionScope::start(&paths, Uuid::new_v4());
        let text = "Read this source 🦀\n".repeat(340);
        let response = CapabilityResponse::completed(
            "test",
            crate::CapabilityResult {
                call_id: Uuid::new_v4(),
                capability_id: CapabilityId::WorkspaceRead,
                summary: "Read source.rs".into(),
                data: json!({"path":"source.rs", "content":text, "contentHash":"fixture"}),
                resource: None,
            },
        );
        for (window, spills) in [(8_192, false), (4_096, true)] {
            let config = crate::efficiency::Config {
                enabled: true,
                fresh_read_inline_bytes: window,
                ..Default::default()
            };
            let encoded = owned_model_response_text(response.clone(), Some(&config)).unwrap();
            assert_eq!(
                encoded,
                encode_model_response(Cow::Borrowed(&response), Some(&config)).unwrap()
            );
            let wire: serde_json::Value = serde_json::from_str(&encoded).unwrap();
            let data = &wire["result"]["data"];
            assert_eq!(data["contentHash"], "fixture");
            assert_eq!(data["path"], "source.rs");
            if spills {
                let preview = data["content"].as_str().unwrap();
                let address = spill::address("workspace.read", "gyro_workspace_read", &text);
                assert!(preview.contains(&address));
                assert_eq!(
                    spill::read_scoped_window(&address, 0, text.len())
                        .unwrap()
                        .unwrap()
                        .text,
                    text
                );
            } else {
                assert_eq!(data["content"], text);
            }
        }
        assert_eq!(response.result.unwrap().data["content"], text);
    }

    #[test]
    fn nested_terminal_output_is_bounded_recoverable_and_idempotent() {
        let output = format!(
            "START\n{}\nFAILED: exact diagnostic 🦀",
            "build detail\n".repeat(1000)
        );
        for capability in [
            "terminal.open",
            "terminal.read",
            "terminal.wait",
            "terminal.stop",
        ] {
            let mut data = json!({
                "completed": true,
                "exitCode": 101,
                "pane": {
                    "output": output,
                    "outputRevision": 42,
                    "outputComplete": true,
                    "status": "done",
                    "command": "cargo test"
                },
                "outputWindow": {"offset": 900, "nextOffset": null, "previousOffset": 0},
                "owner": {"kind": "model", "callId": "original"}
            });
            let original = data.clone();
            spill_result_data_within(capability, "gyro_terminal_read", &mut data, None);
            let preview = data["pane"]["output"].as_str().unwrap();
            assert!(preview.starts_with("START\n"));
            assert!(preview.ends_with("FAILED: exact diagnostic 🦀"));
            assert!(preview.len() * 4 < output.len());
            let address = spill::address(capability, "gyro_terminal_read", &output);
            assert!(preview.contains(&address));
            let restored = spill::read_window(&address, 0, output.len())
                .unwrap()
                .unwrap();
            assert_eq!(restored.text, output);
            let mut metadata = data.clone();
            metadata["pane"]["output"] = original["pane"]["output"].clone();
            assert_eq!(metadata, original);
            let first = data.clone();
            spill_result_data_within(capability, "gyro_terminal_read", &mut data, None);
            assert_eq!(data, first);
        }
    }

    #[test]
    fn small_terminal_output_and_unrelated_nested_data_stay_exact() {
        let mut small = json!({"pane": {"output": "exact output\n"}, "exitCode": null});
        let original = small.clone();
        spill_result_data_within("terminal.read", "gyro_terminal_read", &mut small, None);
        assert_eq!(small, original);
        let mut document = json!({"pane": {"output": "user data".repeat(1000)}});
        let original = document.clone();
        spill_result_data_within("workspace.read", "gyro_workspace_read", &mut document, None);
        assert_eq!(document, original);
    }

    #[test]
    fn explicit_output_windows_remain_exact_without_disabling_other_previews() {
        let temp = tempfile::tempdir().unwrap();
        let paths = crate::GyroPaths::from_base_dir(temp.path().join("gyro"));
        let _scope = spill::SessionScope::start(&paths, Uuid::new_v4());
        let page = "line 🦀 with exact evidence\n".repeat(160);
        let mut terminal = json!({
            "pane": {"output": page, "status": "failed"},
            "exitCode": 1,
            "outputWindow": {"requestedOffset": 0, "offset": 0, "nextOffset": 4_320}
        });
        let original = terminal.clone();
        spill_result_data_within("terminal.read", "gyro_terminal_read", &mut terminal, None);
        assert_eq!(
            terminal, original,
            "terminal paging must preserve its requested text"
        );

        let mut command = json!({
            "stdout": page,
            "stderr": "long unrequested diagnostics\n".repeat(200),
            "stdoutWindow": {"requestedOffset": 100, "offset": 100, "nextOffset": 4_420},
            "stderrWindow": {"offset": 0}
        });
        spill_result_data_within(
            "workspace.read_output",
            "gyro_workspace_read_output",
            &mut command,
            None,
        );
        assert_eq!(command["stdout"], page);
        assert!(command["stderr"].as_str().unwrap().contains("spill://"));
    }
}

#[cfg(test)]
mod output_quality_tests {
    use super::*;
    use crate::efficiency::spill;
    use serde_json::json;

    fn response(id: CapabilityId, summary: &str, data: serde_json::Value) -> CapabilityResponse {
        CapabilityResponse::completed(
            "test",
            crate::CapabilityResult {
                call_id: Uuid::new_v4(),
                capability_id: id,
                summary: summary.into(),
                data,
                resource: None,
            },
        )
    }

    fn check<'a>(
        ledger: &'a TurnLedger,
        reply: &'a str,
        test_requested: bool,
        at_tool_budget: bool,
        already_repaired: bool,
    ) -> FinishCheck<'a> {
        FinishCheck {
            mode: ChatMode::Normal,
            tools_offered: true,
            at_tool_budget,
            already_repaired,
            test_requested,
            ledger,
            reply,
        }
    }

    #[test]
    fn work_contract_is_only_for_a_normal_editable_tool_turn() {
        assert!(owned_work_contract(ChatMode::Normal, true, false)
            .contains("read the file before writing"));
        assert!(owned_work_contract(ChatMode::Council, true, false).is_empty());
        assert!(owned_work_contract(ChatMode::Plan, true, false).is_empty());
        assert!(owned_work_contract(ChatMode::Normal, true, true).is_empty());
        assert!(owned_work_contract(ChatMode::Normal, false, false).is_empty());
    }

    #[test]
    fn failing_cargo_test_leads_with_the_panic_then_the_spill() {
        let temp = tempfile::tempdir().unwrap();
        let paths = crate::GyroPaths::from_base_dir(temp.path().join("gyro"));
        let _scope = spill::SessionScope::start(&paths, Uuid::new_v4());
        let stdout = format!(
            "---- reconnect ----\nthread panicked: exact marker\n{}\nfailures:\n reconnect\ntest result: FAILED. 4 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out;\n",
            "noise\n".repeat(800)
        );
        let encoded = owned_model_response_text(
            response(
                CapabilityId::WorkspaceRunCommand,
                "cargo test",
                json!({"status":"done","exitCode":101,"stdout":stdout}),
            ),
            Some(&crate::efficiency::Config::default()),
        )
        .unwrap();
        let panic_at = encoded.find("thread panicked: exact marker").unwrap();
        let spill_at = encoded.find("spill://").unwrap();
        assert!(panic_at < spill_at);
        let wire: serde_json::Value = serde_json::from_str(&encoded).unwrap();
        assert_eq!(wire["result"]["data"]["exitCode"], 101);
        assert!(wire["result"]["data"]["failures"][0]["message"]
            .as_str()
            .unwrap()
            .contains("thread panicked: exact marker"));
        assert!(wire["result"]["summary"]
            .as_str()
            .unwrap()
            .contains("failure list"));
    }

    #[test]
    fn passing_command_does_not_grow_a_failure_list() {
        let temp = tempfile::tempdir().unwrap();
        let paths = crate::GyroPaths::from_base_dir(temp.path().join("gyro"));
        let _scope = spill::SessionScope::start(&paths, Uuid::new_v4());
        let encoded = owned_model_response_text(
            response(
                CapabilityId::WorkspaceRunCommand,
                "ok",
                json!({"status":"done","exitCode":0,"stdout":"ok\n".repeat(800)}),
            ),
            Some(&crate::efficiency::Config::default()),
        )
        .unwrap();
        let wire: serde_json::Value = serde_json::from_str(&encoded).unwrap();
        assert!(wire["result"]["data"].get("failures").is_none());
    }

    #[test]
    fn unrecognized_failure_keeps_the_exit_code_and_the_tail() {
        let temp = tempfile::tempdir().unwrap();
        let paths = crate::GyroPaths::from_base_dir(temp.path().join("gyro"));
        let _scope = spill::SessionScope::start(&paths, Uuid::new_v4());
        let marker = "assertion failed: exact tail marker";
        let stdout = format!("{}{marker}\n", "line\n".repeat(800));
        let encoded = owned_model_response_text(
            response(
                CapabilityId::WorkspaceRunCommand,
                "failed",
                json!({"status":"done","exitCode":1,"stdout":stdout}),
            ),
            Some(&crate::efficiency::Config::default()),
        )
        .unwrap();
        let wire: serde_json::Value = serde_json::from_str(&encoded).unwrap();
        assert_eq!(wire["result"]["data"]["exitCode"], 1);
        assert!(wire["result"]["data"].get("failures").is_none());
        let preview = wire["result"]["data"]["stdout"].as_str().unwrap();
        assert!(preview.contains("spill://"));
        assert!(preview.trim_end().ends_with(marker));
    }

    fn failed_test_ledger() -> TurnLedger {
        let mut ledger = TurnLedger::default();
        let stdout = "---- reconnect ----\nthread panicked: exact marker\nfailures:\n reconnect\ntest result: FAILED. 1 failed;\n";
        ledger.note(
            CapabilityId::WorkspaceRunTest,
            true,
            &response(
                CapabilityId::WorkspaceRunTest,
                "cargo test",
                json!({"status":"done","exitCode":101,"stdout":stdout}),
            ),
        );
        ledger
    }

    #[test]
    fn a_passed_claim_after_a_failed_test_asks_for_one_repair() {
        let ledger = failed_test_ledger();
        let repair =
            finish_repair(check(&ledger, "The tests passed.", false, false, false)).unwrap();
        assert!(repair.contains("101"));
        assert!(repair.contains("unfinished"));
        assert!(finish_repair(check(&ledger, "exit code 101", false, false, false)).is_none());
        assert!(finish_repair(check(&ledger, "The tests passed.", false, false, true)).is_none());
        assert!(finish_repair(check(&ledger, "The tests passed.", false, true, false)).is_none());
    }

    #[test]
    fn a_retried_edit_or_passing_rerun_settles_the_earlier_failure() {
        let mut ledger = failed_test_ledger();
        ledger.note(
            CapabilityId::WorkspaceEdit,
            false,
            &CapabilityResponse::failed(
                "test",
                Uuid::new_v4(),
                "invalid-arguments",
                "oldString was not found in src/a.rs; re-read the file",
            ),
        );
        let edit = |path: &str| {
            response(
                CapabilityId::WorkspaceEdit,
                "applied",
                json!({"path": path, "status": "applied"}),
            )
        };
        ledger.note(CapabilityId::WorkspaceEdit, false, &edit("src/b.rs"));
        assert_eq!(ledger.items.len(), 2, "another file's edit settles nothing");
        ledger.note(CapabilityId::WorkspaceEdit, false, &edit("src/a.rs"));
        let passing = response(
            CapabilityId::WorkspaceRunTest,
            "cargo test",
            json!({"status":"done","exitCode":0}),
        );
        ledger.note(CapabilityId::WorkspaceRunTest, true, &passing);
        assert!(
            finish_repair(check(&ledger, "Fixed; the tests pass.", true, false, false)).is_none()
        );
    }

    #[test]
    fn a_read_only_turn_and_a_missing_test_follow_the_same_rule() {
        let mut ledger = TurnLedger::default();
        ledger.note(
            CapabilityId::WorkspaceRead,
            false,
            &response(
                CapabilityId::WorkspaceRead,
                "read",
                json!({"path":"a.rs","status":"done"}),
            ),
        );
        assert!(finish_repair(check(&ledger, "Done.", false, false, false)).is_none());
        let empty = TurnLedger::default();
        let repair = finish_repair(check(&empty, "The tests passed.", true, false, false)).unwrap();
        assert!(repair.contains("did not run"));
        assert!(
            finish_repair(check(&empty, "I did not run the test.", true, false, false)).is_none()
        );
    }
}

pub fn mark_browser_image_attached(response: &mut CapabilityResponse) {
    if let Some(result) = response.result.as_mut() {
        result.data["evidence"]["screenshotModelVisible"] = serde_json::json!(true);
        result.data["evidence"]["visualNote"] = serde_json::json!(
            "PNG image content is attached. Visual inspection requires an image-capable model and client."
        );
    }
}

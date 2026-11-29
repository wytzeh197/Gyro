//! Model-owned terminal observations and lifecycle operations.
use crate::{
    capabilities::access::capability_argument_string,
    capability_output_budget,
    capability_workspace_helpers::workspace_result_byte_limit,
    efficiency,
    state::{
        managers::{
            CapabilityIdeEvidenceManager, ProviderCancellationManager,
            ProviderCapabilityResourceManager,
        },
        provider_run::BoundProviderCapabilityContext,
    },
    terminal::types::{TerminalOutputCursor, TerminalPaneSnapshot, TerminalProcessManager},
    terminal_wait,
};
use gyro_core::{
    efficiency::compaction::serialized_json_bytes, timing, CapabilityId, CapabilityRequest,
    CapabilityResourceRef, WorkspaceContextSnapshot,
};
use serde_json::{json, Value};
use std::{
    borrow::Cow,
    collections::VecDeque,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::Manager;

const RETAINED_OUTPUT_COUNT: usize = 16;
const RETAINED_OUTPUT_BYTES: usize = 16 * 1024 * 1024;

struct RetainedOutput {
    workspace: String,
    session_id: String,
    id: String,
    bytes: usize,
    data: Arc<Value>,
}

#[derive(Default)]
pub(super) struct RetainedTaskOutputs {
    entries: Mutex<VecDeque<RetainedOutput>>,
}

impl RetainedTaskOutputs {
    pub(super) fn remember(&self, workspace: &str, session_id: &str, data: Arc<Value>) {
        let Some(id) = data["id"].as_str().map(str::to_owned) else {
            return;
        };
        let Ok(bytes) = serialized_json_bytes(data.as_ref()) else {
            return;
        };
        if bytes > RETAINED_OUTPUT_BYTES {
            return;
        }
        let mut entries = self
            .entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        entries.retain(|entry| entry.workspace != workspace || entry.id != id);
        while entries.len() >= RETAINED_OUTPUT_COUNT
            || entries.iter().map(|entry| entry.bytes).sum::<usize>() + bytes
                > RETAINED_OUTPUT_BYTES
        {
            entries.pop_front();
        }
        entries.push_back(RetainedOutput {
            workspace: workspace.into(),
            session_id: session_id.into(),
            id,
            bytes,
            data,
        });
    }

    pub(super) fn get(
        &self,
        workspace: &str,
        session_id: Option<&str>,
        id: &str,
    ) -> Option<Arc<Value>> {
        self.entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .iter()
            .find(|entry| {
                entry.workspace == workspace
                    && entry.id == id
                    && session_id.is_none_or(|session| entry.session_id == session)
            })
            .map(|entry| entry.data.clone())
    }

    pub(super) fn restore_context(&self, workspace: &str, context: &mut WorkspaceContextSnapshot) {
        let retained = context
            .active_output
            .as_ref()
            .and_then(|output| output["id"].as_str())
            .and_then(|id| self.get(workspace, None, id));
        if let Some(retained) = retained {
            context.active_output = Some(retained);
        }
    }
}

pub(super) fn retained_output(
    app: &tauri::AppHandle,
    bound: &BoundProviderCapabilityContext,
    id: &str,
) -> Option<Arc<Value>> {
    app.state::<CapabilityIdeEvidenceManager>()
        .task_outputs
        .get(&bound.workspace_key, Some(&bound.session_id), id)
}

pub(super) fn read_workspace_output(
    app: &tauri::AppHandle,
    bound: &BoundProviderCapabilityContext,
    arguments: &Value,
) -> anyhow::Result<(String, Value, Option<CapabilityResourceRef>)> {
    workspace_result_byte_limit(arguments)?;
    let manager = app.state::<CapabilityIdeEvidenceManager>();
    let output = if arguments.get("outputId").is_some() {
        let id = capability_argument_string(arguments, "outputId")?;
        let Some(output) =
            manager
                .task_outputs
                .get(&bound.workspace_key, Some(&bound.session_id), id)
        else {
            capability_output_budget::offset(arguments, "stdoutOffset")?;
            capability_output_budget::offset(arguments, "stderrOffset")?;
            let store = crate::stores::open_store().map_err(anyhow::Error::msg)?;
            let session_id = uuid::Uuid::parse_str(&bound.session_id)?;
            let (receipt, observed_at) = store
                .read_workspace_output_receipt(session_id, &bound.workspace_key, id)?
                .ok_or_else(|| anyhow::anyhow!("Requested output is not retained for this chat"))?;
            let mut data = json!({
                "id": id,
                "status": receipt.outcome["status"],
                "exitCode": receipt.outcome["exitCode"],
                "taskId": receipt.outcome["taskId"],
                "capabilityId": receipt.outcome["capabilityId"],
                "observedAt": observed_at,
                "outputAvailable": false,
                "historical": true,
            });
            if store.has_applied_workspace_edit_after(
                session_id,
                &bound.workspace_key,
                observed_at,
            )? {
                data["workspaceEditedAfterRun"] = true.into();
                data["nextStep"] = "This chat applied a Workspace edit after the saved result. Run the relevant check again if you need to verify current behavior.".into();
            }
            return Ok(("Read saved Workspace exit status".into(), data, None));
        };
        output
    } else {
        // Only the active output channel is needed, so borrow the snapshot
        // instead of copying every open buffer out of the cache.
        let evidence = manager
            .evidence
            .lock()
            .map_err(|_| anyhow::anyhow!("IDE evidence state is unavailable"))?;
        match evidence.get(&bound.workspace_key) {
            Some(context) => context.active_output.clone(),
            None => bound.workspace_context.active_output.clone(),
        }
        .ok_or_else(|| anyhow::anyhow!("Workspace has no active task or test output"))?
    };
    let data = if output["lines"].is_array() {
        capability_output_budget::array_page(
            Arc::unwrap_or_clone(output),
            "lines",
            arguments,
            20,
            1000,
        )?
    } else {
        retained_command_result(&output, arguments)?
    };
    Ok(("Read Workspace output".into(), data, None))
}

/// Observe the exact command that was started, including its final PTY drain.
/// Both the short initial yield and explicit waits use the same ownership and
/// cancellation checks. No process/resource lock is held while sleeping.
pub(super) fn wait_for_command(
    app: &tauri::AppHandle,
    bound: &BoundProviderCapabilityContext,
    resource_id: &str,
    timeout: Duration,
) -> anyhow::Result<TerminalPaneSnapshot> {
    let resources = app.state::<ProviderCapabilityResourceManager>();
    let owned = resources
        .terminals
        .lock()
        .map_err(|_| anyhow::anyhow!("terminal capability state is unavailable"))?
        .get(&bound.session_id)
        .filter(|owned| {
            owned.resource_id == resource_id
                && owned.workspace_key == bound.workspace_key
                && owned.session_id == bound.session_id
        })
        .cloned()
        .ok_or_else(|| {
            anyhow::anyhow!(
                "terminal resource ownership changed; do not wait on a replacement command"
            )
        })?;
    let cancellation = app
        .state::<ProviderCancellationManager>()
        .flags
        .lock()
        .map_err(|_| anyhow::anyhow!("provider run state is unavailable"))?
        .get(&bound.session_id)
        .filter(|control| {
            control
                .capability_context
                .lock()
                .ok()
                .is_some_and(|context| {
                    context
                        .as_ref()
                        .is_some_and(|context| context.turn_id == bound.turn_id)
                })
        })
        .map(|control| control.cancellation.clone())
        .ok_or_else(|| anyhow::anyhow!("provider run is no longer active"))?;
    terminal_wait::wait(timeout, &cancellation, |include_output| {
        let terminals = resources
            .terminals
            .lock()
            .map_err(|_| anyhow::anyhow!("terminal capability state is unavailable"))?;
        if !terminals.get(&bound.session_id).is_some_and(|current| {
            current.resource_id == owned.resource_id && current.workspace_key == bound.workspace_key
        }) {
            anyhow::bail!("terminal resource ownership changed");
        }
        app.state::<TerminalProcessManager>()
            .observe(&owned.pane_id, include_output)
    })
}

pub(super) fn execute(
    app: &tauri::AppHandle,
    bound: &BoundProviderCapabilityContext,
    request: &CapabilityRequest,
) -> anyhow::Result<(String, serde_json::Value, Option<CapabilityResourceRef>)> {
    let arguments = &request.arguments;
    workspace_result_byte_limit(arguments)?;
    capability_output_budget::offset(arguments, "outputOffset")?;
    let known_cursor: Option<TerminalOutputCursor> = match request.capability_id {
        CapabilityId::TerminalRead | CapabilityId::TerminalWait => arguments
            .get("knownOutputCursor")
            .map(|cursor| serde_json::from_value(cursor.clone()))
            .transpose()
            .map_err(|_| anyhow::anyhow!("knownOutputCursor must be a pane.outputCursor from a previous terminal read or wait"))?,
        _ => None,
    };
    let known_revision = if known_cursor.is_some() || arguments.get("outputOffset").is_some() {
        None
    } else {
        capability_output_budget::offset(arguments, "knownOutputRevision")?
            .map(|value| value as u64)
    };
    let resources = app.state::<ProviderCapabilityResourceManager>();
    let owned = resources
        .terminals
        .lock()
        .map_err(|_| anyhow::anyhow!("terminal capability state is unavailable"))?
        .get(&bound.session_id)
        .cloned()
        .ok_or_else(|| anyhow::anyhow!("this chat has no model-owned terminal"))?;
    if owned.workspace_key != bound.workspace_key || owned.session_id != bound.session_id {
        anyhow::bail!("terminal resource ownership changed");
    }
    let mut snapshot = if request.capability_id == CapabilityId::TerminalWait {
        let resource_id = capability_argument_string(arguments, "resourceId")?;
        if resource_id != owned.resource_id {
            anyhow::bail!(
                "terminal resource ownership changed; do not wait on a replacement command"
            );
        }
        let timeout = terminal_wait::timeout(arguments)?;
        wait_for_command(app, bound, resource_id, timeout)?
    } else if request.capability_id == CapabilityId::TerminalRead {
        app.state::<TerminalProcessManager>()
            .read(&owned.pane_id, known_revision)?
    } else if request.capability_id == CapabilityId::TerminalInput {
        let manager = app.state::<TerminalProcessManager>();
        let pane = manager.read(&owned.pane_id, None)?;
        let config = crate::chat_permissions::for_active_turn(
            app,
            &bound.session_id,
            crate::app::config::load_config_blocking().map_err(anyhow::Error::msg)?,
        );
        anyhow::ensure!(
            pane.execution_policy != "unrestricted"
                || (bound.policy.mode == gyro_core::CapabilityRunMode::Normal
                    && config.full_access),
            "This terminal has Full Access. Open a bounded terminal for this turn."
        );
        let input = terminal_input_bytes(arguments)?;
        let wait = terminal_wait::initial_timeout(arguments)?;
        let written = app
            .state::<TerminalProcessManager>()
            .write(&owned.pane_id, &input)?;
        if wait.is_zero() {
            written
        } else {
            wait_for_command(app, bound, &owned.resource_id, wait)?
        }
    } else {
        let snapshot = app.state::<TerminalProcessManager>().stop(&owned.pane_id)?;
        resources
            .terminals
            .lock()
            .ok()
            .map(|mut terminals| terminals.remove(&bound.session_id));
        snapshot
    };
    if known_revision == Some(snapshot.output_revision) {
        snapshot.output = None;
    }
    let output_delta = known_cursor.as_ref().map(|cursor| {
        retain_appended_output(&mut snapshot.output, &mut snapshot.output_cursor, cursor)
    });
    let resource = CapabilityResourceRef {
        id: owned.resource_id,
        kind: "terminal".into(),
        label: snapshot.title.clone(),
    };
    let mut data = json!({
        "completed": snapshot.status != "running",
        "exitCode": snapshot.exit_code,
        "pane": snapshot,
        "stoppedBy": if request.capability_id == CapabilityId::TerminalStop {
            Some("model")
        } else {
            None
        },
        "owner": {
            "kind": "model",
            "sessionId": owned.session_id,
            "turnId": owned.turn_id,
            "callId": owned.call_id,
        }
    });
    if let Some(delta) = output_delta {
        data["outputDelta"] = json!(delta);
    }
    Ok((
        if request.capability_id == CapabilityId::TerminalWait {
            if snapshot.status == "running" {
                "Command is still running; wait again to continue when it finishes".into()
            } else {
                format!(
                    "Command finished (exit code {}); inspect the output and continue",
                    snapshot
                        .exit_code
                        .map_or("unknown".into(), |code| code.to_string())
                )
            }
        } else if request.capability_id == CapabilityId::TerminalRead {
            "Read model terminal output".into()
        } else if request.capability_id == CapabilityId::TerminalInput {
            if snapshot.status == "running" {
                "Sent input to model terminal".into()
            } else {
                format!(
                    "Sent input; command finished (exit code {})",
                    snapshot
                        .exit_code
                        .map_or("unknown".into(), |code| code.to_string())
                )
            }
        } else {
            "Stopped model terminal".into()
        },
        bound_terminal_result(data, arguments)?,
        Some(resource),
    ))
}

/// Offsets refer to the retained UTF-8 stream before model-facing redaction.
/// When a secret needs masking, keep the whole window for the usual redactor
/// so trimming its prefix cannot expose a credential split at the cursor.
fn retain_appended_output(
    output: &mut Option<String>,
    retained: &mut TerminalOutputCursor,
    known: &TerminalOutputCursor,
) -> bool {
    let Some(text) = output.as_mut() else {
        return false;
    };
    let Some(offset) = known
        .end
        .checked_sub(retained.start)
        .and_then(|bytes| usize::try_from(bytes).ok())
    else {
        return false;
    };
    if known.generation != retained.generation
        || known.start > known.end
        || retained.end.checked_sub(retained.start) != Some(text.len() as u64)
        || !text.is_char_boundary(offset)
    {
        return false;
    }
    if offset != 0
        && offset != text.len()
        && matches!(gyro_core::security::redact_secrets_cow(text), Cow::Owned(_))
    {
        return false;
    }
    text.drain(..offset);
    retained.start = known.end;
    true
}

/// Control keys a model may send. Named keys keep escape sequences out of the
/// model's text, where they are easy to get wrong and hard to review.
pub(crate) const INPUT_KEYS: &[&str] = &[
    "enter",
    "tab",
    "escape",
    "backspace",
    "up",
    "down",
    "left",
    "right",
    "ctrl-c",
    "ctrl-d",
    "ctrl-z",
];
const MAX_TERMINAL_INPUT_BYTES: usize = 16 * 1024;

fn input_key_sequence(key: &str) -> Option<&'static str> {
    Some(match key {
        "enter" => "\r",
        "tab" => "\t",
        "escape" => "\x1b",
        "backspace" => "\x7f",
        "up" => "\x1b[A",
        "down" => "\x1b[B",
        "right" => "\x1b[C",
        "left" => "\x1b[D",
        "ctrl-c" => "\x03",
        "ctrl-d" => "\x04",
        "ctrl-z" => "\x1a",
        _ => return None,
    })
}

/// The bytes one terminal.input call types: verbatim text, then one key.
fn terminal_input_bytes(arguments: &serde_json::Value) -> anyhow::Result<String> {
    let text = match arguments.get("text") {
        None | Some(serde_json::Value::Null) => "",
        Some(value) => value
            .as_str()
            .ok_or_else(|| anyhow::anyhow!("capability argument `text` must be a string"))?,
    };
    let key = match arguments.get("key") {
        None | Some(serde_json::Value::Null) => None,
        Some(value) => {
            let name = value
                .as_str()
                .ok_or_else(|| anyhow::anyhow!("capability argument `key` must be a string"))?;
            Some(input_key_sequence(name).ok_or_else(|| {
                anyhow::anyhow!("unknown key {name:?}; use one of {}", INPUT_KEYS.join(", "))
            })?)
        }
    };
    if text.is_empty() && key.is_none() {
        anyhow::bail!(
            "pass text, key, or both. Nothing was typed. End text with a newline to press Enter, or pass key such as ctrl-c."
        );
    }
    if text.contains('\0') {
        anyhow::bail!(
            "terminal input cannot contain NUL. Nothing was typed. Remove the NUL and retry."
        );
    }
    if text.len() > MAX_TERMINAL_INPUT_BYTES {
        anyhow::bail!("terminal input is limited to {MAX_TERMINAL_INPUT_BYTES} bytes per call");
    }
    Ok(format!("{text}{}", key.unwrap_or("")))
}

pub(super) fn bound_terminal_result(
    mut data: serde_json::Value,
    arguments: &serde_json::Value,
) -> anyhow::Result<serde_json::Value> {
    // The model already sent the command. Replaying it on open/read/wait/stop
    // grows provider history and can exhaust the result budget before any
    // output fits. Strip only duplicated input and pane presentation fields
    // from this model-facing copy; the terminal's backing snapshot is intact.
    if let Some(pane) = data
        .get_mut("pane")
        .and_then(serde_json::Value::as_object_mut)
    {
        for field in ["command", "cols", "rows", "profileId", "title"] {
            pane.remove(field);
        }
    }
    capability_output_budget::text_result(
        data,
        &[capability_output_budget::TextField {
            pointer: "/pane/output",
            window: "outputWindow",
            offset: "outputOffset",
            tail: true,
        }],
        arguments,
    )
}

pub(super) fn bound_command_result(
    output: &serde_json::Value,
    arguments: &serde_json::Value,
) -> anyhow::Result<serde_json::Value> {
    let mut data = capability_output_budget::command_output_metadata(output);
    let mut stdout = output["stdout"].as_str();
    let stderr = output["stderr"].as_str();
    if efficiency::config().policies() && efficiency::config().structured_evidence {
        let _measure =
            timing::EfficiencyTimer::start(timing::EfficiencyComponent::StructuredEvidence);
        if let Some(evidence) = gyro_core::efficiency::evidence::parse(
            stdout.unwrap_or_default(),
            stderr.unwrap_or_default(),
            data["exitCode"].as_i64(),
        ) {
            let summary = serde_json::to_value(&evidence)?;
            // Preserve the existing byte contract and fall back to raw windows for large/partial summaries.
            if serialized_json_bytes(&summary)? < workspace_result_byte_limit(arguments)? / 2 {
                data["evidenceSummary"] = summary;
                if evidence.coverage == "complete"
                    && !data["sourceTruncated"].as_bool().unwrap_or(false)
                    && arguments.get("stdoutOffset").is_none()
                    && arguments.get("stderrOffset").is_none()
                {
                    let total_chars = stdout.unwrap_or_default().chars().count();
                    stdout = Some("");
                    data["stdout"] = json!("");
                    data["rawOutput"] = json!({"available":true,"outputId":data["id"],"stdoutChars":total_chars,"retrieve":"Use read_output with outputId and stdoutOffset: 0"});
                }
            }
        }
    }
    page_command_text(data, stdout, stderr, arguments)
}

fn retained_command_result(output: &Value, arguments: &Value) -> anyhow::Result<Value> {
    let stdout_requested = capability_output_budget::offset(arguments, "stdoutOffset")?.is_some();
    let stderr_requested = capability_output_budget::offset(arguments, "stderrOffset")?.is_some();
    if !stdout_requested && !stderr_requested {
        return bound_command_result(output, arguments);
    }

    // Give the requested log pages the byte budget. Rebuilding the structured
    // summary or replaying the other stream's tail can force more page reads.
    let mut data = capability_output_budget::command_output_metadata(output);
    let mut stdout = output["stdout"].as_str();
    let mut stderr = output["stderr"].as_str();
    if !stdout_requested && stdout.take().is_some_and(|text| !text.is_empty()) {
        data["stdoutOmitted"] = true.into();
    }
    if !stderr_requested && stderr.take().is_some_and(|text| !text.is_empty()) {
        data["stderrOmitted"] = true.into();
    }
    page_command_text(data, stdout, stderr, arguments)
}

fn page_command_text(
    data: Value,
    stdout: Option<&str>,
    stderr: Option<&str>,
    arguments: &Value,
) -> anyhow::Result<Value> {
    capability_output_budget::borrowed_text_result(
        data,
        &[
            (
                capability_output_budget::TextField {
                    pointer: "/stdout",
                    window: "stdoutWindow",
                    offset: "stdoutOffset",
                    tail: true,
                },
                stdout,
            ),
            (
                capability_output_budget::TextField {
                    pointer: "/stderr",
                    window: "stderrWindow",
                    offset: "stderrOffset",
                    tail: true,
                },
                stderr,
            ),
        ],
        arguments,
    )
}

#[cfg(test)]
mod tests {
    #[test]
    fn harness_feedback_crosses_api_and_mcp_without_replacing_the_terminal() {
        use gyro_core::{CapabilityResponse, CapabilityResult, GyroPaths};
        let mut response = CapabilityResponse::completed(
            "test",
            CapabilityResult {
                call_id: uuid::Uuid::nil(),
                capability_id: gyro_core::CapabilityId::TerminalOpen,
                summary: "Running".into(),
                data: serde_json::json!({"pane": {"status": "running", "outputCursor": {"start": 0, "end": 5, "generation": "a"}}}),
                resource: Some(gyro_core::CapabilityResourceRef {
                    id: "terminal:owned".into(),
                    kind: "terminal".into(),
                    label: "Build".into(),
                }),
            },
        );
        gyro_core::provider_runtime::tool_batch::add_recovery_feedback(&mut response);
        let api: serde_json::Value = serde_json::from_str(
            &gyro_core::provider_runtime::tool_batch::model_response_text(&response).unwrap(),
        )
        .unwrap();
        let paths =
            GyroPaths::from_base_dir(std::env::temp_dir().join("gyro-harness-feedback-test"));
        let mcp = crate::capabilities::mcp_server::capability_mcp_response(&paths, response, false)
            .unwrap();
        let tool: serde_json::Value =
            serde_json::from_str(mcp["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(api["result"]["resource"], tool["resource"]);
        assert_eq!(api["result"]["data"], tool["data"]);
        assert_eq!(api["result"]["summary"], tool["summary"]);
        assert!(tool["summary"]
            .as_str()
            .unwrap()
            .contains("gyro_terminal_wait"));
    }
    use super::*;

    #[test]
    fn terminal_cursor_sends_only_new_evidence_through_api_and_mcp() {
        use gyro_core::{CapabilityResponse, CapabilityResult, GyroPaths};
        let paths =
            GyroPaths::from_base_dir(std::env::temp_dir().join("gyro-terminal-cursor-test"));
        let previous = "compile cache hit\n".repeat(380);
        let appended = "FAILED: final check 🦀\n";
        let known = TerminalOutputCursor {
            generation: "same-command".into(),
            start: 0,
            end: previous.len() as u64,
        };
        let full = format!("{previous}{appended}");
        let full_cursor = TerminalOutputCursor {
            end: full.len() as u64,
            ..known.clone()
        };
        let mut output = Some(full.clone());
        let mut cursor = full_cursor.clone();
        assert!(retain_appended_output(&mut output, &mut cursor, &known));
        assert_eq!(output.as_deref(), Some(appended));
        assert_eq!(cursor.start, known.end);
        assert_eq!(cursor.end, full_cursor.end);
        let observation = |output: Option<String>, cursor: &TerminalOutputCursor| {
            json!({"completed": true, "exitCode": 1,
                "pane": {"output": output, "outputRevision": 2, "outputCursor": cursor, "status":"failed","outputComplete":true}})
        };
        let entire =
            bound_terminal_result(observation(Some(full), &full_cursor), &json!({})).unwrap();
        let mut data = observation(output, &cursor);
        data["outputDelta"] = json!(true);
        let delta = bound_terminal_result(data, &json!({})).unwrap();
        for id in [CapabilityId::TerminalRead, CapabilityId::TerminalWait] {
            let (properties, _) = capability_output_budget::schema(id).unwrap();
            assert!(properties["knownOutputCursor"].is_object());
            let response = |data| {
                CapabilityResponse::completed(
                    "test",
                    CapabilityResult {
                        call_id: uuid::Uuid::nil(),
                        capability_id: id,
                        summary: "Terminal observation".into(),
                        data,
                        resource: None,
                    },
                )
            };
            let api_full = gyro_core::provider_runtime::tool_batch::model_response_text(&response(
                entire.clone(),
            ))
            .unwrap();
            let api = gyro_core::provider_runtime::tool_batch::model_response_text(&response(
                delta.clone(),
            ))
            .unwrap();
            let mcp_full = crate::capabilities::mcp_server::capability_mcp_response(
                &paths,
                response(entire.clone()),
                false,
            )
            .unwrap();
            let mcp = crate::capabilities::mcp_server::capability_mcp_response(
                &paths,
                response(delta.clone()),
                false,
            )
            .unwrap();
            let mcp = mcp["content"][0]["text"].as_str().unwrap();
            let mcp_full = mcp_full["content"][0]["text"].as_str().unwrap();
            println!(
                "{id}: API {} -> {} bytes, MCP {} -> {} bytes",
                api_full.len(),
                api.len(),
                mcp_full.len(),
                mcp.len()
            );
            assert!(api.len() * 5 < api_full.len());
            assert!(mcp.len() * 5 < mcp_full.len());
            let api = serde_json::from_str::<Value>(&api).unwrap();
            let mcp = serde_json::from_str::<Value>(mcp).unwrap();
            for data in [&api["result"]["data"], &mcp["data"]] {
                assert_eq!(data["outputDelta"], true);
                assert_eq!(data["pane"]["output"], appended);
                assert_eq!(data["pane"]["outputCursor"]["start"], known.end);
                assert_eq!(data["pane"]["outputRevision"], 2);
                assert_eq!(data["pane"]["outputComplete"], true);
                assert_eq!(data["exitCode"], 1);
            }
        }
    }

    #[test]
    fn terminal_cursor_falls_back_for_stale_positions_or_credentials_crossing_it() {
        let text = "🦀 fresh output";
        let retained = TerminalOutputCursor {
            generation: "command".into(),
            start: 50,
            end: 50 + text.len() as u64,
        };
        for invalid in [
            TerminalOutputCursor {
                generation: "old-command".into(),
                ..retained.clone()
            },
            TerminalOutputCursor {
                start: 0,
                end: 49,
                ..retained.clone()
            },
            TerminalOutputCursor {
                end: 51,
                ..retained.clone()
            },
            TerminalOutputCursor {
                end: retained.end + 1,
                ..retained.clone()
            },
        ] {
            let mut output = Some(text.into());
            let mut cursor = retained.clone();
            assert!(!retain_appended_output(&mut output, &mut cursor, &invalid));
            assert_eq!(output.as_deref(), Some(text));
            assert_eq!(cursor.start, retained.start);
        }
        let mut output = Some(text.into());
        let mut cursor = retained.clone();
        assert!(retain_appended_output(&mut output, &mut cursor, &retained));
        assert_eq!(output.as_deref(), Some(""));
        assert_eq!(cursor.start, retained.end);

        let prefix = "{\"token\":\"";
        let suffix = "test-only-terminal-value\"}\n";
        assert!(matches!(
            gyro_core::security::redact_secrets_cow(suffix),
            Cow::Borrowed(_)
        ));
        let full = format!("{prefix}{suffix}");
        let mut output = Some(full.clone());
        let mut retained = TerminalOutputCursor {
            generation: "command".into(),
            start: 0,
            end: full.len() as u64,
        };
        let known = TerminalOutputCursor {
            end: prefix.len() as u64,
            ..retained.clone()
        };
        assert!(!retain_appended_output(&mut output, &mut retained, &known));
        let bounded = bound_terminal_result(json!({"pane":{"output":output}}), &json!({})).unwrap();
        let text = bounded["pane"]["output"].as_str().unwrap();
        assert!(text.contains("[REDACTED]"));
        assert!(!text.contains("test-only-terminal-value"));
    }

    #[test]
    fn terminal_replies_are_compact_on_api_and_mcp_for_every_operation() {
        use gyro_core::{CapabilityResponse, CapabilityResult, GyroPaths};
        let paths = GyroPaths::from_base_dir(std::env::temp_dir().join("gyro-terminal-wire-test"));
        for id in [
            CapabilityId::TerminalOpen,
            CapabilityId::TerminalRead,
            CapabilityId::TerminalWait,
            CapabilityId::TerminalInput,
            CapabilityId::TerminalStop,
        ] {
            let data = bound_terminal_result(json!({
                "completed":true, "exitCode":1,
                "pane":{"command":"script ".repeat(8000), "output":format!("{}FINAL FAILURE", "log\n".repeat(3000)),
                    "outputRevision":17, "status":"done", "exitCode":1}
            }), &json!({})).unwrap();
            let response = CapabilityResponse::completed(
                "test",
                CapabilityResult {
                    call_id: uuid::Uuid::new_v4(),
                    capability_id: id,
                    summary: "Command finished".into(),
                    data,
                    resource: None,
                },
            );
            let api: serde_json::Value = serde_json::from_str(
                &gyro_core::provider_runtime::tool_batch::model_response_text(&response).unwrap(),
            )
            .unwrap();
            let mcp =
                crate::capabilities::mcp_server::capability_mcp_response(&paths, response, false)
                    .unwrap();
            let native: serde_json::Value =
                serde_json::from_str(mcp["content"][0]["text"].as_str().unwrap()).unwrap();
            for actual in [&api["result"]["data"], &native["data"]] {
                let output = actual["pane"]["output"].as_str().unwrap();
                assert!(output.len() < 2400 && output.contains("spill://"));
                assert!(output.ends_with("FINAL FAILURE"));
                assert!(actual["pane"].get("command").is_none());
                assert_eq!(actual["exitCode"], 1);
                assert_eq!(actual["pane"]["outputRevision"], 17);
                assert!(actual["outputWindow"].is_object());
            }
        }
    }

    #[test]
    fn terminal_input_types_text_then_one_named_key() {
        assert_eq!(
            terminal_input_bytes(&json!({"text": "y\n"})).unwrap(),
            "y\n"
        );
        assert_eq!(
            terminal_input_bytes(&json!({"key": "ctrl-c"})).unwrap(),
            "\x03"
        );
        assert_eq!(
            terminal_input_bytes(&json!({"text": "print(1)", "key": "enter"})).unwrap(),
            "print(1)\r"
        );
        for key in INPUT_KEYS {
            assert!(input_key_sequence(key).is_some(), "{key} has no sequence");
        }
        for bad in [
            json!({}),
            json!({"text": ""}),
            json!({"key": "f13"}),
            json!({"text": 3}),
            json!({"text": "a\u{0}b"}),
            json!({"text": "x".repeat(MAX_TERMINAL_INPUT_BYTES + 1)}),
        ] {
            assert!(terminal_input_bytes(&bad).is_err(), "{bad} was accepted");
        }
    }

    #[test]
    fn terminal_reply_does_not_replay_command_or_pane_chrome() {
        let snapshot = json!({
            "completed": true, "exitCode": 1,
            "owner": {"kind": "model", "sessionId": "session"},
            "pane": {
                "command": format!("python3 -c '{}'", "script body ".repeat(4000)),
                "cols": 120, "rows": 32, "profileId": null, "title": "Model · python3",
                "output": "FAILED: exact diagnostic 🦀\n", "outputRevision": 42,
                "outputComplete": true, "status": "done", "exitCode": 1,
                "workingDirectory": "/workspace", "paneId": "model:session",
                "hasForegroundJob": false
            }
        });
        let bounded = bound_terminal_result(snapshot.clone(), &json!({})).unwrap();
        for field in ["command", "cols", "rows", "profileId", "title"] {
            assert!(bounded["pane"].get(field).is_none(), "{field}");
        }
        for field in [
            "output",
            "outputRevision",
            "outputComplete",
            "status",
            "exitCode",
            "workingDirectory",
            "paneId",
            "hasForegroundJob",
        ] {
            assert_eq!(bounded["pane"][field], snapshot["pane"][field], "{field}");
        }
        assert_eq!(bounded["owner"], snapshot["owner"]);
        assert_eq!(bounded["completed"], true);
        assert_eq!(bounded["exitCode"], 1);
        assert_eq!(bounded["outputWindow"]["truncated"], false);
        let before = serde_json::to_vec(&snapshot).unwrap().len();
        let after = serde_json::to_vec(&bounded).unwrap().len();
        println!("terminal command fixture: {before} -> {after} serialized bytes");
        assert!(after * 20 < before);
        assert!(snapshot["pane"]["command"].as_str().unwrap().len() > 40_000);
    }

    #[test]
    fn terminal_reply_keeps_output_pages_recoverable() {
        let output = "🦀 exact line\n".repeat(1000);
        let snapshot = json!({
            "pane": {"command": "large command ".repeat(4000), "output": output,
                "outputRevision": 7, "status": "done", "exitCode": 0},
            "completed": true, "exitCode": 0
        });
        let tail = bound_terminal_result(snapshot.clone(), &json!({"maxBytes": 2048})).unwrap();
        assert_eq!(tail["outputWindow"]["truncated"], true);
        assert!(tail["outputWindow"]["previousOffset"].is_number());
        let mut offset = 0;
        let mut restored = String::new();
        loop {
            let page = bound_terminal_result(
                snapshot.clone(),
                &json!({"maxBytes": 2048, "outputOffset": offset}),
            )
            .unwrap();
            restored.push_str(page["pane"]["output"].as_str().unwrap());
            assert_eq!(page["pane"]["outputRevision"], 7);
            let Some(next) = page["outputWindow"]["nextOffset"].as_u64() else {
                break;
            };
            assert!(next > offset);
            offset = next;
        }
        assert_eq!(restored, output);
    }

    #[test]
    fn clipped_ui_refresh_keeps_full_output_and_other_channels_untouched() {
        let cache = RetainedTaskOutputs::default();
        let full = Arc::new(
            json!({"id":"output:owner:test","taskId":"test","status":"failed","stdout":"🦀 exact line\n".repeat(20_000),"stderr":"FINAL FAILURE"}),
        );
        cache.remember("workspace", "owner", full.clone());
        let mut context = WorkspaceContextSnapshot::empty("workspace");
        context.active_output = Some(Arc::new(
            json!({"id":"output:owner:test","lines":["🦀 clipped preview"],"label":"Test output"}),
        ));
        cache.restore_context("workspace", &mut context);
        let active = context.active_output.as_ref().unwrap();
        assert!(Arc::ptr_eq(active, &full));
        let page = bound_command_result(active, &json!({"stdoutOffset":0})).unwrap();
        assert!(page["stdoutWindow"]["nextOffset"].as_u64().unwrap() > 0);
        let retained = cache
            .get("workspace", Some("owner"), "output:owner:test")
            .unwrap();
        assert!(Arc::ptr_eq(&retained, &full));
        assert!(cache
            .get("workspace", Some("another-session"), "output:owner:test")
            .is_none());
        assert!(cache
            .get("another-workspace", Some("owner"), "output:owner:test")
            .is_none());
        let other = Arc::new(json!({"id":"user-selected-channel","lines":["Other output"]}));
        context.active_output = Some(other.clone());
        cache.restore_context("workspace", &mut context);
        assert_eq!(context.active_output, Some(other));
    }

    #[test]
    fn retained_command_pages_keep_selected_logs_and_the_exit_status() {
        let stdout = "stdout 🦀 \"quoted\"\n".repeat(200);
        let stderr = "stderr é: detail\n".repeat(100);
        let output = json!({
            "id": "output:chat:call",
            "status": "failed",
            "exitCode": 7,
            "stdout": stdout,
            "stderr": stderr
        });
        let preview = retained_command_result(&output, &json!({"maxBytes": 1024})).unwrap();
        assert_eq!(
            preview,
            bound_command_result(&output, &json!({"maxBytes": 1024})).unwrap()
        );
        assert!(preview["stdout"].as_str().unwrap().contains("stdout"));
        assert!(preview["stderr"].as_str().unwrap().contains("stderr"));
        for (stream, offset, window, omitted, expected) in [
            (
                "stdout",
                "stdoutOffset",
                "stdoutWindow",
                "stderrOmitted",
                &stdout,
            ),
            (
                "stderr",
                "stderrOffset",
                "stderrWindow",
                "stdoutOmitted",
                &stderr,
            ),
        ] {
            let mut position = 0;
            let mut reconstructed = String::new();
            loop {
                let page = retained_command_result(
                    &output,
                    &json!({"maxBytes": 1024, (offset): position}),
                )
                .unwrap();
                assert_eq!(page["exitCode"], 7);
                assert_eq!(page["status"], "failed");
                assert_eq!(page["id"], output["id"]);
                assert_eq!(page[omitted], true);
                assert!(page.get("evidenceSummary").is_none());
                assert_eq!(page[window]["requestedOffset"], position);
                reconstructed.push_str(page[stream].as_str().unwrap());
                let Some(next) = page[window]["nextOffset"].as_u64() else {
                    break;
                };
                assert!(next > position);
                position = next;
            }
            assert_eq!(&reconstructed, expected);
        }

        let both = retained_command_result(
            &output,
            &json!({"maxBytes": 1024, "stdoutOffset": 2, "stderrOffset": 3}),
        )
        .unwrap();
        assert!(stdout[2..].starts_with(both["stdout"].as_str().unwrap()));
        assert!(stderr[3..].starts_with(both["stderr"].as_str().unwrap()));
        assert!(both["stdoutOmitted"].is_null() && both["stderrOmitted"].is_null());
        assert!(retained_command_result(&output, &json!({"stdoutOffset": -1})).is_err());
    }

    #[test]
    fn output_cache_evicts_old_entries_by_count_and_total_bytes() {
        let cache = RetainedTaskOutputs::default();
        for index in 0..RETAINED_OUTPUT_COUNT + 1 {
            cache.remember(
                "workspace",
                "owner",
                Arc::new(json!({"id":format!("output-{index}"),"stdout":"done"})),
            );
        }
        assert!(cache.get("workspace", Some("owner"), "output-0").is_none());
        assert!(cache.get("workspace", Some("owner"), "output-16").is_some());
        let cache = RetainedTaskOutputs::default();
        for index in 0..3 {
            cache.remember(
                "workspace",
                "owner",
                Arc::new(json!({"id":format!("large-{index}"),"stdout":"x".repeat(RETAINED_OUTPUT_BYTES/2)})),
            );
        }
        assert!(cache.get("workspace", Some("owner"), "large-0").is_none());
        assert!(cache.get("workspace", Some("owner"), "large-2").is_some());
        let entries = cache.entries.lock().unwrap();
        assert!(entries.iter().map(|entry| entry.bytes).sum::<usize>() <= RETAINED_OUTPUT_BYTES);
    }
}

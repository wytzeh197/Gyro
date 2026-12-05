use super::{dispatch::value, err, Runtime};
use crate::{app_preview, browser::preview, ide, session_browser, stores};
use gyro_remote::protocol::ProjectTool;
use serde_json::{json, Value};
use std::path::Path;
use tauri::Manager;

pub(super) fn execute(
    runtime: &Runtime,
    session_id: &str,
    tool: &ProjectTool,
    action: &str,
    root_id: Option<&str>,
    payload: Option<&Value>,
) -> Result<Value, String> {
    let session = runtime.session(session_id)?;
    let root = session
        .workspace_path
        .to_str()
        .ok_or("Invalid workspace path")?;
    let data = payload.cloned().unwrap_or_else(|| json!({}));
    let field = |key: &str| data[key].as_str().ok_or_else(|| format!("Missing {key}"));
    let app = &runtime.app;
    match (tool, action) {
        (ProjectTool::Memory, _) => crate::features::project_memory::commands::request(
            app, session_id, root_id, action, data,
        )
        .map_err(err),
        (ProjectTool::Reviews, _) => {
            crate::features::code_reviews::commands::request(app, session_id, root_id, action, data)
                .map_err(err)
        }
        (ProjectTool::Artifacts, _) => {
            // A peer reaches only this project's artifacts and exports only into it.
            let mut data = data;
            if matches!(action, "list" | "create" | "export_to_workspace") {
                data["workspacePath"] = json!(root);
            }
            if let Some(other) = data["sessionId"].as_str().filter(|id| *id != session_id) {
                if runtime.session(other)?.workspace_path != session.workspace_path {
                    return Err("That artifact belongs to another project".into());
                }
            }
            crate::features::artifacts::commands::handle(app, action, data).map_err(err)
        }
        (ProjectTool::Tasks, "list") => {
            value(ide::task_discovery::task_discover_impl(root).map_err(err)?)
        }
        (ProjectTool::Tasks, "result" | "test-result") => value(
            runtime
                .store
                .task_result(Path::new(root), action == "test-result")
                .map_err(err)?,
        ),
        (ProjectTool::Tasks, "cancel") => {
            let root = Path::new(root).canonicalize().map_err(err)?;
            Ok(json!(crate::state::managers::cancel_task_run(
                &root,
                field("id")?
            )))
        }
        (ProjectTool::Tasks, "run" | "test") => {
            let id = field("id")?.to_owned();
            let command = field("command")?.to_owned();
            let args = serde_json::from_value(data["args"].clone()).map_err(err)?;
            let test = action == "test";
            let output = if test {
                ide::tasks::test_run_blocking(ide::types::TestRunRequest {
                    workspace_path: root.into(),
                    test_ids: Some(vec![id.clone()]),
                    command: Some(command),
                    args: Some(args),
                })?
            } else {
                ide::tasks::task_run_blocking(ide::types::TaskRunRequest {
                    workspace_path: root.into(),
                    task_id: id.clone(),
                    command,
                    args,
                })?
            };
            let mut result = value(output)?;
            result["taskId"] = json!(id);
            runtime
                .store
                .save_task_result(Path::new(root), test, &result)
                .map_err(err)?;
            Ok(result)
        }
        (ProjectTool::Agents, "list") => {
            let rows = crate::delegated_agents::list(app, session_id).map_err(err)?;
            Ok(json!(rows.iter().filter(|agent| runtime.session(&agent.agent_id).is_ok())
                .map(|agent| json!({"id":agent.agent_id, "title":agent.name, "status":agent.status,
                    "task":agent.task, "summary":agent.summary, "runId":agent.run_id, "turnId":agent.parent_turn_id}))
                .collect::<Vec<_>>()))
        }
        (ProjectTool::Agents, "stop") => {
            let id = field("id")?;
            runtime.session(id)?;
            let turn = field("turnId")?;
            let stopped = crate::delegated_agents::stop_for_turn(app, session_id, id, Some(turn))
                .map_err(err)?;
            Ok(json!({"status":stopped.status}))
        }
        (ProjectTool::Automations, "list" | "run" | "pause" | "resume" | "edit") => {
            let store = stores::open_automation_store()?;
            let canonical = Path::new(root).canonicalize().map_err(err)?;
            let rows = store
                .list_automations()
                .map_err(err)?
                .into_iter()
                .filter(|a| {
                    a.execution
                        .workspace_path
                        .as_deref()
                        .and_then(|p| Path::new(p).canonicalize().ok())
                        .as_ref()
                        == Some(&canonical)
                });
            if action == "list" {
                return Ok(json!(rows
                    .map(|a| json!({"id":a.id,"title":a.title,"status":a.status,"prompt":a.prompt,"updatedAt":a.updated_at,"editable":a.execution.workflow_binding.is_none()}))
                    .collect::<Vec<_>>()));
            }
            let id = stores::parse_uuid(field("id")?)?;
            let automation = rows
                .into_iter()
                .find(|a| a.id == id)
                .ok_or("Automation is outside this project")?;
            let workspace = automation
                .execution
                .workspace_path
                .as_deref()
                .ok_or("Missing project")?;
            let updated = match action {
                "pause" | "resume" => store
                    .set_status_in_workspace(
                        id,
                        if action == "pause" {
                            gyro_core::AutomationStatus::Paused
                        } else {
                            gyro_core::AutomationStatus::Current
                        },
                        Some(workspace),
                    )
                    .map_err(err)?
                    .ok_or("Automation changed projects")?,
                "edit" => {
                    if automation.execution.workflow_binding.is_some() {
                        return Err("Edit this workflow in its setup screen".into());
                    }
                    let expected =
                        serde_json::from_value(data["updatedAt"].clone()).map_err(err)?;
                    if automation.updated_at != expected {
                        return Err("Automation changed on the host. Refresh before editing".into());
                    }
                    let mut draft: gyro_core::CreateAutomationRequest =
                        serde_json::from_value(value(&automation)?).map_err(err)?;
                    draft.title = field("title")?.to_owned();
                    draft.prompt = field("prompt")?.to_owned();
                    if draft.title.len() > 512 || draft.prompt.len() > 65536 {
                        return Err("Automation text exceeds the edit limit".into());
                    }
                    store
                        .edit_automation_with_expected(id, draft, Some(expected))
                        .map_err(err)?
                }
                _ => store
                    .queue_project_automation_now(id, workspace)
                    .map_err(err)?
                    .ok_or("Automation is no longer available in this project")?,
            };
            crate::automation::commands::emit_automation_update(app, &updated);
            app.state::<crate::automation::runtime::AutomationSchedulerControl>()
                .wake();
            Ok(json!({"queued":action == "run"}))
        }
        (ProjectTool::AppPreview, "status") => value(app_preview::selected(app, session_id, root)?),
        (ProjectTool::AppPreview, "targets") => app_preview::shared_targets(app, session_id, root),
        (ProjectTool::AppPreview, "select") => value(app_preview::select_shared_target(
            app,
            session_id,
            root,
            field("id")?,
        )?),
        #[cfg(target_os = "macos")]
        (ProjectTool::AppPreview, "schemes") => app_preview::shared_schemes(session_id, root),
        #[cfg(target_os = "macos")]
        (ProjectTool::AppPreview, "frame") => app_preview::simulator_frame(app, session_id, root),
        #[cfg(target_os = "macos")]
        (ProjectTool::AppPreview, "crop") => {
            let shot = app_preview::crop_capture(
                app,
                session_id,
                root,
                field("captureId")?,
                serde_json::from_value(data["region"].clone()).map_err(err)?,
            )?;
            preview::mark_capture_owner(
                &gyro_core::GyroPaths::for_current_user().map_err(err)?,
                shot["filename"].as_str().ok_or("Missing capture")?,
                session_id,
            )?;
            Ok(shot)
        }
        (ProjectTool::AppPreview, "capture" | "run") => {
            let captured = if action == "capture" {
                app_preview::capture(app, session_id, root)?
            } else {
                #[cfg(target_os = "macos")]
                {
                    app_preview::run_simulator(
                        app,
                        session_id,
                        root,
                        serde_json::from_value(data).map_err(err)?,
                    )?
                }
                #[cfg(not(target_os = "macos"))]
                {
                    return Err("Simulator builds require macOS".into());
                }
            };
            let filename = captured
                .pointer("/screenshot/filename")
                .and_then(Value::as_str)
                .ok_or("Missing capture")?;
            preview::mark_capture_owner(
                &gyro_core::GyroPaths::for_current_user().map_err(err)?,
                filename,
                session_id,
            )?;
            Ok(captured)
        }
        (ProjectTool::AppPreview, "click") => app_preview::click(
            app,
            session_id,
            root,
            field("captureId")?,
            data["x"].as_f64().ok_or("Missing x")?,
            data["y"].as_f64().ok_or("Missing y")?,
        ),
        (ProjectTool::Browser, "status") => value(
            app.state::<session_browser::SessionBrowserManager>()
                .get_snapshot(session_id)?,
        ),
        (ProjectTool::Browser, "navigate") => {
            let url = field("url")?;
            if app
                .state::<session_browser::SessionBrowserManager>()
                .get_snapshot(session_id)?
                .is_some()
            {
                value(session_browser::navigate_session_browser(
                    app, session_id, url,
                )?)
            } else {
                value(session_browser::open_session_browser(
                    app,
                    session_browser::SessionBrowserOpenRequest {
                        session_id: session_id.into(),
                        workspace_key: root.into(),
                        url: url.into(),
                        bounds: None,
                        visible: Some(false),
                    },
                )?)
            }
        }
        (ProjectTool::Browser, "back" | "forward") => value(
            session_browser::history_session_browser(app, session_id, action)?,
        ),
        (ProjectTool::Browser, "reload") => {
            value(session_browser::reload_session_browser(app, session_id)?)
        }
        (ProjectTool::Browser, "capture") => {
            value(preview::capture_session_browser_blocking(app, session_id)?)
        }
        (ProjectTool::Browser, "scroll" | "type") => {
            let manager = app.state::<session_browser::SessionBrowserManager>();
            let (lease, document) = manager.capture_document(session_id)?;
            if document.workspace_key != root {
                return Err("Browser belongs to a different workspace".into());
            }
            let reference = manager.pointer_reference(session_id, field("captureId")?)?;
            if document.url != reference.url {
                return Err("Browser changed. Refresh first".into());
            }
            let args = if action == "type" {
                let text = field("text")?;
                if text.len() > 16384 {
                    return Err("Browser input is too long".into());
                }
                json!({"text":text, "submit":data["submit"].as_bool().unwrap_or(false)})
            } else {
                json!({"dy":data["dy"].as_i64().ok_or("Missing scroll distance")?.clamp(-2048,2048)})
            };
            session_browser::call_agent_for(app, lease, document, action, args)
        }
        (ProjectTool::Browser, "click") => crate::browser_pointer::execute(
            app,
            session_id,
            "Gyro",
            &json!({
                "action":"click", "captureId":field("captureId")?, "x":data["x"], "y":data["y"],
            }),
        )
        .map(|outcome| outcome.data),
        _ => Err("This project tool action is unavailable on the host".into()),
    }
}

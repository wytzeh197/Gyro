//! Durable chat and workspace artifacts: model tools, desktop IPC, and live UI updates.
pub(crate) mod capability;
pub(crate) mod commands;

use serde_json::json;
use tauri::Emitter;
use uuid::Uuid;

pub(crate) const ARTIFACTS_UPDATED_EVENT: &str = "gyro-artifacts-updated";

pub(crate) fn emit_artifacts_updated(
    app: &tauri::AppHandle,
    session_id: Uuid,
    workspace_path: &str,
    artifact_id: &str,
    action: &str,
    open_panel: bool,
) {
    let _ = app.emit(
        ARTIFACTS_UPDATED_EVENT,
        json!({
            "sessionId": session_id.to_string(),
            "workspacePath": workspace_path,
            "artifactId": artifact_id,
            "action": action,
            "openPanel": open_panel,
        }),
    );
}

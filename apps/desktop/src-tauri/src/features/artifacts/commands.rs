use super::emit_artifacts_updated;
use crate::stores::open_store;
use anyhow::{anyhow, ensure, Result};
use gyro_core::artifacts::{
    ArtifactCreateInput, ArtifactListFilter, ArtifactUpdateInput, MAX_ARTIFACT_CONTENT_BYTES,
};
use serde_json::{json, Value};
use std::path::Path;
use uuid::Uuid;

#[tauri::command]
pub(crate) async fn artifacts_request(
    app: tauri::AppHandle,
    action: String,
    payload: Option<Value>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        handle(&app, &action, payload.unwrap_or_else(|| json!({})))
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

pub(crate) fn handle(app: &tauri::AppHandle, action: &str, payload: Value) -> Result<Value> {
    ensure!(
        serde_json::to_vec(&payload)?.len() <= MAX_ARTIFACT_CONTENT_BYTES + 32 * 1024,
        "artifact request exceeds the maximum payload size"
    );
    let store = open_store().map_err(anyhow::Error::msg)?;
    match action {
        "list" => {
            let filter = ArtifactListFilter {
                session_id: optional_uuid(&payload, "sessionId")?,
                workspace_path: optional_string(&payload, "workspacePath"),
                kind: optional_string(&payload, "kind"),
                format: optional_string(&payload, "format"),
                query: optional_string(&payload, "query"),
                pinned_only: payload
                    .get("pinnedOnly")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                include_deleted: payload
                    .get("includeDeleted")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                only_deleted: payload
                    .get("onlyDeleted")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                offset: payload.get("offset").and_then(Value::as_u64).unwrap_or(0) as usize,
                limit: payload
                    .get("limit")
                    .and_then(Value::as_u64)
                    .map(|n| n as usize),
            };
            let page = store.list_artifacts(&filter)?;
            Ok(serde_json::to_value(page)?)
        }
        "list_session" => {
            let session_id = required_uuid(&payload, "sessionId")?;
            let include_deleted = payload
                .get("includeDeleted")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let items = store.list_session_artifacts_full(session_id, include_deleted)?;
            Ok(json!({ "items": items }))
        }
        "get" => {
            let session_id = required_uuid(&payload, "sessionId")?;
            let artifact_id = required_string(&payload, "artifactId")?;
            let include_deleted = payload
                .get("includeDeleted")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let artifact = store
                .get_artifact(session_id, &artifact_id, include_deleted)?
                .ok_or_else(|| anyhow!("artifact {artifact_id:?} was not found"))?;
            let revisions = store.list_artifact_revisions(session_id, &artifact_id)?;
            Ok(json!({
                "artifact": artifact,
                "revisions": revisions,
            }))
        }
        "create" => {
            let session_id = required_uuid(&payload, "sessionId")?;
            let workspace_path = optional_string(&payload, "workspacePath").unwrap_or_default();
            let title = required_string(&payload, "title")?;
            let content = payload
                .get("content")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("content is required"))?
                .to_string();
            let kind = optional_string(&payload, "kind").unwrap_or_else(|| "canvas".into());
            let created = store.create_artifact(ArtifactCreateInput {
                session_id,
                workspace_path,
                artifact_id: optional_string(&payload, "artifactId"),
                kind,
                format: optional_string(&payload, "format"),
                language: optional_string(&payload, "language"),
                title,
                summary: optional_string(&payload, "summary"),
                status: Some("ready".into()),
                content,
                source: "user".into(),
                turn_id: None,
                change_note: optional_string(&payload, "changeNote")
                    .or_else(|| Some("Created manually".into())),
                upsert: payload
                    .get("upsert")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
            })?;
            emit_artifacts_updated(
                app,
                session_id,
                &created.workspace_path,
                &created.artifact_id,
                "created",
                false,
            );
            let revisions = store.list_artifact_revisions(session_id, &created.artifact_id)?;
            Ok(json!({
                "artifact": created,
                "revisions": revisions,
            }))
        }
        "update" => {
            let session_id = required_uuid(&payload, "sessionId")?;
            let artifact_id = required_string(&payload, "artifactId")?;
            let updated = store.update_artifact(ArtifactUpdateInput {
                session_id,
                artifact_id: artifact_id.clone(),
                title: optional_string(&payload, "title"),
                summary: payload
                    .get("summary")
                    .map(|v| v.as_str().map(ToString::to_string)),
                format: optional_string(&payload, "format"),
                language: payload
                    .get("language")
                    .map(|v| v.as_str().map(ToString::to_string)),
                status: optional_string(&payload, "status"),
                pinned: payload.get("pinned").and_then(Value::as_bool),
                content: payload
                    .get("content")
                    .and_then(Value::as_str)
                    .map(ToString::to_string),
                old_string: None,
                new_string: None,
                replace_all: false,
                expected_revision: payload.get("expectedRevision").and_then(Value::as_i64),
                coalesce_turn: false,
                source: "user".into(),
                turn_id: None,
                change_note: optional_string(&payload, "changeNote"),
            })?;
            emit_artifacts_updated(
                app,
                session_id,
                &updated.workspace_path,
                &updated.artifact_id,
                "updated",
                false,
            );
            let revisions = store.list_artifact_revisions(session_id, &updated.artifact_id)?;
            Ok(json!({
                "artifact": updated,
                "revisions": revisions,
            }))
        }
        "restore_revision" => {
            let session_id = required_uuid(&payload, "sessionId")?;
            let artifact_id = required_string(&payload, "artifactId")?;
            let revision = payload
                .get("revision")
                .and_then(Value::as_i64)
                .ok_or_else(|| anyhow!("revision number is required"))?;
            let updated =
                store.restore_artifact_revision(session_id, &artifact_id, revision, "user")?;
            emit_artifacts_updated(
                app,
                session_id,
                &updated.workspace_path,
                &updated.artifact_id,
                "updated",
                false,
            );
            let revisions = store.list_artifact_revisions(session_id, &updated.artifact_id)?;
            Ok(json!({
                "artifact": updated,
                "revisions": revisions,
            }))
        }
        "delete" => {
            let session_id = required_uuid(&payload, "sessionId")?;
            let artifact_id = required_string(&payload, "artifactId")?;
            let permanent = payload
                .get("permanent")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let existing = store.get_artifact(session_id, &artifact_id, true)?;
            let workspace_path = existing
                .as_ref()
                .map(|item| item.workspace_path.clone())
                .unwrap_or_default();
            let deleted = store.delete_artifact(session_id, &artifact_id, permanent)?;
            ensure!(deleted, "artifact {artifact_id:?} was not found");
            emit_artifacts_updated(
                app,
                session_id,
                &workspace_path,
                &artifact_id,
                if permanent { "purged" } else { "deleted" },
                false,
            );
            Ok(json!({
                "deleted": true,
                "permanent": permanent,
                "artifactId": artifact_id,
            }))
        }
        "restore" => {
            let session_id = required_uuid(&payload, "sessionId")?;
            let artifact_id = required_string(&payload, "artifactId")?;
            let restored = store.restore_deleted_artifact(session_id, &artifact_id)?;
            emit_artifacts_updated(
                app,
                session_id,
                &restored.workspace_path,
                &restored.artifact_id,
                "restored",
                false,
            );
            let revisions = store.list_artifact_revisions(session_id, &restored.artifact_id)?;
            Ok(json!({
                "artifact": restored,
                "revisions": revisions,
            }))
        }
        "export_to_workspace" => {
            let session_id = required_uuid(&payload, "sessionId")?;
            let artifact_id = required_string(&payload, "artifactId")?;
            let relative_path = required_string(&payload, "relativePath")?;
            let artifact = store
                .get_artifact(session_id, &artifact_id, false)?
                .ok_or_else(|| anyhow!("artifact {artifact_id:?} was not found"))?;
            let workspace_root = optional_string(&payload, "workspacePath")
                .unwrap_or_else(|| artifact.workspace_path.clone());
            ensure!(
                !workspace_root.trim().is_empty(),
                "no workspace folder is associated with this artifact"
            );
            let normalized = gyro_core::normalize_capability_relative_path(&relative_path)?;
            ensure!(
                !gyro_core::capability_path_is_sensitive(&normalized),
                "cannot export an artifact to a sensitive path ({normalized})"
            );
            let root_path = Path::new(&workspace_root);
            let destination = gyro_core::security::assert_path_inside_workspace(
                root_path,
                Path::new(&normalized),
            )?;
            if let Some(parent) = destination.parent() {
                std::fs::create_dir_all(parent)?;
            }
            // A design artifact stores JSON. The pane renders it to standalone
            // HTML and passes that here so the export is the page a teammate
            // can open, not the scene file.
            let rendered = optional_string(&payload, "content")
                .filter(|_| artifact.format.as_deref() == Some("design"));
            if let Some(rendered) = &rendered {
                anyhow::ensure!(
                    rendered.len() <= MAX_ARTIFACT_CONTENT_BYTES,
                    "exported page exceeds the {} KiB limit",
                    MAX_ARTIFACT_CONTENT_BYTES / 1024
                );
            }
            let bytes = rendered.as_deref().unwrap_or(&artifact.content);
            std::fs::write(&destination, bytes.as_bytes())?;
            Ok(json!({
                "exported": true,
                "path": destination.to_string_lossy(),
                "relativePath": normalized,
                "bytes": bytes.len(),
            }))
        }
        other => Err(anyhow!("unknown artifacts_request action {other:?}")),
    }
}

fn optional_string(payload: &Value, key: &str) -> Option<String> {
    payload
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(ToString::to_string)
}

fn required_string(payload: &Value, key: &str) -> Result<String> {
    optional_string(payload, key).ok_or_else(|| anyhow!("{key} is required"))
}

fn optional_uuid(payload: &Value, key: &str) -> Result<Option<Uuid>> {
    match optional_string(payload, key) {
        Some(raw) => Ok(Some(
            Uuid::parse_str(&raw).map_err(|_| anyhow!("{key} must be a valid UUID"))?,
        )),
        None => Ok(None),
    }
}

fn required_uuid(payload: &Value, key: &str) -> Result<Uuid> {
    optional_uuid(payload, key)?.ok_or_else(|| anyhow!("{key} is required"))
}

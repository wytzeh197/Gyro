use super::emit_artifacts_updated;
use crate::{
    capabilities::access::capability_argument_string,
    capability_workspace_helpers::{workspace_result_byte_limit, workspace_result_bytes_schema},
    state::provider_run::BoundProviderCapabilityContext,
    stores::open_store,
};
use anyhow::{anyhow, ensure, Result};
use gyro_core::{
    artifacts::{
        ArtifactCreateInput, ArtifactListFilter, ArtifactUpdateInput, ALLOWED_ARTIFACT_KINDS,
        ALLOWED_CANVAS_FORMATS, ARTIFACT_SCHEMA_V1,
    },
    CapabilityId, CapabilityRequest, CapabilityResourceRef,
};
use serde_json::{json, Value};
use uuid::Uuid;

pub(crate) fn schema(id: CapabilityId) -> Option<(Value, Vec<&'static str>)> {
    Some(match id {
        CapabilityId::ArtifactList => (
            json!({
                "scope": {
                    "type": "string",
                    "enum": ["session", "workspace"],
                    "default": "session",
                    "description": "List artifacts from the current chat (default) or across all chats in the selected workspace."
                },
                "kind": {
                    "type": "string",
                    "enum": ALLOWED_ARTIFACT_KINDS,
                    "description": "Optional filter by artifact kind."
                },
                "format": {
                    "type": "string",
                    "enum": ALLOWED_CANVAS_FORMATS,
                    "description": "Optional filter by canvas format."
                },
                "query": {
                    "type": "string",
                    "description": "Optional case-insensitive substring search across title, id, summary, and content."
                },
                "pinnedOnly": {
                    "type": "boolean",
                    "description": "When true, return only pinned artifacts."
                },
                "includeDeleted": {
                    "type": "boolean",
                    "description": "When true, include soft-deleted artifacts."
                },
                "offset": {
                    "type": "integer",
                    "minimum": 0,
                    "description": "Zero-based pagination offset."
                },
                "limit": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 100,
                    "description": "Maximum number of artifacts to return (default 50)."
                },
                "maxBytes": workspace_result_bytes_schema()
            }),
            vec![],
        ),
        CapabilityId::ArtifactRead => (
            json!({
                "id": {
                    "type": "string",
                    "description": "Stable artifact id to read."
                },
                "sessionId": {
                    "type": "string",
                    "description": "Optional chat session UUID when reading an artifact from another chat in this workspace."
                },
                "includeRevisions": {
                    "type": "boolean",
                    "description": "When true, include recent revision metadata (without full historical bodies)."
                },
                "revision": {
                    "type": "integer",
                    "minimum": 1,
                    "description": "Optional specific historical revision number to read."
                },
                "maxBytes": workspace_result_bytes_schema()
            }),
            vec!["id"],
        ),
        CapabilityId::ArtifactCreate => (
            json!({
                "id": {
                    "type": "string",
                    "description": "Optional stable kebab-case id (e.g. 'pricing-calculator'). Derived from title if omitted."
                },
                "kind": {
                    "type": "string",
                    "enum": ALLOWED_ARTIFACT_KINDS,
                    "default": "canvas",
                    "description": "Artifact kind. Use 'canvas' for HTML prototypes, Markdown documents, code snippets, or plain text; 'table' or 'diagram' for structured visuals."
                },
                "format": {
                    "type": "string",
                    "enum": ALLOWED_CANVAS_FORMATS,
                    "description": "Canvas format: 'html' for interactive rendered previews, 'markdown' for formatted documents, 'code' for inert source code, or 'text' for plain writing."
                },
                "language": {
                    "type": "string",
                    "description": "Optional programming language for 'code' artifacts (e.g. 'typescript', 'rust', 'sql')."
                },
                "title": {
                    "type": "string",
                    "description": "Concise human-readable title shown in Canvas and the Artifacts page."
                },
                "summary": {
                    "type": "string",
                    "description": "Optional short one-line summary of the artifact."
                },
                "content": {
                    "type": "string",
                    "description": "Complete artifact content (up to 256 KiB). For structured kinds like table/diagram, pass valid JSON matching the artifact shape."
                },
                "openPanel": {
                    "type": "boolean",
                    "default": true,
                    "description": "When true (default for canvas/table/diagram), open and select this artifact in the chat Canvas panel."
                }
            }),
            vec!["title", "content"],
        ),
        CapabilityId::ArtifactUpdate => (
            json!({
                "id": {
                    "type": "string",
                    "description": "Existing artifact id to revise."
                },
                "title": {
                    "type": "string",
                    "description": "Optional updated title."
                },
                "summary": {
                    "type": "string",
                    "description": "Optional updated short summary."
                },
                "format": {
                    "type": "string",
                    "enum": ALLOWED_CANVAS_FORMATS,
                    "description": "Optional updated canvas format."
                },
                "language": {
                    "type": "string",
                    "description": "Optional updated language hint for code artifacts."
                },
                "pinned": {
                    "type": "boolean",
                    "description": "Optional pin state."
                },
                "content": {
                    "type": "string",
                    "description": "Full replacement content. Omit when using oldString/newString."
                },
                "oldString": {
                    "type": "string",
                    "description": "Exact existing substring to replace in content. Read the artifact first."
                },
                "newString": {
                    "type": "string",
                    "description": "Replacement text for oldString."
                },
                "replaceAll": {
                    "type": "boolean",
                    "description": "When true with oldString/newString, replace every exact match."
                },
                "expectedRevision": {
                    "type": "integer",
                    "minimum": 1,
                    "description": "Optional optimistic concurrency revision check from gyro_artifact_read."
                },
                "changeNote": {
                    "type": "string",
                    "description": "Short note describing what changed in this revision."
                },
                "openPanel": {
                    "type": "boolean",
                    "default": true,
                    "description": "When true (default), focus the updated artifact in the chat Canvas panel."
                }
            }),
            vec!["id"],
        ),
        CapabilityId::ArtifactDelete => (
            json!({
                "id": {
                    "type": "string",
                    "description": "Artifact id in this chat to delete."
                },
                "reason": {
                    "type": "string",
                    "description": "Optional brief reason for removing the artifact."
                }
            }),
            vec!["id"],
        ),
        _ => return None,
    })
}

pub(crate) fn execute(
    app: &tauri::AppHandle,
    bound: &BoundProviderCapabilityContext,
    request: &CapabilityRequest,
) -> Result<(String, Value, Option<CapabilityResourceRef>)> {
    let session_id = Uuid::parse_str(&bound.session_id)
        .map_err(|_| anyhow!("invalid session id for artifact tool"))?;
    let workspace_path = bound.workspace.to_string_lossy().to_string();
    let store = open_store().map_err(anyhow::Error::msg)?;
    let args = &request.arguments;

    match request.capability_id {
        CapabilityId::ArtifactList => {
            let scope = args
                .get("scope")
                .and_then(Value::as_str)
                .map(|s| s.trim().to_ascii_lowercase())
                .unwrap_or_else(|| "session".into());
            ensure!(
                scope == "session" || scope == "workspace",
                "scope must be 'session' or 'workspace'"
            );
            let filter = ArtifactListFilter {
                session_id: if scope == "session" {
                    Some(session_id)
                } else {
                    None
                },
                workspace_path: if scope == "workspace" {
                    Some(workspace_path.clone())
                } else {
                    None
                },
                kind: optional_string(args, "kind"),
                format: optional_string(args, "format"),
                query: optional_string(args, "query"),
                pinned_only: args
                    .get("pinnedOnly")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                include_deleted: args
                    .get("includeDeleted")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                only_deleted: false,
                offset: args.get("offset").and_then(Value::as_u64).unwrap_or(0) as usize,
                limit: Some(
                    args.get("limit")
                        .and_then(Value::as_u64)
                        .unwrap_or(50)
                        .clamp(1, 100) as usize,
                ),
            };
            let page = store.list_artifacts(&filter)?;
            let byte_limit = workspace_result_byte_limit(args)?;
            let mut items = Vec::new();
            let mut truncated = false;
            for item in &page.items {
                let value = serde_json::to_value(item)?;
                items.push(value);
                let candidate = json!({
                    "schema": ARTIFACT_SCHEMA_V1,
                    "scope": scope,
                    "items": items,
                    "total": page.total,
                    "returned": items.len(),
                    "offset": page.offset,
                    "hasMore": true,
                    "nextOffset": page.offset + items.len(),
                    "truncated": true,
                });
                if serde_json::to_vec(&candidate)?.len() > byte_limit && items.len() > 1 {
                    items.pop();
                    truncated = true;
                    break;
                }
            }
            let returned = items.len();
            let has_more = truncated || page.has_more;
            let next_offset = has_more.then_some(page.offset + returned);
            let data = json!({
                "schema": ARTIFACT_SCHEMA_V1,
                "scope": scope,
                "items": items,
                "total": page.total,
                "returned": returned,
                "offset": page.offset,
                "hasMore": has_more,
                "nextOffset": next_offset,
                "truncated": truncated,
            });
            let summary = if page.total == 0 {
                format!("No artifacts found in {scope}")
            } else {
                format!("Listed {returned} of {} artifacts ({scope})", page.total)
            };
            Ok((summary, data, None))
        }
        CapabilityId::ArtifactRead => {
            let artifact_id = capability_argument_string(args, "id")?;
            let target_session_id = match optional_string(args, "sessionId") {
                Some(raw) => {
                    let parsed = Uuid::parse_str(&raw)
                        .map_err(|_| anyhow!("sessionId must be a valid UUID"))?;
                    // Ensure cross-chat reads stay scoped to this workspace.
                    if parsed != session_id {
                        let art = store
                            .get_artifact(parsed, &artifact_id, false)?
                            .ok_or_else(|| anyhow!("artifact {artifact_id:?} was not found"))?;
                        ensure!(
                            art.workspace_path == workspace_path,
                            "cannot read an artifact belonging to a different workspace"
                        );
                    }
                    parsed
                }
                None => session_id,
            };
            let artifact = store
                .get_artifact(target_session_id, &artifact_id, false)?
                .ok_or_else(|| {
                    anyhow!(
                        "artifact {artifact_id:?} was not found; call gyro_artifact_list to see available ids"
                    )
                })?;

            let requested_revision = args.get("revision").and_then(Value::as_i64);
            let revisions = if args
                .get("includeRevisions")
                .and_then(Value::as_bool)
                .unwrap_or(false)
                || requested_revision.is_some()
            {
                store.list_artifact_revisions(target_session_id, &artifact_id)?
            } else {
                Vec::new()
            };

            let (active_content, active_revision, active_title) = if let Some(target_rev) =
                requested_revision
            {
                let rev = revisions
                    .iter()
                    .find(|entry| entry.revision == target_rev)
                    .ok_or_else(|| {
                        anyhow!("revision {target_rev} of artifact {artifact_id:?} was not found")
                    })?;
                (rev.content.clone(), rev.revision, rev.title.clone())
            } else {
                (
                    artifact.content.clone(),
                    artifact.revision,
                    artifact.title.clone(),
                )
            };

            let byte_limit = workspace_result_byte_limit(args)?;
            let content_budget = byte_limit.saturating_sub(1536).max(512);
            let (content_slice, truncated) = truncate_utf8(&active_content, content_budget);

            let mut data = json!({
                "schema": ARTIFACT_SCHEMA_V1,
                "sessionId": artifact.session_id.to_string(),
                "id": artifact.artifact_id,
                "kind": artifact.kind,
                "format": artifact.format,
                "language": artifact.language,
                "title": active_title,
                "summary": artifact.summary,
                "status": artifact.status,
                "revision": active_revision,
                "latestRevision": artifact.revision,
                "pinned": artifact.pinned,
                "source": artifact.source,
                "contentBytes": active_content.len(),
                "content": content_slice,
                "truncated": truncated,
                "updatedAt": artifact.updated_at,
            });
            if args
                .get("includeRevisions")
                .and_then(Value::as_bool)
                .unwrap_or(false)
            {
                data["revisions"] = json!(revisions
                    .iter()
                    .map(|rev| json!({
                        "revision": rev.revision,
                        "title": rev.title,
                        "source": rev.source,
                        "changeNote": rev.change_note,
                        "contentBytes": rev.content.len(),
                        "createdAt": rev.created_at,
                    }))
                    .collect::<Vec<_>>());
            }
            let summary = format!(
                "Read artifact '{}' (v{}, {} bytes)",
                active_title,
                active_revision,
                active_content.len()
            );
            Ok((summary, data, None))
        }
        CapabilityId::ArtifactCreate => {
            let title = capability_argument_string(args, "title")?;
            let content = args
                .get("content")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("content is required"))?
                .to_string();
            let kind = optional_string(args, "kind").unwrap_or_else(|| "canvas".into());
            let open_panel = args
                .get("openPanel")
                .and_then(Value::as_bool)
                .unwrap_or(matches!(kind.as_str(), "canvas" | "table" | "diagram"));

            let created = store.create_artifact(ArtifactCreateInput {
                session_id,
                workspace_path: workspace_path.clone(),
                artifact_id: optional_string(args, "id"),
                kind,
                format: optional_string(args, "format"),
                language: optional_string(args, "language"),
                title: title.to_string(),
                summary: optional_string(args, "summary"),
                status: Some("ready".into()),
                content,
                source: "model".into(),
                turn_id: bound.turn_id.clone(),
                change_note: Some("Created by model".into()),
                upsert: false,
            })?;

            emit_artifacts_updated(
                app,
                session_id,
                &created.workspace_path,
                &created.artifact_id,
                "created",
                open_panel,
            );

            let data = json!({
                "schema": ARTIFACT_SCHEMA_V1,
                "id": created.artifact_id,
                "sessionId": created.session_id.to_string(),
                "kind": created.kind,
                "format": created.format,
                "language": created.language,
                "title": created.title,
                "summary": created.summary,
                "revision": created.revision,
                "contentBytes": created.content_bytes,
                "updatedAt": created.updated_at,
            });
            let summary = format!(
                "Created {} artifact '{}' (id: {})",
                created.format.as_deref().unwrap_or(&created.kind),
                created.title,
                created.artifact_id
            );
            Ok((summary, data, None))
        }
        CapabilityId::ArtifactUpdate => {
            let artifact_id = capability_argument_string(args, "id")?;
            let open_panel = args
                .get("openPanel")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let updated = store.update_artifact(ArtifactUpdateInput {
                session_id,
                artifact_id: artifact_id.to_string(),
                title: optional_string(args, "title"),
                summary: args
                    .get("summary")
                    .map(|v| v.as_str().map(ToString::to_string)),
                format: optional_string(args, "format"),
                language: args
                    .get("language")
                    .map(|v| v.as_str().map(ToString::to_string)),
                status: None,
                pinned: args.get("pinned").and_then(Value::as_bool),
                content: args
                    .get("content")
                    .and_then(Value::as_str)
                    .map(ToString::to_string),
                old_string: args
                    .get("oldString")
                    .and_then(Value::as_str)
                    .map(ToString::to_string),
                new_string: args
                    .get("newString")
                    .and_then(Value::as_str)
                    .map(ToString::to_string),
                replace_all: args
                    .get("replaceAll")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                expected_revision: args.get("expectedRevision").and_then(Value::as_i64),
                coalesce_turn: false,
                source: "model".into(),
                turn_id: bound.turn_id.clone(),
                change_note: optional_string(args, "changeNote"),
            })?;

            emit_artifacts_updated(
                app,
                session_id,
                &updated.workspace_path,
                &updated.artifact_id,
                "updated",
                open_panel,
            );

            let data = json!({
                "schema": ARTIFACT_SCHEMA_V1,
                "id": updated.artifact_id,
                "sessionId": updated.session_id.to_string(),
                "kind": updated.kind,
                "format": updated.format,
                "language": updated.language,
                "title": updated.title,
                "summary": updated.summary,
                "revision": updated.revision,
                "pinned": updated.pinned,
                "contentBytes": updated.content_bytes,
                "updatedAt": updated.updated_at,
            });
            let summary = format!(
                "Updated artifact '{}' to v{}",
                updated.title, updated.revision
            );
            Ok((summary, data, None))
        }
        CapabilityId::ArtifactDelete => {
            let artifact_id = capability_argument_string(args, "id")?;
            let reason = optional_string(args, "reason");
            let deleted = store.delete_artifact(session_id, &artifact_id, false)?;
            ensure!(
                deleted,
                "artifact {artifact_id:?} was not found in this chat (or was already deleted)"
            );
            emit_artifacts_updated(
                app,
                session_id,
                &workspace_path,
                &artifact_id,
                "deleted",
                false,
            );
            let data = json!({
                "schema": ARTIFACT_SCHEMA_V1,
                "id": artifact_id,
                "deleted": true,
                "recoverable": true,
                "reason": reason,
            });
            let summary = format!("Deleted artifact '{artifact_id}' (recoverable from Trash)");
            Ok((summary, data, None))
        }
        _ => Err(anyhow!("unsupported artifact capability")),
    }
}

fn optional_string(args: &Value, key: &str) -> Option<String> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(ToString::to_string)
}

fn truncate_utf8(text: &str, max_bytes: usize) -> (&str, bool) {
    if text.len() <= max_bytes {
        return (text, false);
    }
    let mut end = max_bytes;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    (&text[..end], true)
}

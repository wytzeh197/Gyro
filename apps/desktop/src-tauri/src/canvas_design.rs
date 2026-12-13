//! `gyro_canvas_apply`: author a design scene with batched, undoable ops.
//!
//! The design document lives in the artifact store, so an apply is a store
//! transaction plus a broadcast. No iframe, host discovery, or timeout is on
//! this path: the Canvas pane observes the new revision and repaints itself.
//! The design pointer commits through the same path, so a dragged node is an
//! ordinary revision with the same history, undo, and reply.
use crate::{
    features::artifacts::emit_artifacts_updated,
    state::provider_run::BoundProviderCapabilityContext, stores::open_store,
};
use anyhow::{anyhow, ensure, Result};
use gyro_core::{
    artifacts::{
        normalize_artifact_id, ArtifactCreateInput, ArtifactListFilter, ArtifactUpdateInput,
        StoredArtifact,
    },
    design::{
        diff_values, parse_ops, DesignDoc, DesignOp, DesignView, DESIGN_SCHEMA_V1,
        READ_BUDGET_BYTES,
    },
    CapabilityId, CapabilityRequest, CapabilityResourceRef,
};
use serde_json::{json, Value};
use uuid::Uuid;

const MAX_DELTA_NODES: usize = 40;

pub(crate) fn schema(id: CapabilityId) -> Option<(Value, Vec<&'static str>)> {
    match id {
        CapabilityId::CanvasApply => Some((
            json!({
                "artifactId": {
                    "type": "string",
                    "description": "Stable canvas id, such as landing-page. A new id creates it; omit it to edit this chat's latest design."
                },
                "expectedRevision": {
                    "type": "integer",
                    "minimum": 1,
                    "description": "Revision guard from gyro_canvas_read. A stale revision applies nothing."
                },
                "title": {
                    "type": "string",
                    "description": "Canvas title. Defaults to the design name."
                },
                "name": {
                    "type": "string",
                    "description": "Design name for a new canvas."
                },
                "reveal": {
                    "type": "boolean",
                    "default": false,
                    "description": "Open the Canvas panel. Off by default, so the design stays in the background."
                },
                "changeNote": {
                    "type": "string",
                    "description": "Revision note. One line, such as Tighten the hero spacing."
                },
                "ops": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": 200,
                    "description": "Ops applied in order. Each names op: add (id, type, and any of parent, name, text, layout, size, style, font, component, overrides, visible, children; nested children take it as parent), set (id, props), move (id, parent, index), remove (id), theme (tokens, replace), component (name, node), doc (name, width, height, colorScheme).",
                    "items": { "type": "object" }
                }
            }),
            vec!["ops"],
        )),
        _ => None,
    }
}

pub(crate) fn execute(
    app: &tauri::AppHandle,
    bound: &BoundProviderCapabilityContext,
    request: &CapabilityRequest,
) -> Result<(String, Value, Option<CapabilityResourceRef>)> {
    ensure!(
        request.capability_id == CapabilityId::CanvasApply,
        "canvas design tool"
    );
    let args = &request.arguments;
    let ops = parse_ops(args.get("ops").unwrap_or(&Value::Null))?;
    commit_ops(
        app,
        bound,
        Commit {
            requested_id: args
                .get("artifactId")
                .and_then(Value::as_str)
                .map(normalize_artifact_id)
                .transpose()?,
            expected_revision: args.get("expectedRevision").and_then(Value::as_i64),
            title: args
                .get("title")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|title| !title.is_empty())
                .map(ToString::to_string),
            name: args
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|name| !name.is_empty())
                .map(ToString::to_string),
            change_note: args
                .get("changeNote")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|note| !note.is_empty())
                .map(ToString::to_string),
            reveal: args.get("reveal").and_then(Value::as_bool).unwrap_or(false),
        },
        &ops,
    )
}

/// The design pointer's drag: one move op against a canvas the pane already
/// resolved, committed exactly like a model-authored batch.
pub(crate) fn apply_pointer_move(
    app: &tauri::AppHandle,
    bound: &BoundProviderCapabilityContext,
    artifact_id: &str,
    ops: &[DesignOp],
    change_note: &str,
) -> Result<(String, Value, Option<CapabilityResourceRef>)> {
    commit_ops(
        app,
        bound,
        Commit {
            requested_id: Some(normalize_artifact_id(artifact_id)?),
            expected_revision: None,
            title: None,
            name: None,
            change_note: Some(change_note.to_string()),
            reveal: false,
        },
        ops,
    )
}

struct Commit {
    requested_id: Option<String>,
    expected_revision: Option<i64>,
    title: Option<String>,
    name: Option<String>,
    change_note: Option<String>,
    reveal: bool,
}

/// Validate, apply, store, and broadcast one op batch.
fn commit_ops(
    app: &tauri::AppHandle,
    bound: &BoundProviderCapabilityContext,
    commit: Commit,
    ops: &[DesignOp],
) -> Result<(String, Value, Option<CapabilityResourceRef>)> {
    let started = std::time::Instant::now();
    let session_id = Uuid::parse_str(&bound.session_id)
        .map_err(|_| anyhow!("invalid session id for canvas design"))?;
    let store = open_store().map_err(anyhow::Error::msg)?;
    let existing = match &commit.requested_id {
        Some(id) => store.get_artifact(session_id, id, false)?,
        None => newest_design(&store, session_id)?,
    };

    let (next, applied, created, artifact_id, workspace_path) = match existing {
        Some(artifact) => {
            ensure!(
                artifact.kind == "canvas" && artifact.format.as_deref() == Some("design"),
                "canvas item {:?} is not a design document; gyro_canvas_apply authors designs, while gyro_artifact_update edits other formats",
                artifact.artifact_id
            );
            if let Some(expected) = commit.expected_revision {
                ensure!(
                    artifact.revision == expected,
                    "canvas {:?} is at revision {} (expected {expected}); read it with gyro_canvas_read before applying",
                    artifact.artifact_id,
                    artifact.revision
                );
            }
            let doc = DesignDoc::parse(&artifact.content)?;
            let (next, applied) = doc.apply_ops(ops)?;
            (
                next,
                applied,
                false,
                artifact.artifact_id,
                artifact.workspace_path,
            )
        }
        None => {
            let id = commit.requested_id.clone().ok_or_else(|| {
                anyhow!(
                    "this chat has no design canvas yet; pass artifactId (for example \"landing-page\") to create one"
                )
            })?;
            let name = commit
                .name
                .clone()
                .or_else(|| commit.title.clone())
                .unwrap_or_else(|| "Untitled design".to_string());
            let blank = DesignDoc::empty(name);
            let (next, applied) = blank.apply_ops(ops)?;
            (
                next,
                applied,
                true,
                id,
                bound.workspace.to_string_lossy().to_string(),
            )
        }
    };

    let content = next.to_json()?;
    let requested_title = commit.title.clone();
    let change_note = commit.change_note.clone().unwrap_or_else(|| {
        format!(
            "{} design op{}",
            ops.len(),
            if ops.len() == 1 { "" } else { "s" }
        )
    });
    let stored = if created {
        let title = requested_title.unwrap_or_else(|| next.name.clone());
        let title = if title.trim().is_empty() {
            "Design".to_string()
        } else {
            title
        };
        store.create_artifact(ArtifactCreateInput {
            session_id,
            workspace_path: workspace_path.clone(),
            artifact_id: Some(artifact_id.clone()),
            kind: "canvas".into(),
            format: Some("design".into()),
            language: None,
            title,
            summary: Some(next.describe()),
            status: None,
            content,
            source: "model".into(),
            turn_id: bound.turn_id.clone(),
            change_note: Some(change_note),
            upsert: false,
        })?
    } else {
        store.update_artifact(ArtifactUpdateInput {
            session_id,
            artifact_id: artifact_id.clone(),
            title: requested_title,
            summary: Some(Some(next.describe())),
            format: None,
            language: None,
            status: None,
            pinned: None,
            content: Some(content),
            old_string: None,
            new_string: None,
            replace_all: false,
            expected_revision: commit.expected_revision,
            // Several op batches can land in one turn; the pane and the history
            // both prefer one revision per turn.
            coalesce_turn: true,
            source: "model".into(),
            turn_id: bound.turn_id.clone(),
            change_note: Some(change_note),
        })?
    };

    emit_artifacts_updated(
        app,
        session_id,
        &stored.workspace_path,
        &stored.artifact_id,
        if created { "created" } else { "updated" },
        commit.reveal,
    );

    let mut data = json!({
        "schema": DESIGN_SCHEMA_V1,
        "artifactId": stored.artifact_id,
        "title": stored.title,
        "revision": stored.revision,
        "created": created,
        "applied": ops.len(),
        "nodes": next.nodes.len(),
        "contentBytes": stored.content.len(),
        "applyMs": started.elapsed().as_millis() as u64,
        "changed": applied.changed,
    });
    // The receipt: what this call cost to read back, so a long design session
    // can be judged on bytes rather than on impressions.
    let bytes = serde_json::to_string(&data)
        .map(|text| text.len())
        .unwrap_or(0);
    data["replyBytes"] = json!(bytes);
    let summary = format!(
        "Applied {} op{} · '{}' v{} · {} nodes · {} ms · {} B",
        ops.len(),
        if ops.len() == 1 { "" } else { "s" },
        stored.title,
        stored.revision,
        next.nodes.len(),
        started.elapsed().as_millis(),
        bytes
    );
    let resource = CapabilityResourceRef {
        id: stored.artifact_id.clone(),
        kind: "canvas".into(),
        label: stored.title.clone(),
    };
    Ok((summary, data, Some(resource)))
}

/// Read a design scene without a browser or an open panel.
///
/// Returns `None` when the requested canvas is not a design document, so the
/// caller can fall back to the HTML preview channel.
pub(crate) fn read_design(
    bound: &BoundProviderCapabilityContext,
    arguments: &Value,
) -> Result<Option<(String, Value, Option<CapabilityResourceRef>)>> {
    let Ok(session_id) = Uuid::parse_str(&bound.session_id) else {
        return Ok(None);
    };
    let store = open_store().map_err(anyhow::Error::msg)?;
    let requested = arguments
        .get("artifactId")
        .or_else(|| arguments.get("id"))
        .and_then(Value::as_str)
        .map(normalize_artifact_id)
        .transpose()?;
    let artifact = match &requested {
        Some(id) => store.get_artifact(session_id, id, false)?,
        None => newest_design(&store, session_id)?,
    };
    let Some(artifact) = artifact else {
        return Ok(None);
    };
    if artifact.kind != "canvas" || artifact.format.as_deref() != Some("design") {
        return Ok(None);
    }
    let doc = DesignDoc::parse(&artifact.content)?;
    let view = match arguments.get("view").and_then(Value::as_str) {
        None => DesignView::Tree,
        Some(raw) => {
            DesignView::parse(raw).ok_or_else(|| anyhow!("view must be ids, tree, or full"))?
        }
    };
    let only = arguments
        .get("nodes")
        .and_then(Value::as_array)
        .map(|ids| {
            ids.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let budget = arguments
        .get("maxBytes")
        .and_then(Value::as_u64)
        .map(|bytes| bytes as usize)
        .unwrap_or(READ_BUDGET_BYTES);
    let mut data = json!({
        "schema": DESIGN_SCHEMA_V1,
        "artifactId": artifact.artifact_id,
        "title": artifact.title,
        "format": "design",
        "revision": artifact.revision,
        "nodeCount": doc.nodes.len(),
        "contentBytes": artifact.content.len(),
        "replyBytes": 0,
    });
    let mut delta_count = 0usize;
    match arguments.get("sinceRevision").and_then(Value::as_u64) {
        None => data["design"] = doc.snapshot_view(view, &only, budget),
        Some(since) => {
            let since = since as i64;
            data["sinceRevision"] = json!(since);
            if since >= artifact.revision {
                data["delta"] = json!({ "changed": [] });
            } else if let Some(previous) = store
                .list_artifact_revisions(session_id, &artifact.artifact_id)?
                .into_iter()
                .find(|revision| revision.revision == since)
            {
                let before = DesignDoc::parse(&previous.content)?;
                let delta = diff_values(&before, &doc, MAX_DELTA_NODES);
                delta_count = delta["changed"].as_array().map(Vec::len).unwrap_or(0);
                data["delta"] = delta;
            } else {
                // The old revision is gone, so the delta is unknowable. Ids keep
                // the next op cheap instead of buying back the whole scene.
                data["changedNote"] = json!("revision not retained; ids only");
                data["design"] = doc.snapshot_view(DesignView::Ids, &[], budget);
                data["delta"] = json!({ "changed": [] });
            }
        }
    }
    // The receipt: what this read cost, so a long session can see it.
    let bytes = serde_json::to_string(&data)
        .map(|text| text.len())
        .unwrap_or(0);
    data["replyBytes"] = json!(bytes);
    let summary = if data.get("delta").is_some() {
        format!(
            "Read design '{}' v{} · {delta_count} changed · {bytes} B",
            artifact.title, artifact.revision
        )
    } else {
        format!(
            "Read design '{}' v{} · {} nodes · {bytes} B",
            artifact.title,
            artifact.revision,
            doc.nodes.len()
        )
    };
    let resource = CapabilityResourceRef {
        id: artifact.artifact_id.clone(),
        kind: "canvas".into(),
        label: artifact.title.clone(),
    };
    Ok(Some((summary, data, Some(resource))))
}

fn newest_design(
    store: &gyro_core::sessions::SessionStore,
    session_id: Uuid,
) -> Result<Option<StoredArtifact>> {
    let page = store.list_artifacts(&ArtifactListFilter {
        session_id: Some(session_id),
        kind: Some("canvas".into()),
        format: Some("design".into()),
        limit: Some(1),
        ..Default::default()
    })?;
    let Some(summary) = page.items.into_iter().next() else {
        return Ok(None);
    };
    store.get_artifact(session_id, &summary.artifact_id, false)
}

//! Asks the open Canvas panel to read or drive its HTML preview.
//! The preview stays sealed: it can only answer this request.
//! A visible HTML preview is also photographed from the app window.
//! That PNG is stored beside browser captures and attached to the readout.
//! The preview never receives Gyro tools, the workspace, or the file.
use anyhow::{anyhow, ensure, Result};
use gyro_core::{CapabilityId, CapabilityRequest, CapabilityResourceRef};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::sync::{mpsc, Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Runtime};

use crate::state::provider_run::BoundProviderCapabilityContext;

pub const CANVAS_AGENT_EVENT: &str = "gyro://canvas-agent";
const MAX_REPLY_BYTES: usize = 96 * 1024;

fn inbox() -> &'static Mutex<HashMap<String, mpsc::SyncSender<Value>>> {
    static INBOX: OnceLock<Mutex<HashMap<String, mpsc::SyncSender<Value>>>> = OnceLock::new();
    INBOX.get_or_init(|| Mutex::new(HashMap::new()))
}

fn lock_inbox() -> std::sync::MutexGuard<'static, HashMap<String, mpsc::SyncSender<Value>>> {
    inbox()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub(crate) fn schema(id: CapabilityId) -> Option<(Value, Vec<&'static str>)> {
    Some(match id {
        CapabilityId::CanvasRead => (
            json!({
                "id": {
                    "type": "string",
                    "description": "Canvas item id to read. Omit it to read the item open in the Canvas panel."
                },
                "sinceRevision": {
                    "type": "integer",
                    "minimum": 1,
                    "description": "Design canvas: return only what changed since this revision, with the new values, and not the scene. The cheapest read, and the right one after your own apply."
                },
                "view": {
                    "type": "string",
                    "enum": ["ids", "tree", "full"],
                    "description": "Design canvas detail. ids: node ids and types, about four tokens a node. tree: the nested scene, default. full: every field set accepts, for the nodes you name. Read tree once when authoring; use ids or full for a targeted question."
                },
                "nodes": {
                    "type": "array",
                    "items": { "type": "string" },
                    "description": "Design canvas: read only these node ids and their children."
                },
                "maxBytes": {
                    "type": "integer",
                    "minimum": 256,
                    "maximum": 24000,
                    "description": "Design canvas: byte budget for the node list, 6000 by default. What does not fit is reported as omitted."
                },
                "layout": {
                    "type": "boolean",
                    "description": "Design canvas: also return where each node landed in the Canvas panel, as [x, y, width, height] from the design's top-left, and layout issues: outside-parent, clipped, text-overflow, text-clipped, empty. Cheap text; read it after an apply instead of a picture.",
                    "default": false
                },
                "screenshot": {
                    "type": "boolean",
                    "description": "Attach a PNG of the preview, HTML or design; a design read also gets the layout. Off by default: a picture costs tokens and time, so ask for one only when text cannot settle the question.",
                    "default": false
                }
            }),
            vec![],
        ),
        CapabilityId::CanvasPointer => (
            json!({
                "id": {
                    "type": "string",
                    "description": "Canvas item id. Omit it to use the item open in the Canvas panel."
                },
                "action": {
                    "type": "string",
                    "enum": ["move", "hover", "click", "secondary-click", "drag", "scroll"],
                    "description": "move or hover glides the pointer, click and secondary-click press, drag presses from the start point to toX and toY, and scroll moves the preview by dx and dy. On a design canvas, click selects a node and drag moves it to the frame and order under the drop point."
                },
                "ref": {
                    "type": "string",
                    "description": "Control ref from the latest gyro_canvas_read. A stale ref changes nothing. On a design canvas, pass the node id."
                },
                "x": { "type": "number", "description": "Horizontal CSS pixel in the preview, from the left. Used when ref is omitted, or as the drag start." },
                "y": { "type": "number", "description": "Vertical CSS pixel in the preview, from the top." },
                "toX": { "type": "number", "description": "Drag destination X in preview CSS pixels." },
                "toY": { "type": "number", "description": "Drag destination Y in preview CSS pixels." },
                "dx": { "type": "number", "description": "Horizontal scroll in CSS pixels. Positive scrolls right." },
                "dy": { "type": "number", "description": "Vertical scroll in CSS pixels. Positive scrolls down." }
            }),
            vec!["action"],
        ),
        CapabilityId::CanvasType => (
            json!({
                "id": {
                    "type": "string",
                    "description": "Canvas item id. Omit it to use the item open in the Canvas panel."
                },
                "ref": {
                    "type": "string",
                    "description": "Field ref from gyro_canvas_read. Omit it only when that field already has focus."
                },
                "text": {
                    "type": "string",
                    "description": "Exact replacement text, including an empty string to clear the field."
                },
                "submit": {
                    "type": "boolean",
                    "description": "Press Enter after replacing the text."
                }
            }),
            vec!["text"],
        ),
        _ => return None,
    })
}

pub(crate) fn execute(
    app: &AppHandle,
    bound: &BoundProviderCapabilityContext,
    request: &CapabilityRequest,
) -> Result<(String, Value, Option<CapabilityResourceRef>)> {
    let arguments = &request.arguments;
    match request.capability_id {
        CapabilityId::CanvasPointer => {
            let action = arguments
                .get("action")
                .and_then(Value::as_str)
                .unwrap_or("");
            ensure!(
                matches!(
                    action,
                    "move" | "hover" | "click" | "secondary-click" | "drag" | "scroll"
                ),
                "action must be move, hover, click, secondary-click, drag, or scroll"
            );
            if action == "drag" {
                finite(arguments, "toX")?;
                finite(arguments, "toY")?;
            } else if action != "scroll" && arguments.get("ref").and_then(Value::as_str).is_none() {
                finite(arguments, "x")?;
                finite(arguments, "y")?;
            }
        }
        CapabilityId::CanvasType => {
            ensure!(
                arguments.get("text").and_then(Value::as_str).is_some(),
                "text is required"
            );
            let text = arguments["text"].as_str().unwrap_or("");
            ensure!(text.chars().count() <= 8_000, "text is too long");
        }
        _ => {}
    }
    let op = match request.capability_id {
        CapabilityId::CanvasRead => "read",
        CapabilityId::CanvasPointer => "pointer",
        CapabilityId::CanvasType => "type",
        _ => unreachable!("canvas agent execute"),
    };
    let reply = request_canvas_agent(
        app,
        &bound.session_id,
        op,
        arguments,
        Duration::from_secs(12),
    )?;
    if request.capability_id == CapabilityId::CanvasPointer {
        if let Some(result) = design_pointer(app, bound, &reply)? {
            return Ok(result);
        }
    }
    from_reply(op, &reply)
}

/// The pointer on a design canvas. The pane resolved which node sits under the
/// point and where a drop would land; a drag becomes one move op, committed
/// like any other design revision, and a click is a selection.
fn design_pointer(
    app: &AppHandle,
    bound: &BoundProviderCapabilityContext,
    reply: &Value,
) -> Result<Option<(String, Value, Option<CapabilityResourceRef>)>> {
    let Some(reply) = reply.as_object() else {
        return Ok(None);
    };
    if reply.get("ok").and_then(Value::as_bool) != Some(true) {
        // Let the shared reply reader report the failure.
        return Ok(None);
    }
    let Some(snapshot) = reply
        .get("snapshot")
        .and_then(Value::as_object)
        .filter(|snapshot| snapshot.get("design").and_then(Value::as_bool) == Some(true))
    else {
        return Ok(None);
    };
    let artifact = reply.get("artifact").and_then(Value::as_object);
    let artifact_id = artifact
        .and_then(|artifact| artifact.get("id"))
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
        .ok_or_else(|| anyhow!("the design pointer named no canvas"))?;
    let title = artifact
        .and_then(|artifact| artifact.get("title"))
        .and_then(Value::as_str)
        .unwrap_or("the canvas");
    let node = |key: &str| {
        snapshot
            .get(key)
            .and_then(Value::as_str)
            .map(|id| bounded(id, 80))
    };
    let selected = node("selected");
    let hover = node("hover");
    let box_value = snapshot
        .get("box")
        .and_then(Value::as_array)
        .filter(|rect| rect.len() == 4)
        .map(|rect| {
            rect.iter()
                .map(|value| {
                    value
                        .as_f64()
                        .filter(|number| number.is_finite())
                        .map(|number| number.round() as i64)
                        .unwrap_or(0)
                })
                .collect::<Vec<i64>>()
        });
    let note = snapshot
        .get("note")
        .and_then(Value::as_str)
        .map(|note| bounded(note, 200));

    if let Some(drag) = snapshot.get("drag").and_then(Value::as_object) {
        let id = drag
            .get("id")
            .and_then(Value::as_str)
            .ok_or_else(|| anyhow!("the drag named no node"))?;
        let parent = drag.get("parent").and_then(Value::as_str);
        let index = drag.get("index").and_then(Value::as_u64);
        let ops = gyro_core::design::parse_ops(&json!([{
            "op": "move",
            "id": id,
            "parent": parent,
            "index": index,
        }]))?;
        let (summary, mut data, resource) = crate::canvas_design::apply_pointer_move(
            app,
            bound,
            artifact_id,
            &ops,
            &format!("Pointer drag: {id}"),
        )?;
        data["pointer"] = json!({
            "selected": selected,
            "box": box_value,
            "moved": { "id": bounded(id, 80), "parent": parent.map(|id| bounded(id, 80)), "index": index },
        });
        if let Some(note) = note {
            data["pointer"]["note"] = json!(note);
        }
        return Ok(Some((summary, data, resource)));
    }

    let mut data = json!({
        "artifactId": bounded(artifact_id, 120),
        "title": bounded(title, 200),
        "format": "design",
        "selected": selected,
        "hover": hover,
        "box": box_value,
    });
    if let Some(note) = note {
        data["note"] = json!(note);
    }
    let summary = match (&selected, &hover) {
        (Some(id), _) => format!("Selected {id} in {title}"),
        (None, Some(id)) => format!("Hovered {id} in {title}"),
        (None, None) => format!("No design node at that point in {title}"),
    };
    let resource = CapabilityResourceRef {
        id: artifact_id.to_string(),
        kind: "canvas".into(),
        label: title.to_string(),
    };
    Ok(Some((summary, data, Some(resource))))
}

/// One read for every canvas. A named design reads from the store with no
/// panel. Otherwise the panel names the item it has open, and only the panel
/// can lay a design out. With the panel closed a design still reads.
pub(crate) fn read<R: Runtime>(
    app: &AppHandle<R>,
    bound: &BoundProviderCapabilityContext,
    request: &CapabilityRequest,
) -> Result<(String, Value, Option<CapabilityResourceRef>)> {
    let arguments = &request.arguments;
    let named = ["id", "artifactId"]
        .iter()
        .any(|key| arguments.get(*key).and_then(Value::as_str).is_some());
    let measure = ["layout", "screenshot"]
        .iter()
        .any(|key| arguments.get(*key).and_then(Value::as_bool) == Some(true));
    if named && !measure {
        if let Some(result) = crate::canvas_design::read_design(bound, arguments)? {
            return Ok(result);
        }
    }
    let reply = request_canvas_agent(
        app,
        &bound.session_id,
        "read",
        arguments,
        Duration::from_secs(12),
    );
    let answered = reply
        .as_ref()
        .ok()
        .filter(|reply| reply.get("ok").and_then(Value::as_bool) == Some(true));
    let Some(reply) = answered else {
        if let Some((summary, mut data, resource)) =
            crate::canvas_design::read_design(bound, arguments)?
        {
            if measure {
                data["layoutNote"] = json!("Open the Canvas panel to lay the design out.");
            }
            return Ok((summary, data, resource));
        }
        return from_reply("read", &reply?);
    };
    let open_design = reply
        .get("artifact")
        .filter(|artifact| artifact.get("format").and_then(Value::as_str) == Some("design"))
        .and_then(|artifact| artifact.get("id"))
        .and_then(Value::as_str);
    let Some(open_design) = open_design else {
        return from_reply("read", reply);
    };
    let mut arguments = arguments.clone();
    arguments["artifactId"] = json!(open_design);
    let Some((mut summary, mut data, resource)) =
        crate::canvas_design::read_design(bound, &arguments)?
    else {
        return from_reply("read", reply);
    };
    if let Some(layout) = reply.get("layout").and_then(Value::as_object) {
        let layout = sanitize_layout(layout);
        let issues = layout["issues"].as_array().map(Vec::len).unwrap_or(0);
        summary.push_str(&format!(
            " · laid out at {} px · {issues} issues",
            layout["width"]
        ));
        data["layout"] = layout;
    }
    for (key, max) in [("layoutNote", 300), ("screenshotNote", 200)] {
        if let Some(note) = reply.get(key).and_then(Value::as_str) {
            data[key] = json!(bounded(note, max));
        }
    }
    if let Some(shot) = reply
        .get("screenshot")
        .and_then(Value::as_object)
        .and_then(screenshot_meta)
    {
        data["screenshot"] = shot;
        if let Some(data) = data.as_object_mut() {
            data.remove("screenshotNote");
        }
    }
    Ok((summary, data, resource))
}

fn from_reply(op: &str, reply: &Value) -> Result<(String, Value, Option<CapabilityResourceRef>)> {
    let (summary, data) = observation(op, reply)?;
    let resource = data
        .get("artifactId")
        .and_then(Value::as_str)
        .map(|id| CapabilityResourceRef {
            id: id.to_string(),
            kind: "canvas".into(),
            label: data
                .get("title")
                .and_then(Value::as_str)
                .unwrap_or("Canvas")
                .to_string(),
        });
    Ok((summary, data, resource))
}

fn finite(arguments: &Value, name: &str) -> Result<f64> {
    let number = arguments
        .get(name)
        .and_then(Value::as_f64)
        .ok_or_else(|| anyhow!("{name} must be a number"))?;
    ensure!(
        number.is_finite() && number.abs() < 100_000.0,
        "{name} is out of range"
    );
    Ok(number)
}

pub(crate) fn request_canvas_agent<R: Runtime>(
    app: &AppHandle<R>,
    session_id: &str,
    op: &str,
    arguments: &Value,
    timeout: Duration,
) -> Result<Value> {
    let id = uuid::Uuid::new_v4().to_string();
    let (sender, receiver) = mpsc::sync_channel(1);
    lock_inbox().insert(id.clone(), sender);
    let emitted = app.emit(
        CANVAS_AGENT_EVENT,
        json!({
            "id": id,
            "sessionId": session_id,
            "op": op,
            "arguments": arguments,
        }),
    );
    if let Err(error) = emitted {
        lock_inbox().remove(&id);
        return Err(anyhow!("could not reach the Canvas panel: {error}"));
    }
    match receiver.recv_timeout(timeout) {
        Ok(reply) => Ok(reply),
        Err(_) => {
            lock_inbox().remove(&id);
            Err(anyhow!(
                "The Canvas preview did not respond. Open an HTML item in the Canvas panel and try again."
            ))
        }
    }
}

#[tauri::command]
pub(crate) fn canvas_agent_reply(id: String, result: Value) -> Result<(), String> {
    let bytes = serde_json::to_vec(&result).map_err(|error| error.to_string())?;
    if bytes.len() > MAX_REPLY_BYTES {
        return Err("canvas reply is too large".into());
    }
    let sender = lock_inbox()
        .remove(&id)
        .ok_or_else(|| "canvas request is no longer waiting".to_string())?;
    sender
        .send(result)
        .map_err(|_| "canvas request ended".to_string())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CanvasPreviewRect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    viewport_width: f64,
    viewport_height: f64,
}

#[tauri::command]
pub(crate) async fn canvas_preview_capture(
    app: AppHandle,
    rect: CanvasPreviewRect,
) -> Result<Value, String> {
    #[cfg(target_os = "macos")]
    {
        return capture_main_canvas_preview(app, rect).await;
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, rect);
        Err("Canvas screenshots are available on macOS only.".into())
    }
}

/// Map a viewport rectangle onto the webview. `flipped` matches AppKit's
/// top-left origin, which is what WKWebView uses.
pub(crate) fn preview_capture_rect(
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    viewport_width: f64,
    viewport_height: f64,
    view_width: f64,
    view_height: f64,
    flipped: bool,
) -> Result<(f64, f64, f64, f64), String> {
    for (name, value) in [
        ("x", x),
        ("y", y),
        ("width", width),
        ("height", height),
        ("viewportWidth", viewport_width),
        ("viewportHeight", viewport_height),
    ] {
        if !value.is_finite() {
            return Err(format!("{name} is not a usable number"));
        }
    }
    if !(8.0..=4_000.0).contains(&width) || !(8.0..=4_000.0).contains(&height) {
        return Err("The canvas preview is not visible enough to photograph.".into());
    }
    if !(1.0..=20_000.0).contains(&viewport_width) || !(1.0..=20_000.0).contains(&viewport_height) {
        return Err("The canvas window size is not usable.".into());
    }
    if view_width < 1.0 || view_height < 1.0 {
        return Err("The canvas window is not visible.".into());
    }
    let scale_x = view_width / viewport_width;
    let scale_y = view_height / viewport_height;
    if !(0.25..=4.0).contains(&scale_x) || !(0.25..=4.0).contains(&scale_y) {
        return Err("The canvas window scale is not usable.".into());
    }
    let mut left = x * scale_x;
    let mut top = y * scale_y;
    let mut shot_width = width * scale_x;
    let mut shot_height = height * scale_y;
    if !flipped {
        top = view_height - (top + shot_height);
    }
    if left < 0.0 {
        shot_width += left;
        left = 0.0;
    }
    if top < 0.0 {
        shot_height += top;
        top = 0.0;
    }
    if left + shot_width > view_width {
        shot_width = view_width - left;
    }
    if top + shot_height > view_height {
        shot_height = view_height - top;
    }
    if left >= view_width || top >= view_height || shot_width < 8.0 || shot_height < 8.0 {
        return Err("The canvas preview is not visible enough to photograph.".into());
    }
    Ok((left, top, shot_width, shot_height))
}

fn screenshot_meta(shot: &Map<String, Value>) -> Option<Value> {
    let path = shot.get("path")?.as_str()?;
    if path.is_empty() || path.len() > 1024 || path.contains('\n') || path.contains('\0') {
        return None;
    }
    let width = shot.get("width")?.as_u64()?;
    let height = shot.get("height")?.as_u64()?;
    if width == 0 || height == 0 || width > 8_000 || height > 8_000 {
        return None;
    }
    Some(json!({ "path": path, "width": width, "height": height }))
}

#[cfg(target_os = "macos")]
async fn capture_main_canvas_preview(
    app: AppHandle,
    rect: CanvasPreviewRect,
) -> Result<Value, String> {
    use tauri::Manager;
    let webview = app
        .get_webview("main")
        .ok_or_else(|| "The canvas window is not available for a picture.".to_string())?;
    let (sender, receiver) = mpsc::channel();
    let report = sender.clone();
    webview
        .with_webview(move |platform| unsafe {
            let outcome = (move || -> Result<(), String> {
                use block2::RcBlock;
                use objc2::runtime::AnyObject;
                use objc2_app_kit::{
                    NSBitmapImageFileType, NSBitmapImageRep, NSBitmapImageRepPropertyKey, NSImage,
                    NSView,
                };
                use objc2_foundation::{NSDictionary, NSError, NSNumber, NSPoint, NSRect, NSSize};
                use objc2_web_kit::{WKSnapshotConfiguration, WKWebView};

                let view: &NSView = &*platform.inner().cast();
                let web: &WKWebView = &*platform.inner().cast();
                let bounds = view.bounds();
                let (left, top, shot_width, shot_height) = preview_capture_rect(
                    rect.x,
                    rect.y,
                    rect.width,
                    rect.height,
                    rect.viewport_width,
                    rect.viewport_height,
                    bounds.size.width,
                    bounds.size.height,
                    view.isFlipped(),
                )?;
                let configuration = WKSnapshotConfiguration::new(
                    objc2::MainThreadMarker::new().expect("snapshot runs on the main thread"),
                );
                configuration.setRect(NSRect::new(
                    NSPoint::new(left, top),
                    NSSize::new(shot_width, shot_height),
                ));
                configuration.setSnapshotWidth(Some(&NSNumber::new_f64(shot_width)));
                configuration.setAfterScreenUpdates(true);
                let completion = RcBlock::new(move |image: *mut NSImage, _error: *mut NSError| {
                    let snapshot = (|| {
                        let image = image.as_ref().ok_or_else(|| {
                            "native canvas snapshot returned no image".to_string()
                        })?;
                        let tiff = image.TIFFRepresentation().ok_or_else(|| {
                            "native canvas snapshot could not be encoded".to_string()
                        })?;
                        let bitmap =
                            NSBitmapImageRep::imageRepWithData(&tiff).ok_or_else(|| {
                                "native canvas snapshot could not create a bitmap".to_string()
                            })?;
                        let properties =
                            NSDictionary::<NSBitmapImageRepPropertyKey, AnyObject>::new();
                        let png = bitmap
                            .representationUsingType_properties(
                                NSBitmapImageFileType::PNG,
                                &properties,
                            )
                            .ok_or_else(|| {
                                "native canvas snapshot could not create PNG data".to_string()
                            })?;
                        Ok::<(Vec<u8>, u32, u32), String>((
                            png.to_vec(),
                            bitmap.pixelsWide().max(0) as u32,
                            bitmap.pixelsHigh().max(0) as u32,
                        ))
                    })();
                    let _ = sender.send(snapshot);
                });
                web.takeSnapshotWithConfiguration_completionHandler(
                    Some(&configuration),
                    &completion,
                );
                Ok(())
            })();
            if let Err(error) = outcome {
                let _ = report.send(Err(error));
            }
        })
        .map_err(|error| format!("Could not photograph the canvas preview: {error}"))?;

    let (png, width, height) = tauri::async_runtime::spawn_blocking(move || {
        receiver
            .recv_timeout(Duration::from_secs(3))
            .map_err(|_| "The canvas picture timed out.".to_string())
            .and_then(|result| result)
    })
    .await
    .map_err(|_| "Could not photograph the canvas preview.".to_string())??;
    if width == 0 || height == 0 {
        return Err("Could not photograph the canvas preview.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let paths = gyro_core::GyroPaths::for_current_user().map_err(|error| error.to_string())?;
        let stored = crate::browser::preview::persist_canvas_preview_capture(
            &paths,
            &png,
            width,
            height,
            chrono::Utc::now(),
        )?;
        Ok(json!({
            "path": stored.path,
            "width": stored.width,
            "height": stored.height,
        }))
    })
    .await
    .map_err(|_| "Could not save the canvas picture.".to_string())?
}

fn observation(op: &str, reply: &Value) -> Result<(String, Value)> {
    let reply = reply
        .as_object()
        .ok_or_else(|| anyhow!("canvas reply was empty"))?;
    if reply.get("ok").and_then(Value::as_bool) != Some(true) {
        let message = bounded(
            reply
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("Canvas action failed"),
            500,
        );
        anyhow::bail!("{message}");
    }
    let artifact = reply.get("artifact").and_then(Value::as_object);
    let mut data = Map::new();
    if let Some(artifact) = artifact {
        copy_string(&mut data, artifact, "id", "artifactId", 120);
        copy_string(&mut data, artifact, "title", "title", 200);
        copy_string(&mut data, artifact, "kind", "kind", 40);
        copy_string(&mut data, artifact, "format", "format", 40);
        if let Some(revision) = artifact.get("revision").and_then(Value::as_u64) {
            data.insert("revision".into(), json!(revision));
        }
        if artifact.get("draft").and_then(Value::as_bool) == Some(true) {
            data.insert("draft".into(), json!(true));
        }
    }
    if let Some(source) = reply.get("source").and_then(Value::as_str) {
        data.insert("source".into(), json!(bounded(source, 40)));
    }
    if let Some(text) = reply.get("text").and_then(Value::as_str) {
        data.insert("text".into(), json!(bounded(text, 4_000)));
    }
    if let Some(snapshot) = reply.get("snapshot").and_then(Value::as_object) {
        data.insert("preview".into(), sanitize_snapshot(snapshot));
        if let Some(text) = snapshot.get("text").and_then(Value::as_str) {
            data.insert("text".into(), json!(bounded(text, 4_000)));
        }
    }
    if let Some(design) = reply.get("design").and_then(Value::as_object) {
        // The pane builds this from a parsed scene: ids, types, text, counts.
        // It is bounded before it reaches here, so copy it as structured data.
        data.insert("design".into(), Value::Object(design.clone()));
    }
    if let Some(shot) = reply.get("screenshot").and_then(Value::as_object) {
        if let Some(shot) = screenshot_meta(shot) {
            data.insert("screenshot".into(), shot);
        }
    }
    if data.get("screenshot").is_none() {
        if let Some(note) = reply.get("screenshotNote").and_then(Value::as_str) {
            let note = bounded(note, 200);
            if !note.is_empty() {
                data.insert("screenshotNote".into(), json!(note));
            }
        }
    }
    let title = data
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("the canvas");
    let summary = match (op, data.get("source").and_then(Value::as_str)) {
        ("pointer", _) => format!("Used the pointer in {title}"),
        ("type", _) => format!("Typed in {title}"),
        (_, Some("editor")) => format!("Read the source of {title}"),
        _ => format!("Read the live preview of {title}"),
    };
    Ok((summary, Value::Object(data)))
}

/// The runtime measured this inside a page a model wrote, so keep only the
/// shapes it promises, bounded, before a model reads it.
fn sanitize_layout(layout: &Map<String, Value>) -> Value {
    let number = |value: Option<&Value>| value.and_then(Value::as_f64).filter(|n| n.is_finite());
    let mut boxes = Map::new();
    if let Some(found) = layout.get("boxes").and_then(Value::as_object) {
        for (id, rect) in found.iter().take(120) {
            let Some(rect) = rect.as_array().filter(|rect| rect.len() == 4) else {
                continue;
            };
            let rect: Option<Vec<i64>> = rect
                .iter()
                .map(|n| number(Some(n)).map(|n| n.round() as i64))
                .collect();
            if let (Some(rect), false) = (rect, id.is_empty() || id.len() > 80) {
                boxes.insert(id.clone(), json!(rect));
            }
        }
    }
    let issues: Vec<Value> = layout
        .get("issues")
        .and_then(Value::as_array)
        .map(|issues| {
            issues
                .iter()
                .filter_map(Value::as_object)
                .filter_map(|issue| {
                    let id = issue.get("id").and_then(Value::as_str)?;
                    let kind = issue.get("issue").and_then(Value::as_str)?;
                    if !matches!(
                        kind,
                        "outside-parent" | "clipped" | "text-overflow" | "text-clipped" | "empty"
                    ) {
                        return None;
                    }
                    let mut clean = json!({ "id": bounded(id, 80), "issue": kind });
                    if let Some(by) = issue.get("by").and_then(Value::as_array) {
                        let by: Vec<i64> = by
                            .iter()
                            .take(2)
                            .filter_map(|n| number(Some(n)))
                            .map(|n| n.round() as i64)
                            .collect();
                        clean["by"] = json!(by);
                    }
                    Some(clean)
                })
                .take(40)
                .collect()
        })
        .unwrap_or_default();
    let mut clean = json!({
        "width": number(layout.get("width")).map(|n| n.round() as i64).unwrap_or(0),
        "height": number(layout.get("height")).map(|n| n.round() as i64).unwrap_or(0),
        "boxes": boxes,
        "issues": issues,
    });
    if let Some(revision) = layout.get("revision").and_then(Value::as_u64) {
        clean["revision"] = json!(revision);
    }
    if let Some(omitted) = layout
        .get("omitted")
        .and_then(Value::as_u64)
        .filter(|n| *n > 0)
    {
        clean["omitted"] = json!(omitted);
    }
    clean
}

fn sanitize_snapshot(snapshot: &Map<String, Value>) -> Value {
    let mut clean = Map::new();
    if let Some(viewport) = snapshot.get("viewport").and_then(Value::as_object) {
        let mut box_value = Map::new();
        for key in ["width", "height", "scrollX", "scrollY"] {
            if let Some(number) = viewport.get(key).and_then(Value::as_f64) {
                if number.is_finite() {
                    box_value.insert(key.into(), json!(number.round() as i64));
                }
            }
        }
        clean.insert("viewport".into(), Value::Object(box_value));
    }
    for key in ["background", "color"] {
        if let Some(value) = snapshot.get(key).and_then(Value::as_str) {
            clean.insert(key.into(), json!(bounded(value, 80)));
        }
    }
    if let Some(text) = snapshot.get("text").and_then(Value::as_str) {
        clean.insert("text".into(), json!(bounded(text, 4_000)));
    }
    let elements = snapshot
        .get("elements")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.as_object())
                .take(40)
                .filter_map(sanitize_element)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    clean.insert("elements".into(), json!(elements));
    let errors = snapshot
        .get("errors")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .take(8)
                .map(|item| bounded(item, 300))
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    clean.insert("errors".into(), json!(errors));
    if let Some(cursor) = snapshot.get("cursor").and_then(Value::as_object) {
        let mut point = Map::new();
        for key in ["x", "y"] {
            if let Some(number) = cursor.get(key).and_then(Value::as_f64) {
                if number.is_finite() {
                    point.insert(key.into(), json!(number.round() as i64));
                }
            }
        }
        if point.len() == 2 {
            clean.insert("cursor".into(), Value::Object(point));
        }
    }
    Value::Object(clean)
}

fn sanitize_element(element: &Map<String, Value>) -> Option<Value> {
    let reference = element.get("ref").and_then(Value::as_str)?;
    if !reference.starts_with('e') || !reference[1..].chars().all(|char| char.is_ascii_digit()) {
        return None;
    }
    let mut clean = Map::new();
    clean.insert("ref".into(), json!(bounded(reference, 8)));
    for key in ["tag", "role", "type", "name"] {
        if let Some(value) = element.get(key).and_then(Value::as_str) {
            if !value.is_empty() {
                clean.insert(key.into(), json!(bounded(value, 120)));
            }
        }
    }
    if element.get("disabled").and_then(Value::as_bool) == Some(true) {
        clean.insert("disabled".into(), json!(true));
    }
    let bounds = element.get("box").and_then(Value::as_object)?;
    let mut box_value = Map::new();
    for key in ["x", "y", "width", "height"] {
        let number = bounds.get(key).and_then(Value::as_f64)?;
        if !number.is_finite() {
            return None;
        }
        box_value.insert(key.into(), json!(number.round() as i64));
    }
    clean.insert("box".into(), Value::Object(box_value));
    Some(Value::Object(clean))
}

fn copy_string(
    data: &mut Map<String, Value>,
    source: &Map<String, Value>,
    from: &str,
    to: &str,
    max: usize,
) {
    if let Some(value) = source.get(from).and_then(Value::as_str) {
        if !value.is_empty() {
            data.insert(to.into(), json!(bounded(value, max)));
        }
    }
}

fn bounded(value: &str, max: usize) -> String {
    let mut end = value.len().min(max);
    while !value.is_char_boundary(end) {
        end -= 1;
    }
    let mut text = value[..end].to_string();
    if end < value.len() {
        text.push('…');
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn observation_keeps_the_preview_and_drops_stray_fields() {
        let reply = json!({
            "ok": true,
            "source": "preview",
            "secret": "drop me",
            "artifact": {"id": "card", "title": "Project card", "kind": "canvas", "format": "html", "revision": 2},
            "snapshot": {
                "viewport": {"width": 375.2, "height": 640, "scrollX": 0, "scrollY": 0},
                "background": "rgb(245, 246, 248)",
                "text": "0 of 3 complete",
                "errors": ["boom"],
                "html": "<script>alert(1)</script>",
                "elements": [{
                    "ref": "e1",
                    "tag": "button",
                    "name": "Mark all complete",
                    "box": {"x": 10, "y": 20, "width": 80, "height": 32}
                }, {
                    "ref": "nope",
                    "tag": "button",
                    "box": {"x": 0, "y": 0, "width": 1, "height": 1}
                }]
            }
        });
        let (summary, data) = observation("read", &reply).unwrap();
        assert!(summary.contains("Project card"));
        assert_eq!(data["artifactId"], "card");
        assert_eq!(data["preview"]["viewport"]["width"], 375);
        assert_eq!(data["text"], "0 of 3 complete");
        assert_eq!(data["preview"]["elements"].as_array().unwrap().len(), 1);
        assert!(data.get("secret").is_none());
        assert!(data["preview"].get("html").is_none());
    }

    #[test]
    fn a_failed_preview_is_an_error() {
        let error = observation(
            "pointer",
            &json!({"ok": false, "error": "Ref e1 is stale. Call gyro_canvas_read again."}),
        )
        .unwrap_err();
        assert!(error.to_string().contains("stale"));
    }

    #[test]
    fn a_late_reply_does_not_complete_a_new_request() {
        let (sender, _receiver) = mpsc::sync_channel(1);
        lock_inbox().insert("old".into(), sender);
        lock_inbox().remove("old");
        let error = canvas_agent_reply("old".into(), json!({"ok": true})).unwrap_err();
        assert!(error.contains("no longer waiting"));
    }

    #[test]
    fn observation_keeps_a_screenshot_path_and_drops_pixels() {
        let reply = json!({
            "ok": true,
            "source": "preview",
            "previewBox": {"x": 1, "y": 2, "width": 300, "height": 200},
            "screenshot": {
                "path": "/tmp/canvas-preview.png",
                "width": 80,
                "height": 40,
                "bytes": "do not keep pixels in the readout"
            },
            "artifact": {"id": "card", "title": "Card", "kind": "canvas", "format": "html"},
            "snapshot": {"text": "hello", "elements": []}
        });
        let (_, data) = observation("read", &reply).unwrap();
        assert_eq!(data["screenshot"]["path"], "/tmp/canvas-preview.png");
        assert_eq!(data["screenshot"]["width"], 80);
        assert_eq!(data["screenshot"]["height"], 40);
        assert!(data["screenshot"].get("bytes").is_none());
        assert!(data.get("previewBox").is_none());
        assert!(data.get("screenshotNote").is_none());
    }

    #[test]
    fn layout_keeps_boxes_and_known_issues_only() {
        let layout = json!({
            "revision": 3,
            "width": 640.4,
            "height": 900,
            "boxes": {
                "hero": [0, 0, 640.4, 320],
                "title": [24, 24, 700, 40],
                "bad": [1, 2, 3],
                "": [0, 0, 1, 1]
            },
            "omitted": 0,
            "issues": [
                { "id": "title", "issue": "outside-parent", "by": [84, 0, 9] },
                { "id": "x", "issue": "<script>" },
                { "issue": "empty" }
            ],
            "html": "<p>stray</p>"
        });
        let clean = sanitize_layout(layout.as_object().unwrap());
        assert_eq!(clean["width"], 640);
        assert_eq!(clean["revision"], 3);
        assert_eq!(clean["boxes"]["hero"], json!([0, 0, 640, 320]));
        assert_eq!(clean["boxes"]["title"], json!([24, 24, 700, 40]));
        assert!(clean["boxes"].get("bad").is_none());
        assert!(clean["boxes"].get("").is_none());
        assert_eq!(
            clean["issues"],
            json!([{ "id": "title", "issue": "outside-parent", "by": [84, 0] }])
        );
        assert!(clean.get("omitted").is_none());
        assert!(clean.get("html").is_none());
    }

    #[test]
    fn a_missing_picture_keeps_the_reason() {
        let (_, data) = observation(
            "read",
            &json!({
                "ok": true,
                "source": "preview",
                "screenshotNote": "The HTML preview is not visible, so there is no picture.",
                "artifact": {"id": "card", "title": "Card"}
            }),
        )
        .unwrap();
        assert!(data.get("screenshot").is_none());
        assert_eq!(
            data["screenshotNote"],
            "The HTML preview is not visible, so there is no picture."
        );
    }

    #[test]
    fn preview_rect_maps_onto_the_webview_and_rejects_a_sliver() {
        assert_eq!(
            preview_capture_rect(10.0, 20.0, 100.0, 50.0, 500.0, 400.0, 1000.0, 800.0, true)
                .unwrap(),
            (20.0, 40.0, 200.0, 100.0)
        );
        assert_eq!(
            preview_capture_rect(10.0, 20.0, 100.0, 50.0, 1000.0, 800.0, 1000.0, 800.0, false)
                .unwrap(),
            (10.0, 730.0, 100.0, 50.0)
        );
        let clipped =
            preview_capture_rect(-10.0, 20.0, 100.0, 40.0, 1000.0, 800.0, 1000.0, 800.0, true)
                .unwrap();
        assert_eq!(clipped, (0.0, 20.0, 90.0, 40.0));
        let error =
            preview_capture_rect(995.0, 20.0, 20.0, 40.0, 1000.0, 800.0, 1000.0, 800.0, true)
                .unwrap_err();
        assert!(error.contains("not visible enough"));
        assert!(
            preview_capture_rect(0.0, 0.0, f64::NAN, 40.0, 1000.0, 800.0, 1000.0, 800.0, true)
                .is_err()
        );
    }

    #[test]
    fn canvas_preview_png_is_attached_without_removing_browser_captures() {
        use crate::browser::preview::{
            persist_browser_preview_capture, persist_canvas_preview_capture,
        };
        use crate::capabilities::mcp_server::browser_result_image;
        use base64::Engine;
        use gyro_core::{CapabilityResponse, CapabilityResult, CapabilityStatus, GyroPaths};

        let temp = tempfile::tempdir().unwrap();
        let paths = GyroPaths::from_base_dir(temp.path().join("Gyro"));
        let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
        png.extend_from_slice(b"canvas");
        let browser =
            persist_browser_preview_capture(&paths, &png, 20, 10, chrono::Utc::now()).unwrap();
        let start = chrono::Utc::now();
        let mut latest = None;
        for offset in 0..22 {
            latest = Some(
                persist_canvas_preview_capture(
                    &paths,
                    &png,
                    40,
                    20,
                    start + chrono::Duration::milliseconds(offset),
                )
                .unwrap(),
            );
        }
        let names = std::fs::read_dir(&paths.browser_captures_dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect::<Vec<_>>();
        assert_eq!(
            names
                .iter()
                .filter(|name| name.starts_with("canvas-preview-"))
                .count(),
            20
        );
        assert!(names
            .iter()
            .any(|name| name.starts_with("browser-preview-")));
        assert!(std::path::Path::new(&browser.path).exists());
        let capture = latest.unwrap();
        assert!(capture.filename.starts_with("canvas-preview-"));

        let response = CapabilityResponse::completed(
            "test",
            CapabilityResult {
                call_id: uuid::Uuid::new_v4(),
                capability_id: CapabilityId::CanvasRead,
                summary: "Read the live preview".into(),
                data: json!({
                    "screenshot": {
                        "path": capture.path,
                        "width": capture.width,
                        "height": capture.height
                    }
                }),
                resource: None,
            },
        );
        let image = browser_result_image(&paths, &response).unwrap().unwrap();
        let decoded = base64::engine::general_purpose::STANDARD
            .decode(image)
            .unwrap();
        assert_eq!(decoded, png);
        let mut pointer = response.clone();
        pointer.result.as_mut().unwrap().capability_id = CapabilityId::CanvasPointer;
        assert!(browser_result_image(&paths, &pointer).unwrap().is_some());
        let mut typed = response.clone();
        typed.result.as_mut().unwrap().capability_id = CapabilityId::CanvasType;
        assert!(browser_result_image(&paths, &typed).unwrap().is_some());

        let mut bare = response.clone();
        bare.result
            .as_mut()
            .unwrap()
            .data
            .as_object_mut()
            .unwrap()
            .remove("screenshot");
        assert!(browser_result_image(&paths, &bare).unwrap().is_none());
        let mut denied = response.clone();
        denied.status = CapabilityStatus::Denied;
        assert!(browser_result_image(&paths, &denied).unwrap().is_none());

        let outside = temp.path().join("outside.png");
        std::fs::write(&outside, &png).unwrap();
        let mut escaped = response;
        escaped.result.as_mut().unwrap().data["screenshot"]["path"] = json!(outside);
        assert!(browser_result_image(&paths, &escaped).is_err());

        let invalid =
            persist_canvas_preview_capture(&paths, b"not an image", 40, 20, chrono::Utc::now())
                .unwrap_err();
        assert!(invalid.contains("valid PNG"));
    }
}

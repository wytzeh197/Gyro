use serde_json::{json, Value};
use tauri::{AppHandle, Manager, Runtime};

use crate::session_browser::{self, PointerInput, SessionBrowserManager};

pub(super) struct BrowserMouseOutcome {
    pub action: String,
    pub url: String,
    pub data: Value,
}

/// What the coordinates were checked against before the pointer acted.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Verified {
    /// A recent screenshot of this page, named by the model.
    Screenshot,
    /// The live page: its URL, viewport, and the element under each point.
    LivePage,
}

impl Verified {
    fn as_str(self) -> &'static str {
        match self {
            Self::Screenshot => "screenshot",
            Self::LivePage => "live-page",
        }
    }
}

/// One pointer gesture for the model.
///
/// The pointer no longer needs a screenshot. Coordinates are checked against
/// the live page instead: the URL and viewport must still match when the
/// gesture starts, each point must land on a real target, and the page guards
/// re-check the target token at the moment of the press. A screenshot stays
/// supported for aiming at pixels nothing in the DOM describes.
///
/// Nothing here waits for the pointer to travel. The cursor glides on the
/// page's own frames, so a gesture costs the same round trips whether the
/// pointer crosses the page or is already there.
pub(super) fn execute<R: Runtime>(
    app: &AppHandle<R>,
    session_id: &str,
    actor: &str,
    arguments: &Value,
) -> Result<BrowserMouseOutcome, String> {
    let argument = |key: &str| {
        arguments
            .get(key)
            .and_then(Value::as_str)
            .ok_or_else(|| format!("{key} is required"))
    };
    let action = argument("action")?;
    if !matches!(
        action,
        "move" | "hover" | "click" | "double-click" | "secondary-click" | "drag"
    ) {
        return Err("unsupported browser pointer action".into());
    }
    let capture_id = arguments
        .get("captureId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|id| !id.is_empty());
    let coordinate = |key: &str| -> Result<f64, String> {
        let value = arguments
            .get(key)
            .and_then(Value::as_f64)
            .ok_or_else(|| format!("{key} must be a number"))?;
        if !value.is_finite() {
            return Err(format!("{key} must be finite"));
        }
        Ok(value)
    };
    let x = coordinate("x")?;
    let y = coordinate("y")?;
    let (to_x, to_y) = if action == "drag" {
        (coordinate("toX")?, coordinate("toY")?)
    } else {
        (x, y)
    };
    let manager = app.state::<SessionBrowserManager>();
    let (lease, snapshot) = manager.capture_document(session_id)?;
    let _gesture = manager.begin_model_pointer(&snapshot.resource_id)?;
    let call = |method, args| {
        session_browser::call_agent_for(app, lease.clone(), snapshot.clone(), method, args)
    };
    let status = call("status", json!({}))?;
    let live_url = status
        .get("url")
        .and_then(Value::as_str)
        .ok_or("browser page is not ready")?
        .to_string();
    let live_viewport = status
        .get("viewport")
        .cloned()
        .ok_or("browser page has no viewport")?;
    let (url, viewport, verified) = match capture_id {
        Some(capture_id) => {
            let reference = manager.pointer_reference(session_id, capture_id)?;
            if reference.url != live_url || reference.viewport != live_viewport {
                return Err("browser page or viewport changed; take a new screenshot".into());
            }
            (reference.url, reference.viewport, Verified::Screenshot)
        }
        None => (live_url, live_viewport, Verified::LivePage),
    };
    let width = viewport["width"]
        .as_f64()
        .ok_or("browser viewport has no width")?;
    let height = viewport["height"]
        .as_f64()
        .ok_or("browser viewport has no height")?;
    for (px, py) in [(x, y), (to_x, to_y)] {
        if px < 0.0 || py < 0.0 || px >= width || py >= height {
            return Err("pointer coordinates are outside the browser viewport".into());
        }
    }
    let moving_only = matches!(action, "move" | "hover");
    let probe = |x, y| -> Result<Value, String> {
        let target = call("pointerTarget", json!({ "x": x, "y": y }))?;
        if target.get("url").and_then(Value::as_str) != Some(url.as_str())
            || target.get("viewport") != Some(&viewport)
        {
            return Err("browser page or viewport changed; read the page again".into());
        }
        if target["blocked"] == true {
            return Err(target["blockedReason"]
                .as_str()
                .unwrap_or("this target needs user takeover in the Browser")
                .into());
        }
        if !moving_only && target["sensitive"] == true {
            return Err("this action needs user takeover in the Browser".into());
        }
        if !moving_only && target["disabled"] == true {
            return Err("this pointer target is disabled".into());
        }
        if !moving_only && !target["targetToken"].is_string() {
            return Err("browser target could not be verified; read the page again".into());
        }
        Ok(target)
    };
    let mut target = probe(x, y)?;
    let destination = (action == "drag").then(|| probe(to_x, to_y)).transpose()?;
    let background_only = snapshot.background_only || !snapshot.visible;
    let mut input = PointerInput::Page;
    if action == "move" {
        // One call: the page sends hover events at the destination and the
        // cursor glides there on its own frames. Nothing waits for the glide.
        call(
            "movePointer",
            json!({
                "x": x, "y": y, "url": url, "viewport": viewport,
                "actor": actor, "visible": !background_only,
            }),
        )?;
    } else {
        // The page guards re-check these tokens at the press itself, so a
        // target that changed since the probe is refused instead of clicked.
        let expectation = (!moving_only).then(|| {
            json!({
                "url": url,
                "viewport": viewport,
                "source": target["targetToken"],
                "destination": destination.as_ref().map(|target| &target["targetToken"]),
            })
        });
        input = session_browser::mouse_session_browser_for(
            app,
            lease.clone(),
            snapshot.clone(),
            action,
            x,
            y,
            to_x,
            to_y,
            expectation,
        )?;
    }
    // Pointer feedback is best effort: navigation can replace the document
    // immediately after a successful click. It must not turn success into retry.
    if !background_only && action != "move" {
        let _ = call(
            "showPointer",
            json!({
                "action": action, "x": x, "y": y, "toX": to_x, "toY": to_y,
                "actor": actor, "url": url,
            }),
        );
    }
    if let Some(target) = target.as_object_mut() {
        target.remove("targetToken");
    }
    Ok(BrowserMouseOutcome {
        action: action.to_string(),
        url,
        data: json!({
            "action": action,
            "x": x,
            "y": y,
            "toX": to_x,
            "toY": to_y,
            "target": target,
            "verifiedBy": verified.as_str(),
            "inputMode": match input { PointerInput::Native => "native-webview", PointerInput::Page => "page-events" },
            "verification": match input {
                PointerInput::Native => "Re-observe the page before claiming the outcome.",
                PointerInput::Page => "Re-observe the result. This action used page events: native menus, pickers, trusted input, and CSS hover were not triggered. Use gyro_browser_form_input for select, date, and color controls.",
            }
        }),
    })
}

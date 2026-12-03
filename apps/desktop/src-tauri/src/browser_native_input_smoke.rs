//! Native acceptance for trusted mouse input while Gyro is not the active app.
use crate::{browser_pointer, session_browser::*};
use serde_json::{json, Value};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

/// Identity and class of the window's first responder, with the app's active state.
fn focus(app: &AppHandle) -> Result<(usize, String, bool), String> {
    let (sender, receiver) = std::sync::mpsc::channel();
    let owned = app.clone();
    app.run_on_main_thread(move || {
        let state = (|| {
            let mtm = objc2::MainThreadMarker::new()?;
            let window = owned.get_window("main")?.ns_window().ok()?;
            let window = unsafe { &*window.cast::<objc2_app_kit::NSWindow>() };
            let (responder, class) =
                window
                    .firstResponder()
                    .map_or((0, String::new()), |responder| {
                        (
                            objc2::rc::Retained::as_ptr(&responder) as usize,
                            responder.class().name().to_string_lossy().into_owned(),
                        )
                    });
            let active = objc2_app_kit::NSApplication::sharedApplication(mtm).isActive();
            Some((responder, class, active))
        })();
        let _ = sender.send(state);
    })
    .map_err(|error| error.to_string())?;
    receiver
        .recv_timeout(Duration::from_secs(3))
        .ok()
        .flatten()
        .ok_or_else(|| "could not read native focus".into())
}

pub fn run(app: &AppHandle, session: &str, url: &str, visible: bool) -> Result<String, String> {
    let url = parse_navigable_url(url)?
        .join("browser-native-input.html")
        .map_err(|error| error.to_string())?;
    open_session_browser(
        app,
        SessionBrowserOpenRequest {
            session_id: session.into(),
            workspace_key: "native-input".into(),
            url: url.to_string(),
            bounds: Some(SessionBrowserBounds {
                x: 20.,
                y: 90.,
                width: 800.,
                height: 650.,
            }),
            visible: Some(visible),
        },
    )?;
    let wait = |expected: &str| -> Result<(), String> {
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let page = call_agent(app, session, "readPage", json!({"maxDepth":8}))
                .map_or_else(|error| error, |page| page.to_string());
            if page.contains(expected) {
                return Ok(());
            }
            if Instant::now() > deadline {
                return Err(format!(
                    "page (visible {visible}) never showed {expected}: {page}"
                ));
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    };
    wait("Native input ready")?;
    let before = focus(app)?;
    let act = |action: &str, selector: &str| -> Result<Value, String> {
        let found = call_agent(app, session, "find", json!({"selector":selector}))?;
        let rect = &found["results"][0]["rect"];
        let number = |key: &str| {
            rect[key]
                .as_f64()
                .ok_or_else(|| format!("{selector} has no {key}: {found}"))
        };
        let (x, y, width) = (number("x")?, number("y")?, number("width")?);
        let y = y + number("height")? / 2.;
        let (from, to) = if action == "drag" {
            (x + 10., x + width - 20.)
        } else {
            (x + 20., x + 20.)
        };
        let status = call_agent(app, session, "status", json!({}))?;
        app.state::<SessionBrowserManager>()
            .remember_pointer_capture(
                session,
                "native-input.png".into(),
                status["url"].as_str().unwrap_or_default().into(),
                status["viewport"].clone(),
            )?;
        let outcome = browser_pointer::execute(
            app,
            session,
            "Model",
            &json!({"action":action,"captureId":"native-input.png","x":from,"y":y,"toX":to,"toY":y}),
        )?;
        Ok(outcome.data)
    };
    let native = |action: &str, selector: &str, expected: &str| -> Result<(), String> {
        let value =
            act(action, selector).map_err(|error| format!("{action} {selector}: {error}"))?;
        if value["inputMode"] != "native-webview" {
            return Err(format!("{action} {selector} was not native: {value}"));
        }
        wait(expected)?;
        let now = focus(app)?;
        if now != before {
            return Err(format!(
                "{action} {selector} changed focus: {before:?} to {now:?}"
            ));
        }
        Ok(())
    };
    native("click", "#press", "click 1 true")?;
    native("double-click", "#press", "dblclick true")?;
    native("hover", "#hover", "css hover")?;
    native("drag", "#slider", "slider high true")?;
    native("click", "#field", "field focused")?;
    native("click", "#overlay", "file cancelled")?;
    wait("fullscreen NotAllowedError")?;
    if act("click", "#file").is_ok() {
        return Err("a direct file input click was accepted".into());
    }
    let select = act("click", "#select")?;
    if select["inputMode"] != "page-events" {
        return Err(format!("a select opened its native menu: {select}"));
    }
    native("click", "#next", "navigated")?;
    let after = focus(app)?;
    if after != before || after.2 {
        return Err(format!(
            "native input changed focus: {before:?} to {after:?}"
        ));
    }
    close_session_browser(app, session)?;
    Ok(format!(
        "trusted click/double-click/hover/drag, panels refused, focus kept (visible: {visible})"
    ))
}

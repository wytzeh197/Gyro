//! Trusted mouse input delivered straight to one WKWebView.
//!
//! Nothing is posted to the system, so the person's pointer, frontmost app and
//! chat keyboard focus stay theirs. That needs three process-wide hooks, all of
//! which pass through unless a model gesture is active for the same webview.
use objc2::{
    ffi, msg_send,
    rc::Retained,
    runtime::{AnyObject, Bool, Imp, Sel},
    sel, ClassType,
};
use objc2_app_kit::{NSApplication, NSEvent, NSEventModifierFlags, NSEventType, NSView, NSWindow};
use objc2_foundation::{MainThreadMarker, NSPoint, NSProcessInfo};
use objc2_web_kit::WKWebView;
use std::{
    cell::Cell,
    sync::{
        atomic::{AtomicIsize, Ordering},
        Mutex, OnceLock,
    },
    time::{Duration, Instant},
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Step {
    Hover,
    Down(isize),
    Drag,
    Up(isize),
}

/// How old NSApp's current event may be and still count as the person acting.
const PERSON_EVENT_AGE: f64 = 1.0;
/// WebKit's transient activation, during which a page can ask for a file panel.
const PANEL_GUARD: Duration = Duration::from_secs(5);

/// Webview address and when it last received a model event. Addresses are only
/// compared, never dereferenced.
static RECENT: Mutex<Vec<(usize, Instant)>> = Mutex::new(Vec::new());
/// Webviews the model clicked since a person last acted in their window. Page
/// scripts focus fields after a click, and WebKit focuses a new page when a
/// clicked link finishes loading, however long that takes, so no timer fits.
static MODEL_TOUCHED: Mutex<Vec<usize>> = Mutex::new(Vec::new());
static EVENT_NUMBER: AtomicIsize = AtomicIsize::new(1);
thread_local!(static PRESSED: Cell<Option<usize>> = const { Cell::new(None) });

fn note(webview: usize) {
    let mut recent = RECENT.lock().unwrap_or_else(|error| error.into_inner());
    recent.retain(|(other, at)| *other != webview && at.elapsed() < PANEL_GUARD);
    recent.push((webview, Instant::now()));
    let mut touched = MODEL_TOUCHED
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    if !touched.contains(&webview) {
        touched.push(webview);
    }
}

fn model_touched(webview: usize) -> bool {
    MODEL_TOUCHED
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .contains(&webview)
}

fn release(webview: usize) {
    MODEL_TOUCHED
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .retain(|other| *other != webview);
}

fn touched_within(webview: usize, window: Duration) -> bool {
    RECENT
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .iter()
        .any(|(other, at)| *other == webview && at.elapsed() < window)
}

type MakeFirstResponder = unsafe extern "C-unwind" fn(&NSWindow, Sel, *mut AnyObject) -> Bool;
type PressedButtons = unsafe extern "C-unwind" fn(&AnyObject, Sel) -> usize;
type PanelReply = block2::Block<dyn Fn(*mut AnyObject)>;
type OpenPanel = unsafe extern "C-unwind" fn(
    &AnyObject,
    Sel,
    *mut AnyObject,
    *mut AnyObject,
    *mut AnyObject,
    &PanelReply,
);

static MAKE_FIRST_RESPONDER: OnceLock<Imp> = OnceLock::new();
static PRESSED_BUTTONS: OnceLock<Imp> = OnceLock::new();
static OPEN_PANEL: OnceLock<Imp> = OnceLock::new();

/// WebKit asks for keyboard focus after a click in a field or a page load.
/// Refuse it for a webview the model clicked until the person acts in its
/// window; their own click or key press hands the webview back to them.
unsafe extern "C-unwind" fn make_first_responder(
    window: &NSWindow,
    command: Sel,
    responder: *mut AnyObject,
) -> Bool {
    if let Some(webview) = noted_webview(responder) {
        let already_focused = window
            .firstResponder()
            .is_some_and(|current| Retained::as_ptr(&current).cast::<AnyObject>() == responder);
        if !already_focused {
            if !person_acted(window) {
                return Bool::NO;
            }
            release(Retained::as_ptr(&webview) as usize);
        }
    }
    let original: MakeFirstResponder =
        std::mem::transmute(*MAKE_FIRST_RESPONDER.get().expect("focus hook original"));
    original(window, command, responder)
}

/// WebKit usually asks for focus on a view inside the WKWebView, not on the
/// webview itself, so match the responder or any of its superviews.
unsafe fn noted_webview(responder: *mut AnyObject) -> Option<Retained<NSView>> {
    let object = responder.as_ref()?;
    let is_view: bool = msg_send![object, isKindOfClass: NSView::class()];
    if !is_view {
        return None;
    }
    let mut view = Retained::retain(responder.cast::<NSView>())?;
    loop {
        if model_touched(Retained::as_ptr(&view) as usize) {
            return Some(view);
        }
        view = view.superview()?;
    }
}

fn person_acted(window: &NSWindow) -> bool {
    let Some(mtm) = MainThreadMarker::new() else {
        return false;
    };
    // Directly delivered model events never become NSApp's current event, and
    // a stale one is left over from earlier, not the reason for this request.
    NSApplication::sharedApplication(mtm)
        .currentEvent()
        .is_some_and(|event| {
            matches!(
                event.r#type(),
                NSEventType::LeftMouseDown | NSEventType::RightMouseDown | NSEventType::KeyDown
            ) && event.windowNumber() == window.windowNumber()
                && NSProcessInfo::processInfo().systemUptime() - event.timestamp()
                    < PERSON_EVENT_AGE
        })
}

/// WebKit reads the hardware button state when it builds `MouseEvent.buttons`.
unsafe extern "C-unwind" fn pressed_buttons(class: &AnyObject, command: Sel) -> usize {
    PRESSED.get().unwrap_or_else(|| {
        let original: PressedButtons =
            std::mem::transmute(*PRESSED_BUTTONS.get().expect("button hook original"));
        original(class, command)
    })
}

/// wry opens a blocking NSOpenPanel. Cancel one requested by a model click.
unsafe extern "C-unwind" fn open_panel(
    delegate: &AnyObject,
    command: Sel,
    webview: *mut AnyObject,
    parameters: *mut AnyObject,
    frame: *mut AnyObject,
    reply: &PanelReply,
) {
    if touched_within(webview as usize, PANEL_GUARD) {
        reply.call((std::ptr::null_mut(),));
        return;
    }
    let original: OpenPanel = std::mem::transmute(*OPEN_PANEL.get().expect("panel hook original"));
    original(delegate, command, webview, parameters, frame, reply)
}

/// Replace one method once, keeping the original for pass-through calls.
/// Main thread only, so no call can arrive between the two steps.
unsafe fn hook(
    method: *const objc2::runtime::Method,
    original: &OnceLock<Imp>,
    replacement: Imp,
    name: &str,
) -> Result<(), String> {
    if original.get().is_some() {
        return Ok(());
    }
    let current = (!method.is_null())
        .then(|| ffi::method_getImplementation(method))
        .flatten()
        .ok_or_else(|| format!("this macOS version has no {name}"))?;
    let _ = original.set(current);
    ffi::method_setImplementation(method.cast_mut(), replacement);
    Ok(())
}

unsafe fn install(webview: &WKWebView) -> Result<(), String> {
    hook(
        ffi::class_getInstanceMethod(NSWindow::class(), sel!(makeFirstResponder:)),
        &MAKE_FIRST_RESPONDER,
        std::mem::transmute::<MakeFirstResponder, Imp>(make_first_responder),
        "window focus control",
    )?;
    hook(
        ffi::class_getClassMethod(NSEvent::class(), sel!(pressedMouseButtons)),
        &PRESSED_BUTTONS,
        std::mem::transmute::<PressedButtons, Imp>(pressed_buttons),
        "mouse button state",
    )?;
    let delegate: Option<Retained<AnyObject>> = msg_send![webview, UIDelegate];
    if let Some(delegate) = delegate {
        hook(
            ffi::class_getInstanceMethod(
                delegate.class(),
                sel!(webView:runOpenPanelWithParameters:initiatedByFrame:completionHandler:),
            ),
            &OPEN_PANEL,
            std::mem::transmute::<OpenPanel, Imp>(open_panel),
            "file panel control",
        )?;
    }
    Ok(())
}

/// Deliver one event at a CSS-pixel position. Call on the main thread.
pub(super) unsafe fn deliver(
    webview: &WKWebView,
    step: Step,
    (x, y): (f64, f64),
) -> Result<(), String> {
    MainThreadMarker::new().ok_or("browser mouse action left the main thread")?;
    let view: &NSView = webview;
    let window = view.window().ok_or("browser window is not available")?;
    install(webview)?;
    let bounds = view.bounds();
    let (px, py) = (x * webview.pageZoom(), y * webview.pageZoom());
    if px < 0.0 || py < 0.0 || px >= bounds.size.width || py >= bounds.size.height {
        return Err("pointer coordinates are outside the browser viewport".into());
    }
    let local_y = if view.isFlipped() {
        bounds.origin.y + py
    } else {
        bounds.origin.y + bounds.size.height - py
    };
    let location = view.convertPoint_toView(NSPoint::new(bounds.origin.x + px, local_y), None);
    let (kind, buttons, clicks, pressure) = match step {
        // WebKit drops mouseMoved outside the key window. A drag event with no
        // button down is an ordinary trusted move, including CSS hover.
        Step::Hover => (NSEventType::LeftMouseDragged, 0, 0, 0.0),
        Step::Down(clicks) => (NSEventType::LeftMouseDown, 1, clicks, 1.0),
        Step::Drag => (NSEventType::LeftMouseDragged, 1, 1, 1.0),
        Step::Up(clicks) => (NSEventType::LeftMouseUp, 0, clicks, 0.0),
    };
    let event = NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
        kind,
        location,
        NSEventModifierFlags::empty(),
        NSProcessInfo::processInfo().systemUptime(),
        window.windowNumber(),
        None,
        EVENT_NUMBER.fetch_add(1, Ordering::Relaxed),
        clicks,
        pressure,
    )
    .ok_or("could not create browser mouse event")?;
    if step != Step::Hover {
        note(webview as *const WKWebView as usize);
    }
    struct Restore(Option<usize>);
    impl Drop for Restore {
        fn drop(&mut self) {
            PRESSED.set(self.0);
        }
    }
    let _restore = Restore(PRESSED.replace(Some(buttons)));
    match step {
        Step::Hover | Step::Drag => view.mouseDragged(&event),
        Step::Down(_) => view.mouseDown(&event),
        Step::Up(_) => view.mouseUp(&event),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn guards_apply_only_to_the_touched_webview() {
        note(0x1001);
        note(0x1002);
        assert!(model_touched(0x1001));
        assert!(touched_within(0x1002, PANEL_GUARD));
        assert!(!touched_within(0x1003, PANEL_GUARD));
        assert!(!model_touched(0x1003));
        assert!(!touched_within(0x1001, Duration::ZERO));
        // The panel guard expires; the focus guard lasts until the person acts.
        release(0x1001);
        assert!(!model_touched(0x1001));
        assert!(model_touched(0x1002));
    }
}

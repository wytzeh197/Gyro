//! Process-wide Mac observations. Each release stage is enabled independently.
use serde::Serialize;
use std::sync::Mutex;
#[cfg(target_os = "macos")]
use std::sync::OnceLock;

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Snapshot {
    revision: u64,
    bytes: u64,
    processors: usize,
    pressure: Option<u8>,
    low_power: bool,
    hot: bool,
    stages: Vec<String>,
}

static STATE: Mutex<Option<Snapshot>> = Mutex::new(None);
#[cfg(target_os = "macos")]
static APP: OnceLock<tauri::AppHandle> = OnceLock::new();

// Release defaults advance individually after the hardware benchmark gates.
// GYRO_MAC_OPTIMIZATIONS=workspace,render,memory,energy selects a local comparison.
#[cfg(target_os = "macos")]
fn stages() -> Vec<String> {
    let enabled = std::env::var("GYRO_MAC_OPTIMIZATIONS").unwrap_or_default();
    ["workspace", "render", "memory", "energy"]
        .into_iter()
        .filter(|s| {
            enabled
                .split(',')
                .any(|v| v.trim() == *s || v.trim() == "all")
        })
        .map(String::from)
        .collect()
}

#[cfg(target_os = "macos")]
extern "C" fn publish(bytes: u64, processors: usize, pressure: i32, low_power: bool, hot: bool) {
    use tauri::Emitter;
    let Ok(mut state) = STATE.lock() else { return };
    let Some(s) = state.as_mut() else { return };
    s.bytes = bytes;
    s.processors = processors;
    s.pressure = u8::try_from(pressure).ok();
    s.hot = hot;
    s.low_power = low_power;
    s.revision += 1;
    let snapshot = s.clone();
    drop(state);
    if let Some(app) = APP.get() {
        let _ = app.emit_to("main", "gyro://mac-resources", snapshot);
    }
}

pub(crate) fn start(_app: &tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    {
        let stages = stages();
        if stages.is_empty() || APP.set(_app.clone()).is_err() {
            return;
        }
        if let Ok(mut state) = STATE.lock() {
            *state = Some(Snapshot {
                stages,
                ..Default::default()
            });
        }
        unsafe extern "C" {
            fn gyro_start_mac_resources(callback: extern "C" fn(u64, usize, i32, bool, bool));
        }
        // Tauri setup and the notification source both run on the main thread.
        unsafe { gyro_start_mac_resources(publish) };
    }
}

#[tauri::command]
pub(crate) fn mac_resource_snapshot() -> Snapshot {
    STATE
        .lock()
        .ok()
        .and_then(|s| s.clone())
        .unwrap_or_default()
}

#[tauri::command]
pub(crate) async fn trim_inactive_git_status(active_roots: Vec<String>) -> Result<usize, String> {
    let snapshot = mac_resource_snapshot();
    if !snapshot.stages.iter().any(|s| s == "memory") || snapshot.pressure.unwrap_or(0) == 0 {
        return Ok(0);
    }
    tauri::async_runtime::spawn_blocking(move || {
        let mut protected = std::collections::HashSet::new();
        for root in active_roots {
            let path = std::path::PathBuf::from(root);
            if let Ok(canonical) = path.canonicalize() {
                protected.insert(canonical);
            }
            protected.insert(path);
        }
        crate::git::status_cache::trim_inactive(&protected, snapshot.pressure == Some(2))
    })
    .await
    .map_err(|e| e.to_string())
}

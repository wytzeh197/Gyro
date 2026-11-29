//! Debug-only journey timings. Release builds compile the command stubs below
//! and do not read GYRO_JOURNEY_REPORT.
#[cfg(debug_assertions)]
use serde::Serialize;
#[cfg(debug_assertions)]
use std::collections::BTreeMap;
#[cfg(debug_assertions)]
use std::fs;
#[cfg(debug_assertions)]
use std::path::{Path, PathBuf};
#[cfg(debug_assertions)]
use std::process::Command;
#[cfg(debug_assertions)]
use std::sync::Mutex;
#[cfg(debug_assertions)]
use std::time::Instant;

#[cfg(debug_assertions)]
const STAGES: &[&str] = &[
    "composer-usable",
    "chat-resumed",
    "turn-settled",
    "workspace-usable",
];

#[cfg(debug_assertions)]
#[derive(Serialize)]
struct Mark {
    stage: String,
    #[serde(rename = "elapsedMs")]
    elapsed_ms: u64,
}

#[cfg(debug_assertions)]
#[derive(Serialize)]
struct Report {
    marks: Vec<Mark>,
}

#[cfg(debug_assertions)]
struct Active {
    report: PathBuf,
    started: Instant,
    marks: BTreeMap<String, u64>,
}

#[cfg(debug_assertions)]
static ACTIVE: Mutex<Option<Active>> = Mutex::new(None);

#[cfg(debug_assertions)]
fn lock() -> std::sync::MutexGuard<'static, Option<Active>> {
    ACTIVE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Install the report file when the debug app was launched for a journey.
#[cfg(debug_assertions)]
pub(crate) fn prepare() {
    install_report();
    seed_long_chat();
}

#[cfg(debug_assertions)]
fn install_report() {
    let Ok(report) = std::env::var("GYRO_JOURNEY_REPORT") else {
        return;
    };
    let Ok(data) = std::env::var("GYRO_TEST_DATA_DIR") else {
        return;
    };
    *lock() = report_in_store(Path::new(&report), Path::new(&data));
}

#[cfg(debug_assertions)]
fn report_in_store(report: &Path, data: &Path) -> Option<Active> {
    let data = data.canonicalize().ok()?;
    let parent = report.parent()?.canonicalize().ok()?;
    if !report.is_absolute() || !parent.starts_with(&data) {
        return None;
    }
    Some(Active {
        report: parent.join(report.file_name()?),
        started: Instant::now(),
        marks: BTreeMap::new(),
    })
}

#[cfg(debug_assertions)]
fn seed_long_chat() {
    if std::env::var("GYRO_JOURNEY_SEED_CHAT").ok().as_deref() != Some("1") {
        return;
    }
    let Ok(paths) = gyro_core::GyroPaths::for_current_user() else {
        return;
    };
    let Ok(store) = gyro_core::SessionStore::open(paths.clone()) else {
        return;
    };
    let Ok(existing) = store.list_sessions_limited(Some(1)) else {
        return;
    };
    if !existing.is_empty() {
        return;
    }
    let workspace = paths.base_dir.join("journey-workspace");
    if fs::create_dir_all(&workspace).is_err() {
        return;
    }
    let Ok(session) = store.create_session(
        &workspace,
        gyro_core::SessionOrigin::Desktop,
        "Journey chat",
    ) else {
        return;
    };
    for index in 0..80 {
        if store
            .append_event(
                session.id,
                gyro_core::SessionEventKind::AssistantMessage,
                format!("journey line {index}"),
                serde_json::json!({}),
            )
            .is_err()
        {
            return;
        }
    }
}

#[cfg(debug_assertions)]
pub(crate) fn enabled() -> bool {
    lock().is_some()
}

#[cfg(debug_assertions)]
fn write_mark(stage: &str) -> Result<(), String> {
    if !STAGES.contains(&stage) {
        return Err("unknown journey stage".into());
    }
    let mut guard = lock();
    let Some(active) = guard.as_mut() else {
        return Ok(());
    };
    record_mark(active, stage)
}

#[cfg(debug_assertions)]
fn record_mark(active: &mut Active, stage: &str) -> Result<(), String> {
    if active.marks.contains_key(stage) {
        return Ok(());
    }
    let mut marks = active.marks.clone();
    marks.insert(
        stage.to_string(),
        active.started.elapsed().as_millis() as u64,
    );
    let report = Report {
        marks: marks
            .iter()
            .map(|(stage, elapsed_ms)| Mark {
                stage: stage.clone(),
                elapsed_ms: *elapsed_ms,
            })
            .collect(),
    };
    let bytes = serde_json::to_vec(&report).map_err(|_| "could not encode journey report")?;
    crate::workspace::files::atomic_write_workspace_file(&active.report, &bytes)
        .map_err(|_| "could not publish journey report")?;
    active.marks = marks;
    Ok(())
}

#[tauri::command]
pub(crate) async fn journey_report_enabled() -> bool {
    #[cfg(debug_assertions)]
    {
        tauri::async_runtime::spawn_blocking(enabled)
            .await
            .unwrap_or(false)
    }
    #[cfg(not(debug_assertions))]
    {
        false
    }
}

#[tauri::command]
pub(crate) async fn journey_report_mark(stage: String) -> Result<(), String> {
    #[cfg(debug_assertions)]
    {
        tauri::async_runtime::spawn_blocking(move || write_mark(&stage))
            .await
            .map_err(|error| format!("journey report worker failed: {error}"))?
    }
    #[cfg(not(debug_assertions))]
    {
        let _ = stage;
        Ok(())
    }
}

#[tauri::command]
pub(crate) async fn journey_report_workspace() -> Option<String> {
    #[cfg(debug_assertions)]
    {
        tauri::async_runtime::spawn_blocking(|| {
            let path = PathBuf::from(std::env::var("GYRO_JOURNEY_WORKSPACE").ok()?);
            if !path.is_absolute() || !path.is_dir() {
                return None;
            }
            Some(path.to_string_lossy().into_owned())
        })
        .await
        .ok()
        .flatten()
    }
    #[cfg(not(debug_assertions))]
    {
        None
    }
}

#[tauri::command]
pub(crate) fn journey_report_mode() -> Option<String> {
    #[cfg(debug_assertions)]
    {
        match std::env::var("GYRO_JOURNEY").ok().as_deref() {
            Some(mode @ ("launch" | "send-stop" | "workspace")) => Some(mode.to_string()),
            _ => None,
        }
    }
    #[cfg(not(debug_assertions))]
    {
        None
    }
}

#[tauri::command]
pub(crate) async fn journey_exercise_send_stop() -> Result<(), String> {
    #[cfg(debug_assertions)]
    {
        tauri::async_runtime::spawn_blocking(exercise_send_stop)
            .await
            .map_err(|error| format!("journey send-stop worker failed: {error}"))?
    }
    #[cfg(not(debug_assertions))]
    {
        Ok(())
    }
}

#[cfg(debug_assertions)]
fn exercise_send_stop() -> Result<(), String> {
    if journey_report_mode().as_deref() != Some("send-stop") {
        return Err("journey send-stop is not active".into());
    }
    let data = PathBuf::from(
        std::env::var("GYRO_TEST_DATA_DIR").map_err(|_| "journey data directory is unset")?,
    );
    let draft = data.join("journey-draft.txt");
    let before = fs::read(&draft).map_err(|_| "journey draft is missing")?;
    let mut child = Command::new("/bin/sleep")
        .arg("30")
        .spawn()
        .map_err(|_| "could not start the journey provider child")?;
    let pid = child.id();
    child
        .kill()
        .map_err(|_| "could not stop the journey provider child")?;
    let _ = child
        .wait()
        .map_err(|_| "could not wait for the journey provider child")?;
    let still = Command::new("/bin/ps")
        .args(["-p", &pid.to_string()])
        .status()
        .map(|status| status.success())
        .unwrap_or(false);
    if still {
        return Err("provider child still running".into());
    }
    let after = fs::read(&draft).map_err(|_| "journey draft is missing")?;
    if before != after {
        return Err("journey draft changed".into());
    }
    write_mark("turn-settled")
}

#[cfg(all(test, debug_assertions))]
mod tests {
    use super::*;

    #[test]
    fn report_records_stage_names_and_durations_only() {
        let store = tempfile::tempdir().unwrap();
        let root = store.path().canonicalize().unwrap();
        let report = root.join("journey-report.json");
        let mut active = report_in_store(&report, &root).unwrap();
        record_mark(&mut active, "composer-usable").unwrap();
        let text = fs::read_to_string(&report).unwrap();
        assert!(text.contains("composer-usable"));
        assert!(text.contains("elapsedMs"));
        assert!(!text.contains(root.to_string_lossy().as_ref()));
    }

    #[test]
    fn report_outside_the_store_is_ignored() {
        let store = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let outside = other.path().join("journey-report.json");
        assert!(report_in_store(&outside, store.path()).is_none());
        assert!(!outside.exists());
    }

    #[test]
    fn failed_mark_can_be_published_on_retry() {
        let store = tempfile::tempdir().unwrap();
        let root = store.path().canonicalize().unwrap();
        let report = root.join("journey-report.json");
        let mut active = report_in_store(&report, &root).unwrap();
        fs::create_dir(&report).unwrap();
        assert!(record_mark(&mut active, "composer-usable").is_err());
        fs::remove_dir(&report).unwrap();
        record_mark(&mut active, "composer-usable").unwrap();
        assert!(fs::read_to_string(&report)
            .unwrap()
            .contains("composer-usable"));
    }
}

//! One parked Codex app-server for the focused desktop chat.
//!
//! A follow-up reuses the live process and its open thread. A fresh process
//! still uses today's `thread/resume` when the warm process is gone. Dropping
//! an unclaimed connection kills the process group.

use super::codex_client::{CodexCapacityRetry, CodexClient};
use super::types::ChatMode;
use std::{
    ffi::OsString,
    path::PathBuf,
    process::ChildStdin,
    sync::{mpsc, Mutex, Once},
    thread,
    time::{Duration, Instant},
};

const IDLE: Duration = Duration::from_secs(120);

#[derive(PartialEq)]
pub(crate) struct WarmCodexKey {
    pub gyro_session_id: String,
    pub program: OsString,
    pub workspace: PathBuf,
    pub codex_home: PathBuf,
    pub model: Option<String>,
    pub reasoning_effort: Option<String>,
    pub mode: ChatMode,
    pub full_access: bool,
    pub require_command_approval: bool,
    pub require_file_edit_approval: bool,
    pub fast_args: Vec<String>,
    pub desktop_permissions: bool,
}

pub(crate) struct WarmCodexIo {
    pub stdin: ChildStdin,
    pub messages: mpsc::Receiver<Result<serde_json::Value, String>>,
    pub thread_id: String,
    pub thread: serde_json::Value,
    pub usage_baseline: Option<crate::UsageTokens>,
    pub next_request_id: u64,
}

pub(crate) struct WarmCodexConnection {
    pub client: CodexClient,
    pub capacity: mpsc::Receiver<(String, CodexCapacityRetry)>,
    pub io: WarmCodexIo,
}

pub(crate) struct WarmCodexPark {
    pub key: WarmCodexKey,
    pub client: CodexClient,
    pub capacity: mpsc::Receiver<(String, CodexCapacityRetry)>,
    pub io: WarmCodexIo,
    pub capability_nonce: Option<String>,
}

struct Slot {
    key: WarmCodexKey,
    client: CodexClient,
    capacity: mpsc::Receiver<(String, CodexCapacityRetry)>,
    io: WarmCodexIo,
    capability_nonce: Option<String>,
    parked_at: Instant,
}

fn slot() -> &'static Mutex<Option<Slot>> {
    static SLOT: Mutex<Option<Slot>> = Mutex::new(None);
    &SLOT
}

fn lock() -> std::sync::MutexGuard<'static, Option<Slot>> {
    slot()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn ensure_reaper() {
    static START: Once = Once::new();
    START.call_once(|| {
        thread::spawn(|| loop {
            thread::sleep(Duration::from_secs(30));
            evict_idle();
        });
    });
}

fn evict_idle() {
    let evicted = {
        let mut slot = lock();
        if slot
            .as_ref()
            .is_some_and(|warm| warm.parked_at.elapsed() >= IDLE)
        {
            slot.take()
        } else {
            None
        }
    };
    drop(evicted);
}

/// Nonce of the parked Codex capability helper for this chat.
pub fn warm_codex_capability_nonce(gyro_session_id: &str) -> Option<String> {
    evict_idle();
    let slot = lock();
    let warm = slot.as_ref()?;
    if warm.key.gyro_session_id != gyro_session_id {
        return None;
    }
    warm.capability_nonce.clone()
}

/// Kill the parked Codex process for this chat. Stop, close, and delete use this.
pub fn discard_warm_codex(gyro_session_id: &str) {
    let evicted = {
        let mut slot = lock();
        if slot
            .as_ref()
            .is_some_and(|warm| warm.key.gyro_session_id == gyro_session_id)
        {
            slot.take()
        } else {
            None
        }
    };
    drop(evicted);
}

/// Kill whatever Codex process is parked, including one for another chat.
pub(crate) fn discard_warm_codex_any() {
    let evicted = lock().take();
    drop(evicted);
}

pub(crate) fn checkout(wanted: &WarmCodexKey) -> Option<WarmCodexConnection> {
    evict_idle();
    let mut warm = lock().take()?;
    if &warm.key != wanted {
        drop(warm);
        return None;
    }
    warm.client.process().bind_to_current_turn().ok()?;
    Some(WarmCodexConnection {
        client: warm.client,
        capacity: warm.capacity,
        io: warm.io,
    })
}

pub(crate) fn park(mut park: WarmCodexPark) {
    if park.client.process().park_between_turns().is_err() {
        return;
    }
    // The focused chat keeps one process. A parked ACP CLI gives way.
    crate::kimi_acp::discard_warm_acp_any();
    ensure_reaper();
    let previous = {
        let mut slot = lock();
        slot.replace(Slot {
            key: park.key,
            client: park.client,
            capacity: park.capacity,
            io: park.io,
            capability_nonce: park.capability_nonce,
            parked_at: Instant::now(),
        })
    };
    drop(previous);
}

//! Prevents macOS idle sleep while a remote-submitted run is active.
//! Uses `/usr/bin/caffeinate -i -w <pid>` so the assertion is scoped to this
//! process and automatically released even on an unexpected exit.
use std::{
    process::{Child, Command, Stdio},
    sync::{Arc, Mutex},
};

#[derive(Default)]
pub(super) struct KeepAwake {
    state: Mutex<State>,
    disabled: bool,
}

#[derive(Default)]
struct State {
    active_runs: usize,
    child: Option<Child>,
}

pub(super) struct KeepAwakeGuard {
    owner: Arc<KeepAwake>,
}

impl KeepAwake {
    pub(super) fn new(disabled: bool) -> Arc<Self> {
        Arc::new(Self {
            state: Mutex::new(State::default()),
            disabled,
        })
    }

    pub(super) fn active(&self) -> bool {
        self.state
            .lock()
            .map(|state| state.active_runs > 0)
            .unwrap_or(false)
    }

    pub(super) fn acquire(self: &Arc<Self>) -> KeepAwakeGuard {
        if let Ok(mut state) = self.state.lock() {
            state.active_runs = state.active_runs.saturating_add(1);
            if !self.disabled && state.active_runs == 1 && state.child.is_none() {
                state.child = spawn_caffeinate();
            }
        }
        KeepAwakeGuard {
            owner: Arc::clone(self),
        }
    }

    pub(super) fn release_all(&self) {
        if let Ok(mut state) = self.state.lock() {
            state.active_runs = 0;
            stop_child(&mut state.child);
        }
    }
}

impl Drop for KeepAwakeGuard {
    fn drop(&mut self) {
        if let Ok(mut state) = self.owner.state.lock() {
            state.active_runs = state.active_runs.saturating_sub(1);
            if state.active_runs == 0 {
                stop_child(&mut state.child);
            }
        }
    }
}

impl Drop for KeepAwake {
    fn drop(&mut self) {
        self.release_all();
    }
}

fn spawn_caffeinate() -> Option<Child> {
    #[cfg(target_os = "macos")]
    {
        let pid = std::process::id().to_string();
        Command::new("/usr/bin/caffeinate")
            .args(["-i", "-w", &pid])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .ok()
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}

fn stop_child(slot: &mut Option<Child>) {
    if let Some(mut child) = slot.take() {
        let _ = child.kill();
        let _ = child.wait();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refcount_tracks_overlapping_runs_and_releases_cleanly() {
        let keeper = KeepAwake::new(true);
        assert!(!keeper.active());
        let first = keeper.acquire();
        assert!(keeper.active());
        let second = keeper.acquire();
        assert!(keeper.active());
        drop(first);
        assert!(keeper.active());
        drop(second);
        assert!(!keeper.active());
    }

    #[test]
    fn release_all_clears_active_state() {
        let keeper = KeepAwake::new(true);
        let _guard = keeper.acquire();
        assert!(keeper.active());
        keeper.release_all();
        assert!(!keeper.active());
    }
}

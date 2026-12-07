//! PTY-backed terminal panes: spawn, observe, write, resize and stop.
//!
//! The pane map lock only guards the map itself. Each pane has its own lock,
//! and its PTY writer has another, so a write blocked on a full PTY input queue
//! (a large paste into a program that is not reading stdin) never stalls other
//! panes, `stop` on the stuck pane, model terminal waits, or the quit drain.
//! Spawning (which can run `git` to resolve the working directory) and
//! terminating also happen outside the map lock.

use crate::{
    app::limits::{MAX_TERMINAL_OUTPUT_BYTES, MAX_TERMINAL_PROCESSES},
    command_execution::{apply_terminal_credential_policy, run_bounded_command},
    diagnostics::export::{terminal_command_path, user_home_directory},
    git::commands::git_command,
    terminal::types::{
        TerminalOutputCursor, TerminalPaneRequest, TerminalPaneSnapshot, TerminalProcessManager,
    },
};
use gyro_core::augmented_gui_path;
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    io::{BufReader, Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};
// Metadata-only wakeups. Renderers keep using their own output cursors.
const OUTPUT_CHANGE_CAPACITY: usize = 256;
static OUTPUT_CHANGES: std::sync::OnceLock<tokio::sync::broadcast::Sender<String>> =
    std::sync::OnceLock::new();
pub(crate) fn output_changes() -> &'static tokio::sync::broadcast::Sender<String> {
    OUTPUT_CHANGES.get_or_init(|| tokio::sync::broadcast::channel(OUTPUT_CHANGE_CAPACITY).0)
}

pub(crate) struct TerminalOutputChanges {
    pub(crate) panes: HashSet<String>,
    pub(crate) missed: bool,
}

pub(crate) fn collect_output_changes(
    receiver: &mut tokio::sync::broadcast::Receiver<String>,
    first: Result<String, tokio::sync::broadcast::error::RecvError>,
) -> Option<TerminalOutputChanges> {
    use tokio::sync::broadcast::error::{RecvError, TryRecvError};
    let mut changes = TerminalOutputChanges {
        panes: HashSet::new(),
        missed: false,
    };
    match first {
        Ok(pane) => {
            changes.panes.insert(pane);
        }
        Err(RecvError::Lagged(_)) => changes.missed = true,
        Err(RecvError::Closed) => return None,
    }
    // A producer writing continuously must still let the batch reach clients.
    for _ in 0..OUTPUT_CHANGE_CAPACITY {
        match receiver.try_recv() {
            Ok(pane) => {
                changes.panes.insert(pane);
            }
            Err(TryRecvError::Lagged(_)) => changes.missed = true,
            Err(TryRecvError::Empty | TryRecvError::Closed) => break,
        }
    }
    Some(changes)
}
pub(crate) struct TerminalProcess {
    request: TerminalPaneRequest,
    working_directory: Option<PathBuf>,
    master: Box<dyn MasterPty + Send>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    child: Box<dyn portable_pty::Child + Send>,
    output: Arc<Mutex<TerminalOutputBuffer>>,
    status: String,
    exit_code: Option<i32>,
    cols: u16,
    rows: u16,
    terminated: bool,
    // Drop only after process termination, including close/replacement/restart.
    sandbox: Option<gyro_core::workspace_sandbox::PreparedWorkspaceSandbox>,
}

pub(crate) type TerminalPane = Arc<Mutex<TerminalProcess>>;

pub(crate) struct TerminalOutputBuffer {
    pub(crate) bytes: VecDeque<u8>,
    pub(crate) revision: u64,
    reader_finished: bool,
    pending_utf8: Vec<u8>,
    end: u64,
    generation: String,
}

impl Default for TerminalOutputBuffer {
    fn default() -> Self {
        Self {
            bytes: VecDeque::new(),
            revision: 0,
            reader_finished: false,
            pending_utf8: Vec::new(),
            end: 0,
            generation: uuid::Uuid::new_v4().to_string(),
        }
    }
}

impl TerminalOutputBuffer {
    fn cursor(&self) -> TerminalOutputCursor {
        TerminalOutputCursor {
            generation: self.generation.clone(),
            start: self.end - self.bytes.len() as u64,
            end: self.end,
        }
    }
}

impl Drop for TerminalProcess {
    fn drop(&mut self) {
        terminate_terminal_process(self);
    }
}

/// A pane's state stays usable after a panic elsewhere; terminating or reading
/// it must never be refused because of an unrelated poisoned guard.
fn lock_pane(pane: &TerminalPane) -> std::sync::MutexGuard<'_, TerminalProcess> {
    pane.lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Terminates a pane that has already left the map. Quit runs these in parallel.
pub(crate) fn terminate_terminal_pane(pane: &TerminalPane) {
    terminate_terminal_process(&mut lock_pane(pane));
}

/// A close or newer launch invalidates this reservation, including while cwd or
/// governance resolution is blocked. Dropping a failed launch removes its entry.
pub(crate) struct TerminalLaunch {
    pane_id: String,
    token: Arc<()>,
    pending: Arc<Mutex<HashMap<String, Arc<()>>>>,
}
impl TerminalLaunch {
    pub(crate) fn ensure_current(&self) -> anyhow::Result<()> {
        let pending = self
            .pending
            .lock()
            .map_err(|_| anyhow::anyhow!("terminal launch lock poisoned"))?;
        if !pending
            .get(&self.pane_id)
            .is_some_and(|token| Arc::ptr_eq(token, &self.token))
        {
            anyhow::bail!("terminal launch cancelled");
        }
        Ok(())
    }
}
impl Drop for TerminalLaunch {
    fn drop(&mut self) {
        let mut pending = self
            .pending
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if pending
            .get(&self.pane_id)
            .is_some_and(|token| Arc::ptr_eq(token, &self.token))
        {
            pending.remove(&self.pane_id);
        }
    }
}

impl TerminalProcessManager {
    fn lock_panes(
        &self,
    ) -> anyhow::Result<std::sync::MutexGuard<'_, HashMap<String, TerminalPane>>> {
        self.processes
            .lock()
            .map_err(|_| anyhow::anyhow!("terminal process manager lock poisoned"))
    }

    fn pane(&self, pane_id: &str) -> anyhow::Result<TerminalPane> {
        self.lock_panes()?
            .get(pane_id)
            .cloned()
            .ok_or_else(|| anyhow::anyhow!("terminal pane not found"))
    }

    fn with_pane<T>(
        &self,
        pane_id: &str,
        action: impl FnOnce(&mut TerminalProcess) -> anyhow::Result<T>,
    ) -> anyhow::Result<T> {
        let pane = self.pane(pane_id)?;
        let mut process = lock_pane(&pane);
        action(&mut process)
    }

    pub(crate) fn create(
        &self,
        request: TerminalPaneRequest,
    ) -> anyhow::Result<TerminalPaneSnapshot> {
        let launch = self.begin_launch(&request.pane_id)?;
        self.create_with_launch(request, launch)
    }

    pub(crate) fn begin_launch(&self, pane_id: &str) -> anyhow::Result<TerminalLaunch> {
        let token = Arc::new(());
        self.pending_launches
            .lock()
            .map_err(|_| anyhow::anyhow!("terminal launch lock poisoned"))?
            .insert(pane_id.to_owned(), Arc::clone(&token));
        Ok(TerminalLaunch {
            pane_id: pane_id.to_owned(),
            token,
            pending: Arc::clone(&self.pending_launches),
        })
    }

    pub(crate) fn create_with_launch(
        &self,
        request: TerminalPaneRequest,
        launch: TerminalLaunch,
    ) -> anyhow::Result<TerminalPaneSnapshot> {
        let at_limit = |panes: &HashMap<String, TerminalPane>, pane_id: &str| {
            !panes.contains_key(pane_id) && panes.len() >= MAX_TERMINAL_PROCESSES
        };
        if at_limit(&*self.lock_panes()?, &request.pane_id) {
            anyhow::bail!("terminal process limit reached; close a terminal pane first");
        }
        // Resolving the working directory can run git for seconds; never hold
        // the pane map while doing it.
        launch.ensure_current()?;
        let mut process = spawn_terminal_process(request, &launch)?;
        let snapshot = snapshot_terminal_process(&mut process, OutputRead::FULL);
        let pane_id = process.request.pane_id.clone();
        let replaced = {
            // Keep cancellation and insertion atomic with respect to Close.
            let pending = self
                .pending_launches
                .lock()
                .map_err(|_| anyhow::anyhow!("terminal launch lock poisoned"))?;
            if !pending
                .get(&launch.pane_id)
                .is_some_and(|token| Arc::ptr_eq(token, &launch.token))
            {
                drop(pending);
                anyhow::bail!("terminal launch cancelled");
            }
            let mut panes = self.lock_panes()?;
            if at_limit(&*panes, &pane_id) {
                drop(panes);
                drop(process);
                anyhow::bail!("terminal process limit reached; close a terminal pane first");
            }
            panes.insert(pane_id, Arc::new(Mutex::new(process)))
        };
        if let Some(replaced) = replaced {
            terminate_terminal_pane(&replaced);
        }
        Ok(snapshot)
    }

    /// A host workspace shell is attachable only within its originating session and root.
    fn matches_shared_session(
        process: &TerminalProcess,
        session: &str,
        root: &std::path::Path,
    ) -> bool {
        let request = &process.request;
        request.shared_session_id.as_deref() == Some(session)
            && request.provider_auth_session_id.is_none()
            && !request.governed
            && request.governance.is_none()
            && request
                .workspace_path
                .as_deref()
                .and_then(|p| std::path::Path::new(p).canonicalize().ok())
                .is_some_and(|path| path == root)
    }

    pub(crate) fn shared_session(&self, id: &str) -> Option<String> {
        self.with_pane(id, |p| Ok(p.request.shared_session_id.clone()))
            .ok()
            .flatten()
    }

    pub(crate) fn shared_panes(
        &self,
        session: &str,
        root: &std::path::Path,
    ) -> anyhow::Result<Vec<TerminalPaneSnapshot>> {
        let panes = self.lock_panes()?.values().cloned().collect::<Vec<_>>();
        let mut snapshots = Vec::new();
        for pane in panes {
            let mut process = lock_pane(&pane);
            if Self::matches_shared_session(&process, session, root) {
                snapshots.push(snapshot_terminal_process(
                    &mut process,
                    OutputRead::Metadata,
                ));
            }
        }
        Ok(snapshots)
    }

    pub(crate) fn shared_action(
        &self,
        id: &str,
        session: &str,
        root: &std::path::Path,
        action: &gyro_remote::protocol::TerminalAction,
        input: &str,
        size: (u16, u16),
        revision: Option<u64>,
    ) -> anyhow::Result<serde_json::Value> {
        use gyro_remote::protocol::TerminalAction;
        let pane = self.pane(id)?;
        let mut process = lock_pane(&pane);
        anyhow::ensure!(
            Self::matches_shared_session(&process, session, root),
            "This pane is outside the shared session"
        );
        let snapshot = match action {
            TerminalAction::Read => snapshot_terminal_process(
                &mut process,
                OutputRead::Since {
                    revision,
                    cursor: None,
                },
            ),
            TerminalAction::Input => {
                anyhow::ensure!(input.len() <= 64 * 1024, "Terminal input exceeds limit");
                anyhow::ensure!(process.status == "running", "Terminal input is closed");
                let writer = process.writer.clone();
                drop(process);
                {
                    let mut writer = writer
                        .lock()
                        .map_err(|_| anyhow::anyhow!("terminal writer unavailable"))?;
                    writer.write_all(input.as_bytes())?;
                    writer.flush()?;
                }
                snapshot_terminal_process(&mut lock_pane(&pane), OutputRead::Metadata)
            }
            TerminalAction::Resize => {
                process.master.resize(PtySize {
                    rows: size.1,
                    cols: size.0,
                    pixel_width: 0,
                    pixel_height: 0,
                })?;
                process.cols = size.0;
                process.rows = size.1;
                snapshot_terminal_process(&mut process, OutputRead::Metadata)
            }
            TerminalAction::Close => {
                drop(process);
                let mut panes = self.lock_panes()?;
                anyhow::ensure!(
                    panes
                        .get(id)
                        .is_some_and(|current| Arc::ptr_eq(current, &pane)),
                    "The terminal was replaced"
                );
                panes.remove(id);
                drop(panes);
                terminate_terminal_pane(&pane);
                return Ok(serde_json::Value::Null);
            }
            _ => anyhow::bail!("Unsupported shared terminal action"),
        };
        Ok(serde_json::to_value(snapshot)?)
    }

    pub(crate) fn write(&self, pane_id: &str, input: &str) -> anyhow::Result<TerminalPaneSnapshot> {
        self.write_and_read(pane_id, input, OutputRead::FULL)
    }

    /// Keystrokes do not need the whole scrollback copied back each time.
    pub(crate) fn write_input(
        &self,
        pane_id: &str,
        input: &str,
    ) -> anyhow::Result<TerminalPaneSnapshot> {
        self.write_and_read(pane_id, input, OutputRead::Metadata)
    }

    fn write_and_read(
        &self,
        pane_id: &str,
        input: &str,
        read: OutputRead<'_>,
    ) -> anyhow::Result<TerminalPaneSnapshot> {
        let pane = self.pane(pane_id)?;
        let writer = {
            let process = lock_pane(&pane);
            if process.status == "done" || process.status == "failed" {
                anyhow::bail!("terminal pane stdin is closed");
            }
            Arc::clone(&process.writer)
        };
        // The write can block until the program drains its input queue. Only
        // this pane's writer lock is held while it does.
        {
            let mut writer = writer
                .lock()
                .map_err(|_| anyhow::anyhow!("terminal pane writer lock poisoned"))?;
            writer.write_all(input.as_bytes())?;
            writer.flush()?;
        }
        let mut process = lock_pane(&pane);
        Ok(snapshot_terminal_process(&mut process, read))
    }

    pub(crate) fn read(
        &self,
        pane_id: &str,
        known_output_revision: Option<u64>,
    ) -> anyhow::Result<TerminalPaneSnapshot> {
        self.read_since(pane_id, known_output_revision, None)
    }

    /// Local and remote renderers can ask for only the unseen UTF-8 bytes.
    /// Without a usable cursor, return the complete bounded snapshot.
    pub(crate) fn read_since(
        &self,
        pane_id: &str,
        revision: Option<u64>,
        cursor: Option<&TerminalOutputCursor>,
    ) -> anyhow::Result<TerminalPaneSnapshot> {
        self.with_pane(pane_id, |process| {
            Ok(snapshot_terminal_process(
                process,
                OutputRead::Since { revision, cursor },
            ))
        })
    }

    /// Resource listings need only the pane label, not a PTY poll or scrollback.
    pub(crate) fn title(&self, pane_id: &str) -> anyhow::Result<String> {
        self.with_pane(pane_id, |process| Ok(process.request.title.clone()))
    }

    /// Status for a poll loop. Output is copied only when `include_output`, so
    /// a long wait does not copy the whole scrollback on every tick.
    pub(crate) fn observe(
        &self,
        pane_id: &str,
        include_output: bool,
    ) -> anyhow::Result<TerminalPaneSnapshot> {
        let read = if include_output {
            OutputRead::FULL
        } else {
            OutputRead::Metadata
        };
        self.with_pane(pane_id, |process| {
            Ok(snapshot_terminal_process(process, read))
        })
    }

    pub(crate) fn resize(
        &self,
        pane_id: &str,
        cols: u16,
        rows: u16,
    ) -> anyhow::Result<TerminalPaneSnapshot> {
        self.with_pane(pane_id, |process| {
            process.master.resize(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })?;
            process.cols = cols;
            process.rows = rows;
            process.request.cols = Some(cols);
            process.request.rows = Some(rows);
            Ok(snapshot_terminal_process(process, OutputRead::FULL))
        })
    }

    pub(crate) fn has_foreground_job(&self, pane_id: &str) -> anyhow::Result<bool> {
        let snapshot = self.observe(pane_id, false)?;
        Ok(snapshot.status == "running" && snapshot.has_foreground_job.unwrap_or(true))
    }

    pub(crate) fn stop(&self, pane_id: &str) -> anyhow::Result<TerminalPaneSnapshot> {
        self.with_pane(pane_id, |process| {
            terminate_terminal_process(process);
            process.status = "failed".into();
            Ok(snapshot_terminal_process(process, OutputRead::FULL))
        })
    }

    /// Closes a pane, returning the governed session it held so the caller can
    /// retire its approval authority.
    pub(crate) fn close(&self, pane_id: &str) -> anyhow::Result<Option<String>> {
        let pane = {
            let mut pending = self
                .pending_launches
                .lock()
                .map_err(|_| anyhow::anyhow!("terminal launch lock poisoned"))?;
            let cancelled = pending.remove(pane_id).is_some();
            match self.lock_panes()?.remove(pane_id) {
                Some(pane) => pane,
                None if cancelled => return Ok(None),
                None => anyhow::bail!("terminal pane not found"),
            }
        };
        let mut process = lock_pane(&pane);
        let governed_session = process
            .request
            .governance
            .as_ref()
            .map(|governance| governance.session_id.clone());
        terminate_terminal_process(&mut process);
        Ok(governed_session)
    }

    /// Removes every pane without terminating it, so quit can stop them in
    /// parallel under one deadline.
    pub(crate) fn take_all(&self) -> Vec<TerminalPane> {
        let mut pending = self
            .pending_launches
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        pending.clear();
        self.processes
            .lock()
            .map(|mut panes| panes.drain().map(|(_, pane)| pane).collect())
            .unwrap_or_default()
    }

    /// The governed session a live pane currently holds, if any.
    pub(crate) fn governed_session(&self, pane_id: &str) -> Option<String> {
        let pane = self.pane(pane_id).ok()?;
        let process = lock_pane(&pane);
        process
            .request
            .governance
            .as_ref()
            .map(|governance| governance.session_id.clone())
    }

    /// The shell pid and launch directory, for resolving a pane's live cwd.
    pub(crate) fn process_directory(
        &self,
        pane_id: &str,
    ) -> anyhow::Result<(Option<u32>, Option<PathBuf>)> {
        self.with_pane(pane_id, |process| {
            Ok((
                process.child.process_id(),
                process.working_directory.clone(),
            ))
        })
    }

    /// Relaunches with the same request (and governance). The replacement is
    /// spawned first and the old process is terminated once it is swapped out.
    #[cfg(test)]
    pub(crate) fn restart(&self, pane_id: &str) -> anyhow::Result<TerminalPaneSnapshot> {
        self.restart_with(pane_id, |_| Ok(()))
    }

    pub(crate) fn restart_with(
        &self,
        pane_id: &str,
        refresh_policy: impl FnOnce(&mut TerminalPaneRequest) -> anyhow::Result<()>,
    ) -> anyhow::Result<TerminalPaneSnapshot> {
        let launch = self.begin_launch(pane_id)?;
        let mut request = self.with_pane(pane_id, |process| Ok(process.request.clone()))?;
        refresh_policy(&mut request)?;
        self.create_with_launch(request, launch)
    }

    pub(crate) fn restore(&self) -> anyhow::Result<Vec<TerminalPaneSnapshot>> {
        let panes = self.lock_panes()?.values().cloned().collect::<Vec<_>>();
        Ok(panes
            .iter()
            .map(|pane| snapshot_terminal_process(&mut lock_pane(pane), OutputRead::FULL))
            .collect())
    }
}

fn spawn_terminal_process(
    request: TerminalPaneRequest,
    launch: &TerminalLaunch,
) -> anyhow::Result<TerminalProcess> {
    if request.command.trim().is_empty() {
        anyhow::bail!("terminal command cannot be empty");
    }

    let cwd = resolve_terminal_cwd(&request)?;
    let sandbox = request.execution_boundary.prepare(cwd.as_deref())?;
    let cols = request.cols.unwrap_or(120);
    let rows = request.rows.unwrap_or(32);
    let pty_system = native_pty_system();
    let pair = pty_system.openpty(PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    })?;
    let command_path = terminal_command_path(&request.command);
    let mut args: Vec<std::ffi::OsString> = request.args.iter().map(Into::into).collect();
    if let Some(governance) = request.governance.as_ref() {
        args.extend(governance.args.iter().map(std::ffi::OsString::from));
    }
    let (program, args) = match sandbox.as_ref() {
        Some(sandbox) => sandbox.wrap_command(std::ffi::OsStr::new(&command_path), &args),
        None => (std::ffi::OsString::from(&command_path), args),
    };
    let mut command = CommandBuilder::new(program);
    command.args(args);
    if let Some(cwd) = cwd.as_ref() {
        command.cwd(cwd);
    }
    configure_terminal_environment(&mut command);
    apply_terminal_provider_data_home(&mut command, request.provider_data_home.as_ref());
    if let Some(governance) = request.governance.as_ref() {
        for (name, value) in &governance.env {
            command.env(name, value);
        }
    }
    // Absolute executables still need a usable PATH for their subprocesses.
    command.env("PATH", augmented_gui_path());
    if let Some(sandbox) = sandbox.as_ref() {
        for (key, value) in sandbox.environment() {
            command.env(key, value);
        }
    }

    apply_terminal_credential_policy(&mut command, &request.credential_policy);
    // Acquire fallible PTY handles before a child exists. Otherwise an error
    // here could drop scratch while leaving the just-spawned process alive.
    let reader = pair.master.try_clone_reader()?;
    let writer = pair.master.take_writer()?;
    launch.ensure_current()?;
    let child = pair.slave.spawn_command(command)?;
    let output = Arc::new(Mutex::new(TerminalOutputBuffer::default()));
    drop(pair.slave);

    let mut process = TerminalProcess {
        request,
        working_directory: cwd,
        master: pair.master,
        writer: Arc::new(Mutex::new(writer)),
        child,
        output: Arc::clone(&output),
        status: "running".into(),
        exit_code: None,
        cols,
        rows,
        terminated: false,
        sandbox,
    };
    if let Err(error) = spawn_terminal_reader(reader, output, process.request.pane_id.clone()) {
        terminate_terminal_process(&mut process);
        return Err(error.into());
    }
    Ok(process)
}

fn terminate_terminal_process(process: &mut TerminalProcess) {
    if process.terminated {
        return;
    }
    #[cfg(unix)]
    let process_groups = {
        let shell_group = process.child.process_id().map(|pid| pid as i32);
        let foreground_group = process.master.process_group_leader();
        let mut groups = [foreground_group, shell_group]
            .into_iter()
            .flatten()
            .filter(|group| *group > 1)
            .collect::<Vec<_>>();
        groups.sort_unstable();
        groups.dedup();
        groups.retain(|group| {
            // PTY jobs can outlive their shell. Signal both the current
            // foreground job and the shell process group before reaping.
            unsafe {
                let hung_up = libc::kill(-*group, libc::SIGHUP) == 0;
                let terminated = libc::kill(-*group, libc::SIGTERM) == 0;
                hung_up || terminated
            }
        });
        groups
    };
    // portable-pty signals the PID directly on Unix, even after try_wait has
    // reaped it. A recorded exit code means only its groups still need cleanup.
    if process.exit_code.is_none() {
        let _ = process.child.kill();
    }
    #[cfg(unix)]
    {
        if !process_groups.is_empty() {
            std::thread::sleep(Duration::from_millis(25));
        }
        for group in process_groups {
            unsafe {
                if libc::kill(-group, 0) == 0 {
                    libc::kill(-group, libc::SIGKILL);
                }
            }
        }
    }
    if let Ok(status) = process.child.wait() {
        process.exit_code = Some(status.exit_code() as i32);
        process.terminated = true;
        process.sandbox.take();
    }
}

/// Variables describing whichever terminal launched Gyro. A pane is a new
/// terminal, so CLIs must not size or identify themselves from these.
const HOST_TERMINAL_VARIABLES: &[&str] = &[
    "COLUMNS",
    "LINES",
    "TMUX",
    "TMUX_PANE",
    "STY",
    "TERM_SESSION_ID",
    "ITERM_SESSION_ID",
    "ITERM_PROFILE",
    "LC_TERMINAL",
    "LC_TERMINAL_VERSION",
    "KITTY_WINDOW_ID",
    "KITTY_PID",
    "WEZTERM_PANE",
    "GHOSTTY_RESOURCES_DIR",
    "VTE_VERSION",
    "WT_SESSION",
];

/// Claude Code settings a person may export on purpose. Everything else under
/// its prefixes describes one running session.
const CLAUDE_USER_VARIABLES: &[&str] = &[
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
    "CLAUDE_CODE_USE_FOUNDRY",
    "CLAUDE_CODE_SKIP_BEDROCK_AUTH",
    "CLAUDE_CODE_SKIP_VERTEX_AUTH",
    "CLAUDE_CODE_SKIP_FOUNDRY_AUTH",
    "CLAUDE_CODE_OAUTH_TOKEN",
    "CLAUDE_CODE_MAX_OUTPUT_TOKENS",
    "CLAUDE_CODE_SHELL",
    "CLAUDE_CODE_TMPDIR",
    "CLAUDE_CODE_GIT_BASH_PATH",
    "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC",
];

fn is_claude_session_variable(name: &str) -> bool {
    matches!(
        name,
        "CLAUDECODE" | "CLAUDE_PID" | "CLAUDE_EFFORT" | "CLAUDE_AUTOCOMPACT_PCT_OVERRIDE"
    ) || ((name.starts_with("CLAUDE_CODE_")
        || name.starts_with("CLAUDE_AGENT_SDK_")
        || name.starts_with("CLAUDE_PREVIEW_"))
        && !CLAUDE_USER_VARIABLES.contains(&name))
}

/// When Gyro itself was opened from a Claude Code session, every pane would
/// inherit that session's identity: `claude` then runs as its child, stops
/// saving transcripts and talks to the parent's socket.
fn remove_inherited_claude_session(command: &mut CommandBuilder) {
    let nested = [
        "CLAUDECODE",
        "CLAUDE_CODE_CHILD_SESSION",
        "CLAUDE_CODE_SESSION_ID",
        "CLAUDE_CODE_ENTRYPOINT",
    ]
    .iter()
    .any(|name| command.get_env(name).is_some());
    if !nested {
        return;
    }
    // The builder's iterator skips non-UTF-8 values; include parent names too.
    let names = std::env::vars_os()
        .filter_map(|(name, _)| name.into_string().ok())
        .chain(
            command
                .iter_full_env_as_str()
                .map(|(name, _)| name.to_owned()),
        )
        .filter(|name| is_claude_session_variable(name))
        .collect::<Vec<_>>();
    for name in names {
        command.env_remove(name);
    }
}

/// Apps opened from Finder have no locale, and many CLIs then treat the
/// terminal as ASCII. An explicit choice, even `C`, is left alone.
fn ensure_utf8_locale(command: &mut CommandBuilder) {
    let has_locale = ["LC_ALL", "LC_CTYPE", "LANG"]
        .iter()
        .any(|name| command.get_env(name).is_some_and(|value| !value.is_empty()));
    if has_locale {
        return;
    }
    if cfg!(target_os = "macos") {
        command.env("LANG", "en_US.UTF-8");
    } else if cfg!(unix) {
        command.env("LANG", "C.UTF-8");
    }
}

pub(crate) fn configure_terminal_environment(command: &mut CommandBuilder) {
    remove_inherited_claude_session(command);
    for name in HOST_TERMINAL_VARIABLES {
        command.env_remove(name);
    }
    ensure_utf8_locale(command);
    command.env_remove("NO_COLOR");
    // A PTY already advertises colour. Forcing it pins CLIs to 16 colours
    // (FORCE_COLOR=1) and writes escape codes into pipes (CLICOLOR_FORCE).
    command.env_remove("FORCE_COLOR");
    command.env_remove("CLICOLOR_FORCE");
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
    command.env("TERM_PROGRAM", "Gyro");
    command.env("TERM_PROGRAM_VERSION", env!("CARGO_PKG_VERSION"));
    command.env("CLICOLOR", "1");
}

fn apply_terminal_provider_data_home(
    command: &mut CommandBuilder,
    data_home: Option<&(String, String)>,
) {
    if let Some((variable, home)) = data_home {
        command.env(variable, home);
    }
}

pub(crate) fn resolve_terminal_cwd(
    request: &TerminalPaneRequest,
) -> anyhow::Result<Option<PathBuf>> {
    if request.working_directory.as_deref() == Some("Home") {
        return Ok(Some(user_home_directory()?));
    }
    let workspace = request
        .workspace_path
        .as_deref()
        .filter(|path| !path.trim().is_empty())
        .map(PathBuf::from)
        .map(|path| path.canonicalize())
        .transpose()?;
    let Some(mut workspace) = workspace else {
        return Ok(Some(user_home_directory()?));
    };
    // A folder picker or split explicitly selected this path, including worktrees.
    if request.working_directory.as_deref() == Some("Exact workspace") {
        return Ok(Some(workspace));
    }
    if request.workspace_mode.as_deref() != Some("worktree") {
        workspace = terminal_local_workspace(&workspace).unwrap_or(workspace);
    }

    let Some(working_directory) = request.working_directory.as_deref() else {
        return Ok(Some(workspace));
    };
    if working_directory.trim().is_empty() || working_directory == "Workspace" {
        return Ok(Some(workspace));
    }

    let candidate = Path::new(working_directory);
    gyro_core::security::assert_path_inside_workspace(&workspace, candidate).map(Some)
}

fn terminal_local_workspace(workspace: &Path) -> anyhow::Result<PathBuf> {
    let mut top_level_command = git_command();
    top_level_command
        .arg("-C")
        .arg(workspace)
        .args(["rev-parse", "--show-toplevel"]);
    let top_level_output = run_bounded_command(
        &top_level_command,
        Duration::from_secs(10),
        None,
        64 * 1024,
        64 * 1024,
    )?;
    if !top_level_output.succeeded() || top_level_output.stdout_truncated {
        return Ok(workspace.to_path_buf());
    }
    let git_top_level = PathBuf::from(top_level_output.stdout.trim()).canonicalize()?;

    let mut common_dir_command = git_command();
    common_dir_command.arg("-C").arg(workspace).args([
        "rev-parse",
        "--path-format=absolute",
        "--git-common-dir",
    ]);
    let common_dir_output = run_bounded_command(
        &common_dir_command,
        Duration::from_secs(10),
        None,
        64 * 1024,
        64 * 1024,
    )?;
    if !common_dir_output.succeeded() || common_dir_output.stdout_truncated {
        return Ok(workspace.to_path_buf());
    }
    let git_common_dir = PathBuf::from(common_dir_output.stdout.trim());
    let Some(repo_root) = git_common_dir.parent() else {
        return Ok(workspace.to_path_buf());
    };
    let repo_root = repo_root.canonicalize()?;
    if repo_root != git_top_level {
        return Ok(repo_root);
    }
    Ok(workspace.to_path_buf())
}

fn spawn_terminal_reader<R>(
    reader: R,
    output: Arc<Mutex<TerminalOutputBuffer>>,
    pane_id: String,
) -> std::io::Result<()>
where
    R: Read + Send + 'static,
{
    std::thread::Builder::new()
        .name("gyro-pty-reader".into())
        .spawn(move || {
            let mut reader = BufReader::new(reader);
            let mut chunk = [0; 8192];
            loop {
                match reader.read(&mut chunk) {
                    Ok(0) => break,
                    Ok(count) => {
                        append_terminal_output(&output, &chunk[..count]);
                        let _ = output_changes().send(pane_id.clone());
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(_) => break,
                }
            }
            if let Ok(mut output) = output.lock() {
                if !output.pending_utf8.is_empty() {
                    let tail = String::from_utf8_lossy(&std::mem::take(&mut output.pending_utf8))
                        .into_owned();
                    retain_terminal_text(&mut output, &tail);
                }
                output.reader_finished = true;
            }
            let _ = output_changes().send(pane_id);
        })
        .map(|_| ())
}

pub(crate) fn append_terminal_output(output: &Arc<Mutex<TerminalOutputBuffer>>, bytes: &[u8]) {
    if bytes.is_empty() {
        return;
    }
    let Ok(mut output) = output.lock() else {
        return;
    };
    // Decode incrementally: a poll must never see half an emoji as U+FFFD.
    let mut pending = std::mem::take(&mut output.pending_utf8);
    pending.extend_from_slice(bytes);
    let mut remaining = pending.as_slice();
    let mut text = String::new();
    while !remaining.is_empty() {
        match std::str::from_utf8(remaining) {
            Ok(valid) => {
                text.push_str(valid);
                break;
            }
            Err(error) => {
                let valid = error.valid_up_to();
                text.push_str(&String::from_utf8_lossy(&remaining[..valid]));
                if let Some(invalid) = error.error_len() {
                    text.push('\u{fffd}');
                    remaining = &remaining[valid + invalid..];
                } else {
                    output.pending_utf8.extend_from_slice(&remaining[valid..]);
                    break;
                }
            }
        }
    }
    retain_terminal_text(&mut output, &text);
}

fn retain_terminal_text(output: &mut TerminalOutputBuffer, text: &str) {
    if text.is_empty() {
        return;
    }
    output.revision = output.revision.wrapping_add(1).max(1);
    output.end += text.len() as u64;
    let bytes = text.as_bytes();
    let trimmed = output.bytes.len() + bytes.len() > MAX_TERMINAL_OUTPUT_BYTES;
    if bytes.len() >= MAX_TERMINAL_OUTPUT_BYTES {
        output.bytes.clear();
        output
            .bytes
            .extend(&bytes[bytes.len() - MAX_TERMINAL_OUTPUT_BYTES..]);
    } else {
        let overflow = output
            .bytes
            .len()
            .saturating_add(bytes.len())
            .saturating_sub(MAX_TERMINAL_OUTPUT_BYTES);
        output.bytes.drain(..overflow);
        output.bytes.extend(bytes);
    }
    // A rolling window may start inside a multibyte character; never replay it.
    while output.bytes.front().is_some_and(|byte| byte & 0xc0 == 0x80) {
        output.bytes.pop_front();
    }
    if trimmed {
        skip_partial_escape(&mut output.bytes);
    }
}

/// The window may also start inside an escape sequence, whose tail would print
/// as text (`8;2;215m`). Begin at the next line or sequence when one is close.
fn skip_partial_escape(bytes: &mut std::collections::VecDeque<u8>) {
    const SEARCH_BYTES: usize = 4096;
    let start = bytes
        .iter()
        .take(SEARCH_BYTES)
        .position(|byte| matches!(byte, b'\n' | 0x1b));
    if let Some(start) = start {
        let newline = bytes[start] == b'\n';
        bytes.drain(..start + usize::from(newline));
    }
}

enum OutputRead<'a> {
    Metadata,
    Since {
        revision: Option<u64>,
        cursor: Option<&'a TerminalOutputCursor>,
    },
}

impl OutputRead<'_> {
    const FULL: Self = Self::Since {
        revision: None,
        cursor: None,
    };
}

fn snapshot_terminal_process(
    process: &mut TerminalProcess,
    read: OutputRead<'_>,
) -> TerminalPaneSnapshot {
    match process.child.try_wait() {
        Ok(Some(status)) => {
            process.exit_code = Some(status.exit_code() as i32);
            // Retire remaining jobs as soon as the shell's exit is observed.
            // Marking the pane settled first would make Stop/Close/Drop skip
            // this cleanup and leave the descendant holding the PTY open.
            terminate_terminal_process(process);
            process.terminated = true;
            process.status = if status.success() {
                "done".into()
            } else {
                "failed".into()
            };
        }
        Ok(None) => {
            if process.status != "failed" {
                process.status = "running".into();
            }
        }
        Err(_) => {
            process.status = "failed".into();
        }
    }

    let (output, output_revision, output_complete, output_cursor) = process
        .output
        .lock()
        .map(|value| {
            let (output, cursor) = read_terminal_output(&value, read);
            (output, value.revision, value.reader_finished, cursor)
        })
        .unwrap_or_else(|poisoned| {
            let value = poisoned.into_inner();
            (None, value.revision, value.reader_finished, value.cursor())
        });
    let has_foreground_job = terminal_process_has_foreground_job(process);
    TerminalPaneSnapshot {
        pane_id: process.request.pane_id.clone(),
        title: process.request.title.clone(),
        profile_id: process.request.profile_id.clone(),
        execution_policy: process.request.execution_boundary.policy_name(),
        command: std::iter::once(process.request.command.as_str())
            .chain(process.request.args.iter().map(String::as_str))
            .collect::<Vec<_>>()
            .join(" "),
        output,
        output_revision,
        output_cursor,
        output_complete,
        status: process.status.clone(),
        has_foreground_job,
        exit_code: process.exit_code,
        workspace_path: process.request.workspace_path.clone(),
        working_directory: process
            .working_directory
            .as_ref()
            .map(|path| path.display().to_string()),
        cols: process.cols,
        rows: process.rows,
        governed_session_id: process
            .request
            .governance
            .as_ref()
            .map(|governance| governance.session_id.clone()),
        governed_provider_id: process
            .request
            .governance
            .as_ref()
            .map(|governance| governance.provider_id.clone()),
    }
}

fn terminal_process_has_foreground_job(process: &TerminalProcess) -> Option<bool> {
    if process.status != "running" {
        return Some(false);
    }

    #[cfg(unix)]
    {
        let shell_pid = process.child.process_id().map(|pid| pid as i32);
        let foreground_pid = process.master.process_group_leader();
        match (shell_pid, foreground_pid) {
            (Some(shell_pid), Some(foreground_pid)) => Some(foreground_pid != shell_pid),
            _ => None,
        }
    }

    #[cfg(not(unix))]
    Some(true)
}

#[cfg(test)]
pub(crate) fn snapshot_terminal_output(
    output: &TerminalOutputBuffer,
    known_output_revision: Option<u64>,
) -> (Option<String>, u64) {
    let (text, _) = read_terminal_output(
        output,
        OutputRead::Since {
            revision: known_output_revision,
            cursor: None,
        },
    );
    (text, output.revision)
}

fn read_terminal_output(
    output: &TerminalOutputBuffer,
    read: OutputRead<'_>,
) -> (Option<String>, TerminalOutputCursor) {
    let mut retained = output.cursor();
    let OutputRead::Since { revision, cursor } = read else {
        return (None, retained);
    };
    let same_generation = cursor.is_none_or(|known| known.generation == retained.generation);
    if same_generation && revision == Some(output.revision) {
        return (None, retained);
    }
    let offset = cursor
        .filter(|known| same_generation && (retained.start..=retained.end).contains(&known.end))
        .map(|known| (known.end - retained.start) as usize)
        // The PTY buffer stores decoded UTF-8 and evicts at character boundaries.
        .filter(|offset| {
            !output
                .bytes
                .get(*offset)
                .is_some_and(|byte| byte & 0xc0 == 0x80)
        })
        .unwrap_or(0);
    retained.start += offset as u64;
    (Some(terminal_output_text(&output.bytes, offset)), retained)
}

fn terminal_output_text(output: &VecDeque<u8>, offset: usize) -> String {
    let (first, second) = output.as_slices();
    let (first, second) = if offset < first.len() {
        (&first[offset..], second)
    } else {
        (&second[offset - first.len()..], &[][..])
    };
    if second.is_empty() {
        return String::from_utf8_lossy(first).into_owned();
    }
    let mut bytes = Vec::with_capacity(first.len() + second.len());
    bytes.extend_from_slice(first);
    bytes.extend_from_slice(second);
    String::from_utf8(bytes)
        .unwrap_or_else(|error| String::from_utf8_lossy(error.as_bytes()).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, sync::mpsc, time::Instant};

    #[test]
    fn output_notifications_batch_panes_and_signal_a_missed_event() {
        tauri::async_runtime::block_on(async {
            let (sender, mut receiver) = tokio::sync::broadcast::channel(4);
            for pane in ["a", "a", "b"] {
                sender.send(pane.to_owned()).unwrap();
            }
            let first = receiver.recv().await;
            let batch = collect_output_changes(&mut receiver, first).unwrap();
            assert_eq!(batch.panes, HashSet::from(["a".into(), "b".into()]));
            assert!(!batch.missed);
            for _ in 0..5 {
                sender.send("c".into()).unwrap();
            }
            let first = receiver.recv().await;
            let batch = collect_output_changes(&mut receiver, first).unwrap();
            assert!(batch.missed);
            assert_eq!(batch.panes, HashSet::from(["c".into()]));
            drop(sender);
            let first = receiver.recv().await;
            assert!(collect_output_changes(&mut receiver, first).is_none());
        });
    }

    #[test]
    fn split_utf8_and_rollover_preserve_stream_positions() {
        let output = Arc::new(Mutex::new(TerminalOutputBuffer::default()));
        append_terminal_output(&output, &[0xf0, 0x9f]);
        assert_eq!(
            snapshot_terminal_output(&output.lock().unwrap(), None)
                .0
                .as_deref(),
            Some("")
        );
        append_terminal_output(&output, &[0x98, 0x80]);
        assert_eq!(
            snapshot_terminal_output(&output.lock().unwrap(), None)
                .0
                .as_deref(),
            Some("😀")
        );
        append_terminal_output(&output, &vec![b'x'; MAX_TERMINAL_OUTPUT_BYTES]);
        let before = output.lock().unwrap().cursor();
        append_terminal_output(&output, b"xxxxxxxx");
        let after = output.lock().unwrap().cursor();
        assert_eq!(before.generation, after.generation);
        assert_eq!(after.end - before.end, 8);
        assert_eq!(after.end - after.start, MAX_TERMINAL_OUTPUT_BYTES as u64);
    }

    #[test]
    fn scrollback_delta_preserves_utf8_across_the_ring_wrap_and_falls_back_safely() {
        let mut bytes = VecDeque::with_capacity(32);
        let capacity = bytes.capacity();
        bytes.extend(std::iter::repeat_n(b'a', capacity - 1));
        bytes.drain(..capacity - 5);
        bytes.extend("🦀 last line".bytes());
        assert!(!bytes.as_slices().1.is_empty());
        let buffer = TerminalOutputBuffer {
            bytes,
            end: (capacity - 1 + "🦀 last line".len()) as u64,
            revision: 2,
            ..TerminalOutputBuffer::default()
        };
        let retained = buffer.cursor();
        let known = |end| TerminalOutputCursor {
            end,
            ..retained.clone()
        };
        for (offset, expected) in [(4, "🦀 last line"), (8, " last line")] {
            let previous = known(retained.start + offset);
            let (text, cursor) = read_terminal_output(
                &buffer,
                OutputRead::Since {
                    revision: Some(1),
                    cursor: Some(&previous),
                },
            );
            assert_eq!(text.as_deref(), Some(expected));
            assert_eq!(cursor.start, previous.end);
            assert_eq!(cursor.end, retained.end);
        }
        for previous in [
            known(retained.start - 1),
            known(retained.start + 5),
            known(retained.end + 1),
            TerminalOutputCursor {
                generation: "old terminal".into(),
                ..known(retained.end)
            },
        ] {
            let (text, cursor) = read_terminal_output(
                &buffer,
                OutputRead::Since {
                    revision: Some(1),
                    cursor: Some(&previous),
                },
            );
            assert_eq!(text.as_deref(), Some("aaaa🦀 last line"));
            assert_eq!(cursor.start, retained.start);
        }
        let old_generation = TerminalOutputCursor {
            generation: "old terminal".into(),
            ..known(retained.end)
        };
        assert_eq!(
            read_terminal_output(
                &buffer,
                OutputRead::Since {
                    revision: Some(buffer.revision),
                    cursor: Some(&old_generation),
                },
            )
            .0
            .as_deref(),
            Some("aaaa🦀 last line")
        );
        assert!(read_terminal_output(&buffer, OutputRead::Metadata)
            .0
            .is_none());
    }

    #[test]
    fn shared_pane_follows_the_host_pty_and_enforces_session_and_workspace() {
        use gyro_remote::protocol::TerminalAction;
        let manager = TerminalProcessManager::default();
        let root = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let canonical = root.path().canonicalize().unwrap();
        let path = canonical.to_string_lossy().into_owned();
        manager
            .create(TerminalPaneRequest {
                pane_id: "shared".into(),
                title: "Shell".into(),
                command: "sh".into(),
                args: vec!["-c".into(), "printf ready; exec cat".into()],
                workspace_path: Some(path.clone()),
                working_directory: Some(path.clone()),
                shared_session_id: Some("chat".into()),
                ..Default::default()
            })
            .unwrap();
        start(&manager, "private", "printf private; exec sleep 30");
        wait_for_output(&manager, "shared", "ready");
        let panes = manager.shared_panes("chat", &canonical).unwrap();
        assert_eq!(panes.len(), 1);
        assert_eq!(panes[0].pane_id, "shared");
        assert!(manager
            .shared_panes("other-chat", &canonical)
            .unwrap()
            .is_empty());
        assert!(manager
            .shared_panes("chat", other.path())
            .unwrap()
            .is_empty());
        assert!(manager
            .shared_action(
                "private",
                "chat",
                &canonical,
                &TerminalAction::Read,
                "",
                (80, 24),
                None
            )
            .is_err());
        manager
            .shared_action(
                "shared",
                "chat",
                &canonical,
                &TerminalAction::Input,
                "from-second-mac\n",
                (80, 24),
                None,
            )
            .unwrap();
        wait_for_output(&manager, "shared", "from-second-mac");
        manager
            .shared_action(
                "shared",
                "chat",
                &canonical,
                &TerminalAction::Close,
                "",
                (80, 24),
                None,
            )
            .unwrap();
        assert!(manager.read("shared", None).is_err());
        manager.close("private").unwrap();
    }

    #[test]
    fn cancelled_launch_cannot_reappear_and_new_launch_can_succeed() {
        let manager = TerminalProcessManager::default();
        let launch = manager.begin_launch("pending").unwrap();
        manager.close("pending").unwrap();
        let result = manager.create_with_launch(
            TerminalPaneRequest {
                pane_id: "pending".into(),
                command: "sh".into(),
                args: vec!["-c".into(), "exec sleep 30".into()],
                ..Default::default()
            },
            launch,
        );
        assert!(result.unwrap_err().to_string().contains("cancelled"));
        assert!(manager.restore().unwrap().is_empty());
        assert!(manager.pending_launches.lock().unwrap().is_empty());
        start(&manager, "pending", "printf ready; exec sleep 30");
        wait_for_output(&manager, "pending", "ready");
        manager.close("pending").unwrap();
    }

    #[test]
    fn restart_keeps_resized_pty_and_changes_output_generation() {
        let manager = TerminalProcessManager::default();
        start(&manager, "geometry", "stty size; exec sleep 30");
        let before = manager.resize("geometry", 93, 27).unwrap();
        let after = manager.restart("geometry").unwrap();
        assert_eq!((after.cols, after.rows), (93, 27));
        assert_ne!(
            before.output_cursor.generation,
            after.output_cursor.generation
        );
        wait_for_output(&manager, "geometry", "27 93");
        manager.close("geometry").unwrap();
    }

    #[test]
    fn ctrl_c_reaches_the_foreground_process() {
        let manager = TerminalProcessManager::default();
        start(
            &manager,
            "interrupt",
            "trap 'printf interrupted; exit 0' INT; printf ready; while :; do sleep 1; done",
        );
        wait_for_output(&manager, "interrupt", "ready");
        manager.write("interrupt", "\x03").unwrap();
        wait_for_output(&manager, "interrupt", "interrupted");
        manager.close("interrupt").unwrap();
    }

    #[test]
    fn read_since_returns_exact_delta_and_full_snapshot_after_restart() {
        let manager = TerminalProcessManager::default();
        start(
            &manager,
            "delta",
            "printf hello; read answer; printf world; exec sleep 30",
        );
        wait_for_output(&manager, "delta", "hello");
        let first = manager.read("delta", None).unwrap();
        manager.write("delta", "\n").unwrap();
        wait_for_output(&manager, "delta", "world");
        let delta = manager
            .read_since(
                "delta",
                Some(first.output_revision),
                Some(&first.output_cursor),
            )
            .unwrap();
        assert!(!delta.output.as_deref().unwrap().contains("hello"));
        assert!(delta.output.as_deref().unwrap().ends_with("world"));
        assert_eq!(delta.output_cursor.start, first.output_cursor.end);
        manager.restart("delta").unwrap();
        wait_for_output(&manager, "delta", "hello");
        let restarted = manager
            .read_since(
                "delta",
                Some(first.output_revision),
                Some(&first.output_cursor),
            )
            .unwrap();
        assert!(restarted.output.as_deref().unwrap().contains("hello"));
        assert_ne!(
            restarted.output_cursor.generation,
            first.output_cursor.generation
        );
        manager.close("delta").unwrap();
    }

    #[test]
    fn imported_provider_login_receives_its_resolved_home_without_shell_interpolation() {
        let mut command = CommandBuilder::new("claude");
        let unrelated_home = command.get_env("CODEX_HOME").map(|value| value.to_owned());
        let scope = (
            "CLAUDE_CONFIG_DIR".to_string(),
            "/tmp/provider home with $literal".to_string(),
        );
        apply_terminal_provider_data_home(&mut command, Some(&scope));
        assert_eq!(
            command
                .get_env("CLAUDE_CONFIG_DIR")
                .and_then(|value| value.to_str()),
            Some(scope.1.as_str())
        );
        assert_eq!(command.get_env("CODEX_HOME"), unrelated_home.as_deref());
    }

    fn start(manager: &TerminalProcessManager, pane_id: &str, script: &str) {
        manager
            .create(TerminalPaneRequest {
                pane_id: pane_id.into(),
                title: "Shell".into(),
                command: "sh".into(),
                args: vec!["-c".into(), script.into()],
                ..Default::default()
            })
            .unwrap();
    }

    fn wait_for_output(manager: &TerminalProcessManager, pane_id: &str, expected: &str) {
        let ready = (0..100).any(|_| {
            let output = manager.read(pane_id, None).unwrap().output;
            let ready = output.unwrap_or_default().contains(expected);
            if !ready {
                std::thread::sleep(Duration::from_millis(20));
            }
            ready
        });
        assert!(ready, "{pane_id} never printed {expected}");
    }

    /// Runs `action` on another thread and fails, instead of hanging the suite,
    /// if it does not finish in time.
    fn within<T: Send + 'static>(label: &str, action: impl FnOnce() -> T + Send + 'static) -> T {
        let (sender, receiver) = mpsc::channel();
        std::thread::spawn(move || {
            let _ = sender.send(action());
        });
        receiver
            .recv_timeout(Duration::from_secs(5))
            .unwrap_or_else(|_| panic!("{label} blocked behind a stalled terminal write"))
    }

    #[cfg(unix)]
    #[test]
    fn stalled_pane_write_blocks_neither_other_panes_nor_stop() {
        let manager = TerminalProcessManager::default();
        // Raw mode with a program that never reads stdin: the PTY input queue
        // fills and the master write blocks, as with a large paste.
        start(
            &manager,
            "stalled",
            "stty raw -echo; printf ready; exec sleep 30",
        );
        start(&manager, "other", "printf other-ready; exec sleep 30");
        wait_for_output(&manager, "stalled", "ready");
        wait_for_output(&manager, "other", "other-ready");

        let writer_manager = manager.clone();
        let (written, write_finished) = mpsc::channel();
        std::thread::spawn(move || {
            let result = writer_manager.write("stalled", &"x".repeat(256 * 1024));
            let _ = written.send(result.is_ok());
        });
        assert!(
            write_finished
                .recv_timeout(Duration::from_millis(300))
                .is_err(),
            "the paste should be stuck on a full PTY input queue"
        );

        let other = manager.clone();
        within("another pane", move || {
            other.read("other", None).unwrap();
            other.resize("other", 100, 30).unwrap();
            other.write("other", "input\n").unwrap();
            other.observe("other", false).unwrap();
            other.restore().unwrap();
        });
        let stalled = manager.clone();
        within("reading the stalled pane", move || {
            stalled.read("stalled", None).unwrap()
        });
        let stalled = manager.clone();
        let stopped = within("stopping the stalled pane", move || {
            stalled.stop("stalled").unwrap()
        });
        assert_eq!(stopped.status, "failed");
        let closing = manager.clone();
        within("closing every pane", move || {
            closing.close("stalled").unwrap();
            closing.close("other").unwrap();
        });
    }

    #[test]
    fn create_replaces_a_pane_and_restart_keeps_it_listed() {
        let manager = TerminalProcessManager::default();
        start(&manager, "pane", "printf first; exec sleep 30");
        wait_for_output(&manager, "pane", "first");
        let first = Arc::clone(&manager.pane("pane").unwrap());

        start(&manager, "pane", "printf second; exec sleep 30");
        assert!(
            lock_pane(&first).terminated,
            "the replaced process is reaped"
        );
        assert_eq!(manager.restore().unwrap().len(), 1);
        wait_for_output(&manager, "pane", "second");

        let before_restart = manager.pane("pane").unwrap();
        let restarted = manager.restart("pane").unwrap();
        assert_eq!(restarted.status, "running");
        assert!(lock_pane(&before_restart).terminated);
        assert!(!Arc::ptr_eq(
            &before_restart,
            &manager.pane("pane").unwrap()
        ));
        manager.close("pane").unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn completed_terminal_stops_descendants_before_marking_the_pane_settled() {
        struct FixtureGroup(i32);
        impl Drop for FixtureGroup {
            fn drop(&mut self) {
                // A failing assertion must never leave this fixture running.
                unsafe { libc::kill(-self.0, libc::SIGKILL) };
            }
        }

        let directory = tempfile::tempdir().unwrap();
        let pid_path = directory.path().join("descendant.pid");
        let manager = TerminalProcessManager::default();
        manager
            .create(TerminalPaneRequest {
                pane_id: "exited-with-descendant".into(),
                title: "Background fixture".into(),
                command: "/bin/sh".into(),
                args: vec![
                    "-c".into(),
                    "trap '' HUP; (trap '' HUP TERM; exec sleep 30) & printf '%s' \"$!\" > \"$1\"; printf finished; exit 0".into(),
                    "fixture".into(),
                    pid_path.to_string_lossy().into_owned(),
                ],
                ..Default::default()
            })
            .unwrap();
        let group = manager
            .process_directory("exited-with-descendant")
            .unwrap()
            .0
            .unwrap() as i32;
        let _cleanup = FixtureGroup(group);
        let deadline = Instant::now() + Duration::from_secs(3);
        let pid = loop {
            if let Ok(pid) = fs::read_to_string(&pid_path) {
                if let Ok(pid) = pid.parse() {
                    break pid;
                }
            }
            assert!(
                Instant::now() < deadline,
                "fixture never reported its child"
            );
            std::thread::sleep(Duration::from_millis(10));
        };
        let snapshot = loop {
            let snapshot = manager.read("exited-with-descendant", None).unwrap();
            if snapshot.status != "running" {
                break snapshot;
            }
            assert!(Instant::now() < deadline, "fixture shell never exited");
            std::thread::sleep(Duration::from_millis(10));
        };
        assert_eq!(snapshot.status, "done");
        assert_eq!(snapshot.exit_code, Some(0));

        // Reaping an orphan can lag the signal briefly. Do not close the pane:
        // the observed exit itself must retire the remaining process group.
        while unsafe { libc::kill(pid, 0) } == 0 && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
        let survived_exit = unsafe { libc::kill(pid, 0) } == 0;
        eprintln!("terminal background descendant survived observed exit: {survived_exit}");
        assert!(
            !survived_exit,
            "completed terminal left its background child running"
        );
        manager.close("exited-with-descendant").unwrap();
    }

    #[test]
    fn observe_skips_output_until_asked() {
        let manager = TerminalProcessManager::default();
        start(&manager, "observe", "printf observed; exec sleep 30");
        wait_for_output(&manager, "observe", "observed");
        let polled = manager.observe("observe", false).unwrap();
        assert!(polled.output.is_none());
        assert_eq!(polled.status, "running");
        let full = manager.observe("observe", true).unwrap();
        assert!(full.output.unwrap_or_default().contains("observed"));
        assert_eq!(full.output_revision, polled.output_revision);
        manager.close("observe").unwrap();
    }

    #[test]
    fn take_all_empties_the_manager_for_parallel_shutdown() {
        let manager = TerminalProcessManager::default();
        start(&manager, "a", "exec sleep 30");
        start(&manager, "b", "exec sleep 30");
        let panes = manager.take_all();
        assert_eq!(panes.len(), 2);
        assert!(manager.restore().unwrap().is_empty());
        let workers = panes
            .into_iter()
            .map(|pane| std::thread::spawn(move || terminate_terminal_pane(&pane)))
            .collect::<Vec<_>>();
        workers
            .into_iter()
            .for_each(|worker| worker.join().unwrap());
    }
}

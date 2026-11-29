//! State managers.

use crate::{
    app::limits::{MAX_CONCURRENT_BROWSER_PREVIEWS, MAX_CONCURRENT_IDE_COMMANDS},
    capabilities::execute::handle_desktop_provider_capability_request,
    ide_evidence,
    state::provider_run::{
        BoundProviderCapabilityContext, ModelBrowserResource, ModelTerminalResource,
        PendingCapabilityApproval, PendingProviderApproval, ProviderRunControl,
    },
    terminal_capability,
};
use gyro_core::{
    CancellationToken, CapabilityRequest, CapabilityResponse, WorkspaceContextSnapshot,
};
use std::{
    collections::HashMap,
    path::Path,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc, Mutex, OnceLock, Weak,
    },
};
use tauri::Manager;
#[derive(Default)]
pub(crate) struct ProviderCancellationManager {
    pub(crate) flags: Mutex<HashMap<String, Arc<ProviderRunControl>>>,
}

#[derive(Default)]
pub(crate) struct ProviderApprovalManager {
    pub(crate) pending: Mutex<HashMap<String, PendingProviderApproval>>,
}

#[derive(Default)]
pub(crate) struct ProviderCapabilityApprovalManager {
    pub(crate) pending: Mutex<HashMap<String, PendingCapabilityApproval>>,
}

#[derive(Default)]
pub(crate) struct ProviderCapabilityBroker;

impl ProviderCapabilityBroker {
    pub(crate) fn invoke(
        &self,
        app: &tauri::AppHandle,
        request: CapabilityRequest,
    ) -> CapabilityResponse {
        handle_desktop_provider_capability_request(app, request)
    }
}

#[derive(Default)]
pub(crate) struct ProviderCapabilityResourceManager {
    pub(crate) terminals: Mutex<HashMap<String, ModelTerminalResource>>,
    pub(crate) browsers: Mutex<HashMap<String, ModelBrowserResource>>,
}

#[derive(Default)]
pub(crate) struct CapabilityIdeEvidenceManager {
    /// One live snapshot per recently used project; see `ide_evidence`.
    pub(crate) evidence: Mutex<ide_evidence::IdeEvidenceCache>,
    pub(crate) task_outputs: terminal_capability::RetainedTaskOutputs,
}

/// Runs `reader` over a shared snapshot of live IDE evidence.
pub(crate) fn with_ide_evidence<T>(
    app: &tauri::AppHandle,
    bound: &BoundProviderCapabilityContext,
    reader: impl FnOnce(&WorkspaceContextSnapshot) -> anyhow::Result<T>,
) -> anyhow::Result<T> {
    let snapshot = ide_evidence_snapshot(app, bound)?;
    reader(&snapshot)
}

/// Hold one evidence revision while letting the IDE publish later revisions.
pub(crate) fn ide_evidence_snapshot(
    app: &tauri::AppHandle,
    bound: &BoundProviderCapabilityContext,
) -> anyhow::Result<Arc<WorkspaceContextSnapshot>> {
    let manager = app.state::<CapabilityIdeEvidenceManager>();
    let evidence = manager
        .evidence
        .lock()
        .map_err(|_| anyhow::anyhow!("IDE evidence state is unavailable"))?;
    Ok(evidence
        .snapshot(&bound.workspace_key)
        .unwrap_or_else(|| bound.workspace_context.clone()))
}

pub(crate) static ATTACHMENT_SESSION_LOCKS: OnceLock<Mutex<HashMap<String, Weak<Mutex<()>>>>> =
    OnceLock::new();
pub(crate) static ACTIVE_IDE_COMMANDS: AtomicUsize = AtomicUsize::new(0);
pub(crate) static ACTIVE_BROWSER_PREVIEWS: AtomicUsize = AtomicUsize::new(0);
pub(crate) static ACTIVE_TASK_RUNS: OnceLock<Mutex<HashMap<String, CancellationToken>>> =
    OnceLock::new();

pub(crate) fn active_task_runs() -> &'static Mutex<HashMap<String, CancellationToken>> {
    ACTIVE_TASK_RUNS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(crate) fn task_run_key(root: &Path, task_id: &str) -> String {
    format!("{}\u{1e}{task_id}", root.display())
}

/// Keeps a running task cancellable for as long as the command is alive.
pub(crate) struct TaskRunHandle {
    pub(crate) key: String,
    pub(crate) cancellation: CancellationToken,
}

impl TaskRunHandle {
    pub(crate) fn register(root: &Path, task_id: &str) -> Self {
        let key = task_run_key(root, task_id);
        let cancellation = CancellationToken::default();
        if let Ok(mut runs) = active_task_runs().lock() {
            runs.insert(key.clone(), cancellation.clone());
        }
        Self { key, cancellation }
    }

    pub(crate) fn token(&self) -> CancellationToken {
        self.cancellation.clone()
    }
}

impl Drop for TaskRunHandle {
    fn drop(&mut self) {
        if let Ok(mut runs) = active_task_runs().lock() {
            if runs
                .get(&self.key)
                .is_some_and(|current| current.same_token(&self.cancellation))
            {
                runs.remove(&self.key);
            }
        }
    }
}

pub(crate) fn cancel_task_run(root: &Path, task_id: &str) -> bool {
    let key = task_run_key(root, task_id);
    let Ok(runs) = active_task_runs().lock() else {
        return false;
    };
    match runs.get(&key) {
        Some(cancellation) => {
            cancellation.cancel();
            true
        }
        None => false,
    }
}

pub(crate) struct IdeCommandAdmission;

impl IdeCommandAdmission {
    pub(crate) fn acquire() -> Result<Self, String> {
        ACTIVE_IDE_COMMANDS
            .fetch_update(Ordering::AcqRel, Ordering::Acquire, |active| {
                (active < MAX_CONCURRENT_IDE_COMMANDS).then_some(active + 1)
            })
            .map_err(|_| "too many task or test commands are already running".to_string())?;
        Ok(Self)
    }
}

impl Drop for IdeCommandAdmission {
    fn drop(&mut self) {
        ACTIVE_IDE_COMMANDS.fetch_sub(1, Ordering::AcqRel);
    }
}

pub(crate) struct BrowserPreviewAdmission;

impl BrowserPreviewAdmission {
    pub(crate) fn acquire() -> Result<Self, String> {
        ACTIVE_BROWSER_PREVIEWS
            .fetch_update(Ordering::AcqRel, Ordering::Acquire, |active| {
                (active < MAX_CONCURRENT_BROWSER_PREVIEWS).then_some(active + 1)
            })
            .map_err(|_| "too many browser previews are already being captured".to_string())?;
        Ok(Self)
    }
}

impl Drop for BrowserPreviewAdmission {
    fn drop(&mut self) {
        ACTIVE_BROWSER_PREVIEWS.fetch_sub(1, Ordering::AcqRel);
    }
}

pub(crate) struct HiddenWebviewGuard(pub(crate) tauri::WebviewWindow);

impl std::ops::Deref for HiddenWebviewGuard {
    type Target = tauri::WebviewWindow;

    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

impl Drop for HiddenWebviewGuard {
    fn drop(&mut self) {
        let _ = self.0.close();
    }
}

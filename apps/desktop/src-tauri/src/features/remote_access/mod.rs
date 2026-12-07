//! Experimental device access, separate from Cloud accounts and entitlements.
pub(crate) mod commands;
mod dispatch;
mod file_hashes;
mod keep_awake;
pub(crate) mod media;
mod mutation_locks;
#[cfg(debug_assertions)]
pub(crate) mod smoke;
#[cfg(debug_assertions)]
mod smoke_regressions;
#[cfg(unix)]
mod ssh;
mod terminal_push;
mod workbench;
mod workspace;
use gyro_remote::{
    control::Controls,
    protocol::Operation,
    store::{Receipt, Store},
    transport::{Handler, Node},
    RemoteEvent, Request, Response,
};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, OnceLock},
};
use tauri::{Emitter, Listener, Manager};

#[derive(Default)]
pub(crate) struct RemoteAccess {
    focused_session: Mutex<Option<uuid::Uuid>>,
    runtime: tokio::sync::Mutex<Option<Arc<Runtime>>>,
    disabled: std::sync::atomic::AtomicBool,
    /// Set when a start had to create a new identity and dropped the pairings
    /// that belonged to the previous one. Settings explains the missing devices
    /// rather than letting them disappear without a reason.
    identity_replaced: std::sync::atomic::AtomicBool,
    active: std::sync::RwLock<Option<std::sync::Weak<Runtime>>>,
    #[cfg(unix)]
    ssh: ssh::Ssh,
}
pub(super) struct Runtime {
    pub app: tauri::AppHandle,
    stopped: std::sync::atomic::AtomicBool,
    provider_listener: OnceLock<[tauri::EventId; 2]>,
    terminal_task: OnceLock<tokio::task::JoinHandle<()>>,
    pub store: Store,
    pub node: OnceLock<Arc<Node>>,
    #[cfg(unix)]
    ssh_server: OnceLock<gyro_remote::ssh::Server>,
    pub controls: Mutex<Controls>,
    live_events: Mutex<gyro_remote::live_events::LiveEvents>,
    keep_awake: Arc<keep_awake::KeepAwake>,
    pub terminals: Mutex<HashMap<String, RemoteTerminal>>,
    uploads: Mutex<media::Uploads>,
    mutation_locks: mutation_locks::MutationLocks,
    pub watches: Mutex<HashMap<(String, String), RemoteWatch>>,
    #[cfg(debug_assertions)]
    fixture: bool,
}
/// A terminal pane a remote device opened, bound to one session and the device that owns it.
pub(super) struct RemoteTerminal {
    pub session: String,
    pub peer: String,
}
/// Open remote terminals allowed per device; each is a login shell on this Mac.
pub(super) const TERMINALS_PER_DEVICE: usize = 8;
pub(super) struct RemoteWatch {
    pub task: Option<tokio::task::JoinHandle<()>>,
}
impl RemoteWatch {
    pub fn abort(self) {
        if let Some(task) = self.task {
            task.abort();
        }
    }
}
pub(super) fn disconnect_watches(watches: &mut HashMap<(String, String), RemoteWatch>, host: &str) {
    for (_, watch) in watches.extract_if(|(id, _), _| id == host) {
        watch.abort();
    }
}
pub(super) fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
pub(super) fn store() -> Result<Store, String> {
    let paths = gyro_core::GyroPaths::for_current_user().map_err(err)?;
    Store::open(&paths.base_dir.join("remote-access")).map_err(err)
}
impl RemoteAccess {
    pub(super) async fn ensure(&self, app: &tauri::AppHandle) -> Result<Arc<Runtime>, String> {
        self.start(app).await
    }

    /// Whether this session created a new identity over pairings that could no
    /// longer authenticate.
    pub(super) fn identity_replaced(&self) -> bool {
        self.identity_replaced
            .load(std::sync::atomic::Ordering::SeqCst)
    }

    async fn start(&self, app: &tauri::AppHandle) -> Result<Arc<Runtime>, String> {
        let mut slot = self.runtime.lock().await;
        if self.disabled.load(std::sync::atomic::Ordering::SeqCst) {
            return Err("Remote access is disabled on this Mac".into());
        }
        if let Some(runtime) = slot.as_ref() {
            return Ok(runtime.clone());
        }
        let (remote_store, identity) = tauri::async_runtime::spawn_blocking(
            move || -> Result<(Store, gyro_core::keychain::DeviceIdentity), String> {
                let store = store()?;
                if !store.settings().map_err(err)?.enabled {
                    return Err("Remote access is disabled on this Mac".into());
                }
                // The credential store owns the identity and never prompts: a copy
                // macOS refuses is replaced, and the pairings below are dropped.
                let identity =
                    gyro_core::keychain::remote_device_identity(iroh_secret).map_err(err)?;
                Ok((store, identity))
            },
        )
        .await
        .map_err(err)??;
        // A created identity is not the one those peers paired with, so they can
        // never authenticate again. Dropping them and recording why is honest;
        // leaving them listed promises a connection that cannot happen.
        if identity.created && !remote_store.peers().map_err(err)?.is_empty() {
            remote_store.clear_pairings().map_err(err)?;
            self.identity_replaced
                .store(true, std::sync::atomic::Ordering::SeqCst);
        }
        let runtime = Runtime::bind(app, remote_store, identity.secret, false).await?;
        *self.active.write().map_err(err)? = Some(Arc::downgrade(&runtime));
        *slot = Some(runtime.clone());
        Ok(runtime)
    }
}
fn iroh_secret() -> [u8; 32] {
    Node::generate_secret()
}
impl Runtime {
    pub(super) async fn bind(
        app: &tauri::AppHandle,
        remote_store: Store,
        secret: [u8; 32],
        loopback: bool,
    ) -> Result<Arc<Self>, String> {
        remote_store.reconcile_interrupted_requests().map_err(err)?;
        if remote_store.settings().map_err(err)?.enabled {
            remote_store.promote_approved_clients().map_err(err)?;
        }
        let runtime = Arc::new(Runtime {
            app: app.clone(),
            stopped: std::sync::atomic::AtomicBool::new(false),
            provider_listener: OnceLock::new(),
            terminal_task: OnceLock::new(),
            store: remote_store,
            node: OnceLock::new(),
            #[cfg(unix)]
            ssh_server: OnceLock::new(),
            controls: Mutex::new(Controls::default()),
            live_events: Mutex::new(gyro_remote::live_events::LiveEvents::default()),
            keep_awake: keep_awake::KeepAwake::new(loopback),
            terminals: Mutex::new(HashMap::new()),
            uploads: Mutex::new(media::Uploads::default()),
            mutation_locks: mutation_locks::MutationLocks::default(),
            watches: Mutex::new(HashMap::new()),
            #[cfg(debug_assertions)]
            fixture: loopback,
        });
        let weak = Arc::downgrade(&runtime);
        let handler: Handler = Arc::new(move |peer, request| {
            let weak = weak.clone();
            Box::pin(async move {
                let id = request.id;
                match weak.upgrade() {
                    Some(r) => r.handle(peer, request).await,
                    None => Response::result(id, Err("Host stopped".into())),
                }
            })
        });
        // Paired devices get long-lived connections; unknown identities only get a few
        // short guest slots for pairing, so they can never crowd out trusted devices.
        // Install the trust policy at bind time so there is no fail-open startup window.
        let trust_weak = Arc::downgrade(&runtime);
        let trust: gyro_remote::transport::TrustCheck = Arc::new(move |peer| {
            trust_weak
                .upgrade()
                .is_some_and(|r| r.store.trusts(peer, "client"))
        });
        let node = if loopback {
            Node::bind_loopback_with_trust(secret, handler.clone(), trust).await
        } else {
            Node::bind_with_trust(secret, handler.clone(), trust).await
        }
        .map_err(|_| "Could not start device networking".to_string())?;
        runtime
            .node
            .set(node.clone())
            .map_err(|_| "Device networking already started")?;
        #[cfg(unix)]
        if !loopback {
            let path = gyro_core::GyroPaths::for_current_user()
                .map_err(err)?
                .base_dir
                .join("remote-access/ssh.sock");
            let weak = Arc::downgrade(&runtime);
            let cleanup = Arc::new(move |peer: &str| {
                if let Some(runtime) = weak.upgrade() {
                    if let Ok(mut controls) = runtime.controls.lock() {
                        controls.revoke(peer);
                    }
                    // The host owns the PTY. Reconnect can attach to it by stable peer identity.
                    // Explicit revocation, unsharing, and host shutdown still close it.
                }
            });
            if let Ok(server) =
                gyro_remote::ssh::Server::bind(&path, handler, node.events.clone(), cleanup).await
            {
                let _ = runtime.ssh_server.set(server);
            }
        }
        let weak = Arc::downgrade(&runtime);
        let listener = app.listen_any(crate::app::limits::PROVIDER_CHAT_EVENT, move |event| {
            let Some(runtime) = weak.upgrade() else {
                return;
            };
            let Ok(payload) = serde_json::from_str::<Value>(event.payload()) else {
                return;
            };
            if let Some(session) = payload.get("sessionId").and_then(Value::as_str) {
                if let Ok(mut events) = runtime.live_events.lock() {
                    events.push(session, payload.clone());
                }
                runtime.publish(session, "provider", payload.clone());
            }
        });
        let weak = Arc::downgrade(&runtime);
        let artifacts = app.listen_any(
            crate::features::artifacts::ARTIFACTS_UPDATED_EVENT,
            move |event| {
                let (Some(runtime), Ok(payload)) = (
                    weak.upgrade(),
                    serde_json::from_str::<Value>(event.payload()),
                ) else {
                    return;
                };
                if let Some(session) = payload["sessionId"].as_str() {
                    runtime.publish(session, "artifacts", payload.clone());
                }
            },
        );
        let _ = runtime.provider_listener.set([listener, artifacts]);
        let _ = runtime.terminal_task.set(terminal_push::start(&runtime));
        Ok(runtime)
    }
    /// Ends remote shells when their device, session scope, or hosting goes away, so
    /// revoked access never leaves a live shell behind.
    pub fn close_terminals(&self, matches: impl Fn(&RemoteTerminal) -> bool) {
        let panes = match self.terminals.lock() {
            Ok(mut terminals) => {
                let panes: Vec<String> = terminals
                    .iter()
                    .filter(|(_, t)| matches(t))
                    .map(|(id, _)| id.clone())
                    .collect();
                for pane in &panes {
                    terminals.remove(pane);
                }
                panes
            }
            Err(_) => return,
        };
        let manager = self
            .app
            .state::<crate::terminal::types::TerminalProcessManager>();
        for pane in panes {
            let _ = manager.close(&pane);
        }
    }
    pub fn publish(&self, session: &str, topic: &str, payload: Value) {
        if let Some(node) = self.node.get() {
            let _ = node.events.send(RemoteEvent {
                session_id: session.into(),
                topic: topic.into(),
                payload,
            });
        }
    }
    pub fn session(&self, id: &str) -> Result<gyro_core::Session, String> {
        let session = crate::stores::open_store()?
            .get_session(crate::stores::parse_uuid(id)?)
            .map_err(err)?
            .ok_or("Session not found")?;
        if !self.store.authorizes(id, &session.workspace_path)
            || session
                .workspace_identity
                .roots
                .iter()
                .any(|r| r.path != session.workspace_path && !self.store.authorizes(id, &r.path))
        {
            return Err(
                "Every project root in this session must be shared before remote access".into(),
            );
        }
        Ok(session)
    }
    async fn handle(self: Arc<Self>, peer: String, request: Request) -> Response {
        let id = request.id;
        let runtime = self.clone();
        let result = tauri::async_runtime::spawn_blocking(move || {
            let audit = request
                .operation
                .audit_action()
                .filter(|_| peer.starts_with("ssh:") || runtime.store.trusts(&peer, "client"));
            let result = runtime.handle_blocking(&peer, &request);
            if let Some(action) = audit {
                // A failed ledger never retries an already-executed action.
                let _ = runtime.store.audit(
                    &peer,
                    &action,
                    request.operation.session_id(),
                    result.is_ok(),
                );
            }
            result
        })
        .await
        .map_err(|_| "Remote operation worker failed".to_string())
        .and_then(|r| r);
        Response::result(id, result)
    }
    fn handle_blocking(&self, peer: &str, request: &Request) -> Result<Value, String> {
        if matches!(
            request.operation,
            Operation::Pair { .. } | Operation::PairStatus
        ) {
            self.check_enabled()?;
        }
        match &request.operation {
            Operation::Pair { secret, name } => {
                self.store.request_pair(peer, name, secret).map_err(err)?;
                let _ = self.app.emit("gyro://remote-access-changed", ());
                #[cfg(debug_assertions)]
                let notify = !self.fixture;
                #[cfg(not(debug_assertions))]
                let notify = true;
                if notify {
                    crate::desktop_notifications::notify_remote_access_request(
                        &self.app, "pair", name,
                    );
                }
                let host_id = self
                    .node
                    .get()
                    .ok_or_else(|| "Device networking is not ready".to_string())?
                    .id();
                return Ok(json!({"status":"pending","hostId":host_id,"peerId":peer}));
            }
            Operation::PairStatus => {
                return Ok(
                    json!({"status":if self.store.trusts(peer,"client"){"approved"}else if self.store.pending().map_err(err)?.iter().any(|p|p.id==peer){"pending"}else{"rejected"}}),
                )
            }
            _ => {}
        }
        self.authorize(peer, &request.operation)?;
        if let Operation::RequestStatus { request_id } = request.operation {
            return self.store.request_status(peer, request_id).map_err(err);
        }
        if request.operation.mutates() {
            if let Some(session) = request.operation.session_id() {
                self.controls
                    .lock()
                    .map_err(err)?
                    .check(session, peer, request.lease)?;
            }
            match self.store.begin(peer,request.id,&serde_json::to_value(&request.operation).map_err(err)?).map_err(err)? {
                Receipt::Complete(v)=>return Ok(v),Receipt::Failed(e)=>return Err(e),Receipt::Uncertain=>return Err("This request was already admitted. Refresh its result before attempting another action.".into()),Receipt::New=>{},
            }
        }
        let result = (|| {
            // Resolve completed receipts before inspecting transient approval state.
            // The worker owns guards through execution even if its caller disconnects.
            let gates = self
                .mutation_locks
                .for_paths(&self.mutation_paths(&request.operation)?)?;
            let _guards = gates
                .iter()
                .map(|gate| gate.lock())
                .collect::<Result<Vec<_>, _>>()?;
            if !gates.is_empty() {
                self.authorize(peer, &request.operation)?;
                self.mutation_paths(&request.operation)?;
                if let Some(session) = request.operation.session_id() {
                    self.controls
                        .lock()
                        .map_err(err)?
                        .check(session, peer, request.lease)?;
                }
            }
            dispatch::execute(self, peer, request)
        })();
        if request.operation.mutates() {
            self.store.finish(peer, request.id, &result).map_err(err)?;
        }
        // Only mutations change state other devices should refetch. Publishing on reads made
        // every watching client reload on its own reload, an unbounded refresh loop.
        if request.operation.mutates()
            && result.is_ok()
            && !matches!(
                request.operation,
                Operation::UploadAttachment {
                    complete: false,
                    ..
                } | Operation::Terminal {
                    action: gyro_remote::protocol::TerminalAction::Input
                        | gyro_remote::protocol::TerminalAction::Resize,
                    ..
                }
            )
        {
            if let Some(session) = request.operation.session_id() {
                self.publish(session, "refresh", Value::Null);
            }
        }
        result
    }
    fn check_enabled(&self) -> Result<(), String> {
        if self.stopped.load(std::sync::atomic::Ordering::SeqCst)
            || !self.store.settings().map_err(err)?.enabled
        {
            return Err("Remote access is disabled on this Mac".into());
        }
        Ok(())
    }
    fn authorize(&self, peer: &str, operation: &Operation) -> Result<(), String> {
        self.check_enabled()?;
        // Iroh origins are fixed hex public keys. The reserved ssh: namespace
        // is supplied only by our same-user, 0600 Unix socket after peer-cred checks.
        if !peer.starts_with("ssh:") && !self.store.trusts(peer, "client") {
            return Err("This device is not trusted or its access was revoked".into());
        }
        if let Some(session) = operation.session_id() {
            self.session(session)?;
        }
        Ok(())
    }
    fn ssh_hosting_active(&self) -> bool {
        #[cfg(unix)]
        {
            return self.ssh_server.get().is_some();
        }
        #[cfg(not(unix))]
        {
            false
        }
    }
    pub(super) fn stop_ssh_hosting(&self) {
        #[cfg(unix)]
        if let Some(server) = self.ssh_server.get() {
            server.close();
        }
    }
    pub fn snapshot(&self) -> Result<Value, String> {
        let settings = self.store.settings().map_err(err)?;
        let hosting_active = settings.enabled && self.node.get().is_some();
        let activity = self.store.activity().map_err(err)?;
        let controls = self.controls.lock().map_err(err)?.all();
        let mut ids: std::collections::HashSet<String> = controls.keys().cloned().collect();
        for entry in &activity {
            if let Some(session) = entry
                .get("sessionId")
                .and_then(Value::as_str)
                .filter(|id| !id.is_empty())
            {
                ids.insert(session.to_string());
            }
        }
        let session_titles = session_titles(&ids);
        Ok(
            json!({"activity":activity,"sshHostingActive":self.ssh_hosting_active(),"settings":settings,"hostingActive":hosting_active,"keepAwakeActive":self.keep_awake.active(),"invitationActive":self.store.invitation_active().map_err(err)?,"deviceId":self.node.get().map(|n|n.id()),"peers":self.store.peers().map_err(err)?,"pending":self.store.pending().map_err(err)?,"projects":self.store.projects().map_err(err)?,"excludedProjects":self.store.excluded_projects().map_err(err)?,"controls":controls,"sessionTitles":session_titles}),
        )
    }
}

pub(crate) fn record_local_task_result(
    app: &tauri::AppHandle,
    root: &str,
    id: &str,
    test: bool,
    output: &crate::ide::types::IdeCommandOutput,
) {
    let Some(state) = app.try_state::<RemoteAccess>() else {
        return;
    };
    let Some(runtime) = state
        .active
        .read()
        .ok()
        .and_then(|slot| slot.as_ref()?.upgrade())
    else {
        return;
    };
    let path = std::path::Path::new(root);
    if runtime.store.authorizes("", path) {
        if let Ok(mut result) = serde_json::to_value(output) {
            result["taskId"] = json!(id);
            let _ = runtime.store.save_task_result(path, test, &result);
        }
    }
}

pub(super) fn session_titles(
    ids: &std::collections::HashSet<String>,
) -> serde_json::Map<String, Value> {
    let mut titles = serde_json::Map::new();
    if ids.is_empty() {
        return titles;
    }
    let Ok(store) = crate::stores::open_store() else {
        return titles;
    };
    let Ok(sessions) = store.list_sessions() else {
        return titles;
    };
    for session in sessions {
        let id = session.id.to_string();
        if ids.contains(&id) && !session.title.trim().is_empty() {
            titles.insert(id, Value::String(session.title));
        }
    }
    titles
}
/// An explicit host action can act immediately, fencing older remote writes.
pub(crate) fn require_local_control(app: &tauri::AppHandle, session: &str) -> Result<(), String> {
    let Some(state) = app.try_state::<RemoteAccess>() else {
        return Ok(());
    };
    let runtime = state
        .active
        .read()
        .map_err(err)?
        .as_ref()
        .and_then(std::sync::Weak::upgrade);
    if let Some(runtime) = runtime {
        let mut controls = runtime.controls.lock().map_err(err)?;
        controls.claim(session, "local", true)?;
    }
    Ok(())
}
pub(crate) fn require_local_terminal_control(
    app: &tauri::AppHandle,
    pane: &str,
) -> Result<(), String> {
    let Some(state) = app.try_state::<RemoteAccess>() else {
        return Ok(());
    };
    if let Some(session) = terminal_control_session(app, &state, pane)? {
        require_local_control(app, &session)?;
    }
    Ok(())
}
fn terminal_control_session(
    app: &tauri::AppHandle,
    state: &RemoteAccess,
    pane: &str,
) -> Result<Option<String>, String> {
    let session = {
        let runtime = state
            .active
            .read()
            .map_err(err)?
            .as_ref()
            .and_then(std::sync::Weak::upgrade);
        match runtime.as_ref() {
            Some(r) => r
                .terminals
                .lock()
                .map_err(err)?
                .get(pane)
                .map(|t| t.session.clone()),
            None => None,
        }
    };
    let session = session.or_else(|| {
        app.state::<crate::terminal::types::TerminalProcessManager>()
            .shared_session(pane)
    });
    Ok(session)
}

/// Layout measurements are passive. Only apply them while local input owns the shell.
pub(crate) fn can_resize_local_terminal(
    app: &tauri::AppHandle,
    pane: &str,
) -> Result<bool, String> {
    let Some(state) = app.try_state::<RemoteAccess>() else {
        return Ok(true);
    };
    let Some(session) = terminal_control_session(app, &state, pane)? else {
        return Ok(true);
    };
    let active = state
        .active
        .read()
        .map_err(err)?
        .as_ref()
        .and_then(std::sync::Weak::upgrade);
    let Some(runtime) = active else {
        return Ok(true);
    };
    let current = runtime.controls.lock().map_err(err)?.current(&session);
    Ok(current.is_none_or(|control| control.owner == "local"))
}

pub(crate) fn release_local_controls(app: &tauri::AppHandle) {
    let Some(state) = app.try_state::<RemoteAccess>() else {
        return;
    };
    if let Ok(active) = state.active.read() {
        if let Some(runtime) = active.as_ref().and_then(std::sync::Weak::upgrade) {
            if let Ok(mut controls) = runtime.controls.lock() {
                controls.revoke("local");
            }
        }
    };
}

pub(crate) fn start_if_enabled(app: tauri::AppHandle) {
    // Reading persisted opt-in does not create an endpoint or read secrets.
    if store()
        .and_then(|s| s.settings().map_err(err))
        .is_ok_and(|s| s.enabled)
    {
        tauri::async_runtime::spawn(async move {
            let state = app.state::<RemoteAccess>();
            let mut delay = std::time::Duration::from_secs(2);
            // Launch can race the network or a slow disk at login. Retry instead of
            // leaving this Mac unreachable until someone toggles remote access.
            while state.ensure(&app).await.is_err() {
                // Turning remote access off ends the retries.
                if state.disabled.load(std::sync::atomic::Ordering::SeqCst) {
                    let _ = app.emit("gyro://remote-access-changed", ());
                    return;
                }
                tokio::time::sleep(delay).await;
                delay = (delay * 2).min(std::time::Duration::from_secs(60));
            }
            let _ = app.emit("gyro://remote-access-changed", ());
        });
    }
}

impl Drop for Runtime {
    fn drop(&mut self) {
        self.keep_awake.release_all();
        if let Some(task) = self.terminal_task.get() {
            task.abort();
        }
        for listener in self.provider_listener.get().into_iter().flatten() {
            self.app.unlisten(*listener);
        }
    }
}

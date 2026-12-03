use crate::{
    providers::{
        binding::session_execution_workspace,
        chat_types::{ChatMode, ProviderChatRequest},
    },
    state::{
        managers::ProviderCancellationManager,
        provider_run::{ProviderRunControl, ProviderStopReason},
    },
    stores::{open_store, parse_uuid, to_string},
};
use gyro_core::{GyroConfig, GyroPaths, Session, SessionStore, UsageOrigin};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicU8, Ordering},
        Arc, Mutex,
    },
};
use tauri::Manager;
use uuid::Uuid;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum ChatAccessMode {
    Gated,
    Auto,
    Direct,
}

const MODE_FOLLOW_CONFIG: u8 = 0;
const MODE_GATED: u8 = 1;
const MODE_AUTO: u8 = 2;
const MODE_DIRECT: u8 = 3;

impl ChatAccessMode {
    fn to_u8(mode: Option<Self>) -> u8 {
        match mode {
            None => MODE_FOLLOW_CONFIG,
            Some(Self::Gated) => MODE_GATED,
            Some(Self::Auto) => MODE_AUTO,
            Some(Self::Direct) => MODE_DIRECT,
        }
    }

    fn from_u8(raw: u8) -> Option<Self> {
        match raw {
            MODE_GATED => Some(Self::Gated),
            MODE_AUTO => Some(Self::Auto),
            MODE_DIRECT => Some(Self::Direct),
            _ => None,
        }
    }
}

#[derive(Debug)]
pub(crate) struct LiveChatAccess {
    full_access: AtomicBool,
    mode_override: AtomicU8,
}

impl LiveChatAccess {
    pub(crate) fn new(full_access: bool, mode_override: Option<ChatAccessMode>) -> Self {
        Self {
            full_access: AtomicBool::new(full_access),
            mode_override: AtomicU8::new(ChatAccessMode::to_u8(mode_override)),
        }
    }

    pub(crate) fn full_access(&self) -> bool {
        self.full_access.load(Ordering::Acquire)
    }

    pub(crate) fn set_full_access(&self, value: bool) {
        self.full_access.store(value, Ordering::Release);
    }

    pub(crate) fn mode_override(&self) -> Option<ChatAccessMode> {
        ChatAccessMode::from_u8(self.mode_override.load(Ordering::Acquire))
    }

    pub(crate) fn set_mode_override(&self, mode: Option<ChatAccessMode>) {
        self.mode_override
            .store(ChatAccessMode::to_u8(mode), Ordering::Release);
    }
}

pub(crate) fn apply_live_access_to_config(config: &mut GyroConfig, live: &LiveChatAccess) {
    let saved_full_access = config.full_access;
    if live.full_access() {
        config.full_access = true;
        config.require_command_approval = false;
        config.require_file_edit_approval = false;
        return;
    }
    config.full_access = false;
    match live.mode_override() {
        Some(ChatAccessMode::Gated) => {
            config.require_command_approval = true;
            config.require_file_edit_approval = true;
        }
        Some(ChatAccessMode::Auto) => {
            config.require_command_approval = false;
            config.require_file_edit_approval = false;
        }
        Some(ChatAccessMode::Direct) | None => {
            if saved_full_access {
                // Full Access is saved as default, but this turn is not running
                // with Full Access (e.g. opted out or revoked). Fall back to
                // Ask for Approval rather than silently treating the false
                // approval booleans as Approve for Me.
                config.require_command_approval = true;
                config.require_file_edit_approval = true;
            }
        }
    }
}

#[derive(Clone, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ChatBinding {
    provider: String,
    workspace: PathBuf,
    workspace_revision: u64,
}

impl ChatBinding {
    fn read(session: &Session, paths: &GyroPaths) -> Result<Self, String> {
        Ok(Self {
            provider: session
                .provider_id
                .clone()
                .ok_or_else(|| "Choose a provider before enabling Full Access.".to_string())?,
            workspace: session_execution_workspace(session, paths)?,
            workspace_revision: session.workspace_identity.revision,
        })
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ChatFullAccessScope {
    pub(crate) binding: ChatBinding,
    provider_label: String,
}

fn read_local_chat(store: &SessionStore, id: Uuid) -> Result<Session, String> {
    store
        .get_session(id)
        .map_err(to_string)?
        .filter(|session| session.parent_session_id.is_none())
        .ok_or_else(|| "Full Access requires a local chat.".to_string())
}

#[derive(Default)]
struct ChatAccessState {
    full_access_grants: HashMap<Uuid, ChatBinding>,
    mode_overrides: HashMap<Uuid, ChatAccessMode>,
}

#[derive(Default)]
pub(crate) struct ChatFullAccess(Mutex<ChatAccessState>);

fn config_has_default_full_access(config: &GyroConfig) -> bool {
    config.full_access && !config.require_command_approval && !config.require_file_edit_approval
}

pub(crate) fn bind_execution_access(
    app: &tauri::AppHandle,
    session: &Session,
    paths: &GyroPaths,
    origin: UsageOrigin,
    requested_full_access: bool,
    request: &mut ProviderChatRequest,
) -> Result<(), String> {
    if request.mode == ChatMode::Normal
        && request.goal.is_none()
        && request.workflow_run_id.is_none()
        && request.internal_purpose.is_none()
    {
        if origin == UsageOrigin::Chat && session.parent_session_id.is_none() {
            let (full, mode_override, saved_full_access, writes_denied, commands_denied) =
                bind_live_turn(app, session, paths, requested_full_access)?;
            if full {
                request.full_access = true;
                request.require_command_approval = false;
                request.require_file_edit_approval = false;
            } else {
                request.full_access = false;
                match mode_override {
                    Some(ChatAccessMode::Gated) => {
                        request.require_command_approval = true;
                        request.require_file_edit_approval = true;
                    }
                    Some(ChatAccessMode::Auto) => {
                        request.require_command_approval = writes_denied || commands_denied;
                        request.require_file_edit_approval = writes_denied;
                    }
                    Some(ChatAccessMode::Direct) | None => {
                        if saved_full_access {
                            request.require_command_approval = true;
                            request.require_file_edit_approval = true;
                        }
                    }
                }
            }
        } else if origin == UsageOrigin::SubAgent && session.parent_session_id.is_some() {
            let manager = app.state::<ProviderCancellationManager>();
            let runs = manager.flags.lock().map_err(to_string)?;
            let shared = runs
                .get(&request.session_id)
                .filter(|run| !run.cancellation.is_cancelled())
                .and_then(|run| {
                    run.parent_access
                        .as_ref()
                        .map(|parent| run.live_access.get_or_init(|| parent.clone()).clone())
                });
            if let Some(live) = shared {
                if live.full_access() {
                    request.full_access = true;
                    request.require_command_approval = false;
                    request.require_file_edit_approval = false;
                } else {
                    request.full_access = false;
                    match live.mode_override() {
                        Some(ChatAccessMode::Gated) => {
                            request.require_command_approval = true;
                            request.require_file_edit_approval = true;
                        }
                        Some(ChatAccessMode::Auto) => {
                            // Keep project-policy denials applied by bind_provider_chat_request
                            // while allowing routine work.
                            let store = open_store()?;
                            let workspace = session_execution_workspace(session, paths)?;
                            let policy = store
                                .get_project_capability_policy(&workspace.to_string_lossy())
                                .map_err(to_string)?;
                            let writes_denied = policy
                                .access_for(gyro_core::CapabilityClass::WorkspaceWrite)
                                == gyro_core::CapabilityAccess::Deny;
                            let commands_denied = policy
                                .access_for(gyro_core::CapabilityClass::TerminalExecute)
                                == gyro_core::CapabilityAccess::Deny;
                            request.require_command_approval = writes_denied || commands_denied;
                            request.require_file_edit_approval = writes_denied;
                        }
                        Some(ChatAccessMode::Direct) | None => {}
                    }
                }
            }
        }
    }
    Ok(())
}

/// Bind the broker to the chat's per-chat override or saved default mode.
/// Retry and queue sends can still opt out of Full Access via `requested_full`.
fn bind_live_turn(
    app: &tauri::AppHandle,
    session: &Session,
    paths: &GyroPaths,
    requested_full: bool,
) -> Result<(bool, Option<ChatAccessMode>, bool, bool, bool), String> {
    let binding = ChatBinding::read(session, paths)?;
    let config = crate::app::config::load_config_blocking()?;
    let saved_full_access = config_has_default_full_access(&config);
    let store = open_store()?;
    let policy = store
        .get_project_capability_policy(&binding.workspace.to_string_lossy())
        .map_err(to_string)?;
    let writes_denied = policy.access_for(gyro_core::CapabilityClass::WorkspaceWrite)
        == gyro_core::CapabilityAccess::Deny;
    let commands_denied = policy.access_for(gyro_core::CapabilityClass::TerminalExecute)
        == gyro_core::CapabilityAccess::Deny;
    let manager = app.state::<ProviderCancellationManager>();
    let runs = manager.flags.lock().map_err(to_string)?;
    let control = runs
        .get(&session.id.to_string())
        .ok_or("Chat turn is no longer active.")?;
    let state = app.state::<ChatFullAccess>();
    let mut access = state.0.lock().map_err(to_string)?;
    let valid_grant = access.full_access_grants.get(&session.id) == Some(&binding);
    if !valid_grant {
        access.full_access_grants.remove(&session.id);
        if access.mode_overrides.get(&session.id) == Some(&ChatAccessMode::Direct)
            && !saved_full_access
        {
            access.mode_overrides.remove(&session.id);
        }
    }
    let mode_override = access.mode_overrides.get(&session.id).copied();
    let (full, effective_override) = match mode_override {
        Some(ChatAccessMode::Gated) => (false, Some(ChatAccessMode::Gated)),
        Some(ChatAccessMode::Auto) => (false, Some(ChatAccessMode::Auto)),
        Some(ChatAccessMode::Direct) => (
            requested_full && (valid_grant || saved_full_access),
            Some(ChatAccessMode::Direct),
        ),
        None => {
            if valid_grant {
                (requested_full, Some(ChatAccessMode::Direct))
            } else if saved_full_access {
                (requested_full, None)
            } else {
                (false, None)
            }
        }
    };
    let shared = control
        .live_access
        .get_or_init(|| Arc::new(LiveChatAccess::new(full, effective_override)));
    Ok((
        shared.full_access(),
        shared.mode_override(),
        saved_full_access,
        writes_denied,
        commands_denied,
    ))
}

pub(crate) fn live_full_access(app: &tauri::AppHandle, session: &str) -> Option<bool> {
    let manager = app.try_state::<ProviderCancellationManager>()?;
    let runs = manager.flags.lock().ok()?;
    let control = runs.get(session)?;
    Some(control.live_access.get()?.full_access() && !control.cancellation.is_cancelled())
}

fn stop_for_permissions(control: &ProviderRunControl) -> Result<(), String> {
    control
        .stop_reason
        .lock()
        .map_err(to_string)?
        .get_or_insert(ProviderStopReason::PermissionsChanged);
    control.cancellation.cancel();
    Ok(())
}

/// Serialize choosing an unrestricted process boundary with grant revocation.
pub(crate) fn claim_unrestricted_process(app: &tauri::AppHandle, session: &str) -> bool {
    let manager = app.state::<ProviderCancellationManager>();
    let Ok(runs) = manager.flags.lock() else {
        return false;
    };
    let Some(run) = runs.get(session) else {
        return false;
    };
    if run.cancellation.is_cancelled()
        || run
            .live_access
            .get()
            .is_some_and(|access| !access.full_access())
    {
        return false;
    }
    run.used_unrestricted_process.store(true, Ordering::Release);
    true
}

/// A provider CLI can authorize tools in its own process. Only Gyro-owned
/// tools can adopt a stricter mode in-place; stop a CLI launched more broadly.
pub(crate) fn enforce_native_mode(
    control: &ProviderRunControl,
    config: &GyroConfig,
) -> Result<(), String> {
    let Some(live) = control.live_access.get() else {
        return Ok(());
    };
    let mut effective = config.clone();
    apply_live_access_to_config(&mut effective, live);
    if effective.full_access {
        return Ok(());
    }
    let request = control.request.lock().map_err(to_string)?;
    let Some(request) = request.as_ref() else {
        return Ok(());
    };
    let tighter = (effective.require_command_approval && !request.require_command_approval)
        || (effective.require_file_edit_approval && !request.require_file_edit_approval)
        || request.full_access;
    let native = config
        .model_providers
        .iter()
        .find(|p| p.id == request.provider_id)
        .map(gyro_core::execution_kind_for)
        .or_else(|| gyro_core::provider_descriptor(&request.provider_id).map(|p| p.execution_kind))
        .is_some_and(|kind| {
            matches!(
                kind,
                gyro_core::ProviderExecutionKind::CodexCli
                    | gyro_core::ProviderExecutionKind::ClaudeCode
                    | gyro_core::ProviderExecutionKind::AntigravityCli
                    | gyro_core::ProviderExecutionKind::KimiAcp
                    | gyro_core::ProviderExecutionKind::AcpCli
            )
        });
    if tighter && native {
        stop_for_permissions(control)?;
    }
    Ok(())
}

fn stop_unrestricted_terminals_for_session(
    app: &tauri::AppHandle,
    session: Uuid,
) -> Result<(), String> {
    let id = session.to_string();
    let resources = app.state::<crate::state::managers::ProviderCapabilityResourceManager>();
    let terminals: Vec<_> = resources
        .terminals
        .lock()
        .map_err(to_string)?
        .values()
        .cloned()
        .collect();
    if terminals.is_empty() {
        return Ok(());
    }
    let terminal_manager = app.state::<crate::terminal::types::TerminalProcessManager>();
    let store = open_store()?;
    for terminal in terminals {
        if terminal.session_id != id
            && !store
                .get_session(parse_uuid(&terminal.session_id)?)
                .map_err(to_string)?
                .is_some_and(|s| s.parent_session_id == Some(session))
        {
            continue;
        }
        if terminal_manager
            .read(&terminal.pane_id, None)
            .is_ok_and(|pane| pane.execution_policy == "unrestricted" && pane.status == "running")
        {
            terminal_manager
                .stop(&terminal.pane_id)
                .map_err(to_string)?;
        }
    }
    Ok(())
}

pub(crate) fn enforce_saved_mode(app: &tauri::AppHandle) -> Result<(), String> {
    let manager = app.state::<ProviderCancellationManager>();
    let runs = manager.flags.lock().map_err(to_string)?;
    let config = crate::app::config::load_config_blocking()?;
    let saved_full_access = config_has_default_full_access(&config);
    let mut revoked_sessions = Vec::new();
    for (session_id, control) in runs.iter() {
        let Some(live) = control.live_access.get() else {
            continue;
        };
        if live.mode_override().is_some() {
            // Chats with an explicit per-chat override are governed by that override.
            continue;
        }
        if !saved_full_access && live.full_access() {
            live.set_full_access(false);
            if control.used_unrestricted_process.load(Ordering::Acquire) {
                stop_for_permissions(control)?;
            }
            if let Ok(uuid) = parse_uuid(session_id) {
                revoked_sessions.push(uuid);
            }
        }
        enforce_native_mode(control, &config)?;
    }
    drop(runs);
    for session in revoked_sessions {
        stop_unrestricted_terminals_for_session(app, session)?;
    }
    Ok(())
}

fn apply_live_downgrade(
    app: &tauri::AppHandle,
    session: Uuid,
    mode_override: Option<ChatAccessMode>,
    full_access: bool,
) -> Result<(), String> {
    let manager = app.state::<ProviderCancellationManager>();
    let runs = manager.flags.lock().map_err(to_string)?;
    let id = session.to_string();
    let mut dropped_full = false;
    if let Some(root) = runs.get(&id) {
        if let Some(shared) = root.live_access.get() {
            dropped_full = shared.full_access() && !full_access;
            shared.set_mode_override(mode_override);
            shared.set_full_access(full_access);
            let config = crate::app::config::load_config_blocking()?;
            for run in runs.values().filter(|run| {
                run.live_access
                    .get()
                    .is_some_and(|child| Arc::ptr_eq(shared, child))
            }) {
                if !full_access && run.used_unrestricted_process.load(Ordering::Acquire) {
                    stop_for_permissions(run)?;
                } else {
                    enforce_native_mode(run, &config)?;
                }
            }
        }
    }
    drop(runs);
    if dropped_full {
        stop_unrestricted_terminals_for_session(app, session)?;
    }
    Ok(())
}

pub(crate) fn revoke(app: &tauri::AppHandle, session: Uuid) -> Result<(), String> {
    let manager = app.state::<ProviderCancellationManager>();
    let runs = manager.flags.lock().map_err(to_string)?;
    let grants = app.state::<ChatFullAccess>();
    let removed_grant = {
        let mut state = grants.0.lock().map_err(to_string)?;
        let had_grant = state.full_access_grants.remove(&session).is_some();
        if state.mode_overrides.get(&session) == Some(&ChatAccessMode::Direct) {
            state.mode_overrides.remove(&session);
        }
        had_grant
    };
    if !removed_grant {
        return Ok(());
    }
    let id = session.to_string();
    if let Some(root) = runs.get(&id) {
        if let Some(shared) = root.live_access.get() {
            shared.set_full_access(false);
            if shared.mode_override() == Some(ChatAccessMode::Direct) {
                shared.set_mode_override(None);
            }
            let config = crate::app::config::load_config_blocking()?;
            for run in runs.values().filter(|run| {
                run.live_access
                    .get()
                    .is_some_and(|child| Arc::ptr_eq(shared, child))
            }) {
                if run.used_unrestricted_process.load(Ordering::Acquire) {
                    stop_for_permissions(run)?;
                } else {
                    enforce_native_mode(run, &config)?;
                }
            }
        }
    }
    drop(runs);
    // Model terminals may outlive the turn that opened them, including a
    // finished child's turn. Revoke those still running under this grant.
    stop_unrestricted_terminals_for_session(app, session)
}

pub(crate) fn for_active_turn(
    app: &tauri::AppHandle,
    session_id: &str,
    mut config: GyroConfig,
) -> GyroConfig {
    let Some(manager) = app.try_state::<ProviderCancellationManager>() else {
        config.full_access = false;
        return config;
    };
    let Some(run) = manager
        .flags
        .lock()
        .ok()
        .and_then(|runs| runs.get(session_id).cloned())
    else {
        config.full_access = false;
        return config;
    };
    if run.cancellation.is_cancelled() {
        config.full_access = false;
        config.require_command_approval = true;
        config.require_file_edit_approval = true;
        return config;
    }
    if let Some(live) = run.live_access.get() {
        apply_live_access_to_config(&mut config, live);
        return config;
    }
    config.full_access = false;
    let Ok(request) = run.request.lock() else {
        return config;
    };
    let Some(request) = request.as_ref() else {
        return config;
    };
    config.full_access = request.full_access;
    config.require_command_approval = request.require_command_approval;
    config.require_file_edit_approval = request.require_file_edit_approval;
    config
}

#[tauri::command]
pub(crate) async fn get_chat_full_access_scope(
    session_id: String,
) -> Result<ChatFullAccessScope, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let store = open_store()?;
        let session = read_local_chat(&store, parse_uuid(&session_id)?)?;
        let binding = ChatBinding::read(&session, store.paths())?;
        let provider_label = session
            .provider_label
            .unwrap_or_else(|| binding.provider.clone());
        Ok(ChatFullAccessScope {
            binding,
            provider_label,
        })
    })
    .await
    .map_err(to_string)?
}

fn grant_chat_full_access_blocking(
    app: &tauri::AppHandle,
    session_id: Uuid,
    confirmed_binding: ChatBinding,
) -> Result<bool, String> {
    let store = open_store()?;
    let manager = app.state::<ProviderCancellationManager>();
    let runs = manager.flags.lock().map_err(to_string)?;
    let active = runs.get(&session_id.to_string());
    if active.is_some_and(|run| run.live_access.get().is_none() || run.cancellation.is_cancelled())
    {
        return Err("Full Access is available during an ordinary chat response.".into());
    }
    let binding = ChatBinding::read(&read_local_chat(&store, session_id)?, store.paths())?;
    if let Some(run) = active {
        let context = run.capability_context.lock().map_err(to_string)?;
        if !context.as_ref().is_some_and(|bound| {
            bound.provider_id == binding.provider
                && bound.workspace == binding.workspace
                && bound.workspace_identity_revision == binding.workspace_revision
        }) {
            return Err(
                "The active response is bound to a different provider or workspace.".into(),
            );
        }
    }
    if binding != confirmed_binding {
        return Err("The chat’s provider or workspace changed. Review access again.".into());
    }
    {
        let access_state = app.state::<ChatFullAccess>();
        let mut state = access_state.0.lock().map_err(to_string)?;
        state.full_access_grants.insert(session_id, binding);
        state
            .mode_overrides
            .insert(session_id, ChatAccessMode::Direct);
    }
    if let Some(live) = active.and_then(|run| run.live_access.get()) {
        live.set_mode_override(Some(ChatAccessMode::Direct));
        live.set_full_access(true);
    }
    Ok(true)
}

#[tauri::command]
pub(crate) async fn set_chat_full_access(
    app: tauri::AppHandle,
    session_id: String,
    enabled: bool,
    confirmed_binding: Option<ChatBinding>,
) -> Result<bool, String> {
    crate::features::remote_access::require_local_control(&app, &session_id)?;
    let session_id = parse_uuid(&session_id)?;
    if !enabled {
        return tauri::async_runtime::spawn_blocking(move || {
            revoke(&app, session_id).map(|()| false)
        })
        .await
        .map_err(to_string)?;
    }
    let confirmed_binding =
        confirmed_binding.ok_or_else(|| "Review Full Access before enabling it.".to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        grant_chat_full_access_blocking(&app, session_id, confirmed_binding)
    })
    .await
    .map_err(to_string)?
}

#[tauri::command]
pub(crate) async fn set_chat_access_mode(
    app: tauri::AppHandle,
    session_id: String,
    mode: Option<ChatAccessMode>,
    confirmed_binding: Option<ChatBinding>,
) -> Result<bool, String> {
    crate::features::remote_access::require_local_control(&app, &session_id)?;
    let session_id = parse_uuid(&session_id)?;
    tauri::async_runtime::spawn_blocking(move || match mode {
        None => {
            let config = crate::app::config::load_config_blocking()?;
            let default_full = config_has_default_full_access(&config);
            {
                let access_state = app.state::<ChatFullAccess>();
                let mut state = access_state.0.lock().map_err(to_string)?;
                state.mode_overrides.remove(&session_id);
                state.full_access_grants.remove(&session_id);
            }
            apply_live_downgrade(&app, session_id, None, default_full)?;
            Ok(true)
        }
        Some(ChatAccessMode::Gated) | Some(ChatAccessMode::Auto) => {
            let target = mode.unwrap();
            {
                let access_state = app.state::<ChatFullAccess>();
                let mut state = access_state.0.lock().map_err(to_string)?;
                state.full_access_grants.remove(&session_id);
                state.mode_overrides.insert(session_id, target);
            }
            apply_live_downgrade(&app, session_id, Some(target), false)?;
            Ok(true)
        }
        Some(ChatAccessMode::Direct) => {
            if let Some(confirmed_binding) = confirmed_binding {
                return grant_chat_full_access_blocking(&app, session_id, confirmed_binding);
            }
            let config = crate::app::config::load_config_blocking()?;
            if config_has_default_full_access(&config) {
                {
                    let access_state = app.state::<ChatFullAccess>();
                    let mut state = access_state.0.lock().map_err(to_string)?;
                    state.mode_overrides.remove(&session_id);
                }
                let manager = app.state::<ProviderCancellationManager>();
                let runs = manager.flags.lock().map_err(to_string)?;
                if let Some(live) = runs
                    .get(&session_id.to_string())
                    .filter(|run| !run.cancellation.is_cancelled())
                    .and_then(|run| run.live_access.get())
                {
                    live.set_mode_override(None);
                    live.set_full_access(true);
                }
                return Ok(true);
            }
            Err("Review Full Access before enabling it.".to_string())
        }
    })
    .await
    .map_err(to_string)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn live_switch_enforces_native_launch_permissions() {
        let mut config = GyroConfig::default();
        config.require_command_approval = true;
        config.require_file_edit_approval = true;
        for (provider, launched_ask, launched_full, live_full, should_stop) in [
            ("openai", false, false, false, true),
            ("anthropic", false, true, false, true),
            ("openai", true, false, false, false),
            ("openai", false, false, true, false),
            ("openrouter", false, false, false, false),
            ("openrouter", false, true, false, false),
        ] {
            let control = ProviderRunControl::default();
            control
                .live_access
                .set(Arc::new(LiveChatAccess::new(live_full, None)))
                .unwrap();
            *control.request.lock().unwrap() = Some(
                serde_json::from_value(serde_json::json!({
                    "sessionId": "chat", "message": "fixture", "providerId": provider,
                    "requireCommandApproval": launched_ask, "requireFileEditApproval": launched_ask,
                    "fullAccess": launched_full,
                }))
                .unwrap(),
            );
            enforce_native_mode(&control, &config).unwrap();
            assert_eq!(
                control.cancellation.is_cancelled(),
                should_stop,
                "{provider}: launch ask={launched_ask}, launch full={launched_full}, live full={live_full}"
            );
        }
    }

    #[test]
    fn per_chat_override_controls_effective_config_independently_of_default() {
        let mut ask_default = GyroConfig::default();
        ask_default.require_command_approval = true;
        ask_default.require_file_edit_approval = true;
        ask_default.full_access = false;

        let mut auto_chat = ask_default.clone();
        apply_live_access_to_config(
            &mut auto_chat,
            &LiveChatAccess::new(false, Some(ChatAccessMode::Auto)),
        );
        assert!(!auto_chat.full_access);
        assert!(!auto_chat.require_command_approval);
        assert!(!auto_chat.require_file_edit_approval);

        let mut full_default = GyroConfig::default();
        full_default.require_command_approval = false;
        full_default.require_file_edit_approval = false;
        full_default.full_access = true;

        let mut gated_chat = full_default.clone();
        apply_live_access_to_config(
            &mut gated_chat,
            &LiveChatAccess::new(false, Some(ChatAccessMode::Gated)),
        );
        assert!(!gated_chat.full_access);
        assert!(gated_chat.require_command_approval);
        assert!(gated_chat.require_file_edit_approval);

        // Opting out of default Full Access without an explicit Auto override
        // falls back to Ask for Approval rather than silently Approve for Me.
        let mut opted_out = full_default.clone();
        apply_live_access_to_config(&mut opted_out, &LiveChatAccess::new(false, None));
        assert!(!opted_out.full_access);
        assert!(opted_out.require_command_approval);
        assert!(opted_out.require_file_edit_approval);

        // Per-chat Gated override stops a native CLI launched in Approve for Me
        // even when global default is still Approve for Me.
        let mut auto_default = GyroConfig::default();
        auto_default.require_command_approval = false;
        auto_default.require_file_edit_approval = false;
        let control = ProviderRunControl::default();
        control
            .live_access
            .set(Arc::new(LiveChatAccess::new(
                false,
                Some(ChatAccessMode::Gated),
            )))
            .unwrap();
        *control.request.lock().unwrap() = Some(
            serde_json::from_value(serde_json::json!({
                "sessionId": "chat",
                "message": "fixture",
                "providerId": "openai",
                "requireCommandApproval": false,
                "requireFileEditApproval": false,
                "fullAccess": false,
            }))
            .unwrap(),
        );
        enforce_native_mode(&control, &auto_default).unwrap();
        assert!(control.cancellation.is_cancelled());
    }
}

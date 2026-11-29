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
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use tauri::Manager;
use uuid::Uuid;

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
pub(crate) struct ChatFullAccess(Mutex<HashMap<Uuid, ChatBinding>>);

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
        let full = if origin == UsageOrigin::Chat && session.parent_session_id.is_none() {
            bind_live_turn(app, session, paths, requested_full_access)?
        } else if origin == UsageOrigin::SubAgent && session.parent_session_id.is_some() {
            let manager = app.state::<ProviderCancellationManager>();
            let runs = manager.flags.lock().map_err(to_string)?;
            runs.get(&request.session_id)
                .filter(|run| !run.cancellation.is_cancelled())
                .and_then(|run| {
                    run.parent_access.as_ref().map(|parent| {
                        run.live_full_access
                            .get_or_init(|| parent.clone())
                            .load(Ordering::Acquire)
                    })
                })
                .unwrap_or(false)
        } else {
            false
        };
        if full {
            request.full_access = true;
            request.require_command_approval = false;
            request.require_file_edit_approval = false;
        }
    }
    Ok(())
}

/// Bind the broker to the saved regular mode, or to the confirmed Full
/// Access grant if this send opted in. Retry and queue sends can opt out.
fn bind_live_turn(
    app: &tauri::AppHandle,
    session: &Session,
    paths: &GyroPaths,
    requested_full: bool,
) -> Result<bool, String> {
    let binding = ChatBinding::read(session, paths)?;
    let manager = app.state::<ProviderCancellationManager>();
    let runs = manager.flags.lock().map_err(to_string)?;
    let control = runs
        .get(&session.id.to_string())
        .ok_or("Chat turn is no longer active.")?;
    let state = app.state::<ChatFullAccess>();
    let mut grants = state.0.lock().map_err(to_string)?;
    let valid = grants.get(&session.id) == Some(&binding);
    if !valid {
        grants.remove(&session.id);
    }
    let full = requested_full && valid;
    let shared = control
        .live_full_access
        .get_or_init(|| Arc::new(AtomicBool::new(full)));
    Ok(shared.load(Ordering::Acquire))
}

pub(crate) fn live_full_access(app: &tauri::AppHandle, session: &str) -> Option<bool> {
    let manager = app.try_state::<ProviderCancellationManager>()?;
    let runs = manager.flags.lock().ok()?;
    let control = runs.get(session)?;
    Some(
        control.live_full_access.get()?.load(Ordering::Acquire)
            && !control.cancellation.is_cancelled(),
    )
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
            .live_full_access
            .get()
            .is_some_and(|full| !full.load(Ordering::Acquire))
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
    let Some(full) = control.live_full_access.get() else {
        return Ok(());
    };
    if full.load(Ordering::Acquire) {
        return Ok(());
    }
    let request = control.request.lock().map_err(to_string)?;
    let Some(request) = request.as_ref() else {
        return Ok(());
    };
    let tighter = (config.require_command_approval && !request.require_command_approval)
        || (config.require_file_edit_approval && !request.require_file_edit_approval);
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
    if (tighter || request.full_access) && native {
        stop_for_permissions(control)?;
    }
    Ok(())
}

pub(crate) fn enforce_saved_mode(app: &tauri::AppHandle) -> Result<(), String> {
    let manager = app.state::<ProviderCancellationManager>();
    let runs = manager.flags.lock().map_err(to_string)?;
    let config = crate::app::config::load_config_blocking()?;
    for control in runs.values() {
        enforce_native_mode(control, &config)?;
    }
    Ok(())
}

pub(crate) fn revoke(app: &tauri::AppHandle, session: Uuid) -> Result<(), String> {
    let manager = app.state::<ProviderCancellationManager>();
    let runs = manager.flags.lock().map_err(to_string)?;
    let grants = app.state::<ChatFullAccess>();
    if grants
        .0
        .lock()
        .map_err(to_string)?
        .remove(&session)
        .is_none()
    {
        return Ok(());
    }
    let id = session.to_string();
    if let Some(root) = runs.get(&id) {
        if let Some(shared) = root.live_full_access.get() {
            shared.store(false, Ordering::Release);
            let config = crate::app::config::load_config_blocking()?;
            for run in runs.values().filter(|run| {
                run.live_full_access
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

pub(crate) fn for_active_turn(
    app: &tauri::AppHandle,
    session_id: &str,
    mut config: GyroConfig,
) -> GyroConfig {
    config.full_access = false;
    let Some(manager) = app.try_state::<ProviderCancellationManager>() else {
        return config;
    };
    let Some(run) = manager
        .flags
        .lock()
        .ok()
        .and_then(|runs| runs.get(session_id).cloned())
    else {
        return config;
    };
    if run.cancellation.is_cancelled() {
        config.require_command_approval = true;
        config.require_file_edit_approval = true;
        return config;
    }
    if let Some(full) = run.live_full_access.get() {
        config.full_access = full.load(Ordering::Acquire);
        if config.full_access {
            config.require_command_approval = false;
            config.require_file_edit_approval = false;
        }
        return config;
    }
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
        let store = open_store()?;
        let manager = app.state::<ProviderCancellationManager>();
        let runs = manager.flags.lock().map_err(to_string)?;
        let active = runs.get(&session_id.to_string());
        if active.is_some_and(|run| {
            run.live_full_access.get().is_none() || run.cancellation.is_cancelled()
        }) {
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
        app.state::<ChatFullAccess>()
            .0
            .lock()
            .map_err(to_string)?
            .insert(session_id, binding);
        if let Some(full) = active.and_then(|run| run.live_full_access.get()) {
            full.store(true, Ordering::Release);
        }
        Ok(true)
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
                .live_full_access
                .set(Arc::new(AtomicBool::new(live_full)))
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
            assert_eq!(control.cancellation.is_cancelled(), should_stop,
                "{provider}: launch ask={launched_ask}, launch full={launched_full}, live full={live_full}");
        }
    }
}

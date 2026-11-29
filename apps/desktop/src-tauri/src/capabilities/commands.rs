use crate::{
    app::config::load_config_blocking,
    capabilities::types::{CapabilityIdeEvidenceUpdate, SaveProjectCapabilityPolicyRequest},
    capability_workspace_helpers::normalize_workspace_context_paths,
    code_mode,
    ide::debug::redact_json_strings,
    openai_compatible_runner,
    state::managers::CapabilityIdeEvidenceManager,
    stores::{open_store, to_string},
    workspace::files::workspace_root,
};
use gyro_core::{
    CapabilityId, ProjectCapabilityPolicy, ProviderCapabilitySupport, WorkspaceContextSnapshot,
};
#[tauri::command]
pub(crate) async fn get_project_capability_policy(
    workspace_path: String,
) -> Result<ProjectCapabilityPolicy, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let workspace = workspace_root(&workspace_path).map_err(to_string)?;
        open_store()?
            .get_project_capability_policy(&workspace.display().to_string())
            .map_err(to_string)
    })
    .await
    .map_err(|error| format!("capability policy worker failed: {error}"))?
}

#[tauri::command]
pub(crate) async fn save_project_capability_policy(
    app: tauri::AppHandle,
    request: SaveProjectCapabilityPolicyRequest,
) -> Result<ProjectCapabilityPolicy, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let workspace = workspace_root(&request.workspace_path).map_err(to_string)?;
        let workspace_key = workspace.display().to_string();
        if request.policy.workspace_key != workspace_key {
            return Err("capability policy workspace changed; reload and try again".into());
        }
        use gyro_core::CapabilityClass::BrowserNavigate;
        use tauri::Manager;
        let store = open_store()?;
        let current = store
            .get_project_capability_policy(&workspace_key)
            .map_err(to_string)?;
        let saved = store
            .save_project_capability_policy(
                request.policy,
                request.expected_revision.or(Some(current.revision)),
            )
            .map_err(to_string)?;
        let removed_origins: Vec<_> = current
            .grants
            .iter()
            .filter(|grant| grant.class == BrowserNavigate && grant.scope_kind == "origin")
            .filter(|grant| {
                !saved.grants.iter().any(|remaining| {
                    remaining.class == BrowserNavigate
                        && remaining.scope_kind == "origin"
                        && remaining.scope_value == grant.scope_value
                })
            })
            .map(|grant| grant.scope_value.as_str())
            .collect();
        if !removed_origins.is_empty() {
            app.state::<crate::session_browser::SessionBrowserManager>()
                .forget_project_origins(&workspace_key, &removed_origins)?;
        }
        Ok(saved)
    })
    .await
    .map_err(|error| format!("capability policy save worker failed: {error}"))?
}

#[tauri::command]
pub(crate) async fn get_provider_capability_support(
    provider_id: String,
) -> Result<ProviderCapabilitySupport, String> {
    openai_compatible_runner::configured_capability_support(provider_id.trim())
}

#[tauri::command]
pub(crate) async fn list_provider_capability_support(
) -> Result<Vec<ProviderCapabilitySupport>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut support = gyro_core::provider_capability_manifest();
        let config = load_config_blocking()?;
        for provider in &config.model_providers {
            let configured = gyro_core::provider_capability_support_with_kind(
                &provider.id,
                provider.kind.as_deref(),
            );
            if let Some(existing) = support
                .iter_mut()
                .find(|item| item.provider_id == provider.id)
            {
                *existing = configured;
            } else if gyro_core::provider_registry::is_openai_compatible_provider(
                &provider.id,
                provider.kind.as_deref(),
            ) {
                support.push(configured);
            }
        }
        for item in &mut support {
            item.capabilities.retain(|id| {
                !matches!(
                    id,
                    CapabilityId::CodeModeDiscover | CapabilityId::CodeModeExecute
                ) || code_mode::enabled()
            });
        }
        Ok(support)
    })
    .await
    .map_err(|error| format!("capability support worker failed: {error}"))?
}

#[tauri::command]
pub(crate) async fn update_capability_ide_evidence(
    app: tauri::AppHandle,
    request: CapabilityIdeEvidenceUpdate,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::workspace::access::require_root(&app, &request.workspace_path)?;
        let workspace = workspace_root(&request.workspace_path).map_err(to_string)?;
        let workspace_key = workspace.display().to_string();
        let diagnostics =
            gyro_core::validate_capability_result_data(redact_json_strings(request.diagnostics))
                .map_err(to_string)?;
        let mut context = request
            .context
            .unwrap_or_else(|| WorkspaceContextSnapshot::empty(workspace_key.clone()));
        context.workspace_key = workspace_key.clone();
        context.diagnostics = diagnostics.as_array().cloned().unwrap_or_default();
        normalize_workspace_context_paths(&workspace, &mut context).map_err(to_string)?;
        context.validate().map_err(to_string)?;
        let manager = tauri::Manager::state::<CapabilityIdeEvidenceManager>(&app);
        manager
            .task_outputs
            .restore_context(&workspace_key, &mut context);
        manager
            .evidence
            .lock()
            .map_err(|_| "IDE evidence state is unavailable".to_string())?
            .store(workspace_key, context);
        Ok(())
    })
    .await
    .map_err(|error| format!("IDE evidence update worker failed: {error}"))?
}

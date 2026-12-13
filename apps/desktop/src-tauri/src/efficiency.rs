//! Desktop integration for local, inspectable efficiency policies.

#[cfg(debug_assertions)]
#[path = "efficiency_benchmark.rs"]
pub(crate) mod benchmark;
use crate::{
    app::{config::load_config_blocking, limits::MAX_WORKSPACE_FILE_EDIT_BYTES},
    capability_output_budget,
    capability_workspace_helpers::workspace_result_bytes_schema,
    ide::task_discovery::content_hash,
    model_catalog,
    providers::{
        chat_types::ProviderChatRequest, events::emit_provider_activity_event,
        types::ProviderActivity,
    },
    state::{
        managers::{with_ide_evidence, CapabilityIdeEvidenceManager, ProviderCancellationManager},
        provider_run::{BoundProviderCapabilityContext, ProviderRunControl, ProviderStopReason},
    },
    stores::{open_store, parse_uuid, to_string},
    workspace_capability_list,
};
use gyro_core::efficiency::{
    checkpoint::{AgentNotes, FileEvidence, TaskCheckpoint, VerificationEvidence},
    progress::{is_repeatable_read_failure, Decision},
};
use gyro_core::{
    timing, CapabilityId, CapabilityRequest, CapabilityResourceRef, CapabilityResponse, GyroConfig,
    GyroPaths, SessionEvent, SessionEventKind, SessionStore,
};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    fs,
    path::Path,
    sync::{Arc, Mutex},
};
use tauri::Manager;
use uuid::Uuid;
static ROUTE_LOCK: Mutex<()> = Mutex::new(());

#[tauri::command]
pub async fn set_efficiency_config(
    value: gyro_core::efficiency::Config,
) -> Result<gyro_core::efficiency::Config, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let paths = GyroPaths::for_current_user().map_err(to_string)?;
        // Bundled list rates are always present, so a payload from a client
        // that never rendered them cannot strip pricing out of the file.
        let mut next = value;
        next.adopt_bundled_prices();
        GyroConfig::update(&paths, |current| {
            // Live rates may have been appended since this client loaded; keep them.
            for kept in &current.efficiency.prices {
                if !next.prices.iter().any(|p| p.id == kept.id) {
                    next.prices.push(kept.clone());
                }
            }
            gyro_core::efficiency::pricing::validate_append(
                &current.efficiency.prices,
                &next.prices,
            )?;
            anyhow::ensure!(next.routing.routes.len() <= 8, "At most eight phase routes");
            current.efficiency = next.clone();
            Ok(())
        })
        .map_err(to_string)?;
        Ok(next)
    })
    .await
    .map_err(to_string)?
}
#[tauri::command]
pub async fn get_efficiency_task_totals(
    task_id: String,
) -> Result<gyro_core::efficiency::accounting::TaskTotals, String> {
    tauri::async_runtime::spawn_blocking(move || {
        open_store()?
            .efficiency_task_totals(parse_uuid(&task_id)?)
            .map_err(to_string)
    })
    .await
    .map_err(to_string)?
}
struct PhaseAdmission {
    app: tauri::AppHandle,
    session_id: String,
    control: Arc<ProviderRunControl>,
}
impl PhaseAdmission {
    fn acquire(app: &tauri::AppHandle, session_id: &str) -> Result<Self, String> {
        let manager = app.state::<ProviderCancellationManager>();
        let mut flags = manager.flags.lock().map_err(to_string)?;
        if flags.contains_key(session_id) {
            return Err("Finish or stop the active turn before changing phase".into());
        }
        let control = Arc::new(ProviderRunControl::default());
        flags.insert(session_id.to_string(), control.clone());
        Ok(Self {
            app: app.clone(),
            session_id: session_id.into(),
            control,
        })
    }
}
impl Drop for PhaseAdmission {
    fn drop(&mut self) {
        if let Ok(mut flags) = self.app.state::<ProviderCancellationManager>().flags.lock() {
            if flags
                .get(&self.session_id)
                .is_some_and(|c| Arc::ptr_eq(c, &self.control))
            {
                flags.remove(&self.session_id);
            }
        }
    }
}
#[tauri::command]
pub async fn route_efficiency_phase(
    app: tauri::AppHandle,
    session_id: String,
    phase: String,
    escalate: bool,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _route_lock = ROUTE_LOCK.lock().map_err(to_string)?;
        let _admission = PhaseAdmission::acquire(&app,&session_id)?;
        let cfg = load_config_blocking()?;
        if !cfg.efficiency.enabled {return Err("Efficiency is disabled".into());}
        let store = open_store()?; let session = parse_uuid(&session_id)?;
        let current = store.get_session(session).map_err(to_string)?.ok_or("Unknown chat")?;
        let events = events(&store,session).map_err(to_string)?;
        let task = checkpoint(&store,session,&current.workspace_path.to_string_lossy(),0).map_err(to_string)?;
        let already = events.iter().any(|e|e.payload["kind"] == "efficiency-phase-route" && e.payload["taskId"] == json!(task.task_id) && e.payload["escalated"] == true);
        let route = cfg.efficiency.routing.select(&phase,false,escalate,already).ok_or("No configured route or the escalation was already used")?;
        let provider = cfg.model_providers.iter().find(|p|p.id==route.provider && p.enabled).ok_or("Routing target provider is not enabled")?;
        let configured_model = model_catalog::catalog_model_profile(&provider.id,Some(&route.model)).is_some() || provider.model_ids.contains(&route.model);
        if !configured_model {return Err("Routing target model is not configured".into());}
        if let Some(effort)=current.reasoning_effort.as_deref() {if !model_catalog::catalog_reasoning_efforts(&provider.id,Some(&route.model)).is_some_and(|efforts|efforts.iter().any(|e|e==effort)) {return Err("Choose an effort supported by the target model before routing".into());}}
        task.validate().map_err(to_string)?;
        store.append_event(session,SessionEventKind::TaskCheckpoint,"Phase handoff checkpoint",serde_json::to_value(task.clone()).map_err(to_string)?).map_err(to_string)?;
        if current.provider_id.as_deref()!=Some(route.provider.as_str()) || current.model_id.as_deref()!=Some(route.model.as_str()) {store.clear_provider_session_binding(session,&route.provider).map_err(to_string)?;}
        store.update_session_model(session,Some(route.provider.clone()),None,Some(route.model.clone()),None,current.reasoning_effort.clone()).map_err(to_string)?;
        store.append_event(session,SessionEventKind::SystemEvent,"Model changed for the selected task phase",json!({"kind":"efficiency-phase-route","taskId":task.task_id,"phase":phase,"provider":route.provider,"model":route.model,"escalated":escalate})).map_err(to_string)?;
        Ok(())
    }).await.map_err(to_string)?
}
pub(super) fn profile(request: &ProviderChatRequest) -> ProviderChatRequest {
    let mut next = request.clone();
    let cfg = config();
    if !cfg.enabled || next.reasoning_effort.is_some() {
        return next;
    }
    let catalog =
        model_catalog::catalog_reasoning_efforts(&next.provider_id, next.model_id.as_deref())
            .unwrap_or_default();
    // Grok has no catalog rows yet; its built-in menu keeps Routine/Deep working.
    let efforts = crate::agent_session_worker::published_efforts(
        &next.provider_id,
        next.model_id.as_deref().unwrap_or(""),
        &catalog,
    );
    let references = efforts.iter().map(String::as_str).collect::<Vec<_>>();
    next.reasoning_effort = cfg.profile.effort(None, &references).map(str::to_owned);
    next
}
fn events(store: &SessionStore, session: Uuid) -> anyhow::Result<Vec<SessionEvent>> {
    with_recent_events(
        store,
        session,
        store.read_efficiency_context_events(session)?,
    )
}
fn with_recent_events(
    store: &SessionStore,
    session: Uuid,
    mut events: Vec<SessionEvent>,
) -> anyhow::Result<Vec<SessionEvent>> {
    let recent = store.read_task_checkpoint_source_events(session)?;
    let ids = events.iter().map(|e| e.id).collect::<HashSet<_>>();
    events.extend(
        recent
            .into_iter()
            .filter(|e| !ids.contains(&e.id) && e.kind != SessionEventKind::TaskCheckpoint),
    );
    events.sort_by_key(|e| e.created_at);
    Ok(events)
}
pub(super) fn receipt_task_id(store: &SessionStore, session: Uuid) -> anyhow::Result<Uuid> {
    let mut events = store.read_efficiency_context_events(session)?;
    events.sort_by_key(|e| e.created_at);
    if let Some(task) = TaskCheckpoint::indexed_task_id(session, &events) {
        return Ok(task);
    }
    // Preserve attribution for legacy goal records that depend on the first
    // retained user message to recover their objective.
    let events = with_recent_events(store, session, events)?;
    Ok(TaskCheckpoint::derive(session, &events, "", 0).task_id)
}
pub(super) fn checkpoint(
    store: &SessionStore,
    session: Uuid,
    workspace: &str,
    revision: u64,
) -> anyhow::Result<TaskCheckpoint> {
    Ok(TaskCheckpoint::derive(
        session,
        &events(store, session)?,
        workspace,
        revision,
    ))
}
pub(super) fn save_checkpoint(
    app: &tauri::AppHandle,
    store: &SessionStore,
    request: &ProviderChatRequest,
) -> anyhow::Result<Option<TaskCheckpoint>> {
    let config = config();
    if !(config.policies() && config.task_state
        || (request.internal_purpose.is_none()
            && config.checkpoint_recovery_for(&request.provider_id)))
    {
        return Ok(None);
    }
    let _measure = timing::EfficiencyTimer::start(timing::EfficiencyComponent::Checkpoint);
    let session = parse_uuid(&request.session_id).map_err(anyhow::Error::msg)?;
    let mut current = checkpoint(
        store,
        session,
        request.workspace_path.as_deref().unwrap_or(""),
        request.workspace_context.as_ref().map_or(0, |c| c.revision),
    )?;
    if let Some(control) = app
        .state::<ProviderCancellationManager>()
        .flags
        .lock()
        .ok()
        .and_then(|flags| flags.get(&request.session_id).cloned())
    {
        if let Some(pending) = control
            .efficiency_checkpoint
            .lock()
            .ok()
            .and_then(|c| c.clone())
        {
            if pending.task_id == current.task_id {
                current.progress_notice = pending.progress_notice;
                current.files = pending.files;
                if pending.workspace == current.workspace {
                    current.merge_earlier_verification(pending.verification);
                }
                current.repository_signals = pending.repository_signals;
                current.agent_assertions = pending.agent_assertions;
            }
        }
    }
    if request.plan.is_some() {
        current.plan = request.plan.clone();
    }
    current.validate()?;
    store.append_event_with_turn_id(
        session,
        SessionEventKind::TaskCheckpoint,
        "Task checkpoint saved",
        serde_json::to_value(&current)?,
        request
            .turn_id
            .as_deref()
            .and_then(|s| Uuid::parse_str(s).ok()),
    )?;
    Ok(Some(current))
}
pub(super) fn capability_schema(id: CapabilityId) -> Option<Value> {
    match id {
        CapabilityId::TaskCheckpoint => Some(
            json!({"type":"object","additionalProperties":false,"properties":{
                "section":{"type":"string","enum":["checkpoint","history"],"default":"checkpoint","description":"checkpoint reads or updates the current notes, and history reads earlier chat evidence."},
                "beforeEventId":{"type":"string","description":"When section is history, pass the previous page's beforeEventId to read older events."},
                "limit":{"type":"integer","minimum":1,"maximum":100,"description":"History events to return, from 1 to 100, default 20."},
                "notes":{"type":"object","additionalProperties":false,"description":"Replace this task's notes, or omit to read without changing them, since assertions do not certify verification.","properties":{
                    "decisions":{"type":"array","maxItems":32,"items":{"type":"string","maxLength":2000},"description":"Choices already made, one short line each."},
                    "attemptedApproaches":{"type":"array","maxItems":32,"items":{"type":"string","maxLength":2000},"description":"Approaches already tried, one short line each."},
                    "constraints":{"type":"array","maxItems":32,"items":{"type":"string","maxLength":2000},"description":"Limits the work must keep, one short line each."},
                    "acceptanceCriteria":{"type":"array","maxItems":32,"items":{"type":"string","maxLength":2000},"description":"Checks that define done, one short line each."},
                    "unresolvedQuestions":{"type":"array","maxItems":32,"items":{"type":"string","maxLength":2000},"description":"Questions still open, one short line each."}
                }},
                "offset":capability_output_budget::offset_schema(),
                "maxBytes":workspace_result_bytes_schema()
            }}),
        ),
        CapabilityId::WorkspaceOutline => Some(
            json!({"type":"object","additionalProperties":false,"properties":{
                "path":{"type":"string","description":"Workspace-relative directory to outline. Omit for the workspace root."},
                "depth":{"type":"integer","minimum":1,"maximum":8,"description":"Directory levels to include, from 1 to 8, default 2."},
                "offset":{"type":"integer","minimum":0,"description":"Pass nextOffset from the previous outline to continue the directory listing."},
                "limit":{"type":"integer","minimum":1,"maximum":100,"description":"Ranked paths to return, default 50."},
                "signals":{"type":"array","maxItems":100,"description":"Optional relevance hints from earlier search or navigation, or omit to rank the listing alone.","items":{"type":"object","properties":{
                    "path":{"type":"string","description":"Workspace-relative file this hint is about."},
                    "explicit":{"type":"boolean","description":"True when the user named this path."},
                    "searchMatches":{"type":"integer","minimum":0,"description":"How many search hits pointed at this path."},
                    "symbolMatches":{"type":"integer","minimum":0,"description":"How many symbol hits pointed at this path."},
                    "referenced":{"type":"boolean","description":"True when another file references this path."},
                    "test":{"type":"boolean","description":"True when this path is a test."},
                    "changed":{"type":"boolean","description":"True when this path has uncommitted changes."}
                }}},
                "maxBytes":workspace_result_bytes_schema()
            }}),
        ),
        _ => None,
    }
}
pub(super) fn execute(
    app: &tauri::AppHandle,
    bound: &BoundProviderCapabilityContext,
    request: &CapabilityRequest,
) -> anyhow::Result<(String, Value, Option<CapabilityResourceRef>)> {
    anyhow::ensure!(config().policies(),"Task-state and retrieval policies are experimental; enable Efficiency experiments in Usage settings");
    let _measure =
        timing::EfficiencyTimer::start(if request.capability_id == CapabilityId::TaskCheckpoint {
            timing::EfficiencyComponent::Checkpoint
        } else {
            timing::EfficiencyComponent::Retrieval
        });
    let session = Uuid::parse_str(&bound.session_id)?;
    if request.capability_id == CapabilityId::TaskCheckpoint {
        anyhow::ensure!(config().task_state, "Task-state policy is disabled");
        let store = open_store().map_err(anyhow::Error::msg)?;
        if request.arguments["section"] == "history" {
            let limit = capability_output_budget::page_limit(&request.arguments, 20, 100)?;
            let (history, more) = if let Some(before) = request.arguments["beforeEventId"].as_str()
            {
                let page = store.read_events_before(session, Uuid::parse_str(before)?, limit)?;
                (page.events, page.has_more_before)
            } else {
                let events = store.read_events(session)?;
                let start = events.len().saturating_sub(limit);
                (events[start..].to_vec(), start > 0)
            };
            let before = history.first().map(|e| e.id);
            let data = capability_output_budget::array_page(
                json!({"events":history,"hasMoreBefore":more,"beforeEventId":before}),
                "events",
                &request.arguments,
                20,
                100,
            )?;
            return Ok(("Read exact retained chat evidence".into(), data, None));
        }
        let mut record = checkpoint(
            &store,
            session,
            &bound.workspace_key,
            bound.workspace_context.revision,
        )?;
        if let Some(control) = app
            .state::<ProviderCancellationManager>()
            .flags
            .lock()
            .ok()
            .and_then(|f| f.get(&bound.session_id).cloned())
        {
            if let Some(pending) = control
                .efficiency_checkpoint
                .lock()
                .ok()
                .and_then(|c| c.clone())
            {
                if pending.task_id == record.task_id {
                    record.files = pending.files;
                    if pending.workspace == record.workspace {
                        record.merge_earlier_verification(pending.verification);
                    }
                    record.repository_signals = pending.repository_signals;
                    record.agent_assertions = pending.agent_assertions;
                }
            }
        }
        if let Some(notes) = request.arguments.get("notes") {
            let notes: AgentNotes = serde_json::from_value(notes.clone())?;
            notes.validate()?;
            record.unresolved_questions = notes.unresolved_questions.clone();
            record.agent_assertions = notes;
            record.validate()?;
            if let Some(control) = app
                .state::<ProviderCancellationManager>()
                .flags
                .lock()
                .ok()
                .and_then(|f| f.get(&bound.session_id).cloned())
            {
                if let Ok(mut pending) = control.efficiency_checkpoint.lock() {
                    *pending = Some(record.clone());
                }
            }

            store.append_event_with_turn_id(
                session,
                SessionEventKind::TaskCheckpoint,
                "Task checkpoint updated",
                serde_json::to_value(&record)?,
                request
                    .context
                    .turn_id
                    .as_deref()
                    .and_then(|s| Uuid::parse_str(s).ok()),
            )?;
        }
        revalidate_outputs(app, bound, &mut record);
        let data = capability_output_budget::text_result(
            json!({"taskId":record.task_id,"verified":record.verified,"revision":record.revision,"details":record.handoff()}),
            &[capability_output_budget::TextField {
                pointer: "/details",
                window: "detailsWindow",
                offset: "offset",
                tail: false,
            }],
            &request.arguments,
        )?;
        return Ok((
            "Read task state; agent assertions remain unverified".into(),
            data,
            None,
        ));
    }
    anyhow::ensure!(
        config().repository_retrieval,
        "Repository retrieval policy is disabled"
    );
    let mut list_args = request.arguments.clone();
    list_args["limit"] = json!(200);
    let (_, listing, _) = workspace_capability_list::execute(&bound.workspace, &list_args)?;
    let mut signals = request
        .arguments
        .get("signals")
        .cloned()
        .map(serde_json::from_value::<Vec<gyro_core::efficiency::retrieval::Candidate>>)
        .transpose()?
        .unwrap_or_default();
    anyhow::ensure!(signals.len() <= 100, "At most 100 relevance signals");
    let mut saved_signals = Vec::new();
    if let Ok(store) = open_store() {
        if let Ok(record) = checkpoint(
            &store,
            session,
            &bound.workspace_key,
            bound.workspace_context.revision,
        ) {
            saved_signals = record.repository_signals;
        }
    }
    let mut pending_signals = Vec::new();
    if let Some(control) = app
        .state::<ProviderCancellationManager>()
        .flags
        .lock()
        .ok()
        .and_then(|f| f.get(&bound.session_id).cloned())
    {
        if let Some(pending) = control
            .efficiency_checkpoint
            .lock()
            .ok()
            .and_then(|p| p.clone())
        {
            pending_signals = pending.repository_signals;
        }
    }
    // save_checkpoint copies pending signals onto the saved record and keeps
    // that copy in memory. Merge once so rank does not sum both.
    signals.extend(gyro_core::efficiency::retrieval::merge_repository_signals(
        &saved_signals,
        &pending_signals,
    ));
    signals.retain(|signal| signal.root_id.is_empty() || signal.root_id == bound.workspace_key);
    let listed_paths = listing["entries"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|entry| entry["path"].as_str())
        .filter(|path| !gyro_core::capability_path_is_sensitive(path));
    let mut candidates =
        gyro_core::efficiency::retrieval::outline_candidates(listed_paths, &signals);
    for signal in &signals {
        if signal.explicit
            && !candidates.iter().any(|c| c.path == signal.path)
            && !gyro_core::capability_path_is_sensitive(&signal.path)
            && gyro_core::security::assert_path_inside_workspace(
                &bound.workspace,
                Path::new(&signal.path),
            )
            .is_ok()
        {
            candidates.push(signal.clone());
        }
    }
    let limit = request.arguments["limit"].as_u64().unwrap_or(50).min(100) as usize;
    let ranked = gyro_core::efficiency::retrieval::rank(candidates, limit);
    Ok((
        "Read ranked repository outline; expand with search and code navigation".into(),
        json!({"workspace":bound.workspace_key,"revision":bound.workspace_context.revision,"entries":ranked,"nextOffset":listing["nextOffset"],"sourceHasMore":listing["hasMore"],"signalSource":"agent assertions","expandTools":["gyro_workspace_search","gyro_code_definition","gyro_code_references","gyro_code_symbols"]}),
        None,
    ))
}
fn revalidate_outputs(
    app: &tauri::AppHandle,
    bound: &BoundProviderCapabilityContext,
    record: &mut TaskCheckpoint,
) {
    // Copy only the buffers this checkpoint references. The snapshot can hold
    // unsaved text for every open buffer that fits in the evidence limit.
    let Ok((context_revision, buffers)) = with_ide_evidence(app, bound, |latest| {
        let buffers = record
            .files
            .iter()
            .filter(|file| file.root_id == bound.workspace_key)
            .filter_map(|file| {
                latest
                    .buffers
                    .iter()
                    .find(|buffer| buffer["path"] == file.path)
                    .map(|buffer| (file.path.clone(), buffer.clone()))
            })
            .collect::<std::collections::HashMap<String, Value>>();
        Ok((latest.revision, buffers))
    }) else {
        return;
    };
    for file in &mut record.files {
        if file.root_id != bound.workspace_key {
            file.availability = "other root; revalidate with rootId".into();
            continue;
        }
        let disk = gyro_core::security::assert_path_inside_workspace(
            &bound.workspace,
            Path::new(&file.path),
        )
        .ok()
        .and_then(|path| {
            let metadata = fs::metadata(&path).ok()?;
            if metadata.len() > MAX_WORKSPACE_FILE_EDIT_BYTES as u64 {
                return None;
            }
            fs::read(path).ok().map(|bytes| content_hash(&bytes))
        });
        let buffer = buffers.get(&file.path);
        let content = if file.dirty {
            buffer
                .and_then(|b| b["content"].as_str())
                .map(|text| content_hash(text.as_bytes()))
        } else {
            disk.clone()
        };
        let dirty = buffer.and_then(|b| b["dirty"].as_bool()).unwrap_or(false);
        file.availability = if gyro_core::efficiency::retrieval::fresh(
            file,
            &bound.workspace_key,
            context_revision,
            content.as_deref(),
            disk.as_deref(),
            dirty,
        ) {
            "current"
        } else {
            "stale or unavailable; reread the file"
        }
        .into();
    }

    for evidence in &mut record.verification {
        evidence.availability = if evidence.output_id.as_deref().is_some_and(|id| {
            app.state::<CapabilityIdeEvidenceManager>()
                .task_outputs
                .get(&bound.workspace_key, Some(&bound.session_id), id)
                .is_some()
        }) {
            if evidence.source_truncated {
                "source-truncated"
            } else {
                "retained"
            }
        } else {
            "output unavailable; rerun if current verification is required"
        }
        .into();
    }
}
fn collect_signals(
    value: &Value,
    id: CapabilityId,
    root_id: &str,
    signals: &mut Vec<gyro_core::efficiency::retrieval::Candidate>,
) {
    if let Some(path) = value.get("path").and_then(Value::as_str) {
        if gyro_core::normalize_capability_relative_path(path).is_ok()
            && !gyro_core::capability_path_is_sensitive(path)
        {
            let signal = gyro_core::efficiency::retrieval::Candidate {
                path: path.into(),
                root_id: root_id.into(),
                search_matches: if id == CapabilityId::WorkspaceSearch {
                    1
                } else {
                    0
                },
                symbol_matches: if id == CapabilityId::CodeSymbols {
                    1
                } else {
                    0
                },
                changed: id == CapabilityId::WorkspaceGitStatus,
                referenced: matches!(
                    id,
                    CapabilityId::CodeDefinition | CapabilityId::CodeReferences
                ),
                ..Default::default()
            };
            signals.push(signal);
        }
    }
    if let Some(a) = value.as_array() {
        for v in a {
            collect_signals(v, id, root_id, signals);
        }
    }
    if let Some(o) = value.as_object() {
        for v in o.values().filter(|v| v.is_array() || v.is_object()) {
            collect_signals(v, id, root_id, signals);
        }
    }
    if signals.len() > 100 {
        signals.drain(..signals.len() - 100);
    }
}

pub(super) fn observe(
    app: &tauri::AppHandle,
    request: &CapabilityRequest,
    response: &mut CapabilityResponse,
    cfg: &gyro_core::efficiency::Config,
) {
    let recovery = cfg.checkpoint_recovery_for(&request.context.provider_id)
        && response.result.as_ref().is_some_and(|result| {
            result.data["contentHash"].is_string()
                || (matches!(
                    request.capability_id,
                    CapabilityId::WorkspaceRunTask
                        | CapabilityId::WorkspaceRunTest
                        | CapabilityId::WorkspaceRunCommand
                        | CapabilityId::TerminalWait
                ) && result.data["exitCode"].is_number())
        });
    let checkpoints = response.result.is_some()
        && (recovery || (cfg.policies() && (cfg.task_state || cfg.repository_retrieval)));
    let progress = cfg.progress_active()
        && (response.result.is_some()
            || is_repeatable_read_failure(request.capability_id, response));
    if !(checkpoints || progress) {
        return;
    }
    let control = app
        .state::<ProviderCancellationManager>()
        .flags
        .lock()
        .ok()
        .and_then(|flags| flags.get(&request.context.session_id).cloned());
    let Some(control) =
        control.filter(|control| control.approval_nonce == request.context.run_nonce)
    else {
        return;
    };
    let progress = progress && !control.cancellation.is_cancelled();
    let bound = control
        .capability_context
        .lock()
        .ok()
        .and_then(|context| context.clone());
    let Some(bound) = bound.filter(|bound| bound.turn_id == request.context.turn_id) else {
        return;
    };
    if checkpoints {
        let _measure = timing::EfficiencyTimer::start(timing::EfficiencyComponent::Checkpoint);
        if let Some(result) = response.result.as_ref() {
            if let Ok(store) = open_store() {
                if let Ok(session) = Uuid::parse_str(&bound.session_id) {
                    if let Ok(mut record) = checkpoint(
                        &store,
                        session,
                        &bound.workspace_key,
                        bound.workspace_context.revision,
                    ) {
                        let mut pending = control.efficiency_checkpoint.lock().ok();
                        if let Some(previous) = pending.as_deref().and_then(Option::as_ref) {
                            if previous.task_id == record.task_id
                                && previous.workspace == record.workspace
                            {
                                record = previous.clone();
                            }
                        }
                        let signals_changed = matches!(
                            request.capability_id,
                            CapabilityId::WorkspaceSearch
                                | CapabilityId::CodeDefinition
                                | CapabilityId::CodeReferences
                                | CapabilityId::CodeSymbols
                                | CapabilityId::WorkspaceGitStatus
                        );
                        if signals_changed {
                            collect_signals(
                                &result.data,
                                request.capability_id,
                                &bound.workspace_key,
                                &mut record.repository_signals,
                            );
                        }
                        if let Some(path) = result.data["path"].as_str() {
                            if let Some(hash) = result.data["contentHash"].as_str() {
                                record
                                    .files
                                    .retain(|f| f.path != path || f.root_id != bound.workspace_key);
                                record.files.push(FileEvidence {
                                    availability: "revalidate".into(),
                                    path: path.into(),
                                    root_id: bound.workspace_key.clone(),
                                    content_hash: Some(hash.into()),
                                    disk_hash: result.data["diskHash"].as_str().map(str::to_owned),
                                    dirty: result.data["dirty"].as_bool().unwrap_or(false),
                                    revision: bound.workspace_context.revision,
                                });
                                if record.files.len() > 64 {
                                    record.files.remove(0);
                                }
                            }
                        }
                        let verification =
                            VerificationEvidence::workspace_task(result).or_else(|| {
                                (recovery && result.data["exitCode"].is_number()).then(|| {
                                    let output_id = result.data["id"]
                                        .as_str()
                                        .map(str::to_owned)
                                        .or_else(|| {
                                            result
                                                .resource
                                                .as_ref()
                                                .map(|resource| resource.id.clone())
                                        });
                                    VerificationEvidence {
                                        event_id: request.context.call_id,
                                        output_id,
                                        outcome: json!({
                                            "status": result.data["status"],
                                            "exitCode": result.data["exitCode"],
                                            "evidence": result.data["evidenceSummary"],
                                        }),
                                        source_truncated: result.data["sourceTruncated"]
                                            .as_bool()
                                            .unwrap_or(false),
                                        availability: "revalidate".into(),
                                    }
                                })
                            });
                        let verification_changed = verification.is_some();
                        if let Some(verification) = verification {
                            record.add_verification(verification);
                        }
                        if (signals_changed
                            || result.data.get("contentHash").is_some()
                            || verification_changed)
                            && record.validate().is_ok()
                        {
                            if let Some(slot) = pending.as_deref_mut() {
                                *slot = Some(record);
                            }
                        }
                    }
                }
            }
        }
    }
    if !progress {
        return;
    }
    let _measure = timing::EfficiencyTimer::start(timing::EfficiencyComponent::Progress);
    let state = json!({"turnId":bound.turn_id,"workspace":bound.workspace_key,"rootRevision":bound.workspace_identity_revision,"revision":bound.workspace_context.revision});
    let decision = control
        .efficiency_progress
        .lock()
        .ok()
        .map(|mut d| {
            d.observe_capability(request.capability_id, &request.arguments, &state, response)
        })
        .unwrap_or(Decision::Continue);
    let failed_file_read = matches!(
        request.capability_id,
        CapabilityId::WorkspaceRead
            | CapabilityId::WorkspaceReadRange
            | CapabilityId::WorkspaceReadEditor
    ) && is_repeatable_read_failure(request.capability_id, response);
    if let Some(message) = decision.notice(failed_file_read) {
        if let Ok(store) = open_store() {
            if let Ok(session) = Uuid::parse_str(&bound.session_id) {
                if let Ok(mut record) = checkpoint(
                    &store,
                    session,
                    &bound.workspace_key,
                    bound.workspace_context.revision,
                ) {
                    record.progress_notice = Some(
                        json!({"capability":request.capability_id,"lastCallId":request.context.call_id,"repeatCount":if decision==Decision::Correct{3}else{6},"observedAt":chrono::Utc::now(),"contextRevision":bound.workspace_context.revision,"action":if decision==Decision::Correct{"change-approach"}else{"pause-and-review"}}),
                    );
                    if let Ok(mut pending) = control.efficiency_checkpoint.lock() {
                        if let Some(old) = pending.as_mut() {
                            old.progress_notice = record.progress_notice.clone();
                        } else {
                            *pending = Some(record.clone());
                        }
                    }
                    if record.validate().is_ok() {
                        let _ = store.append_event_with_turn_id(
                            session,
                            SessionEventKind::TaskCheckpoint,
                            "Repeated-work checkpoint",
                            serde_json::to_value(record).unwrap_or(Value::Null),
                            request
                                .context
                                .turn_id
                                .as_deref()
                                .and_then(|s| Uuid::parse_str(s).ok()),
                        );
                    }
                }
            }
        }
        append_progress_notice(response, decision, message);
        if let Ok(request) = control.request.lock() {
            if let Some(request) = request
                .as_ref()
                .filter(|request| request.turn_id == bound.turn_id)
            {
                let activity = ProviderActivity {
                    id: format!("efficiency-progress-{}", Uuid::new_v4()),
                    kind: "context".into(),
                    label: if decision == Decision::Pause {
                        "Paused repeated work"
                    } else {
                        "Repeated work detected"
                    }
                    .into(),
                    detail: Some(message.into()),
                    file_counts: None,
                    note: None,
                    status: "done".into(),
                };
                emit_provider_activity_event(app, request, &activity, None);
                if let Ok(store) = open_store() {
                    let _ = save_checkpoint(app, &store, request);
                }
            }
        }
        if decision == Decision::Pause {
            let manager = app.state::<ProviderCancellationManager>();
            let Ok(flags) = manager.flags.lock() else {
                return;
            };
            if flags
                .get(&bound.session_id)
                .is_some_and(|active| Arc::ptr_eq(active, &control))
            {
                let Ok(context) = control.capability_context.lock() else {
                    return;
                };
                if context
                    .as_ref()
                    .is_some_and(|current| current.turn_id == bound.turn_id)
                {
                    if let Ok(mut reason) = control.stop_reason.lock() {
                        reason.get_or_insert(ProviderStopReason::NoProgress);
                    }
                    control.cancellation.cancel();
                }
            }
        }
    }
}

fn append_progress_notice(response: &mut CapabilityResponse, decision: Decision, message: &str) {
    if let Some(result) = response.result.as_mut() {
        result.data["progressNotice"] = json!(message);
        result.data["progressAction"] = json!(if decision == Decision::Correct {
            "correct"
        } else {
            "pause"
        });
    } else if let Some(error) = response.error.as_mut() {
        error.progress_action = Some(decision);
        error.message =
            gyro_core::sanitize_capability_summary(&format!("{message}\n{}", error.message));
    }
}

#[test]
fn failed_read_notice_reaches_api_and_native_tool_consumers() {
    let mut response = CapabilityResponse::failed(
        "test",
        Uuid::new_v4(),
        "execution-failed",
        "No file at src/missing.rs",
    );
    let notice = Decision::Correct.notice(true).unwrap();
    append_progress_notice(&mut response, Decision::Correct, notice);
    let api: Value = serde_json::from_str(
        &gyro_core::provider_runtime::tool_batch::model_response_text(&response).unwrap(),
    )
    .unwrap();
    let temp = tempfile::tempdir().unwrap();
    let mcp = crate::capabilities::mcp_server::capability_mcp_response(
        &GyroPaths::from_base_dir(temp.path().to_path_buf()),
        response,
        false,
    )
    .unwrap();
    assert_eq!(api["status"], "failed");
    assert_eq!(mcp["isError"], true);
    let native: Value = serde_json::from_str(mcp["content"][0]["text"].as_str().unwrap()).unwrap();
    for reply in [api, native] {
        assert_eq!(reply["error"]["code"], "execution-failed");
        assert_eq!(reply["error"]["progressAction"], "correct");
        assert_eq!(
            reply["error"]["message"],
            format!("{notice}\nNo file at src/missing.rs")
        );
    }
}

pub(crate) use gyro_core::provider_runtime::support::efficiency_config as config;

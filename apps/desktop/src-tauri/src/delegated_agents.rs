//! Gyro-owned asynchronous delegation. Provider threads never own child lifetime.
use crate::{
    agent_reports,
    app::limits::PROVIDER_CAPABILITY_EVENT,
    capabilities::{
        access::{capability_argument_string, narrower_capability_access},
        bridge::active_provider_capability_context,
    },
    capability_workspace_helpers::workspace_result_bytes_schema,
    efficiency, provider_reliability,
    providers::{
        chat_types::{ChatMode, ProviderChatRequest, ProviderChatResponse},
        markers::GYRO_AGENT_UPDATE_MARKER,
        run::run_provider_chat_blocking,
        session_lifecycle::ProviderSessionLease,
        streaming::{provider_chat_cancelled, provider_stop_message},
    },
    session_browser,
    state::{
        managers::ProviderCancellationManager,
        provider_run::{
            BoundProviderCapabilityContext, ProviderRunControl, PROVIDER_INTERRUPTED_MARKER,
        },
    },
    stores::{open_store, to_string},
    subagent_capability,
};
use chrono::Utc;
use gyro_core::{
    CapabilityAccess, CapabilityId, CapabilityPolicySnapshot, CapabilityRequest,
    CapabilityResourceRef, CapabilityRunMode, CreateSessionContext, GyroConfig, Session,
    SessionEvent, SessionEventKind, SessionOrigin, SessionStore, UsageOrigin, UsageTokens,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, VecDeque},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::{Emitter, Manager};
use uuid::Uuid;

const EVENT: &str = "gyro://subagent-event";
const MAX_TASK_CHARS: usize = 16_000;
const MAX_AUTOMATIC_CONTINUATIONS: u8 = 2;
const INCOMPLETE_TASK_NOTICE: &str = "The sub-agent reports unfinished work.";
const UNCONFIRMED_TASK_NOTICE: &str = "The sub-agent did not confirm task completion.";

/// Delegation spends additional model calls. Reasoning depth alone at High or
/// XHigh does not opt in; the active user request may explicitly opt in or out.
pub(super) fn request_allows_delegation(request: &ProviderChatRequest) -> bool {
    if request.mode == ChatMode::Council {
        return false;
    }
    match delegation_intent(&request.message) {
        Some(allowed) => allowed,
        None => efficiency::config().parallel_agents,
    }
}

fn delegation_intent(message: &str) -> Option<bool> {
    let mut requested = false;
    let mut fenced = false;
    let instructions = message
        .lines()
        .filter(|line| {
            let line = line.trim();
            if line.starts_with("```") || line.starts_with("~~~") {
                fenced = !fenced;
                return false;
            }
            !fenced && !line.starts_with(['>', '"', '\''])
        })
        .collect::<Vec<_>>()
        .join("\n");
    for sentence in instructions.split(['\n', '.', ';', '?']) {
        let normalized = sentence
            .chars()
            .flat_map(char::to_lowercase)
            .map(|character| {
                if character.is_alphanumeric() {
                    character
                } else {
                    ' '
                }
            })
            .collect::<String>();
        let words = normalized.split_whitespace().collect::<Vec<_>>();
        for (noun, word) in words.iter().enumerate() {
            let agent = matches!(*word, "subagent" | "subagents")
                || (*word == "sub"
                    && words
                        .get(noun + 1)
                        .is_some_and(|word| matches!(*word, "agent" | "agents")))
                || (*word == "parallel" && words.get(noun + 1) == Some(&"agents"));
            if !agent {
                continue;
            }
            // Opt-outs do not require a delegation verb ("No subagents",
            // "Implement without subagents"). They override expensive effort.
            let prefix = &words[..noun];
            if prefix.iter().any(|word| {
                matches!(
                    *word,
                    "no" | "not" | "dont" | "never" | "without" | "cannot"
                )
            }) || prefix.windows(2).any(|words| words == ["don", "t"])
                || words.windows(2).any(|words| words == ["only", "when"])
                || words.contains(&"unless")
            {
                return Some(false);
            }
            let noun_end = noun
                + if matches!(*word, "sub" | "parallel") {
                    2
                } else {
                    1
                };
            // An agent must be the object of the request, not an adjective in
            // "subagent status/events/tests" or a reported tool name.
            if words
                .get(noun_end)
                .is_some_and(|word| !matches!(*word, "to" | "for" | "on" | "and" | "please"))
            {
                continue;
            }
            let Some(action) = (noun.saturating_sub(8)..noun).rev().find(|index| {
                matches!(
                    words[*index],
                    "use" | "using" | "spawn" | "start" | "launch" | "delegate" | "assign" | "run"
                )
            }) else {
                continue;
            };
            let lead = if words.starts_with(&["can", "you", "please"])
                || words.starts_with(&["could", "you", "please"])
            {
                3
            } else if words.starts_with(&["can", "you"]) || words.starts_with(&["could", "you"]) {
                2
            } else if words.starts_with(&["i", "want", "you", "to"]) {
                4
            } else if words.starts_with(&["i", "want", "to"]) {
                3
            } else if words.starts_with(&["please"]) {
                1
            } else {
                0
            };
            let modifiers = |word: &&str| {
                word.parse::<u16>().is_ok()
                    || matches!(
                        *word,
                        "a" | "an"
                            | "one"
                            | "two"
                            | "three"
                            | "four"
                            | "five"
                            | "six"
                            | "several"
                            | "some"
                            | "multiple"
                            | "additional"
                            | "new"
                            | "parallel"
                    )
            };
            let object = if matches!(words[action], "delegate" | "assign") {
                // "Delegate the parser review to a sub-agent".
                (action + 1..noun)
                    .rev()
                    .find(|index| words[*index] == "to")
                    .is_some_and(|to| words[to + 1..noun].iter().all(modifiers))
            } else {
                words[action + 1..noun].iter().all(modifiers)
            };
            let direct = action == lead
                || (words[action] == "using"
                    && words.get(lead).is_some_and(|word| {
                        matches!(
                            *word,
                            "implement"
                                | "build"
                                | "fix"
                                | "review"
                                | "audit"
                                | "investigate"
                                | "research"
                                | "check"
                                | "analyze"
                                | "analyse"
                                | "test"
                                | "create"
                                | "refactor"
                                | "update"
                        )
                    }));
            requested |= object && direct;
        }
    }
    requested.then_some(true)
}

pub(super) fn prompt_guidance(request: &ProviderChatRequest, resumed: bool) -> &'static str {
    let child = delegation_session(&request.session_id)
        .is_some_and(|session| session.parent_session_id.is_some());
    prompt_guidance_for_role(request, resumed, child)
}

fn prompt_guidance_for_role(
    request: &ProviderChatRequest,
    resumed: bool,
    child: bool,
) -> &'static str {
    if child || !request_allows_delegation(request) {
        "This turn runs with one agent. Do not launch or message sub-agents, call gyro_research_run for new research, or use provider-native delegation. Complete the task yourself with the available tools. You may wait for or stop existing children and read their results."
    } else if resumed {
        "Delegate only when task complexity warrants another model call, through Gyro's gyro_agent_spawn/wait/send/stop tools. Give self-contained tasks and file ownership; children share the workspace, inherit this model and permissions, cannot delegate, and are read-only in Plan mode. Wait for all children and incorporate their reports before replying."
    } else {
        "Parallel delegation: delegate only when task complexity warrants another model call, using Gyro's gyro_agent_spawn/wait/send/stop tools, not provider-native delegation. Give each child a self-contained task and clear file ownership in the shared workspace. Children inherit this model and this chat's permissions, cannot delegate, and Plan-mode children are read-only. Wait for all children and incorporate their reports before your final response."
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct AgentSnapshot {
    pub agent_id: String,
    pub parent_session_id: String,
    pub parent_turn_id: Option<String>,
    pub name: String,
    pub task: String,
    pub provider_id: String,
    pub model_id: Option<String>,
    pub read_only: bool,
    pub status: String,
    pub created_at: String,
    pub updated_at: String,
    pub started_at: Option<String>,
    pub elapsed_ms: u64,
    pub tokens: Option<UsageTokens>,
    pub run_id: String,
    pub summary: Option<String>,
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub queued_followups: usize,
}

fn is_zero(value: &usize) -> bool {
    *value == 0
}

impl AgentSnapshot {
    fn touch(&mut self, now: chrono::DateTime<Utc>) {
        // The renderer compares millisecond timestamps. Keep lifecycle
        // revisions ordered even when two transitions happen in one tick.
        let next = chrono::DateTime::parse_from_rfc3339(&self.updated_at)
            .ok()
            .and_then(|previous| {
                previous
                    .with_timezone(&Utc)
                    .checked_add_signed(chrono::Duration::milliseconds(1))
            })
            .map_or(now, |previous| previous.max(now));
        self.updated_at = next.to_rfc3339();
    }
}

struct AgentEntry {
    snapshot: AgentSnapshot,
    request: ProviderChatRequest,
    ceiling: CapabilityPolicySnapshot,
    previous_tokens: Option<UsageTokens>,
    pending: VecDeque<Followup>,
    approval_waits: usize,
    continuations: u8,
    delivered: bool,
}

struct Followup {
    task: String,
    policy: CapabilityPolicySnapshot,
    full_access: bool,
    require_command_approval: bool,
    require_file_edit_approval: bool,
}

impl Followup {
    fn new(task: String, parent: &ProviderChatRequest, policy: &CapabilityPolicySnapshot) -> Self {
        Self {
            task,
            policy: policy.clone(),
            full_access: parent.full_access && policy.mode == CapabilityRunMode::Normal,
            require_command_approval: parent.require_command_approval,
            require_file_edit_approval: parent.require_file_edit_approval,
        }
    }
}

#[derive(Default)]
pub(super) struct AgentManager {
    entries: Mutex<HashMap<String, AgentEntry>>,
    changed: std::sync::Condvar,
}

fn is_live(status: &str) -> bool {
    matches!(status, "running" | "waiting" | "stopping")
}

/// One approval can settle while another tool is still waiting. Each guard is
/// scoped to its invocation so a late decision cannot change a later run.
pub(crate) struct ApprovalWait<'a> {
    app: &'a tauri::AppHandle,
    agent_id: String,
    run_id: String,
}

impl<'a> ApprovalWait<'a> {
    pub(crate) fn start(
        app: &'a tauri::AppHandle,
        agent_id: Uuid,
        turn_id: Option<Uuid>,
    ) -> Option<Self> {
        let guard = Self {
            app,
            agent_id: agent_id.to_string(),
            run_id: turn_id?.to_string(),
        };
        guard.update(true).then_some(guard)
    }

    fn update(&self, entering: bool) -> bool {
        let Some(manager) = self.app.try_state::<AgentManager>() else {
            return false;
        };
        let snapshot = {
            let Ok(mut entries) = manager.entries.lock() else {
                return false;
            };
            let Some(entry) = entries.get_mut(&self.agent_id) else {
                return false;
            };
            let Some(changed) = update_approval_wait(entry, &self.run_id, entering) else {
                return false;
            };
            changed.then(|| entry.snapshot.clone())
        };
        if let Some(snapshot) = snapshot {
            if let Err(error) = publish(self.app, &snapshot, true) {
                eprintln!("could not persist sub-agent approval state: {error}");
            }
        }
        true
    }
}

impl Drop for ApprovalWait<'_> {
    fn drop(&mut self) {
        self.update(false);
    }
}

fn update_approval_wait(entry: &mut AgentEntry, run_id: &str, entering: bool) -> Option<bool> {
    if entry.snapshot.run_id != run_id
        || !matches!(entry.snapshot.status.as_str(), "running" | "waiting")
    {
        return None;
    }
    entry.approval_waits = if entering {
        entry.approval_waits.saturating_add(1)
    } else {
        entry.approval_waits.saturating_sub(1)
    };
    let status = if entry.approval_waits > 0 {
        "waiting"
    } else {
        "running"
    };
    if status == entry.snapshot.status {
        return Some(false);
    }
    entry.snapshot.status = status.into();
    entry.snapshot.touch(Utc::now());
    Some(true)
}

fn owned(entry: &AgentSnapshot, parent: &str) -> anyhow::Result<()> {
    if entry.parent_session_id != parent {
        anyhow::bail!("this agent belongs to another chat");
    }
    Ok(())
}

pub(super) fn validate_caller(
    store: &SessionStore,
    bound: &BoundProviderCapabilityContext,
    id: CapabilityId,
) -> anyhow::Result<()> {
    if matches!(
        id,
        CapabilityId::AgentSpawn | CapabilityId::AgentSend | CapabilityId::ResearchRun
    ) {
        let session = store
            .get_session(Uuid::parse_str(&bound.session_id)?)?
            .ok_or_else(|| anyhow::anyhow!("owning chat no longer exists"))?;
        if session.parent_session_id.is_some() {
            anyhow::bail!("sub-agents cannot delegate or launch other agents");
        }
        if !bound.allow_delegation {
            anyhow::bail!("this turn runs with one agent; enable parallel agents in Efficiency settings, or explicitly request sub-agents in your message");
        }
    }
    Ok(())
}

fn task_text(value: &str) -> anyhow::Result<String> {
    let text = value.trim();
    if text.is_empty() || text.chars().count() > MAX_TASK_CHARS {
        anyhow::bail!(
            "agent tasks must contain 1–{MAX_TASK_CHARS} characters. Nothing was assigned. Pass a task inside that length."
        );
    }
    Ok(gyro_core::security::redact_secrets(text))
}

fn validate_agent_name(name: &str) -> anyhow::Result<()> {
    if name.is_empty() || name.chars().count() > 60 {
        anyhow::bail!(
            "agent name must contain 1–60 characters. Nothing was spawned. Pass a name of 1–60 characters."
        );
    }
    Ok(())
}

fn validate_wait_count(count: usize) -> anyhow::Result<()> {
    if count == 0 || count > 32 {
        anyhow::bail!(
            "wait requires 1–32 agent IDs. Nothing was waited. Pass between 1 and 32 ids."
        );
    }
    Ok(())
}

fn persist_snapshot(
    store: &SessionStore,
    snapshot: &AgentSnapshot,
) -> anyhow::Result<SessionEvent> {
    store.append_event_with_turn_id(
        Uuid::parse_str(&snapshot.parent_session_id)?,
        SessionEventKind::SystemEvent,
        format!("{}: {}", snapshot.name, snapshot.status),
        json!({"kind": "subagent-state", "agent": snapshot}),
        snapshot
            .parent_turn_id
            .as_deref()
            .map(Uuid::parse_str)
            .transpose()?,
    )
}

fn publish(app: &tauri::AppHandle, snapshot: &AgentSnapshot, persist: bool) -> anyhow::Result<()> {
    if persist {
        // The in-memory transition has already happened. Wake waiters and
        // deliver it even if the disk write fails.
        app.state::<AgentManager>().changed.notify_all();
    }
    let _ = app.emit(EVENT, snapshot);
    if persist {
        let store = open_store().map_err(anyhow::Error::msg)?;
        let event = persist_snapshot(&store, snapshot)?;
        let _ = app.emit(PROVIDER_CAPABILITY_EVENT, event);
        // A child may settle after the parent answer or after reopening the
        // chat. Publish the durable task total so both surfaces see the revision.
        if let Some(turn) = (!is_live(&snapshot.status))
            .then_some(snapshot)
            .and_then(|snapshot| snapshot.parent_turn_id.as_deref())
            .and_then(|id| Uuid::parse_str(id).ok())
        {
            let parent = Uuid::parse_str(&snapshot.parent_session_id)?;
            if let Ok(Some(tokens)) = store.task_usage_tokens(parent, turn) {
                if let Ok(receipt) = store.append_event_with_turn_id(parent, SessionEventKind::SystemEvent, "",
                    json!({"kind": "provider-turn-tokens", "accountingVersion": 1, "turnTokens": tokens}), Some(turn)) {
                    let _ = app.emit(PROVIDER_CAPABILITY_EVENT, receipt);
                }
            }
        }
    }
    Ok(())
}

fn active_parent_request(
    app: &tauri::AppHandle,
    bound: &BoundProviderCapabilityContext,
) -> anyhow::Result<(ProviderChatRequest, Arc<ProviderRunControl>)> {
    let control = app
        .state::<ProviderCancellationManager>()
        .flags
        .lock()
        .map_err(|_| anyhow::anyhow!("run state unavailable"))?
        .get(&bound.session_id)
        .cloned()
        .ok_or_else(|| anyhow::anyhow!("parent turn is no longer running"))?;
    anyhow::ensure!(
        !control.cancellation.is_cancelled(),
        "parent turn was stopped"
    );
    let mut request = control
        .request
        .lock()
        .map_err(|_| anyhow::anyhow!("run request unavailable"))?
        .clone()
        .ok_or_else(|| anyhow::anyhow!("parent has no active request"))?;
    anyhow::ensure!(request.turn_id == bound.turn_id, "parent turn changed");
    if control.live_access.get().is_some() {
        let config = crate::chat_permissions::for_active_turn(
            app,
            &bound.session_id,
            crate::app::config::load_config_blocking().map_err(anyhow::Error::msg)?,
        );
        request.full_access = config.full_access;
        request.require_command_approval = config.require_command_approval;
        request.require_file_edit_approval = config.require_file_edit_approval;
    }
    Ok((request, control))
}

pub(super) fn spawn(
    app: &tauri::AppHandle,
    bound: &BoundProviderCapabilityContext,
    name: &str,
    task: &str,
) -> anyhow::Result<AgentSnapshot> {
    spawn_with_runtime(app, bound, name, task, None)
}

pub(super) fn spawn_with_runtime(
    app: &tauri::AppHandle,
    bound: &BoundProviderCapabilityContext,
    name: &str,
    task: &str,
    runtime: Option<Duration>,
) -> anyhow::Result<AgentSnapshot> {
    let store = open_store().map_err(anyhow::Error::msg)?;
    validate_caller(&store, bound, CapabilityId::AgentSpawn)?;
    let parent = store
        .get_session(Uuid::parse_str(&bound.session_id)?)?
        .ok_or_else(|| anyhow::anyhow!("parent chat disappeared"))?;
    let (parent_request, parent_control) = active_parent_request(app, bound)?;
    let task = task_text(task)?;
    let name = gyro_core::sanitize_capability_summary(name.trim());
    validate_agent_name(&name)?;
    let mut request = parent_request.clone();
    let config = GyroConfig::load(store.paths()).ok();
    let worker_resolution = resolve_worker_target(config.as_ref(), &parent_request);
    request.provider_id = worker_resolution.provider_id.clone();
    request.provider_label = worker_resolution.provider_label.clone();
    request.model_id = worker_resolution.model_id.clone();
    request.model_label = worker_resolution.model_label.clone();
    request.reasoning_effort = worker_resolution.reasoning_effort.clone();
    request.fast_mode = worker_resolution.fast_mode;
    let read_only = inherit_parent_permissions(&mut request, &parent_request, &bound.policy);
    let child = store.create_subagent_session(
        &parent.workspace_path,
        SessionOrigin::Desktop,
        &name,
        CreateSessionContext {
            workspace_mode: parent.workspace_mode,
            branch: parent.branch.clone(),
            worktree_name: parent.worktree_name.clone(),
            provider_id: Some(request.provider_id.clone()),
            provider_label: request.provider_label.clone(),
            model_id: request.model_id.clone(),
            model_label: request.model_label.clone(),
            reasoning_effort: request.reasoning_effort.clone(),
        },
        parent.id,
    )?;
    let roots = parent
        .workspace_identity
        .roots
        .iter()
        .map(|root| root.path.clone())
        .collect::<Vec<_>>();
    if let Err(error) = store.set_workspace_identity(child.id, &roots, &parent.workspace_path) {
        let _ = store.delete_session(child.id);
        return Err(error);
    }
    if let Err(error) = store.append_event(
        child.id,
        SessionEventKind::SystemEvent,
        "Delegation authority inherited",
        json!({
            "kind": "subagent-authority", "policy": bound.policy,
            "fullAccess": request.full_access,
            "requireCommandApproval": request.require_command_approval,
            "requireFileEditApproval": request.require_file_edit_approval,
            "fastMode": request.fast_mode,
        }),
    ) {
        let _ = store.delete_session(child.id);
        return Err(error);
    }
    if let Some((event_kind, summary)) = worker_resolution.audit_notice {
        let _ = store.append_event(
            child.id,
            SessionEventKind::SystemEvent,
            summary,
            json!({
                "kind": event_kind,
                "providerId": request.provider_id,
                "modelId": request.model_id,
                "reasoningEffort": request.reasoning_effort,
                "fastMode": request.fast_mode,
            }),
        );
    }
    let id = child.id.to_string();
    let control = match subagent_capability::ChildRunControl::claim(
        app,
        &id,
        &bound.session_id,
        &parent_control,
        runtime,
    ) {
        Ok(control) => control,
        Err(error) => {
            let _ = store.delete_session(child.id);
            return Err(error);
        }
    };
    let now = Utc::now().to_rfc3339();
    request.session_id = id.clone();
    request.turn_id = Some(Uuid::new_v4().to_string());
    prepare_child_request(&mut request, &task, read_only);
    let snapshot = AgentSnapshot {
        agent_id: id.clone(),
        parent_session_id: bound.session_id.clone(),
        parent_turn_id: bound.turn_id.clone(),
        name,
        task,
        provider_id: request.provider_id.clone(),
        model_id: request.model_id.clone(),
        read_only,
        status: "running".into(),
        created_at: now.clone(),
        updated_at: now.clone(),
        started_at: Some(now),
        elapsed_ms: 0,
        tokens: None,
        run_id: request.turn_id.clone().unwrap(),
        summary: None,
        error: None,
        queued_followups: 0,
    };
    let event = match persist_snapshot(&store, &snapshot) {
        Ok(event) => event,
        Err(error) => {
            drop(control);
            let _ = store.delete_session(child.id);
            return Err(error);
        }
    };
    let manager = app.state::<AgentManager>();
    {
        let mut entries = match manager.entries.lock() {
            Ok(entries) => entries,
            Err(_) => {
                drop(control);
                let _ = store.delete_session(child.id);
                anyhow::bail!("agent state unavailable");
            }
        };
        entries.insert(
            id.clone(),
            AgentEntry {
                snapshot: snapshot.clone(),
                request,
                ceiling: bound.policy.clone(),
                previous_tokens: None,
                pending: VecDeque::new(),
                approval_waits: 0,
                continuations: 0,
                delivered: false,
            },
        );
    }
    let _ = app.emit(PROVIDER_CAPABILITY_EVENT, event);
    let _ = app.emit(EVENT, &snapshot);
    start_worker(app.clone(), id, control)?;
    Ok(snapshot)
}

/// Resolved provider/model/effort/speed for a delegated worker subagent.
struct WorkerTargetResolution {
    provider_id: String,
    provider_label: Option<String>,
    model_id: Option<String>,
    model_label: Option<String>,
    reasoning_effort: Option<String>,
    fast_mode: Option<bool>,
    audit_notice: Option<(&'static str, String)>,
}

fn resolve_worker_target(
    config: Option<&GyroConfig>,
    parent: &ProviderChatRequest,
) -> WorkerTargetResolution {
    let fallback = |notice: Option<(&'static str, String)>| WorkerTargetResolution {
        provider_id: parent.provider_id.clone(),
        provider_label: parent.provider_label.clone(),
        model_id: parent.model_id.clone(),
        model_label: parent.model_label.clone(),
        reasoning_effort: parent.reasoning_effort.clone(),
        fast_mode: parent.fast_mode,
        audit_notice: notice,
    };
    let Some(config) = config else {
        return fallback(None);
    };
    let Some(target) = config.model_roles.workers.as_ref() else {
        return fallback(None);
    };
    let Some(provider) = config
        .model_providers
        .iter()
        .find(|item| item.id == target.provider_id && item.enabled)
    else {
        return fallback(Some((
            "subagent-role-fallback",
            format!(
                "Workers role provider '{}' is unavailable; using Orchestrator model.",
                target.provider_id
            ),
        )));
    };
    if !gyro_core::provider_capability_support_with_kind(&provider.id, provider.kind.as_deref())
        .available
    {
        return fallback(Some((
            "subagent-role-fallback",
            format!(
                "Workers role provider '{}' does not support Gyro tool execution; using Orchestrator model.",
                provider.display_name
            ),
        )));
    }
    let model_id = target
        .model_id
        .clone()
        .or_else(|| provider.default_model_id.clone());
    let model_label = model_id.clone();
    WorkerTargetResolution {
        provider_id: provider.id.clone(),
        provider_label: Some(provider.display_name.clone()),
        model_id,
        model_label,
        reasoning_effort: target.reasoning_effort.clone(),
        fast_mode: target.fast_mode,
        audit_notice: Some((
            "subagent-role-routed",
            format!(
                "Routed worker to {}{}",
                provider.display_name,
                target
                    .model_id
                    .as_deref()
                    .map(|model| format!(" ({model})"))
                    .unwrap_or_default()
            ),
        )),
    }
}

/// The parent's backend-bound permissions are the child's authority, including
/// on later turns. Task arguments must not silently select a different mode.
fn inherit_parent_permissions(
    child: &mut ProviderChatRequest,
    parent: &ProviderChatRequest,
    policy: &CapabilityPolicySnapshot,
) -> bool {
    child.mode = inherited_chat_mode(policy.mode);
    child.require_command_approval = parent.require_command_approval;
    child.require_file_edit_approval = parent.require_file_edit_approval;
    child.full_access = parent.full_access && policy.mode == CapabilityRunMode::Normal;
    policy.mode != CapabilityRunMode::Normal
}

fn inherited_chat_mode(mode: CapabilityRunMode) -> ChatMode {
    match mode {
        CapabilityRunMode::Normal => ChatMode::Normal,
        CapabilityRunMode::Plan => ChatMode::Plan,
        CapabilityRunMode::Council => ChatMode::Council,
    }
}

fn begin_assigned_followup(
    store: &SessionStore,
    entry: &mut AgentEntry,
    followup: Followup,
    parent_turn: Option<String>,
) -> anyhow::Result<()> {
    store.append_event(
        Uuid::parse_str(&entry.snapshot.agent_id)?,
        SessionEventKind::SystemEvent,
        "Delegation authority inherited",
        json!({
            "kind": "subagent-authority", "policy": followup.policy,
            "fullAccess": followup.full_access,
            "requireCommandApproval": followup.require_command_approval,
            "requireFileEditApproval": followup.require_file_edit_approval,
        }),
    )?;
    apply_followup(entry, followup, parent_turn);
    Ok(())
}

fn apply_followup(entry: &mut AgentEntry, followup: Followup, parent_turn: Option<String>) {
    entry.snapshot.parent_turn_id = parent_turn;
    entry.snapshot.read_only = followup.policy.mode != CapabilityRunMode::Normal;
    entry.request.mode = inherited_chat_mode(followup.policy.mode);
    entry.request.full_access = followup.full_access;
    entry.request.require_command_approval = followup.require_command_approval;
    entry.request.require_file_edit_approval = followup.require_file_edit_approval;
    entry.ceiling = followup.policy;
    begin_followup(entry, followup.task);
}

fn discard_followups(entry: &mut AgentEntry, reason: &str) {
    if entry.snapshot.queued_followups == 0 {
        return;
    }
    entry.pending.clear();
    entry.snapshot.queued_followups = 0;
    let error = entry.snapshot.error.get_or_insert_with(String::new);
    if !error.is_empty() {
        error.push(' ');
    }
    error.push_str(reason);
}

fn prepare_child_request(request: &mut ProviderChatRequest, task: &str, read_only: bool) {
    request.suggest_title = false;
    request.goal = None;
    request.plan = None;
    request.attachments.clear();
    // The child's broker obtains its own current workspace evidence. Parent
    // editor/diagnostic snapshots are expensive and may describe another pane.
    request.workspace_context = None;
    request.workspace_check = None;
    request.message = child_prompt(task, read_only);
}

pub(super) fn completion_update(value: &Value) -> Option<Value> {
    let status = value.get("status").and_then(Value::as_str)?;
    if !matches!(status, "complete" | "continue" | "blocked") {
        return None;
    }
    let mut update = json!({"status": status});
    if let Some(reason) = value.get("reason").and_then(Value::as_str) {
        update["reason"] = json!(gyro_core::security::redact_secrets(
            &subagent_capability::truncate_chars(reason, 800).0
        ));
    }
    Some(update)
}

fn completion_error(payload: &Value, requires_completion: bool) -> Option<String> {
    let update = completion_update(&payload["agentUpdate"]);
    match update.as_ref().and_then(|value| value["status"].as_str()) {
        Some("continue") => Some(INCOMPLETE_TASK_NOTICE.into()),
        Some("blocked") => Some(format!(
            "Sub-agent blocked: {}",
            update
                .as_ref()
                .and_then(|value| value["reason"].as_str())
                .filter(|reason| !reason.trim().is_empty())
                .unwrap_or("read the retained report for the missing input or capability")
        )),
        Some("complete") => None,
        _ if requires_completion => Some(UNCONFIRMED_TASK_NOTICE.into()),
        _ => None, // Older saved tasks predate the completion contract.
    }
}

/// Choose optional browser guidance from the assigned task, not the wrapper
/// that tells every child it owns a browser. This never changes tool authority.
pub(super) fn browser_task_message(message: &str) -> &str {
    if message.starts_with("You are a ")
        && message.contains("sub-agent delegated by another Gyro chat.")
        && message.contains(GYRO_AGENT_UPDATE_MARKER)
    {
        if let Some((_, task)) = message.split_once("\n\nTask:\n") {
            return task;
        }
    }
    if message.starts_with("Continue the same delegated task ")
        && message.contains(GYRO_AGENT_UPDATE_MARKER)
    {
        if let Some((_, task)) = message.split_once("\n\nAssigned task:\n") {
            return task
                .split_once("\n\nLast checkpoint:\n")
                .map_or(task, |(task, _)| task);
        }
    }
    message
}

fn child_prompt(task: &str, read_only: bool) -> String {
    format!("You are a {}sub-agent delegated by another Gyro chat. Work on the self-contained task below. You inherit the parent's permissions and approval setting. You share the parent's workspace: respect assigned file ownership and do not overwrite others' edits. You have your own independent Gyro Browser session: open and use it through the browser tools when needed. It runs in the background and does not appear in the parent's frontend. You cannot launch sub-agents. {}Finish the assigned work with the available tools and relevant verification before replying; do not stop at a plan or a promise. Reuse current evidence, prefer targeted reads and web fetches, and do not repeat passing checks without a reason. Browser screenshots and page events can be used privately; re-observe after acting, and report any need for trusted native input as a blocker. When done, return a concise report of results, changes, validation, and unresolved issues. End with one hidden line GYRO_AGENT_UPDATE: {{\"status\":\"complete\"}} only when the assigned task is verified finished. Use status \"continue\" for remaining authorized work, or \"blocked\" with a short reason when user input or an unavailable capability is required. Continued work is bounded; report remaining work truthfully. Do not ask for duplicate approval; use the broker's approval flow.\n\nTask:\n{task}",
        if read_only { "read-only research " } else { "working " },
        if read_only { "You cannot write files or run commands. " } else { "" })
}

fn start_worker(
    app: tauri::AppHandle,
    id: String,
    initial: subagent_capability::ChildRunControl,
) -> anyhow::Result<()> {
    let worker_app = app.clone();
    let worker_id = id.clone();
    let launched = std::thread::Builder::new()
        .name("gyro-subagent".into())
        .spawn(move || {
            let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                worker_loop(worker_app.clone(), &worker_id, initial)
            }));
            if outcome.is_err() {
                fail_worker(
                    &worker_app,
                    &worker_id,
                    "the sub-agent worker exited unexpectedly",
                );
            }
        });
    if let Err(error) = launched {
        let message = format!("could not start the sub-agent worker: {error}");
        // The failed spawn drops its closure and run control. Keep a terminal
        // durable snapshot instead of a running agent with no worker.
        fail_worker(&app, &id, &message);
        anyhow::bail!(message);
    }
    Ok(())
}

fn recover_worker_entries(
    manager: &AgentManager,
) -> std::sync::MutexGuard<'_, HashMap<String, AgentEntry>> {
    let entries = manager
        .entries
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    // The failed worker is closed under this lock; other intact agents remain
    // available rather than inheriting one worker's poisoned lifecycle lock.
    manager.entries.clear_poison();
    entries
}

fn fail_worker(app: &tauri::AppHandle, id: &str, error: &str) {
    let manager = app.state::<AgentManager>();
    let mut entries = recover_worker_entries(&manager);
    release_private_browser(app, id);
    if let Some(entry) = entries.get_mut(id) {
        if is_live(&entry.snapshot.status) || !entry.pending.is_empty() {
            let stopped = entry.snapshot.status == "stopping";
            settle(entry, Err(error.into()), stopped);
            let _ = publish(app, &entry.snapshot, true);
        }
    }
}

fn release_private_browser(app: &tauri::AppHandle, id: &str) {
    if session_browser::is_background_browser(app, id) {
        if let Err(error) = session_browser::close_session_browser(app, id) {
            eprintln!("could not release the sub-agent browser: {error}");
        }
    }
}

fn worker_loop(app: tauri::AppHandle, id: &str, mut control: subagent_capability::ChildRunControl) {
    loop {
        let (request, parent, parent_turn) = match app
            .state::<AgentManager>()
            .entries
            .lock()
            .ok()
            .and_then(|entries| {
                entries.get(id).map(|entry| {
                    (
                        entry.request.clone(),
                        entry.snapshot.parent_session_id.clone(),
                        entry.snapshot.parent_turn_id.clone(),
                    )
                })
            }) {
            Some(request) => request,
            None => {
                drop(control);
                fail_worker(&app, id, "the sub-agent request state is unavailable");
                return;
            }
        };
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            if let (Some(child_turn), Some(parent_turn)) =
                (request.turn_id.as_deref(), parent_turn.as_deref())
            {
                let link = (|| -> anyhow::Result<()> {
                    open_store().map_err(anyhow::Error::msg)?.link_usage_turn(
                        Uuid::parse_str(id)?,
                        Uuid::parse_str(child_turn)?,
                        Uuid::parse_str(&parent)?,
                        Uuid::parse_str(parent_turn)?,
                    )
                })();
                link.map_err(|error| format!("could not attribute child usage: {error}"))?;
            }
            if control.is_cancelled() {
                return Err(provider_stop_message(&app, id).into());
            }
            run_provider_chat_blocking(app.clone(), request, UsageOrigin::SubAgent)
        }))
        .unwrap_or_else(|_| Err("the sub-agent worker exited unexpectedly".into()));
        let fetched_tokens = Uuid::parse_str(id).ok().and_then(|child_id| {
            open_store()
                .ok()
                .and_then(|store| store.session_usage_tokens(child_id).ok().flatten())
        });
        let manager = app.state::<AgentManager>();
        let mut entries = match manager.entries.lock() {
            Ok(entries) => entries,
            Err(_) => {
                drop(control);
                fail_worker(&app, id, "the sub-agent lifecycle state is unavailable");
                return;
            }
        };
        let Some(entry) = entries.get_mut(id) else {
            drop(entries);
            release_private_browser(&app, id);
            return;
        };
        let stopped = control.is_cancelled() || entry.snapshot.status == "stopping";
        settle(entry, outcome, stopped);
        if let Some(tokens) = fetched_tokens {
            entry.snapshot.tokens = Some(tokens);
        }
        if !stopped && can_continue(entry) {
            match control.renew(&entry.snapshot.parent_session_id) {
                Ok(()) => {
                    begin_continuation(entry);
                    if let Err(error) = publish(&app, &entry.snapshot, true) {
                        settle(entry, Err(error.to_string()), false);
                        let _ = publish(&app, &entry.snapshot, true);
                        drop(control);
                        drop(entries);
                        release_private_browser(&app, id);
                        return;
                    }
                    drop(entries);
                    continue;
                }
                Err(error) => settle(entry, Err(error.to_string()), control.is_cancelled()),
            }
        }
        // Hand off the existing slot atomically; another chat cannot steal it
        // between the completed turn and an explicitly queued next task.
        if !stopped && entry.snapshot.status == "completed" && !entry.pending.is_empty() {
            match control.renew(&entry.snapshot.parent_session_id) {
                Ok(()) => {
                    let parent_turn = entry.snapshot.parent_turn_id.clone();
                    let handoff = publish(&app, &entry.snapshot, true).and_then(|()| {
                        let followup = entry.pending.pop_front().expect("queue checked under lock");
                        let store = open_store().map_err(anyhow::Error::msg)?;
                        begin_assigned_followup(&store, entry, followup, parent_turn)
                    });
                    match handoff {
                        Ok(()) => {
                            if let Err(error) = publish(&app, &entry.snapshot, true) {
                                settle(entry, Err(error.to_string()), false);
                            } else {
                                drop(entries);
                                continue;
                            }
                        }
                        Err(error) => {
                            entry.snapshot.error =
                                Some(gyro_core::security::redact_secrets(&error.to_string()));
                            discard_followups(entry, "Queued follow-ups could not be started.");
                            entry.snapshot.touch(Utc::now());
                        }
                    }
                }
                Err(error) => {
                    entry.snapshot.error =
                        Some(gyro_core::security::redact_secrets(&error.to_string()));
                    discard_followups(entry, "Queued follow-ups could not be started.");
                    entry.snapshot.touch(Utc::now());
                }
            }
        }
        if let Err(error) = publish(&app, &entry.snapshot, true) {
            eprintln!("could not persist sub-agent settlement: {error}");
        }
        // Keep settlement, durable publication, and release serialized with
        // send. A completed entry is never visible with its old run booked.
        drop(control);
        // Bound settled in-memory entries so long-lived desktop sessions do not
        // accumulate unbounded sub-agent snapshots (settled state lives in SQLite).
        const MAX_SETTLED_ENTRIES: usize = 128;
        let is_settled =
            |status: &str| matches!(status, "completed" | "cancelled" | "failed" | "interrupted");
        let settled_count = entries
            .values()
            .filter(|item| is_settled(&item.snapshot.status) && item.delivered)
            .count();
        if settled_count > MAX_SETTLED_ENTRIES {
            let mut evictable: Vec<(String, String)> = entries
                .iter()
                .filter(|(key, item)| {
                    key.as_str() != id && is_settled(&item.snapshot.status) && item.delivered
                })
                .map(|(key, item)| (key.clone(), item.snapshot.updated_at.clone()))
                .collect();
            evictable.sort_by(|left, right| left.1.cmp(&right.1));
            for (evict_id, _) in evictable
                .into_iter()
                .take(settled_count - MAX_SETTLED_ENTRIES)
            {
                entries.remove(&evict_id);
            }
        }
        drop(entries);
        release_private_browser(&app, id);
        return;
    }
}

fn settle(entry: &mut AgentEntry, outcome: Result<ProviderChatResponse, String>, stopped: bool) {
    entry.approval_waits = 0;
    let now = Utc::now();
    if let Some(start) = entry
        .snapshot
        .started_at
        .take()
        .and_then(|s| chrono::DateTime::parse_from_rfc3339(&s).ok())
    {
        entry.snapshot.elapsed_ms = entry
            .snapshot
            .elapsed_ms
            .saturating_add((now.signed_duration_since(start).num_milliseconds().max(0)) as u64);
    }
    entry.snapshot.touch(now);
    match outcome {
        Ok(response) => {
            let tokens = response
                .assistant_event
                .payload
                .get("turnTokens")
                .cloned()
                .and_then(|v| serde_json::from_value(v).ok());
            entry.snapshot.tokens = add_tokens(entry.previous_tokens, tokens);
            entry.snapshot.summary = Some(
                subagent_capability::truncate_chars(&response.assistant_event.message, 8_000).0,
            );
            let notice = partial_run_notice(response.status_event.payload["error"].as_str());
            let stopped = stopped || response.status_event.payload["status"] == "cancelled";
            let requires_completion = entry.request.message.contains(GYRO_AGENT_UPDATE_MARKER);
            let error = if stopped {
                Some("The sub-agent was stopped before task completion.".into())
            } else if let Some(notice) = notice {
                Some(gyro_core::security::redact_secrets(notice))
            } else {
                completion_error(&response.assistant_event.payload, requires_completion)
            };
            entry.snapshot.status = if stopped {
                "cancelled"
            } else if error.is_some() {
                "interrupted"
            } else {
                "completed"
            }
            .into();
            entry.snapshot.error = error;
        }
        Err(error) => {
            entry.snapshot.error = Some(gyro_core::security::redact_secrets(&error));
            entry.snapshot.status = if stopped { "cancelled" } else { "failed" }.into();
        }
    }
    if entry.snapshot.error.as_deref() == Some(INCOMPLETE_TASK_NOTICE)
        && entry.continuations >= MAX_AUTOMATIC_CONTINUATIONS
    {
        entry.snapshot.error = Some(format!(
            "{INCOMPLETE_TASK_NOTICE} Automatic continuation limit reached; the report is retained."
        ));
    }
    if entry.snapshot.status != "completed" && !can_continue(entry) {
        discard_followups(
            entry,
            "Queued follow-ups were not started because this run did not finish.",
        );
    }
}

pub(super) fn add_tokens(
    first: Option<UsageTokens>,
    second: Option<UsageTokens>,
) -> Option<UsageTokens> {
    match (first, second) {
        (Some(a), Some(b)) => Some(a.combine(b)),
        (a, b) => a.or(b),
    }
}

fn can_continue(entry: &AgentEntry) -> bool {
    entry.snapshot.status == "interrupted"
        && entry.snapshot.error.as_deref() == Some(INCOMPLETE_TASK_NOTICE)
        && entry.continuations < MAX_AUTOMATIC_CONTINUATIONS
}

fn begin_continuation(entry: &mut AgentEntry) {
    let round = entry.continuations + 1;
    let checkpoint = entry.snapshot.summary.clone().unwrap_or_default();
    let task = entry.snapshot.task.clone();
    begin_followup(entry, task);
    entry.continuations = round;
    entry.request.message = format!(
        "Continue the same delegated task from the durable conversation and current files. Do not replay completed edits or repeat passing checks without a reason. Finish remaining authorized work and verification. If blocked, report the missing input or capability. End with GYRO_AGENT_UPDATE: {{\"status\":\"complete\"}}, {{\"status\":\"continue\"}}, or {{\"status\":\"blocked\",\"reason\":\"...\"}} as appropriate.\n\nAssigned task:\n{}\n\nLast checkpoint:\n{}",
        entry.snapshot.task, subagent_capability::truncate_chars(&checkpoint, 2_000).0
    );
}

fn begin_followup(entry: &mut AgentEntry, task: String) {
    entry.previous_tokens = entry.snapshot.tokens;
    entry.snapshot.task = task.clone();
    entry.snapshot.run_id = Uuid::new_v4().to_string();
    let now = Utc::now();
    entry.snapshot.started_at = Some(now.to_rfc3339());
    entry.snapshot.touch(now);
    entry.snapshot.status = "running".into();
    entry.snapshot.summary = None;
    entry.snapshot.error = None;
    entry.snapshot.queued_followups = entry.pending.len();
    prepare_child_request(&mut entry.request, &task, entry.snapshot.read_only);
    entry.continuations = 0;
    entry.request.turn_id = Some(entry.snapshot.run_id.clone());
    entry.delivered = false;
}

pub(super) fn observe_tokens(
    app: &tauri::AppHandle,
    request: &ProviderChatRequest,
    tokens: UsageTokens,
) {
    let manager = app.state::<AgentManager>();
    let snapshot = manager.entries.lock().ok().and_then(|mut entries| {
        let entry = entries.get_mut(&request.session_id)?;
        if request.turn_id.as_deref() != Some(&entry.snapshot.run_id)
            || !is_live(&entry.snapshot.status)
        {
            return None;
        }
        entry.snapshot.tokens = add_tokens(entry.previous_tokens, Some(tokens));
        entry.snapshot.touch(Utc::now());
        Some(entry.snapshot.clone())
    });
    if let Some(snapshot) = snapshot {
        let _ = publish(app, &snapshot, false);
    }
}

pub(super) fn restrict_context(
    app: &tauri::AppHandle,
    context: &mut BoundProviderCapabilityContext,
) {
    if let Ok(entries) = app.state::<AgentManager>().entries.lock() {
        if let Some(entry) = entries.get(&context.session_id) {
            for (class, access) in context.policy.classes.iter_mut() {
                *access = narrower_capability_access(*access, entry.ceiling.access_for(*class));
            }
            context
                .policy
                .grants
                .retain(|grant| entry.ceiling.grants.contains(grant));
        }
    }
}

pub(super) fn restrict_request(app: &tauri::AppHandle, request: &mut ProviderChatRequest) {
    let live_parent = app
        .state::<ProviderCancellationManager>()
        .flags
        .lock()
        .ok()
        .is_some_and(|runs| {
            runs.get(&request.session_id)
                .is_some_and(|run| run.parent_access.is_some())
        });
    if let Ok(entries) = app.state::<AgentManager>().entries.lock() {
        if let Some(entry) = entries.get(&request.session_id) {
            request.full_access &= entry.request.full_access;
            request.mode = entry.request.mode;
            // The binder already applied current native project restrictions.
            // A live child follows the same saved regular mode as the parent.
            if live_parent && request.mode == ChatMode::Normal {
                return;
            }
            request.require_command_approval |= entry.request.require_command_approval;
            request.require_file_edit_approval |= entry.request.require_file_edit_approval;
        }
    }
}

/// Auto approval includes delegation, while explicit project denials and the
/// run-mode ceiling remain in force. Child authority is inherited separately.
pub(super) fn permission_access(
    access: CapabilityAccess,
    id: CapabilityId,
    mode: CapabilityRunMode,
    config: &GyroConfig,
) -> CapabilityAccess {
    if access == CapabilityAccess::Ask
        && delegation_tool(id)
        && mode != CapabilityRunMode::Council
        && !config.require_command_approval
        && !config.require_file_edit_approval
    {
        CapabilityAccess::Allow
    } else {
        access
    }
}

fn delegation_session(session: &str) -> Option<Session> {
    open_store().ok().and_then(|store| {
        Uuid::parse_str(session)
            .ok()
            .and_then(|id| store.get_session(id).ok().flatten())
    })
}

pub(super) fn can_delegate(session: &str) -> bool {
    delegation_session(session).is_some_and(|session| session.parent_session_id.is_none())
}

pub(super) fn full_access_ceiling(app: &tauri::AppHandle, session: &str) -> bool {
    if let Some(full) = crate::chat_permissions::live_full_access(app, session) {
        return full;
    }
    app.state::<AgentManager>()
        .entries
        .lock()
        .ok()
        .is_some_and(|entries| {
            entries
                .get(session)
                .is_none_or(|entry| entry.request.full_access)
        })
}

pub(super) fn file_edit_ceiling(app: &tauri::AppHandle, session: &str) -> bool {
    if crate::chat_permissions::live_full_access(app, session).is_some() {
        return true;
    }
    app.state::<AgentManager>()
        .entries
        .lock()
        .ok()
        .is_some_and(|entries| {
            entries
                .get(session)
                .is_none_or(|entry| !entry.request.require_file_edit_approval)
        })
}

pub(super) fn wait(
    app: &tauri::AppHandle,
    bound: &BoundProviderCapabilityContext,
    ids: &[String],
    timeout: Duration,
) -> anyhow::Result<Vec<AgentSnapshot>> {
    let manager = app.state::<AgentManager>();
    let has_saved_agents = {
        let entries = manager
            .entries
            .lock()
            .map_err(|_| anyhow::anyhow!("agent state unavailable"))?;
        ids.iter().any(|id| !entries.contains_key(id))
    };
    // Reading a saved report does not require permission to start a new run.
    let saved = if has_saved_agents {
        list(app, &bound.session_id)?
            .into_iter()
            .map(|agent| (agent.agent_id.clone(), agent))
            .collect::<HashMap<_, _>>()
    } else {
        HashMap::new()
    };
    let deadline = Instant::now() + timeout;
    loop {
        if provider_chat_cancelled(app, &bound.session_id) {
            anyhow::bail!(provider_stop_message(app, &bound.session_id));
        }
        let entries = manager
            .entries
            .lock()
            .map_err(|_| anyhow::anyhow!("agent state unavailable"))?;
        let snapshots = ids
            .iter()
            .map(|id| {
                if let Some(entry) = entries.get(id) {
                    owned(&entry.snapshot, &bound.session_id)?;
                    return Ok(entry.snapshot.clone());
                }
                let snapshot = saved
                    .get(id)
                    .ok_or_else(|| anyhow::anyhow!("agent not found: {id}"))?;
                anyhow::ensure!(
                    !is_live(&snapshot.status),
                    "this sub-agent is still owned by another provider host"
                );
                Ok(snapshot.clone())
            })
            .collect::<anyhow::Result<Vec<_>>>()?;
        let remaining = deadline.saturating_duration_since(Instant::now());
        if snapshots.iter().all(|agent| !is_live(&agent.status)) || remaining.is_zero() {
            return Ok(snapshots);
        }
        // Lifecycle publication wakes this immediately; the bounded timeout
        // still observes parent cancellation without a 20Hz polling loop.
        let _ = manager
            .changed
            .wait_timeout(entries, remaining.min(Duration::from_millis(250)))
            .map_err(|_| anyhow::anyhow!("agent state unavailable"))?;
    }
}

pub(super) fn acknowledge_reports(
    app: &tauri::AppHandle,
    parent: &str,
    snapshots: &[AgentSnapshot],
) -> anyhow::Result<()> {
    let manager = app.state::<AgentManager>();
    let mut entries = manager
        .entries
        .lock()
        .map_err(|_| anyhow::anyhow!("agent state unavailable"))?;
    mark_delivered(&mut entries, parent, snapshots);
    Ok(())
}

fn mark_delivered(
    entries: &mut HashMap<String, AgentEntry>,
    parent: &str,
    snapshots: &[AgentSnapshot],
) {
    for snapshot in snapshots {
        if let Some(entry) = entries.get_mut(&snapshot.agent_id) {
            if entry.snapshot.parent_session_id == parent
                && entry.snapshot.run_id == snapshot.run_id
                && entry.snapshot.updated_at == snapshot.updated_at
                && !is_live(&entry.snapshot.status)
            {
                entry.delivered = true;
            }
        }
    }
}

fn send(
    app: &tauri::AppHandle,
    bound: &BoundProviderCapabilityContext,
    id: &str,
    message: &str,
) -> anyhow::Result<AgentSnapshot> {
    let task = task_text(message)?;
    let store = open_store().map_err(anyhow::Error::msg)?;
    validate_caller(&store, bound, CapabilityId::AgentSend)?;
    restore_entry(app, bound, id)?;
    let manager = app.state::<AgentManager>();
    let mut entries = manager
        .entries
        .lock()
        .map_err(|_| anyhow::anyhow!("agent state unavailable"))?;
    let entry = entries
        .get_mut(id)
        .ok_or_else(|| anyhow::anyhow!("agent not found"))?;
    owned(&entry.snapshot, &bound.session_id)?;
    if entry.snapshot.status == "stopping" {
        anyhow::bail!("agent is stopping; wait for it to settle");
    }
    if entry.pending.len() >= 8 {
        anyhow::bail!("agent already has eight pending tasks");
    }
    let (parent_request, parent_control) = active_parent_request(app, bound)?;
    let followup = Followup::new(task, &parent_request, &bound.policy);
    if is_live(&entry.snapshot.status) {
        anyhow::ensure!(
            entry.snapshot.parent_turn_id == bound.turn_id,
            "the sub-agent is still working for an earlier turn"
        );
        let mut snapshot = entry.snapshot.clone();
        snapshot.queued_followups = entry.pending.len() + 1;
        snapshot.touch(Utc::now());
        let event = persist_snapshot(&store, &snapshot)?;
        entry.pending.push_back(followup);
        entry.snapshot = snapshot.clone();
        entry.delivered = false;
        let _ = app.emit(PROVIDER_CAPABILITY_EVENT, event);
        let _ = app.emit(EVENT, &snapshot);
        return Ok(snapshot);
    }
    let control = subagent_capability::ChildRunControl::claim(
        app,
        id,
        &bound.session_id,
        &parent_control,
        None,
    )?;
    begin_assigned_followup(&store, entry, followup, bound.turn_id.clone())?;
    let snapshot = entry.snapshot.clone();
    if let Err(error) = publish(app, &snapshot, true) {
        settle(entry, Err(error.to_string()), false);
        let _ = publish(app, &entry.snapshot, true);
        drop(control);
        drop(entries);
        return Err(error);
    }
    drop(entries);
    start_worker(app.clone(), id.to_string(), control)?;
    Ok(snapshot)
}

fn restore_entry(
    app: &tauri::AppHandle,
    bound: &BoundProviderCapabilityContext,
    id: &str,
) -> anyhow::Result<()> {
    if app
        .state::<AgentManager>()
        .entries
        .lock()
        .map_err(|_| anyhow::anyhow!("agent state unavailable"))?
        .contains_key(id)
    {
        return Ok(());
    }
    let store = open_store().map_err(anyhow::Error::msg)?;
    let child = store
        .get_session(Uuid::parse_str(id)?)?
        .ok_or_else(|| anyhow::anyhow!("agent not found"))?;
    if child.parent_session_id.map(|id| id.to_string()).as_deref() != Some(&bound.session_id) {
        anyhow::bail!("this agent belongs to another chat");
    }
    let snapshot = list(app, &bound.session_id)?
        .into_iter()
        .find(|agent| agent.agent_id == id)
        .ok_or_else(|| anyhow::anyhow!("saved agent state is unavailable"))?;
    if is_live(&snapshot.status) {
        anyhow::ensure!(
            app.state::<AgentManager>()
                .entries
                .lock()
                .map_err(|_| anyhow::anyhow!("agent state unavailable"))?
                .contains_key(id),
            "this sub-agent is still owned by another provider host"
        );
        return Ok(());
    }
    let authority = store
        .read_events(child.id)?
        .into_iter()
        .rev()
        .find(|event| {
            event.payload.get("kind").and_then(Value::as_str) == Some("subagent-authority")
        })
        .map(|event| event.payload)
        .ok_or_else(|| {
            anyhow::anyhow!("saved agent authority is unavailable; spawn a new agent")
        })?;
    let ceiling: CapabilityPolicySnapshot = serde_json::from_value(authority["policy"].clone())?;
    let request = ProviderChatRequest {
        session_id: id.into(),
        message: String::new(),
        turn_id: None,
        provider_id: snapshot.provider_id.clone(),
        provider_label: child.provider_label,
        model_id: child.model_id,
        model_label: child.model_label,
        reasoning_effort: child.reasoning_effort,
        fast_mode: authority["fastMode"].as_bool(),
        require_command_approval: authority["requireCommandApproval"]
            .as_bool()
            .unwrap_or(true),
        require_file_edit_approval: authority["requireFileEditApproval"]
            .as_bool()
            .unwrap_or(true),
        full_access: authority["fullAccess"].as_bool().unwrap_or(false),
        suggest_title: false,
        workspace_path: Some(child.workspace_path.to_string_lossy().into()),
        mode: inherited_chat_mode(ceiling.mode),
        goal: None,
        plan: None,
        attachments: Vec::new(),
        workspace_context: None,
        workspace_check: None,
        side_chat_context: None,
        workflow_run_id: None,
        project_memory: None,
        internal_purpose: None,
    };
    app.state::<AgentManager>()
        .entries
        .lock()
        .map_err(|_| anyhow::anyhow!("agent state unavailable"))?
        .entry(id.into())
        .or_insert(AgentEntry {
            previous_tokens: snapshot.tokens,
            snapshot,
            request,
            ceiling,
            pending: VecDeque::new(),
            approval_waits: 0,
            continuations: 0,
            delivered: true,
        });
    Ok(())
}

fn stop(app: &tauri::AppHandle, parent: &str, id: &str) -> anyhow::Result<AgentSnapshot> {
    stop_for_turn(app, parent, id, None)
}

pub(crate) fn stop_for_turn(
    app: &tauri::AppHandle,
    parent: &str,
    id: &str,
    expected_turn: Option<&str>,
) -> anyhow::Result<AgentSnapshot> {
    let manager = app.state::<AgentManager>();
    let mut entries = manager
        .entries
        .lock()
        .map_err(|_| anyhow::anyhow!("agent state unavailable"))?;
    let Some(entry) = entries.get_mut(id) else {
        drop(entries);
        return list(app, parent)?
            .into_iter()
            .find(|agent| agent.agent_id == id && !is_live(&agent.status))
            .ok_or_else(|| anyhow::anyhow!("agent is unavailable"));
    };
    owned(&entry.snapshot, parent)?;
    if expected_turn.is_some_and(|turn| entry.snapshot.parent_turn_id.as_deref() != Some(turn))
        || entry.snapshot.status == "stopping"
        || !is_live(&entry.snapshot.status)
    {
        return Ok(entry.snapshot.clone());
    }
    let control = app
        .state::<ProviderCancellationManager>()
        .flags
        .lock()
        .map_err(|_| anyhow::anyhow!("run state unavailable"))?
        .get(id)
        .cloned();
    if control.is_some() {
        entry.snapshot.status = "stopping".into();
        entry.snapshot.touch(Utc::now());
    } else {
        settle(
            entry,
            Err("The sub-agent stopped before task completion.".into()),
            true,
        );
    }
    // Publish under the entry lock so settlement cannot be overtaken by a
    // stale stopping event. Once accepted, a disk error cannot undo the stop.
    if let Err(error) = publish(app, &entry.snapshot, true) {
        eprintln!("could not persist sub-agent stop: {error}");
    }
    if let Some(control) = control {
        control.cancellation.cancel();
    }
    Ok(entry.snapshot.clone())
}

/// A parent turn must never leave spending children behind after a failure.
pub(super) struct ParentRunScope {
    app: tauri::AppHandle,
    session: String,
    turn: String,
}
impl ParentRunScope {
    pub(super) fn new(app: &tauri::AppHandle, session: &str, turn: Uuid) -> Self {
        Self {
            app: app.clone(),
            session: session.into(),
            turn: turn.to_string(),
        }
    }
}
impl Drop for ParentRunScope {
    fn drop(&mut self) {
        let ids = self
            .app
            .state::<AgentManager>()
            .entries
            .lock()
            .ok()
            .map(|entries| {
                entries
                    .values()
                    .filter(|entry| {
                        entry.snapshot.parent_session_id == self.session
                            && entry.snapshot.parent_turn_id.as_deref() == Some(&self.turn)
                            && is_live(&entry.snapshot.status)
                    })
                    .map(|entry| entry.snapshot.agent_id.clone())
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        for id in ids {
            let _ = stop_for_turn(&self.app, &self.session, &id, Some(&self.turn));
        }
    }
}

pub(super) fn collect_for_parent(
    app: &tauri::AppHandle,
    request: &ProviderChatRequest,
) -> anyhow::Result<Option<String>> {
    let ids = app
        .state::<AgentManager>()
        .entries
        .lock()
        .map_err(|_| anyhow::anyhow!("agent state unavailable"))?
        .values()
        .filter(|entry| {
            entry.snapshot.parent_session_id == request.session_id
                && entry.snapshot.parent_turn_id == request.turn_id
                && !entry.delivered
        })
        .map(|entry| entry.snapshot.agent_id.clone())
        .take(32)
        .collect::<Vec<_>>();
    if ids.is_empty() {
        return Ok(None);
    }
    let bound = active_provider_capability_context(app, &request.session_id)?;
    // Async coding agents use their provider's watchdog and the parent's
    // cancellation, not the synchronous research bridge's 14-minute deadline.
    let results = loop {
        let results = wait(app, &bound, &ids, Duration::from_secs(60))?;
        if results.iter().all(|agent| !is_live(&agent.status)) {
            break results;
        }
    };
    let report = serde_json::to_string(&bounded_reports(&results)?)?;
    acknowledge_reports(app, &bound.session_id, &results)?;
    Ok(Some(report))
}

#[tauri::command]
pub(super) async fn list_subagents(
    app: tauri::AppHandle,
    parent_session_id: String,
) -> Result<Vec<AgentSnapshot>, String> {
    tauri::async_runtime::spawn_blocking(move || list(&app, &parent_session_id).map_err(to_string))
        .await
        .map_err(to_string)?
}
fn reconcile_saved_snapshot(snapshot: &mut AgentSnapshot, events: &[SessionEvent]) {
    let run = Uuid::parse_str(&snapshot.run_id).ok();
    let relevant = events
        .iter()
        .filter(|event| (run.is_some() || snapshot.run_id.is_empty()) && event.turn_id == run)
        .collect::<Vec<_>>();
    let response = relevant
        .iter()
        .rev()
        .find(|event| event.kind == SessionEventKind::AssistantMessage);
    let status = relevant
        .iter()
        .rev()
        .find(|event| event.payload.get("kind").and_then(Value::as_str) == Some("provider-status"));
    let payload = status.map(|event| &event.payload).unwrap_or(&Value::Null);
    let notice = payload["error"].as_str();
    let stopped = snapshot.status == "stopping" || payload["status"] == "cancelled";
    let failure = matches!(payload["status"].as_str(), Some("failed" | "blocked"))
        && notice != Some(PROVIDER_INTERRUPTED_MARKER);
    let summary =
        response.map(|event| subagent_capability::truncate_chars(&event.message, 8_000).0);
    let (status, mut error) = if stopped {
        (
            "cancelled",
            Some(
                notice
                    .filter(|msg| *msg != PROVIDER_INTERRUPTED_MARKER)
                    .unwrap_or("The sub-agent was stopped before task completion.")
                    .into(),
            ),
        )
    } else if failure {
        (
            "failed",
            Some(
                notice
                    .unwrap_or("The provider could not finish the sub-agent run.")
                    .into(),
            ),
        )
    } else if let Some(response) = response {
        let requires_completion = relevant.iter().any(|event| {
            event.kind == SessionEventKind::UserMessage
                && event.message.contains(GYRO_AGENT_UPDATE_MARKER)
        });
        let error = partial_run_notice(notice)
            .map(str::to_owned)
            .or_else(|| completion_error(&response.payload, requires_completion));
        (
            if error.is_some() {
                "interrupted"
            } else {
                "completed"
            },
            error,
        )
    } else {
        ("interrupted", Some(PROVIDER_INTERRUPTED_MARKER.into()))
    };
    if snapshot.queued_followups > 0 {
        let message = error.get_or_insert_with(String::new);
        if !message.is_empty() {
            message.push(' ');
        }
        message.push_str("Queued follow-ups were cleared when Gyro restarted.");
        snapshot.queued_followups = 0;
    }
    snapshot.status = status.into();
    snapshot.summary = summary;
    snapshot.error = error.map(|error| gyro_core::security::redact_secrets(&error));
    let latest_evidence = relevant
        .iter()
        .filter(|event| event.payload["error"].as_str() != Some(PROVIDER_INTERRUPTED_MARKER))
        .map(|event| event.created_at)
        .chain(
            chrono::DateTime::parse_from_rfc3339(&snapshot.updated_at)
                .ok()
                .map(|ts| ts.with_timezone(&Utc)),
        )
        .max();
    if let Some(start) = snapshot
        .started_at
        .take()
        .and_then(|value| chrono::DateTime::parse_from_rfc3339(&value).ok())
    {
        let end = latest_evidence.unwrap_or_else(|| start.with_timezone(&Utc));
        snapshot.elapsed_ms = snapshot
            .elapsed_ms
            .saturating_add(end.signed_duration_since(start).num_milliseconds().max(0) as u64);
    }
    if let Some(end) = latest_evidence {
        snapshot.touch(end);
    }
}

fn partial_run_notice(notice: Option<&str>) -> Option<&str> {
    notice.filter(|notice| {
        provider_reliability::is_tool_budget_notice(notice) || notice.contains("may be cut off")
    })
}

fn abandoned_approvals(events: &[SessionEvent]) -> Vec<&SessionEvent> {
    let mut pending = HashMap::new();
    for event in events {
        let kind = event.payload["kind"].as_str();
        if !matches!(kind, Some("provider-tool-approval" | "capability-approval"))
            || event.payload["historical"] == true
        {
            continue;
        }
        let Some(id) = event.payload["approvalId"].as_str() else {
            continue;
        };
        let key = (event.turn_id, kind, id);
        if event.kind == SessionEventKind::ApprovalRequested
            && matches!(
                event.payload["status"].as_str(),
                Some("pending" | "waiting" | "requested") | None
            )
        {
            pending.insert(key, event);
        } else {
            pending.remove(&key);
        }
    }
    let mut pending = pending.into_values().collect::<Vec<_>>();
    pending.sort_by_key(|event| event.created_at);
    pending
}

fn latest_saved_snapshots(parent: &str, events: &[SessionEvent]) -> HashMap<String, AgentSnapshot> {
    let mut snapshots: HashMap<String, AgentSnapshot> = HashMap::new();
    for event in events {
        if event.payload["kind"] != "subagent-state" {
            continue;
        }
        let Ok(snapshot) = serde_json::from_value::<AgentSnapshot>(event.payload["agent"].clone())
        else {
            continue;
        };
        if snapshot.parent_session_id != parent {
            continue;
        }
        let should_replace = snapshots.get(&snapshot.agent_id).map_or(true, |current| {
            let incoming = chrono::DateTime::parse_from_rfc3339(&snapshot.updated_at).ok();
            let previous = chrono::DateTime::parse_from_rfc3339(&current.updated_at).ok();
            incoming >= previous
                && (snapshot.run_id != current.run_id
                    || is_live(&current.status)
                    || !is_live(&snapshot.status))
        });
        if should_replace {
            snapshots.insert(snapshot.agent_id.clone(), snapshot);
        }
    }
    snapshots
}

fn needs_recovery(snapshot: &AgentSnapshot) -> bool {
    is_live(&snapshot.status) || snapshot.queued_followups > 0
}

fn recover_saved_agent(
    store: &SessionStore,
    snapshot: &mut AgentSnapshot,
    events: &[SessionEvent],
) -> anyhow::Result<Vec<SessionEvent>> {
    // The caller owns the child lease. A restarted process can close the
    // record, but only a new authorized send may launch another invocation.
    if is_live(&snapshot.status) {
        reconcile_saved_snapshot(snapshot, events);
    } else {
        snapshot.queued_followups = 0;
        snapshot.error = Some("Queued follow-ups were cleared when Gyro restarted.".into());
        snapshot.touch(Utc::now());
    }
    let child_id = Uuid::parse_str(&snapshot.agent_id)?;
    if let Ok(Some(tokens)) = store.session_usage_tokens(child_id) {
        snapshot.tokens = Some(tokens);
    }
    let mut receipts = Vec::new();
    for event in abandoned_approvals(events) {
        receipts.push(store.append_event_with_turn_id(
            child_id,
            SessionEventKind::SystemEvent,
            "Approval closed when Gyro restarted",
            json!({"kind": event.payload["kind"], "approvalId": event.payload["approvalId"],
                "status": "cancelled"}),
            event.turn_id,
        )?);
    }
    receipts.push(persist_snapshot(store, snapshot)?);
    Ok(receipts)
}

pub(crate) fn list(app: &tauri::AppHandle, parent: &str) -> anyhow::Result<Vec<AgentSnapshot>> {
    let store = open_store().map_err(anyhow::Error::msg)?;
    let parent_id = Uuid::parse_str(parent)?;
    let manager = app.state::<AgentManager>();
    let live = manager
        .entries
        .lock()
        .map_err(|_| anyhow::anyhow!("agent state unavailable"))?;
    let parent_events = store.read_events(parent_id)?;
    let mut saved = latest_saved_snapshots(parent, &parent_events);
    let children = store
        .list_sessions()?
        .into_iter()
        .filter(|session| session.parent_session_id == Some(parent_id))
        .collect::<Vec<_>>();
    let mut snapshots = Vec::with_capacity(children.len());
    for child in children {
        let id = child.id.to_string();
        if let Some(entry) = live.get(&id) {
            snapshots.push(entry.snapshot.clone());
            continue;
        }
        let mut saved_snapshot = saved.remove(&id);
        if let Some(snapshot) = saved_snapshot
            .as_ref()
            .filter(|snapshot| !needs_recovery(snapshot))
        {
            snapshots.push(snapshot.clone());
            continue;
        }
        let lease = ProviderSessionLease::try_acquire(store.paths(), child.id)?;
        if lease.is_some() {
            // A different host may have settled the child between the parent
            // log read and our acquisition of the child lease.
            if let Some(latest) =
                latest_saved_snapshots(parent, &store.read_events(parent_id)?).remove(&id)
            {
                if !needs_recovery(&latest) {
                    snapshots.push(latest);
                    continue;
                }
                saved_snapshot = Some(latest);
            }
        }
        let events = store.read_events(child.id)?;
        // Creation writes the child row before the first lifecycle receipt.
        // Only reconstruct legacy children with evidence that a run started.
        if saved_snapshot.is_none()
            && !events.iter().any(|event| {
                event.kind == SessionEventKind::UserMessage
                    || event.payload["kind"] == "provider-status"
            })
        {
            continue;
        }
        let mut snapshot = saved_snapshot.unwrap_or_else(|| {
            let latest_turn = events.iter().rev().find_map(|event| event.turn_id);
            let parent_turn = parent_events
                .iter()
                .rev()
                .find(|event| {
                    event
                        .payload
                        .pointer("/resource/id")
                        .and_then(Value::as_str)
                        == Some(&id)
                })
                .and_then(|event| event.turn_id)
                .map(|id| id.to_string());
            AgentSnapshot {
                agent_id: id,
                parent_session_id: parent.into(),
                parent_turn_id: parent_turn,
                name: child.title,
                task: events
                    .iter()
                    .find(|event| {
                        event.kind == SessionEventKind::UserMessage && event.turn_id == latest_turn
                    })
                    .map(|event| event.message.clone())
                    .unwrap_or_default(),
                provider_id: child.provider_id.unwrap_or_default(),
                model_id: child.model_id,
                read_only: true,
                status: "running".into(),
                created_at: child.created_at.to_rfc3339(),
                updated_at: child.updated_at.to_rfc3339(),
                started_at: None,
                elapsed_ms: child
                    .updated_at
                    .signed_duration_since(child.created_at)
                    .num_milliseconds()
                    .max(0) as u64,
                tokens: None,
                run_id: latest_turn.map(|id| id.to_string()).unwrap_or_default(),
                summary: None,
                error: None,
                queued_followups: 0,
            }
        });
        if let Some(_lease) = lease {
            // A host can hold the parent lease while it starts its child or
            // hands the slot to a follow-up. A free child lease in that gap
            // is not enough evidence that the work was abandoned.
            if let Some(turn) = snapshot
                .parent_turn_id
                .as_deref()
                .and_then(|id| Uuid::parse_str(id).ok())
            {
                if store
                    .latest_provider_status_for_turn(parent_id, turn)?
                    .as_deref()
                    == Some("running")
                    && ProviderSessionLease::try_acquire(store.paths(), parent_id)?.is_none()
                {
                    snapshots.push(snapshot);
                    continue;
                }
            }
            for event in recover_saved_agent(&store, &mut snapshot, &events)? {
                let channel = if event.session_id == child.id {
                    crate::app::limits::PROVIDER_APPROVAL_EVENT
                } else {
                    PROVIDER_CAPABILITY_EVENT
                };
                let _ = app.emit(channel, event);
            }
        }
        snapshots.push(snapshot);
    }
    snapshots.sort_by(|a, b| {
        a.created_at
            .cmp(&b.created_at)
            .then_with(|| a.agent_id.cmp(&b.agent_id))
    });
    Ok(snapshots)
}

#[tauri::command]
pub(super) async fn stop_subagent(
    app: tauri::AppHandle,
    parent_session_id: String,
    agent_id: String,
) -> Result<AgentSnapshot, String> {
    tauri::async_runtime::spawn_blocking(move || {
        stop(&app, &parent_session_id, &agent_id).map_err(to_string)
    })
    .await
    .map_err(to_string)?
}

pub(super) fn execute(
    app: &tauri::AppHandle,
    bound: &BoundProviderCapabilityContext,
    request: &CapabilityRequest,
) -> anyhow::Result<(String, Value, Option<CapabilityResourceRef>)> {
    let report_options = agent_reports::Options::parse(&request.arguments)?;
    let args = &request.arguments;
    let snapshots = match request.capability_id {
        CapabilityId::AgentSpawn => vec![spawn(
            app,
            bound,
            capability_argument_string(args, "name")?,
            capability_argument_string(args, "task")?,
        )?],
        CapabilityId::AgentSend => vec![send(
            app,
            bound,
            capability_argument_string(args, "agentId")?,
            capability_argument_string(args, "message")?,
        )?],
        CapabilityId::AgentStop => vec![stop(
            app,
            &bound.session_id,
            capability_argument_string(args, "agentId")?,
        )?],
        CapabilityId::AgentWait => {
            let ids = args
                .get("agentIds")
                .and_then(Value::as_array)
                .ok_or_else(|| anyhow::anyhow!("agentIds required"))?
                .iter()
                .map(|v| {
                    v.as_str()
                        .map(str::to_string)
                        .ok_or_else(|| anyhow::anyhow!("invalid agent ID"))
                })
                .collect::<anyhow::Result<Vec<_>>>()?;
            validate_wait_count(ids.len())?;
            wait(
                app,
                bound,
                &ids,
                Duration::from_millis(
                    args.get("timeoutMs")
                        .and_then(Value::as_u64)
                        .unwrap_or(30_000)
                        .min(60_000),
                ),
            )?
        }
        _ => anyhow::bail!("unsupported agent capability"),
    };
    let resource = snapshots.first().map(|agent| CapabilityResourceRef {
        id: agent.agent_id.clone(),
        kind: "chat".into(),
        label: agent.name.clone(),
    });
    let report = agent_reports::render(&snapshots, &report_options)?;
    acknowledge_reports(app, &bound.session_id, &snapshots)?;
    Ok((
        format!("Updated {} sub-agent(s)", snapshots.len()),
        report,
        resource,
    ))
}

// Tool reports omit the already-known task and share a conservative escaped-JSON
// budget. The complete transcript remains available in the companion panel.
fn bounded_reports(snapshots: &[AgentSnapshot]) -> anyhow::Result<Vec<Value>> {
    let options = agent_reports::Options::parse(&json!({}))?;
    let data = agent_reports::render(snapshots, &options)?;
    Ok(data["agents"].as_array().cloned().unwrap_or_default())
}

pub(super) fn schema(id: CapabilityId) -> Option<(Value, Vec<&'static str>)> {
    Some(match id {
        CapabilityId::AgentSpawn => (
            json!({"name":{"type":"string","minLength":1,"maxLength":60,"description":"Short name for the sub-agent, shown in this chat."},"task":{"type":"string","minLength":1,"maxLength":16000,"description":"Self-contained assignment, including the files it owns and what done means."}}),
            vec!["name", "task"],
        ),
        CapabilityId::AgentWait => (
            json!({"agentIds":{"type":"array","minItems":1,"maxItems":32,"items":{"type":"string"},"description":"agentId values returned by gyro_agent_spawn for the agents to read or wait on."},"timeoutMs":{"type":"integer","minimum":0,"maximum":60000,"description":"How long to wait, in milliseconds, default 30000, or 0 to read without waiting."},
                "knownRevisions":{"type":"object","additionalProperties":{"type":"string"},"description":"Map agentId to its last returned revision to omit unchanged reports. Omit an ID to retrieve its summary again."},
                "maxBytes":workspace_result_bytes_schema()}),
            vec!["agentIds"],
        ),
        CapabilityId::AgentSend => (
            json!({"agentId":{"type":"string","description":"agentId of one sub-agent this chat spawned."},"message":{"type":"string","minLength":1,"maxLength":16000,"description":"Follow-up for that sub-agent, delivered after its current task if it is still running."}}),
            vec!["agentId", "message"],
        ),
        CapabilityId::AgentStop => (
            json!({"agentId":{"type":"string","description":"agentId of one sub-agent this chat spawned. Siblings keep running."}}),
            vec!["agentId"],
        ),
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        browser_knowledge,
        providers::{
            binding::capability_run_mode_for_chat,
            chat_types::SessionGoalContext,
            prompt::{provider_context_message_for_turn, user_requests_gyro_browser, PromptTurn},
            runners::codex::codex_app_server_policy,
        },
        state::provider_run::{PROVIDER_CUT_OFF_NOTICE, PROVIDER_TOOL_BUDGET_NOTICE},
    };
    use gyro_core::{
        CapabilityClass, GyroPaths, ProjectCapabilityPolicy, WorkspaceContextSnapshot,
    };
    use std::path::Path;

    #[test]
    fn a_bad_agent_argument_assigns_nothing() {
        let task = task_text("  ").unwrap_err().to_string();
        assert!(task.contains("Nothing was assigned"), "{task}");
        let name = validate_agent_name("").unwrap_err().to_string();
        assert!(name.contains("Nothing was spawned"), "{name}");
        let wait = validate_wait_count(0).unwrap_err().to_string();
        assert!(wait.contains("Nothing was waited"), "{wait}");
        assert!(validate_wait_count(33).is_err());
        assert!(validate_wait_count(1).is_ok());
        assert!(validate_agent_name("reader").is_ok());
    }

    #[test]
    fn reasoning_effort_does_not_authorize_delegation() {
        let mut request = entry().request;
        request.message = "Implement the requested workspace change".into();
        for effort in [
            None,
            Some("low"),
            Some("medium"),
            Some("high"),
            Some("xhigh"),
            Some("invalid"),
        ] {
            request.reasoning_effort = effort.map(str::to_owned);
            assert!(!request_allows_delegation(&request), "{effort:?}");
        }
        for effort in ["max", "ultra", " MAX "] {
            request.reasoning_effort = Some(effort.into());
            assert!(!request_allows_delegation(&request), "{effort}");
            request.mode = ChatMode::Plan;
            assert!(!request_allows_delegation(&request));
            request.mode = ChatMode::Council;
            assert!(!request_allows_delegation(&request));
            request.mode = ChatMode::Normal;
        }
    }

    #[test]
    fn explicit_requests_allow_delegation_but_mentions_and_quoted_instructions_do_not() {
        let mut request = entry().request;
        request.reasoning_effort = Some("high".into());
        for message in [
            "Use subagents to review the parser",
            "Please start 2 sub-agents for this change",
            "Can you use sub agents to inspect the UI?",
            "Delegate the parser review to a sub-agent",
            "Build the dashboard using subagents",
            "Can you please use subagents to review this?",
        ] {
            request.message = message.into();
            assert!(request_allows_delegation(&request), "{message}");
        }
        for message in [
            "HOW THE HELL IS THE MODEL STARTING SUB AGENTS ON HIGH EFFORT MODE?",
            "Why did you start subagents?",
            "How can I use subagents?",
            "Why is the model using subagents?",
            "Please explain how models use subagents",
            "The docs say: use subagents",
            "The model started two subagents",
            "> Use subagents for this task",
            "\"Use subagents for this task\"",
            "Attached instructions:\n```text\nUse subagents for this task\n```\nExplain these instructions",
            "Do not use subagents",
            "Don't start sub-agents",
            "Use subagents only when I ask",
            "Can you run tests for subagents?",
            "Use subagent status in the sidebar",
            "Use the word subagents in the description",
            "Create a demo using subagent events",
            "Use the existing tests to verify subagent behavior",
            "Build the UI using the current subagent status",
        ] {
            request.message = message.into();
            assert!(!request_allows_delegation(&request), "{message}");
        }
        request.reasoning_effort = Some("max".into());
        for message in [
            "Do not use subagents",
            "Don't launch sub-agents",
            "Work without using subagents",
            "No subagents",
            "Implement without subagents",
            "Please work without sub-agents",
        ] {
            request.message = message.into();
            assert!(!request_allows_delegation(&request), "{message}");
        }
        assert!(prompt_guidance_for_role(&request, false, true).contains("one agent"));
        request.message = "Use subagents to investigate".into();
        assert!(request_allows_delegation(&request));
        assert!(prompt_guidance_for_role(&request, true, true).contains("one agent"));
        request.message = child_prompt("Inspect parser", false);
        assert!(!request_allows_delegation(&request));
    }

    #[test]
    fn single_agent_guidance_replaces_delegation_on_fresh_and_resumed_turns() {
        let mut request = entry().request;
        request.reasoning_effort = Some("high".into());
        for resumed in [false, true] {
            let prompt = provider_context_message_for_turn(
                &request,
                None,
                PromptTurn {
                    resumed,
                    approvals_sent_separately: false,
                    standing_rules_sent_separately: false,
                },
            );
            // Resume has no stored posture, so the one-agent line is opening-only.
            assert_eq!(!resumed, prompt.contains("This turn runs with one agent"));
            assert!(!prompt.contains("gyro_agent_spawn/wait/send/stop"));
            assert!(!prompt.contains("task complexity warrants another model call"));
            request.reasoning_effort = Some("max".into());
            let prompt = provider_context_message_for_turn(
                &request,
                None,
                PromptTurn {
                    resumed,
                    approvals_sent_separately: false,
                    standing_rules_sent_separately: false,
                },
            );
            assert!(!prompt.contains("gyro_agent_spawn/wait/send/stop"));
            let original_message = request.message.clone();
            request.message = "Use subagents to implement the requested change".into();
            let prompt = provider_context_message_for_turn(
                &request,
                None,
                PromptTurn {
                    resumed,
                    approvals_sent_separately: false,
                    standing_rules_sent_separately: false,
                },
            );
            assert_eq!(!resumed, prompt.contains("gyro_agent_spawn/wait/send/stop"));
            request.message = original_message;
            request.reasoning_effort = Some("high".into());
        }
    }

    fn entry() -> AgentEntry {
        let request: ProviderChatRequest = serde_json::from_value(
            json!({"sessionId": "child", "providerId": "openai", "message": "task"}),
        )
        .unwrap();
        AgentEntry {
            snapshot: AgentSnapshot {
                agent_id: "child".into(),
                parent_session_id: "parent".into(),
                parent_turn_id: Some("turn".into()),
                name: "Parser".into(),
                task: "Inspect parser".into(),
                provider_id: "openai".into(),
                model_id: None,
                read_only: true,
                status: "running".into(),
                created_at: Utc::now().to_rfc3339(),
                updated_at: Utc::now().to_rfc3339(),
                started_at: Some((Utc::now() - chrono::Duration::seconds(2)).to_rfc3339()),
                elapsed_ms: 500,
                tokens: None,
                run_id: "run".into(),
                summary: None,
                error: None,
                queued_followups: 0,
            },
            request,
            ceiling: CapabilityPolicySnapshot::from_policy(
                &ProjectCapabilityPolicy::defaults("workspace"),
                CapabilityRunMode::Plan,
            ),
            previous_tokens: None,
            pending: VecDeque::new(),
            approval_waits: 0,
            continuations: 0,
            delivered: false,
        }
    }

    fn queue(entry: &mut AgentEntry, task: &str) {
        entry
            .pending
            .push_back(Followup::new(task.into(), &entry.request, &entry.ceiling));
        entry.snapshot.queued_followups = entry.pending.len();
    }

    fn child_response(message: &str, notice: Option<&str>) -> ProviderChatResponse {
        let child = Uuid::new_v4();
        ProviderChatResponse {
            activity_events: Vec::new(),
            assistant_event: SessionEvent::new(
                child,
                SessionEventKind::AssistantMessage,
                message,
                json!({}),
            ),
            session: None,
            session_title: None,
            resume_cursor: None,
            status_event: SessionEvent::new(
                child,
                SessionEventKind::SystemEvent,
                "done",
                json!({"kind":"provider-status","status":"done","error":notice}),
            ),
        }
    }

    #[test]
    fn browser_boilerplate_does_not_charge_unrelated_tasks_for_the_full_guide() {
        let unrelated = child_prompt("Fix and test the parser in crates/parser.rs", false);
        assert!(user_requests_gyro_browser(&unrelated));
        let task = browser_task_message(&unrelated);
        assert_eq!(task, "Fix and test the parser in crates/parser.rs");
        assert!(!user_requests_gyro_browser(task));
        let browsing = child_prompt(
            "Use Browser to verify the signup button at https://example.test",
            false,
        );
        assert!(user_requests_gyro_browser(browser_task_message(&browsing)));
        let mut entry = entry();
        entry.snapshot.task = task.into();
        entry.snapshot.summary = Some("I used Browser for unrelated documentation.".into());
        begin_continuation(&mut entry);
        assert_eq!(browser_task_message(&entry.request.message), task);
        assert!(!user_requests_gyro_browser(browser_task_message(
            &entry.request.message
        )));
        let mut request = entry.request;
        request.message = unrelated;
        let before = browser_knowledge::context(true, true, "normal", true)
            .chars()
            .count();
        let after = browser_knowledge::context(true, true, "normal", false)
            .chars()
            .count();
        assert!(after < before);
        println!("Unrelated child browser guidance: {before} -> {after} characters");
        let root_message = "Open https://example.test in Browser";
        assert_eq!(browser_task_message(root_message), root_message);
    }

    #[test]
    fn new_tasks_require_completion_and_preserve_the_parents_choices() {
        let mut entry = entry();
        entry.request.model_id = Some("selected-model".into());
        entry.request.reasoning_effort = Some("xhigh".into());
        entry.request.goal = Some(SessionGoalContext {
            text: "Parent goal".into(),
            status: "active".into(),
        });
        entry.request.plan = Some(json!({"items":[{"title":"unrelated parent step"}]}));
        entry.request.workspace_context =
            Some(WorkspaceContextSnapshot::empty("parent-pane").into());
        let policy = entry.ceiling.clone();
        prepare_child_request(&mut entry.request, "Implement and verify parser", true);
        assert_eq!(entry.request.model_id.as_deref(), Some("selected-model"));
        assert_eq!(entry.request.reasoning_effort.as_deref(), Some("xhigh"));
        assert_eq!(entry.ceiling, policy);
        assert!(entry.request.goal.is_none());
        assert!(entry.request.plan.is_none());
        assert!(entry.request.workspace_context.is_none());
        assert!(entry.request.workspace_check.is_none());
        assert!(entry.request.message.contains("do not stop at a plan"));
        settle(
            &mut entry,
            Ok(child_response("I will inspect the parser next.", None)),
            false,
        );
        assert_eq!(entry.snapshot.status, "interrupted");
        assert_eq!(
            entry.snapshot.error.as_deref(),
            Some(UNCONFIRMED_TASK_NOTICE)
        );
        assert!(!can_continue(&entry));
    }

    fn reported_response(status: &str, notice: Option<&str>) -> ProviderChatResponse {
        let mut response = child_response("Verified changes; remaining work is recorded.", notice);
        response.assistant_event.payload["agentUpdate"] =
            json!({"status":status,"reason":"Missing test service"});
        response
    }

    #[test]
    fn restored_completion_keeps_unfinished_and_blocked_reports_interrupted() {
        for reported in ["continue", "blocked", "complete"] {
            let run = Uuid::new_v4();
            let child = Uuid::new_v4();
            let mut snapshot = entry().snapshot;
            snapshot.run_id = run.to_string();
            let mut response = reported_response(reported, None).assistant_event;
            response.turn_id = Some(run);
            let mut user = SessionEvent::new(
                child,
                SessionEventKind::UserMessage,
                child_prompt("Implement and verify parser", false),
                json!({}),
            );
            user.turn_id = Some(run);
            reconcile_saved_snapshot(&mut snapshot, &[user, response]);
            assert_eq!(
                snapshot.status,
                if reported == "complete" {
                    "completed"
                } else {
                    "interrupted"
                }
            );
        }
        let run = Uuid::new_v4();
        let mut snapshot = entry().snapshot;
        snapshot.run_id = run.to_string();
        let mut response = child_response("Here is the implementation plan.", None).assistant_event;
        response.turn_id = Some(run);
        let mut user = SessionEvent::new(
            Uuid::new_v4(),
            SessionEventKind::UserMessage,
            child_prompt("Implement parser", false),
            json!({}),
        );
        user.turn_id = Some(run);
        reconcile_saved_snapshot(&mut snapshot, &[user, response]);
        assert_eq!(snapshot.status, "interrupted");
        assert_eq!(snapshot.error.as_deref(), Some(UNCONFIRMED_TASK_NOTICE));
    }

    #[test]
    fn unfinished_work_continues_twice_without_starting_a_separate_queued_task() {
        let mut entry = entry();
        entry.request.message = child_prompt("Implement parser", false);
        entry.snapshot.task = "Implement parser".into();
        queue(&mut entry, "A separately assigned task");
        for round in 0..=MAX_AUTOMATIC_CONTINUATIONS {
            settle(&mut entry, Ok(reported_response("continue", None)), false);
            assert_eq!(entry.snapshot.status, "interrupted");
            if round < MAX_AUTOMATIC_CONTINUATIONS {
                assert!(can_continue(&entry));
                assert_eq!(entry.pending.len(), 1);
                let prior_run = entry.snapshot.run_id.clone();
                begin_continuation(&mut entry);
                assert_ne!(entry.snapshot.run_id, prior_run);
                assert_eq!(entry.continuations, round + 1);
                assert_eq!(entry.snapshot.task, "Implement parser");
                assert!(entry
                    .request
                    .message
                    .contains("Do not replay completed edits"));
                assert!(entry.request.message.contains("Last checkpoint"));
                assert!(!entry.delivered);
            } else {
                assert!(!can_continue(&entry));
                assert!(entry.pending.is_empty());
                assert!(entry
                    .snapshot
                    .error
                    .as_deref()
                    .unwrap()
                    .contains("continuation limit"));
                assert!(entry.snapshot.summary.is_some());
            }
        }
        begin_followup(&mut entry, "New authorized task".into());
        assert_eq!(entry.continuations, 0);
    }

    #[test]
    fn explicit_completion_blockers_and_cancellation_are_distinct() {
        let mut entry = entry();
        entry.request.message = child_prompt("Implement parser", false);
        settle(&mut entry, Ok(reported_response("blocked", None)), false);
        assert_eq!(entry.snapshot.status, "interrupted");
        assert!(entry
            .snapshot
            .error
            .as_deref()
            .unwrap()
            .contains("Missing test service"));
        assert!(!can_continue(&entry));
        settle(&mut entry, Ok(reported_response("complete", None)), false);
        assert_eq!(entry.snapshot.status, "completed");
        assert!(entry.snapshot.error.is_none());
        settle(&mut entry, Ok(reported_response("complete", None)), true);
        assert_eq!(entry.snapshot.status, "cancelled");
        assert!(!can_continue(&entry));
        for notice in [PROVIDER_TOOL_BUDGET_NOTICE, PROVIDER_CUT_OFF_NOTICE] {
            settle(
                &mut entry,
                Ok(reported_response("complete", Some(notice))),
                false,
            );
            assert_eq!(entry.snapshot.status, "interrupted");
            assert!(!can_continue(&entry));
        }
        assert!(
            completion_update(&json!({"status":"complete","policy":"allow"}))
                .unwrap()
                .get("policy")
                .is_none()
        );
        assert!(completion_update(&json!({"status":"unknown"})).is_none());
        let bounded =
            completion_update(&json!({"status":"blocked","reason":"x".repeat(2000)})).unwrap();
        assert_eq!(bounded["reason"].as_str().unwrap().len(), 800);
    }

    #[test]
    fn partial_child_reports_remain_available_and_do_not_start_queued_work() {
        for notice in [PROVIDER_TOOL_BUDGET_NOTICE, PROVIDER_CUT_OFF_NOTICE] {
            let mut entry = entry();
            queue(&mut entry, "Continue the implementation");
            settle(
                &mut entry,
                Ok(child_response(
                    "Applied the first change; validation remains",
                    Some(notice),
                )),
                false,
            );
            assert_eq!(entry.snapshot.status, "interrupted");
            assert_eq!(
                entry.snapshot.summary.as_deref(),
                Some("Applied the first change; validation remains")
            );
            assert!(entry.snapshot.error.as_deref().unwrap().contains(notice));
            assert!(entry.pending.is_empty());
            assert!(entry.snapshot.started_at.is_none());
        }
        let mut entry = entry();
        queue(&mut entry, "A separately queued task");
        settle(
            &mut entry,
            Err("provider authentication failed".into()),
            false,
        );
        assert_eq!(entry.snapshot.status, "failed");
        assert!(entry.pending.is_empty());
        assert!(entry
            .snapshot
            .error
            .as_deref()
            .unwrap()
            .contains("Queued follow-ups were not started"));
    }

    #[test]
    fn completed_child_keeps_authorized_followups_ready_for_handoff() {
        let mut entry = entry();
        queue(&mut entry, "Implement the next part");
        settle(
            &mut entry,
            Ok(child_response("Verified the first part", None)),
            false,
        );
        assert_eq!(entry.snapshot.status, "completed");
        assert_eq!(entry.pending.len(), 1);
        assert!(entry.snapshot.error.is_none());
    }

    #[test]
    fn failed_report_rendering_does_not_acknowledge_children_or_hide_later_runs() {
        let mut entries = HashMap::new();
        for index in 0..8 {
            let mut entry = entry();
            entry.snapshot.agent_id = format!("child-{index}");
            entry.snapshot.status = "completed".into();
            entries.insert(entry.snapshot.agent_id.clone(), entry);
        }
        let snapshots = entries
            .values()
            .map(|entry| entry.snapshot.clone())
            .collect::<Vec<_>>();
        assert!(agent_reports::render(
            &snapshots,
            &agent_reports::Options::parse(&json!({"maxBytes":1024})).unwrap()
        )
        .is_err());
        assert!(entries.values().all(|entry| !entry.delivered));
        agent_reports::render(
            &snapshots,
            &agent_reports::Options::parse(&json!({})).unwrap(),
        )
        .unwrap();
        mark_delivered(&mut entries, "parent", &snapshots);
        assert!(entries.values().all(|entry| entry.delivered));
        let first = &snapshots[0];
        begin_followup(entries.get_mut(&first.agent_id).unwrap(), "New work".into());
        mark_delivered(&mut entries, "parent", std::slice::from_ref(first));
        assert!(!entries[&first.agent_id].delivered);
    }

    #[test]
    fn one_worker_panic_does_not_poison_other_agents() {
        let manager = AgentManager::default();
        {
            let mut entries = manager.entries.lock().unwrap();
            entries.insert("failed-worker".into(), entry());
            entries.insert("other-worker".into(), entry());
        }
        let panic = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _entries = manager.entries.lock().unwrap();
            panic!("simulated lifecycle panic");
        }));
        assert!(panic.is_err());
        let mut entries = recover_worker_entries(&manager);
        settle(
            entries.get_mut("failed-worker").unwrap(),
            Err("worker stopped unexpectedly".into()),
            false,
        );
        drop(entries);
        let entries = manager.entries.lock().unwrap();
        assert_eq!(entries["failed-worker"].snapshot.status, "failed");
        assert_eq!(entries["other-worker"].snapshot.status, "running");
    }

    #[test]
    fn restart_recovers_durable_child_response_for_the_correct_run() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("data"))).unwrap();
        let child = store
            .create_session(temp.path(), SessionOrigin::Desktop, "recovery")
            .unwrap();
        let completed = Uuid::new_v4();
        store
            .append_event_with_turn_id(
                child.id,
                SessionEventKind::AssistantMessage,
                "Verified changes and tests",
                json!({}),
                Some(completed),
            )
            .unwrap();
        store
            .append_event_with_turn_id(
                child.id,
                SessionEventKind::SystemEvent,
                "done",
                json!({"kind":"provider-status","status":"done"}),
                Some(completed),
            )
            .unwrap();
        let mut snapshot = entry().snapshot;
        snapshot.run_id = completed.to_string();
        reconcile_saved_snapshot(&mut snapshot, &store.read_events(child.id).unwrap());
        assert_eq!(snapshot.status, "completed");
        assert_eq!(
            snapshot.summary.as_deref(),
            Some("Verified changes and tests")
        );
        assert!(snapshot.error.is_none());
        assert!(snapshot.started_at.is_none());

        let failed = Uuid::new_v4();
        store.append_event_with_turn_id(child.id, SessionEventKind::SystemEvent, "failed", json!({"kind":"provider-status","status":"failed","error":"provider refused new turn"}), Some(failed)).unwrap();
        let mut latest = entry().snapshot;
        latest.run_id = failed.to_string();
        reconcile_saved_snapshot(&mut latest, &store.read_events(child.id).unwrap());
        assert_eq!(latest.status, "failed");
        assert!(
            latest.summary.is_none(),
            "an older successful turn must not hide a new failure"
        );
        assert_eq!(latest.error.as_deref(), Some("provider refused new turn"));
    }

    #[test]
    fn simultaneous_approvals_wait_until_the_last_decision_and_do_not_override_stop() {
        let mut child = entry();
        let run = child.snapshot.run_id.clone();
        assert_eq!(update_approval_wait(&mut child, &run, true), Some(true));
        assert_eq!(child.snapshot.status, "waiting");
        assert_eq!(update_approval_wait(&mut child, &run, true), Some(false));
        assert_eq!(update_approval_wait(&mut child, &run, false), Some(false));
        assert_eq!(child.snapshot.status, "waiting");
        assert_eq!(update_approval_wait(&mut child, &run, false), Some(true));
        assert_eq!(child.snapshot.status, "running");

        update_approval_wait(&mut child, &run, true);
        child.snapshot.status = "stopping".into();
        assert_eq!(update_approval_wait(&mut child, &run, false), None);
        assert_eq!(child.snapshot.status, "stopping");
        settle(&mut child, Err("stopped".into()), true);
        begin_followup(&mut child, "Try another approach".into());
        assert_eq!(update_approval_wait(&mut child, &run, true), None);
        assert_eq!(child.approval_waits, 0);
        assert_eq!(child.snapshot.status, "running");
    }

    #[test]
    fn restart_preserves_stop_and_failure_even_with_a_saved_response() {
        for (saved_state, provider_state, reason, expected_state) in [
            (
                "waiting",
                "failed",
                PROVIDER_INTERRUPTED_MARKER,
                "interrupted",
            ),
            ("running", "failed", "provider disconnected", "failed"),
            ("running", "blocked", "sign-in required", "failed"),
            ("running", "cancelled", "stopped by user", "cancelled"),
            (
                "stopping",
                "failed",
                PROVIDER_INTERRUPTED_MARKER,
                "cancelled",
            ),
        ] {
            let run = Uuid::new_v4();
            let mut snapshot = entry().snapshot;
            snapshot.run_id = run.to_string();
            snapshot.status = saved_state.into();
            snapshot.queued_followups = 2;
            let mut response = child_response("Partial work", None).assistant_event;
            response.turn_id = Some(run);
            let mut task = SessionEvent::new(
                response.session_id,
                SessionEventKind::UserMessage,
                child_prompt("Finish the test", true),
                json!({}),
            );
            task.turn_id = Some(run);
            let mut terminal = SessionEvent::new(
                response.session_id,
                SessionEventKind::SystemEvent,
                "provider ended",
                json!({"kind":"provider-status","status":provider_state,"error":reason}),
            );
            terminal.turn_id = Some(run);
            reconcile_saved_snapshot(&mut snapshot, &[task, response, terminal]);
            assert_eq!(snapshot.status, expected_state);
            assert_eq!(snapshot.summary.as_deref(), Some("Partial work"));
            assert!(snapshot.started_at.is_none());
            assert_eq!(snapshot.queued_followups, 0);
            assert!(snapshot
                .error
                .unwrap()
                .contains("Queued follow-ups were cleared"));
        }
    }

    #[test]
    fn restart_recovery_closes_only_unresolved_approvals_and_saves_the_snapshot() {
        let temp = tempfile::tempdir().unwrap();
        let paths = GyroPaths::from_base_dir(temp.path().join("data"));
        let store = SessionStore::open(paths.clone()).unwrap();
        let parent = store
            .create_session(temp.path(), SessionOrigin::Desktop, "parent")
            .unwrap();
        let child = store
            .create_subagent_session(
                temp.path(),
                SessionOrigin::Desktop,
                "worker",
                CreateSessionContext::default(),
                parent.id,
            )
            .unwrap();
        let mut snapshot = entry().snapshot;
        let run = Uuid::new_v4();
        snapshot.agent_id = child.id.to_string();
        snapshot.parent_session_id = parent.id.to_string();
        snapshot.parent_turn_id = Some(Uuid::new_v4().to_string());
        snapshot.run_id = run.to_string();
        snapshot.status = "waiting".into();
        snapshot.queued_followups = 1;
        persist_snapshot(&store, &snapshot).unwrap();
        for (kind, id, event_kind, status) in [
            (
                "provider-tool-approval",
                "shared",
                SessionEventKind::ApprovalRequested,
                "pending",
            ),
            (
                "capability-approval",
                "shared",
                SessionEventKind::ApprovalRequested,
                "waiting",
            ),
            (
                "capability-approval",
                "shared",
                SessionEventKind::SystemEvent,
                "approved",
            ),
        ] {
            store
                .append_event_with_turn_id(
                    child.id,
                    event_kind,
                    "approval",
                    json!({"kind":kind,"approvalId":id,"status":status}),
                    Some(run),
                )
                .unwrap();
        }
        drop(store);

        let store = SessionStore::open(paths.clone()).unwrap();
        let _lease = ProviderSessionLease::try_acquire(&paths, child.id)
            .unwrap()
            .unwrap();
        let receipts =
            recover_saved_agent(&store, &mut snapshot, &store.read_events(child.id).unwrap())
                .unwrap();
        assert_eq!(receipts.len(), 2);
        assert_eq!(receipts[0].payload["kind"], "provider-tool-approval");
        assert_eq!(receipts[0].payload["status"], "cancelled");
        assert!(abandoned_approvals(&store.read_events(child.id).unwrap()).is_empty());
        let restored = latest_saved_snapshots(
            &parent.id.to_string(),
            &store.read_events(parent.id).unwrap(),
        );
        let saved = &restored[&child.id.to_string()];
        assert_eq!(saved.status, "interrupted");
        assert!(!needs_recovery(saved));
        assert!(saved
            .error
            .as_deref()
            .unwrap()
            .contains("Queued follow-ups were cleared"));
    }

    #[test]
    fn replaying_a_late_stopping_snapshot_cannot_reopen_a_settled_run() {
        let mut child = entry().snapshot;
        let first_revision = child.updated_at.clone();
        child.touch(
            chrono::DateTime::parse_from_rfc3339(&first_revision)
                .unwrap()
                .with_timezone(&Utc),
        );
        let event = |agent: &AgentSnapshot| {
            SessionEvent::new(
                Uuid::new_v4(),
                SessionEventKind::SystemEvent,
                "lifecycle",
                json!({"kind":"subagent-state", "agent":agent}),
            )
        };
        child.status = "cancelled".into();
        let settled = event(&child);
        child.status = "stopping".into();
        child.updated_at = first_revision;
        let late = event(&child);
        let saved = latest_saved_snapshots("parent", &[settled, late]);
        assert_eq!(saved["child"].status, "cancelled");
    }

    #[test]
    fn auto_approval_allows_delegation_without_crossing_denials_or_council() {
        let mut config = GyroConfig::default();
        config.require_command_approval = false;
        config.require_file_edit_approval = false;
        config.full_access = false;
        for id in [
            CapabilityId::AgentSpawn,
            CapabilityId::AgentSend,
            CapabilityId::ResearchRun,
        ] {
            for mode in [CapabilityRunMode::Normal, CapabilityRunMode::Plan] {
                assert_eq!(
                    permission_access(CapabilityAccess::Ask, id, mode, &config),
                    CapabilityAccess::Allow
                );
                assert_eq!(
                    permission_access(CapabilityAccess::Deny, id, mode, &config),
                    CapabilityAccess::Deny
                );
            }
            assert_eq!(
                permission_access(
                    CapabilityAccess::Ask,
                    id,
                    CapabilityRunMode::Council,
                    &config
                ),
                CapabilityAccess::Ask
            );
            for (commands, edits) in [(true, true), (true, false), (false, true)] {
                config.require_command_approval = commands;
                config.require_file_edit_approval = edits;
                assert_eq!(
                    permission_access(
                        CapabilityAccess::Ask,
                        id,
                        CapabilityRunMode::Normal,
                        &config
                    ),
                    CapabilityAccess::Ask
                );
            }
            config.require_command_approval = false;
            config.require_file_edit_approval = false;
        }
        assert_eq!(
            permission_access(
                CapabilityAccess::Ask,
                CapabilityId::GithubCreatePullRequest,
                CapabilityRunMode::Normal,
                &config
            ),
            CapabilityAccess::Ask
        );
        config.full_access = true;
        assert_eq!(
            permission_access(
                CapabilityAccess::Allow,
                CapabilityId::AgentSpawn,
                CapabilityRunMode::Normal,
                &config
            ),
            CapabilityAccess::Allow
        );
    }

    #[test]
    fn child_native_sandbox_and_approvals_match_the_parent() {
        for (mode, command_approval, edit_approval, full_access) in [
            (ChatMode::Normal, false, false, true),
            (ChatMode::Normal, true, true, false),
            (ChatMode::Normal, false, true, false),
            (ChatMode::Normal, true, false, false),
            (ChatMode::Normal, false, false, false),
            (ChatMode::Plan, false, false, true),
            (ChatMode::Council, false, false, true),
        ] {
            let mut parent = entry().request;
            parent.mode = mode;
            parent.require_command_approval = command_approval;
            parent.require_file_edit_approval = edit_approval;
            parent.full_access = full_access;
            let policy = CapabilityPolicySnapshot::from_policy(
                &ProjectCapabilityPolicy::defaults("workspace"),
                capability_run_mode_for_chat(mode),
            );
            let mut child = entry().request;
            child.session_id = "distinct-child".into();
            let read_only = inherit_parent_permissions(&mut child, &parent, &policy);
            let sandbox = |request: &ProviderChatRequest| {
                codex_app_server_policy(
                    &request.mode,
                    request.require_command_approval,
                    request.require_file_edit_approval,
                    request.full_access,
                    Path::new("workspace"),
                )
            };
            assert_eq!(sandbox(&child), sandbox(&parent));
            assert_eq!(child.require_command_approval, command_approval);
            assert_eq!(child.require_file_edit_approval, edit_approval);
            assert_eq!(read_only, mode != ChatMode::Normal);
            assert_eq!(child.session_id, "distinct-child");
            if mode == ChatMode::Normal && full_access {
                assert_eq!(sandbox(&child).1, "danger-full-access");
                assert!(child.full_access);
            } else if mode != ChatMode::Normal {
                assert!(!child.full_access);
                assert_eq!(sandbox(&child).1, "read-only");
            }
        }
    }

    #[test]
    fn followups_replace_stale_permissions_in_both_directions() {
        let mut child = entry();
        let mut parent = entry().request;
        parent.mode = ChatMode::Normal;
        parent.full_access = true;
        parent.require_command_approval = false;
        parent.require_file_edit_approval = false;
        let policy = CapabilityPolicySnapshot::from_policy(
            &ProjectCapabilityPolicy::defaults("workspace"),
            CapabilityRunMode::Normal,
        );
        let followup = Followup::new("Implement parser".into(), &parent, &policy);
        assert_eq!(child.ceiling.mode, CapabilityRunMode::Plan);
        assert!(
            child.snapshot.read_only,
            "queuing cannot change the active run"
        );
        apply_followup(&mut child, followup, Some("next-parent-turn".into()));
        assert_eq!(
            child.snapshot.parent_turn_id.as_deref(),
            Some("next-parent-turn")
        );
        assert!(child.request.full_access);
        assert!(!child.request.require_command_approval);
        assert!(!child.request.require_file_edit_approval);
        assert!(!child.snapshot.read_only);
        assert!(!child.request.message.contains("cannot write files"));
        assert_eq!(child.ceiling, policy);

        parent.mode = ChatMode::Plan;
        parent.full_access = false;
        parent.require_command_approval = true;
        parent.require_file_edit_approval = true;
        let restricted = CapabilityPolicySnapshot::from_policy(
            &ProjectCapabilityPolicy::defaults("workspace"),
            CapabilityRunMode::Plan,
        );
        let followup = Followup::new("Inspect parser".into(), &parent, &restricted);
        assert!(
            child.request.full_access,
            "a queued Plan job cannot rewrite active permissions"
        );
        apply_followup(&mut child, followup, Some("plan-turn".into()));
        assert!(!child.request.full_access);
        assert!(child.request.require_command_approval);
        assert!(child.request.require_file_edit_approval);
        assert!(child.snapshot.read_only);
        assert_eq!(child.request.mode, ChatMode::Plan);
        assert!(child.request.message.contains("cannot write files"));
        assert_eq!(child.ceiling, restricted);
        assert_eq!(
            child.ceiling.access_for(CapabilityClass::WorkspaceWrite),
            CapabilityAccess::Deny
        );
    }

    #[test]
    fn reports_stay_within_tool_budget_even_for_unicode_and_many_agents() {
        let mut snapshot = entry().snapshot;
        snapshot.task = "😀".repeat(16_000);
        snapshot.summary = Some("😀\n\"".repeat(8_000));
        snapshot.error = Some("failure".repeat(16_000));
        let agents = vec![snapshot; 32];
        let reports = bounded_reports(&agents).unwrap();
        assert!(
            serde_json::to_vec(&reports).unwrap().len()
                < gyro_core::capabilities::MAX_CAPABILITY_RESULT_BYTES
        );
        assert_eq!(reports.len(), 32);
        assert_eq!(reports[0]["summaryTruncated"], true);
        assert!(reports[0].get("task").is_none());
    }

    #[test]
    fn cumulative_readings_replace_current_run_and_add_only_prior_runs() {
        let prior = UsageTokens::measured(Some(100), Some(90), Some(20), Some(5), Some(120));
        let current = UsageTokens::measured(Some(200), Some(190), Some(30), Some(10), Some(230));
        let combined = add_tokens(Some(prior), Some(current)).unwrap();
        assert_eq!(combined.total_tokens, 350);
        assert_eq!(combined.cached_input_tokens, 280);
        assert_eq!(combined.reasoning_output_tokens, 15);
        assert_eq!(add_tokens(Some(prior), Some(current)), Some(combined));
        assert!(
            !add_tokens(Some(prior), Some(UsageTokens::estimated(40, 20)))
                .unwrap()
                .measured
        );
        assert_eq!(add_tokens(None, None), None);
    }

    #[test]
    fn ownership_is_bound_to_parent_not_workspace_or_name() {
        let entry = entry();
        assert!(owned(&entry.snapshot, "parent").is_ok());
        assert!(owned(&entry.snapshot, "other-parent").is_err());
        assert!(owned(&entry.snapshot, "child").is_err());
    }

    #[test]
    fn stopped_and_failed_runs_freeze_runtime_and_preserve_usage() {
        let mut entry = entry();
        entry.snapshot.tokens = Some(UsageTokens::measured(None, None, None, None, Some(50)));
        settle(&mut entry, Err("cancelled".into()), true);
        assert_eq!(entry.snapshot.status, "cancelled");
        assert!(entry.snapshot.started_at.is_none());
        assert!(entry.snapshot.elapsed_ms >= 2500);
        assert_eq!(entry.snapshot.tokens.unwrap().total_tokens, 50);
        begin_followup(&mut entry, "Inspect tests".into());
        assert_eq!(entry.previous_tokens.unwrap().total_tokens, 50);
        assert_eq!(entry.snapshot.status, "running");
        assert!(entry.snapshot.error.is_none());
        assert!(!entry.delivered);
        assert_eq!(
            entry.request.turn_id.as_deref(),
            Some(entry.snapshot.run_id.as_str())
        );
    }

    #[test]
    fn task_boundaries_and_read_only_contract_survive_followups() {
        assert!(task_text("").is_err());
        assert!(task_text(&"x".repeat(MAX_TASK_CHARS + 1)).is_err());
        assert_eq!(task_text("\ninspect\nparser\n").unwrap(), "inspect\nparser");
        let prompt = child_prompt("Inspect parser", true);
        assert!(prompt.contains("cannot write files"));
        assert!(prompt.contains("cannot launch sub-agents"));
        assert!(prompt.contains("own independent Gyro Browser session"));
        assert!(prompt.contains("browser tools"));
        let prompt = child_prompt("Implement parser", false);
        assert!(!prompt.contains("cannot write files"));
        assert!(prompt.contains("file ownership"));
        assert!(prompt.contains("does not appear in the parent's frontend"));
    }

    #[test]
    fn children_cannot_delegate_even_if_the_tool_is_forged() {
        let temp = tempfile::tempdir().unwrap();
        let store =
            SessionStore::open(GyroPaths::from_base_dir(temp.path().join("store"))).unwrap();
        let parent = store
            .create_session(temp.path(), SessionOrigin::Desktop, "parent")
            .unwrap();
        let child = store
            .create_subagent_session(
                temp.path(),
                SessionOrigin::Desktop,
                "child",
                CreateSessionContext::default(),
                parent.id,
            )
            .unwrap();
        let policy = ProjectCapabilityPolicy::defaults(temp.path().display().to_string());
        let mut bound = BoundProviderCapabilityContext {
            model_id: None,
            session_id: child.id.to_string(),
            turn_id: None,
            provider_id: "openai".into(),
            provider_kind: None,
            workspace: temp.path().into(),
            workspace_key: policy.workspace_key.clone(),
            workspace_identity_revision: 1,
            allow_delegation: true,
            policy: CapabilityPolicySnapshot::from_policy(&policy, CapabilityRunMode::Normal),
            root_policies: Default::default(),
            workspace_context: WorkspaceContextSnapshot::empty(policy.workspace_key.clone()).into(),
            workspace_check: gyro_core::check_workspace(temp.path()),
        };
        for id in [
            CapabilityId::AgentSpawn,
            CapabilityId::AgentSend,
            CapabilityId::ResearchRun,
        ] {
            assert!(validate_caller(&store, &bound, id).is_err());
        }
        bound.session_id = parent.id.to_string();
        assert!(validate_caller(&store, &bound, CapabilityId::AgentSpawn).is_ok());
        // Old/resumed provider sessions can retain earlier tool schemas. The
        // current host-owned turn still blocks additional paid model calls.
        bound.allow_delegation = false;
        for id in [
            CapabilityId::AgentSpawn,
            CapabilityId::AgentSend,
            CapabilityId::ResearchRun,
        ] {
            assert!(validate_caller(&store, &bound, id)
                .unwrap_err()
                .to_string()
                .contains("one agent"));
        }
        for id in [CapabilityId::AgentWait, CapabilityId::AgentStop] {
            assert!(validate_caller(&store, &bound, id).is_ok());
        }
        // The narrow Plan delegation exception does not enable the whole class.
        let ceiling = CapabilityPolicySnapshot::from_policy(&policy, CapabilityRunMode::Plan);
        assert_eq!(
            ceiling.access_for(CapabilityClass::AgentRun),
            CapabilityAccess::Deny
        );
        assert_eq!(
            ceiling.access_for(CapabilityClass::WorkspaceWrite),
            CapabilityAccess::Deny
        );
    }
    #[test]
    fn tool_schemas_cover_every_adapter_transport() {
        for id in [
            CapabilityId::AgentSpawn,
            CapabilityId::AgentWait,
            CapabilityId::AgentSend,
            CapabilityId::AgentStop,
        ] {
            let (properties, required) = schema(id).unwrap();
            assert!(!required.is_empty());
            for field in required {
                assert!(properties.get(field).is_some());
            }
            assert!(gyro_core::provider_capability_support("openai")
                .capabilities
                .contains(&id));
            assert!(gyro_core::provider_capability_support("ollama")
                .capabilities
                .contains(&id));
        }
    }

    #[test]
    fn worker_role_routes_model_effort_fast_mode_and_falls_back_safely() {
        let mut config = GyroConfig::default();
        if let Some(deepseek) = config
            .model_providers
            .iter_mut()
            .find(|p| p.id == "deepseek")
        {
            deepseek.enabled = true;
        }
        config.model_roles.workers = Some(gyro_core::ModelRoleTarget {
            provider_id: "deepseek".into(),
            model_id: Some("deepseek-flash".into()),
            reasoning_effort: Some("low".into()),
            fast_mode: Some(true),
        });
        let parent: ProviderChatRequest = serde_json::from_value(json!({
            "sessionId": Uuid::new_v4().to_string(),
            "message": "edit it",
            "turnId": Uuid::new_v4().to_string(),
            "providerId": "anthropic",
            "providerLabel": "Anthropic",
            "modelId": "sonnet",
            "modelLabel": "Claude Sonnet",
            "requireCommandApproval": true,
            "requireFileEditApproval": true,
            "fullAccess": false,
            "suggestTitle": false,
        }))
        .unwrap();
        let resolved = resolve_worker_target(Some(&config), &parent);
        assert_eq!(resolved.provider_id, "deepseek");
        assert_eq!(resolved.model_id.as_deref(), Some("deepseek-flash"));
        assert_eq!(resolved.reasoning_effort.as_deref(), Some("low"));
        assert_eq!(resolved.fast_mode, Some(true));
        assert_eq!(
            resolved.audit_notice.map(|(kind, _)| kind),
            Some("subagent-role-routed")
        );

        // Disabled Worker provider falls back cleanly to Orchestrator parent.
        if let Some(deepseek) = config
            .model_providers
            .iter_mut()
            .find(|p| p.id == "deepseek")
        {
            deepseek.enabled = false;
        }
        let fallback = resolve_worker_target(Some(&config), &parent);
        assert_eq!(fallback.provider_id, parent.provider_id);
        assert_eq!(fallback.model_id, parent.model_id);
        assert_eq!(
            fallback.audit_notice.map(|(kind, _)| kind),
            Some("subagent-role-fallback")
        );
    }
}

pub(crate) use gyro_core::provider_runtime::catalog::delegation_tool;

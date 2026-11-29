//! Advisory consultation role (`gyro_ask_advisor` capability and manual `/advisor`).
//!
//! Runs strictly in no-tool advisory mode (`ChatMode::Council` +
//! `InternalRequestPurpose::Advisor`) so the Advisor can provide architectural
//! guidance and trade-off analysis without mutating the workspace or recursively
//! spawning tools/subagents.

use crate::{
    capabilities::access::capability_argument_string,
    capability_output_budget,
    capability_workspace_helpers::{workspace_result_byte_limit, workspace_result_bytes_schema},
    delegated_agents,
    providers::{
        chat_types::{ChatMode, InternalRequestPurpose, ProviderChatRequest},
        retry::run_provider_chat_with_retry,
    },
    state::provider_run::BoundProviderCapabilityContext,
    stores::{open_store, parse_uuid, to_string},
    usage::guard::UsageContext,
};
use anyhow::{bail, ensure, Result};
use gyro_core::{
    provider_runtime::{
        advisory::supports_code_review_provider, api_config::provider_adapter_with_kind,
    },
    CapabilityId, CapabilityRequest, CapabilityResourceRef, CreateSessionContext, GyroConfig,
    GyroPaths, ModelRoleTarget, Session, SessionEvent, SessionEventKind, SessionOrigin,
    SessionStore, UsageOrigin,
};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{Mutex, OnceLock},
};
use uuid::Uuid;

const ADVISOR_SCHEMA: &str = "gyro.advisor.v1";
const MAX_QUESTION_CHARS: usize = 8_000;
const MAX_CONTEXT_CHARS: usize = 24_000;
const MAX_TITLE_CHARS: usize = 60;
const MAX_TRACKED_TURNS: usize = 256;

const ADVISOR_SYSTEM_PROMPT: &str = r#"You are the Gyro Advisor for a coding workbench.

You have been consulted for a focused second opinion on an architectural decision,
debugging impasse, or implementation trade-off. You have no tools and cannot inspect
files beyond the question and context provided below.

Rules:
- Give a direct, concrete recommendation first.
- Highlight the top risks, edge cases, or hidden assumptions.
- Prefer explicit trade-offs over hedging; do not claim to have run commands or read files not provided.
- Keep the answer concise and actionable for the orchestrator or developer."#;

#[derive(Default)]
struct AdvisorTurnBudget {
    counts: HashMap<String, u8>,
}

impl AdvisorTurnBudget {
    fn claim(&mut self, key: &str, max_calls: u8) -> Result<u8> {
        let count = self.counts.get(key).copied().unwrap_or(0);
        ensure!(
            count < max_calls,
            "Advisor call limit reached for this turn ({max_calls} max). Continue with the guidance already received or ask the user."
        );
        if self.counts.len() >= MAX_TRACKED_TURNS && !self.counts.contains_key(key) {
            self.counts.clear();
        }
        let next = count.saturating_add(1);
        self.counts.insert(key.to_string(), next);
        Ok(next)
    }
}

fn turn_budget() -> &'static Mutex<AdvisorTurnBudget> {
    static BUDGET: OnceLock<Mutex<AdvisorTurnBudget>> = OnceLock::new();
    BUDGET.get_or_init(Default::default)
}

pub(crate) fn schema(id: CapabilityId) -> Option<(Value, Vec<&'static str>)> {
    match id {
        CapabilityId::AdvisorConsult => Some((
            json!({
                "question": {
                    "type": "string",
                    "description": "The architectural decision, debugging impasse, or trade-off to consult the Advisor about."
                },
                "context": {
                    "type": "string",
                    "description": "Optional concise code excerpts, error traces, or constraints the Advisor needs to answer without reading workspace files."
                },
                "responseOffset": {
                    "type": "integer",
                    "minimum": 0,
                    "description": "Character offset when continuing a truncated Advisor response."
                },
                "maxBytes": workspace_result_bytes_schema()
            }),
            vec!["question"],
        )),
        _ => None,
    }
}

/// Whether the MCP tool server should advertise `gyro_ask_advisor` for this session.
pub(crate) fn can_advertise_advisor_tool(session_id: &str) -> bool {
    if !delegated_agents::can_delegate(session_id) {
        return false;
    }
    let Ok(paths) = GyroPaths::for_current_user() else {
        return false;
    };
    let Ok(config) = GyroConfig::load(&paths) else {
        return false;
    };
    resolve_advisor_target(&config, true).is_ok()
}

struct ResolvedAdvisor {
    provider_id: String,
    provider_label: String,
    model_id: Option<String>,
    model_label: Option<String>,
    reasoning_effort: Option<String>,
    fast_mode: Option<bool>,
}

fn resolve_advisor_target(
    config: &GyroConfig,
    require_auto_consult: bool,
) -> Result<ResolvedAdvisor> {
    let target: &ModelRoleTarget = config.model_roles.advisor.as_ref().ok_or_else(|| {
        anyhow::anyhow!("No Advisor model is configured in Settings → Providers → Model Roles.")
    })?;
    if require_auto_consult && !config.model_roles.advisor_auto_consult {
        bail!(
            "Automatic Advisor consultations are turned off in Settings → Providers → Model Roles."
        );
    }
    let provider = config
        .model_providers
        .iter()
        .find(|item| item.id == target.provider_id && item.enabled)
        .ok_or_else(|| {
            anyhow::anyhow!(
                "Advisor provider '{}' is not enabled in Settings → Providers.",
                target.provider_id
            )
        })?;
    let kind = provider_adapter_with_kind(&provider.id, provider.kind.as_deref()).kind;
    ensure!(
        supports_code_review_provider(&provider.id, kind),
        "Advisor provider '{}' does not support verified no-tool advisory execution.",
        provider.display_name
    );
    let model_id = target
        .model_id
        .clone()
        .or_else(|| provider.default_model_id.clone());
    let model_label = model_id.clone();
    Ok(ResolvedAdvisor {
        provider_id: provider.id.clone(),
        provider_label: provider.display_name.clone(),
        model_id,
        model_label,
        reasoning_effort: target.reasoning_effort.clone(),
        fast_mode: target.fast_mode,
    })
}

fn validate_top_level_caller(store: &SessionStore, session_id: Uuid) -> Result<Session> {
    let session = store
        .get_session(session_id)?
        .ok_or_else(|| anyhow::anyhow!("session is unavailable"))?;
    ensure!(
        session.parent_session_id.is_none(),
        "Only a top-level chat may consult the Advisor; subagents cannot recurse."
    );
    ensure!(
        store.advisory_session_purpose(session.id)?.is_none(),
        "Advisory sessions cannot consult the Advisor."
    );
    Ok(session)
}

fn build_advisor_prompt(question: &str, context: Option<&str>) -> String {
    let mut prompt = format!("{ADVISOR_SYSTEM_PROMPT}\n\n## Question\n{question}");
    if let Some(ctx) = context.map(str::trim).filter(|value| !value.is_empty()) {
        prompt.push_str("\n\n## Context\n");
        prompt.push_str(ctx);
    }
    prompt
}

fn advisor_title(question: &str) -> String {
    let first_line = question
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("Consultation");
    let prefix = "Advisor: ";
    let max_body = MAX_TITLE_CHARS.saturating_sub(prefix.len());
    let body: String = first_line.chars().take(max_body).collect();
    format!("{prefix}{body}")
}

fn trim_bounded(raw: &str, max_chars: usize, field: &str) -> Result<String> {
    let trimmed = raw.trim();
    ensure!(!trimmed.is_empty(), "{field} is required");
    ensure!(
        trimmed.chars().count() <= max_chars,
        "{field} exceeds the {max_chars}-character Advisor limit"
    );
    Ok(trimmed.to_string())
}

struct ConsultationOutput {
    advisor_session_id: Uuid,
    title: String,
    provider_id: String,
    provider_label: String,
    model_id: Option<String>,
    reasoning_effort: Option<String>,
    fast_mode: Option<bool>,
    response: String,
}

fn run_consultation(
    app: &tauri::AppHandle,
    store: &SessionStore,
    config: &GyroConfig,
    parent: &Session,
    parent_turn_id: Option<Uuid>,
    question: &str,
    context: Option<&str>,
    require_auto_consult: bool,
) -> Result<ConsultationOutput> {
    let advisor = resolve_advisor_target(config, require_auto_consult)?;
    let title = advisor_title(question);
    let child = store.create_subagent_session(
        &parent.workspace_path,
        SessionOrigin::Desktop,
        &title,
        CreateSessionContext {
            workspace_mode: parent.workspace_mode,
            branch: parent.branch.clone(),
            worktree_name: parent.worktree_name.clone(),
            provider_id: Some(advisor.provider_id.clone()),
            provider_label: Some(advisor.provider_label.clone()),
            model_id: advisor.model_id.clone(),
            model_label: advisor.model_label.clone(),
            reasoning_effort: advisor.reasoning_effort.clone(),
        },
        parent.id,
    )?;
    store.assign_advisory_session(child.id, InternalRequestPurpose::Advisor)?;
    let advisor_turn = Uuid::new_v4();
    if let Some(parent_turn) = parent_turn_id {
        let _ = store.link_usage_turn(child.id, advisor_turn, parent.id, parent_turn);
    }
    let message = build_advisor_prompt(question, context);
    let mut request = ProviderChatRequest {
        session_id: child.id.to_string(),
        message,
        turn_id: Some(advisor_turn.to_string()),
        provider_id: advisor.provider_id.clone(),
        provider_label: Some(advisor.provider_label.clone()),
        model_id: advisor.model_id.clone(),
        model_label: advisor.model_label.clone(),
        reasoning_effort: advisor.reasoning_effort.clone(),
        fast_mode: advisor.fast_mode,
        require_command_approval: true,
        require_file_edit_approval: true,
        full_access: false,
        suggest_title: false,
        workspace_path: Some(parent.workspace_path.display().to_string()),
        mode: ChatMode::Council,
        goal: None,
        plan: None,
        attachments: Vec::new(),
        workspace_context: None,
        workspace_check: None,
        side_chat_context: None,
        internal_purpose: Some(InternalRequestPurpose::Advisor),
        project_memory: None,
        workflow_run_id: None,
    };
    request.internal_purpose = Some(InternalRequestPurpose::Advisor);
    let _ = store.append_event_with_turn_id(
        child.id,
        SessionEventKind::UserMessage,
        question.to_string(),
        json!({
            "kind": "advisor-question",
            "parentSessionId": parent.id,
            "parentTurnId": parent_turn_id,
        }),
        Some(advisor_turn),
    );
    let output = run_provider_chat_with_retry(
        store,
        app,
        &request,
        None,
        UsageContext::new(UsageOrigin::Advisor),
    )
    .map_err(anyhow::Error::msg)?;
    let _ = store.append_event_with_turn_id(
        child.id,
        SessionEventKind::AssistantMessage,
        output.response.clone(),
        json!({
            "kind": "advisor-response",
            "providerId": advisor.provider_id,
            "modelId": advisor.model_id,
            "reasoningEffort": advisor.reasoning_effort,
            "fastMode": advisor.fast_mode,
        }),
        Some(advisor_turn),
    );
    Ok(ConsultationOutput {
        advisor_session_id: child.id,
        title,
        provider_id: advisor.provider_id,
        provider_label: advisor.provider_label,
        model_id: advisor.model_id,
        reasoning_effort: advisor.reasoning_effort,
        fast_mode: advisor.fast_mode,
        response: output.response,
    })
}

pub(crate) fn execute(
    app: &tauri::AppHandle,
    bound: &BoundProviderCapabilityContext,
    request: &CapabilityRequest,
) -> Result<(String, Value, Option<CapabilityResourceRef>)> {
    workspace_result_byte_limit(&request.arguments)?;
    capability_output_budget::offset(&request.arguments, "responseOffset")?;
    let question = trim_bounded(
        capability_argument_string(&request.arguments, "question")?,
        MAX_QUESTION_CHARS,
        "question",
    )?;
    let context = match request.arguments.get("context").and_then(Value::as_str) {
        Some(raw) if !raw.trim().is_empty() => {
            Some(trim_bounded(raw, MAX_CONTEXT_CHARS, "context")?)
        }
        _ => None,
    };
    let store = open_store().map_err(anyhow::Error::msg)?;
    let parent_uuid = Uuid::parse_str(&bound.session_id)?;
    let parent = validate_top_level_caller(&store, parent_uuid)?;
    let config = GyroConfig::load(store.paths())?;
    let max_calls = config.model_roles.max_advisor_calls_per_turn;
    // Verify advisor configuration before claiming a per-turn slot.
    let _ = resolve_advisor_target(&config, true)?;
    let budget_key = format!(
        "{}:{}",
        bound.session_id,
        bound.turn_id.as_deref().unwrap_or("turn")
    );
    let call_number = turn_budget()
        .lock()
        .map_err(|_| anyhow::anyhow!("advisor call budget lock unavailable"))?
        .claim(&budget_key, max_calls)?;
    let parent_turn_uuid = bound
        .turn_id
        .as_deref()
        .and_then(|value| Uuid::parse_str(value).ok());
    let consultation = run_consultation(
        app,
        &store,
        &config,
        &parent,
        parent_turn_uuid,
        &question,
        context.as_deref(),
        true,
    )?;
    let mut data = capability_output_budget::text_result(
        json!({
            "schema": ADVISOR_SCHEMA,
            "advisorSessionId": consultation.advisor_session_id,
            "providerId": consultation.provider_id,
            "providerLabel": consultation.provider_label,
            "modelId": consultation.model_id,
            "reasoningEffort": consultation.reasoning_effort,
            "fastMode": consultation.fast_mode,
            "callNumber": call_number,
            "maxCallsPerTurn": max_calls,
            "truncated": false,
            "response": consultation.response,
        }),
        &[capability_output_budget::TextField {
            pointer: "/response",
            window: "responseWindow",
            offset: "responseOffset",
            tail: false,
        }],
        &request.arguments,
    )?;
    data["truncated"] = data["responseWindow"]["truncated"].clone();
    Ok((
        format!(
            "Consulted Advisor ({}) — call {call_number}/{max_calls}",
            consultation
                .model_id
                .as_deref()
                .unwrap_or(&consultation.provider_label)
        ),
        data,
        Some(CapabilityResourceRef {
            id: consultation.advisor_session_id.to_string(),
            kind: "chat".into(),
            label: consultation.title,
        }),
    ))
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AdvisorConsultResponse {
    pub(crate) advisor_session_id: String,
    pub(crate) provider_id: String,
    pub(crate) provider_label: String,
    pub(crate) model_id: Option<String>,
    pub(crate) assistant_event: SessionEvent,
}

/// Manual `/advisor <question>` command invoked directly by the user from chat.
#[tauri::command]
pub(crate) async fn run_advisor_consult(
    app: tauri::AppHandle,
    session_id: String,
    question: String,
    context: Option<String>,
    turn_id: Option<String>,
) -> std::result::Result<AdvisorConsultResponse, String> {
    crate::features::remote_access::require_local_control(&app, &session_id)?;
    let question = trim_bounded(&question, MAX_QUESTION_CHARS, "question").map_err(to_string)?;
    let context = match context {
        Some(raw) if !raw.trim().is_empty() => {
            Some(trim_bounded(&raw, MAX_CONTEXT_CHARS, "context").map_err(to_string)?)
        }
        _ => None,
    };
    tauri::async_runtime::spawn_blocking(move || -> Result<AdvisorConsultResponse> {
        let store = open_store().map_err(anyhow::Error::msg)?;
        let session_uuid = parse_uuid(&session_id).map_err(anyhow::Error::msg)?;
        let parent = validate_top_level_caller(&store, session_uuid)?;
        let config = GyroConfig::load(store.paths())?;
        let turn_uuid = turn_id
            .as_deref()
            .and_then(|value| Uuid::parse_str(value).ok())
            .unwrap_or_else(Uuid::new_v4);
        let consultation = run_consultation(
            &app,
            &store,
            &config,
            &parent,
            Some(turn_uuid),
            &question,
            context.as_deref(),
            false,
        )?;
        let model_tag = consultation
            .model_id
            .as_deref()
            .unwrap_or(&consultation.provider_label);
        let body = format!("**Advisor ({model_tag})**\n\n{}", consultation.response);
        let assistant_event = store.append_event_with_turn_id(
            parent.id,
            SessionEventKind::AssistantMessage,
            body,
            json!({
                "kind": "advisor-consultation",
                "advisorSessionId": consultation.advisor_session_id,
                "providerId": consultation.provider_id,
                "providerLabel": consultation.provider_label,
                "modelId": consultation.model_id,
                "reasoningEffort": consultation.reasoning_effort,
                "fastMode": consultation.fast_mode,
            }),
            Some(turn_uuid),
        )?;
        Ok(AdvisorConsultResponse {
            advisor_session_id: consultation.advisor_session_id.to_string(),
            provider_id: consultation.provider_id,
            provider_label: consultation.provider_label,
            model_id: consultation.model_id,
            assistant_event,
        })
    })
    .await
    .map_err(|error| format!("advisor worker failed: {error}"))?
    .map_err(to_string)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn advisor_schema_describes_every_argument() {
        let (props, required) = schema(CapabilityId::AdvisorConsult).unwrap();
        assert_eq!(required, vec!["question"]);
        for (name, prop) in props.as_object().unwrap() {
            let desc = prop
                .get("description")
                .and_then(Value::as_str)
                .unwrap_or("");
            assert!(!desc.trim().is_empty(), "missing description for {name}");
        }
    }

    #[test]
    fn turn_budget_enforces_per_turn_cap() {
        let mut budget = AdvisorTurnBudget::default();
        assert_eq!(budget.claim("sess:turn1", 2).unwrap(), 1);
        assert_eq!(budget.claim("sess:turn1", 2).unwrap(), 2);
        let err = budget.claim("sess:turn1", 2).unwrap_err().to_string();
        assert!(err.contains("limit reached"));
        // Separate turn has its own budget.
        assert_eq!(budget.claim("sess:turn2", 2).unwrap(), 1);
    }

    #[test]
    fn top_level_guard_rejects_subagents_and_advisory_sessions() {
        let dir = tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(dir.path().to_path_buf())).unwrap();
        let root = dir.path().join("repo");
        std::fs::create_dir_all(&root).unwrap();
        let parent = store
            .create_session(&root, SessionOrigin::Desktop, "Main chat")
            .unwrap();
        assert!(validate_top_level_caller(&store, parent.id).is_ok());

        let child = store
            .create_subagent_session(
                &root,
                SessionOrigin::Desktop,
                "Worker",
                CreateSessionContext::default(),
                parent.id,
            )
            .unwrap();
        assert!(validate_top_level_caller(&store, child.id)
            .unwrap_err()
            .to_string()
            .contains("subagents cannot recurse"));

        let advisory = store
            .create_session(&root, SessionOrigin::Desktop, "Advisory")
            .unwrap();
        store
            .assign_advisory_session(advisory.id, InternalRequestPurpose::Advisor)
            .unwrap();
        assert!(validate_top_level_caller(&store, advisory.id)
            .unwrap_err()
            .to_string()
            .contains("Advisory sessions cannot consult"));
    }

    #[test]
    fn resolve_advisor_respects_auto_consult_and_provider_readiness() {
        let mut config = GyroConfig::default();
        assert!(resolve_advisor_target(&config, true).is_err());

        if let Some(anthropic) = config
            .model_providers
            .iter_mut()
            .find(|p| p.id == "anthropic")
        {
            anthropic.enabled = true;
        }
        config.model_roles.advisor = Some(ModelRoleTarget {
            provider_id: "anthropic".into(),
            model_id: Some("claude-opus-5-5".into()),
            reasoning_effort: Some("high".into()),
            fast_mode: None,
        });
        config.model_roles.advisor_auto_consult = false;
        // Tool auto-consult blocked when toggle is off, manual trigger still allowed.
        assert!(resolve_advisor_target(&config, true).is_err());
        let manual = resolve_advisor_target(&config, false).unwrap();
        assert_eq!(manual.provider_id, "anthropic");
        assert_eq!(manual.model_id.as_deref(), Some("claude-opus-5-5"));
        assert_eq!(manual.reasoning_effort.as_deref(), Some("high"));

        config.model_roles.advisor_auto_consult = true;
        assert!(resolve_advisor_target(&config, true).is_ok());
    }
}

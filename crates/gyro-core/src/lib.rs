#![recursion_limit = "256"]

pub mod account;
pub mod acp_session;
pub mod acp_usage;
pub mod agent_relay;
pub mod agent_sessions;
pub mod antigravity_cli;
mod api_compatibility;
pub mod artifacts;
pub mod automations;
pub mod capabilities;
mod chat_http;
pub mod cli_install;
pub mod cli_path;
pub mod cli_updates;
pub mod cloud_connection;
pub mod code_reviews;
pub mod config;
pub mod council;
pub mod credentials;
mod cursor_input;
pub mod design;
pub mod diff;
pub mod doctor;
pub mod efficiency;
pub mod execution;
pub mod fast_mode;
pub mod file_review;
pub mod github;
pub mod grok;
pub mod harness;
pub mod ipc;
mod json_bytes;
pub mod keychain;
pub mod kimi_acp;
pub mod local_check;
pub mod model_retirements;
pub mod model_roles;
pub mod mutations;
pub mod ollama;
pub mod openai_compatible;
mod opencode_policy;
pub mod paths;
pub mod policy;
pub mod process_guard;
pub mod project_import;
pub mod project_memory;
pub mod provider_contract;
pub mod provider_cooldown;
pub mod provider_health;
pub mod provider_install;
pub mod provider_observation;
pub mod provider_permissions;
pub mod provider_registry;
pub mod provider_retry;
pub mod provider_stream;
pub mod security;
pub mod sessions;
pub mod sqlite;
pub mod text_stream;
pub mod timing;
pub mod turn_changes;
pub mod usage;
pub mod usage_receipts;
#[cfg(test)]
mod warm_process;
pub mod web_fetch;
pub mod workflows;
pub mod workspace_check;
pub mod workspace_roots;
pub mod workspace_sandbox;
pub mod workspace_write;
pub mod worktrees;

pub use account::{
    generate_pkce_flow, logout_account, refresh_account_session, start_account_login,
    stored_account_session, token_storage_key, PkceFlow,
};
pub use automations::{
    Automation, AutomationExecutionContext, AutomationRun, AutomationRunStatus, AutomationSchedule,
    AutomationStatus, AutomationStore, AutomationTriageState, CreateAutomationRequest,
};
pub use capabilities::{
    advertised_capability_descriptors, capability_advertised_for_mode, capability_descriptor,
    capability_path_is_sensitive, normalize_capability_relative_path, provider_capability_manifest,
    provider_capability_support, provider_capability_support_with_kind,
    sanitize_capability_summary, validate_capability_result_data, CapabilityAccess,
    CapabilityApprovalDecision, CapabilityCallEvent, CapabilityClass, CapabilityDescriptor,
    CapabilityError, CapabilityId, CapabilityInvocationContext, CapabilityPolicySnapshot,
    CapabilityRequest, CapabilityResourceRef, CapabilityResponse, CapabilityResult,
    CapabilityRunMode, CapabilityStatus, ProjectCapabilityGrant, ProjectCapabilityPolicy,
    ProviderCapabilitySupport, WorkspaceContextSnapshot, CAPABILITY_DESCRIPTORS,
    CAPABILITY_SCHEMA_V1, MAX_CAPABILITY_RESULT_BYTES, PROVIDER_CAPABILITY_IPC_SCHEMA_V1,
    PROVIDER_CAPABILITY_MANIFEST_SCHEMA_V1,
};
pub use cli_install::{
    provider_cli_install_plan, CliInstallMethod, CliInstallPlan, CliInstallPlanReport,
    CliInstallUnavailable,
};
pub use cli_path::{augmented_gui_path, user_cli_paths};
pub use cli_updates::{
    apply_cli_updates, check_cli_updates, CliUpdateApplyResult, CliUpdateCheckReport,
    CliUpdateOffer,
};
pub use config::{
    AccountOidcConfig, AccountSessionState, CommandProfile, CommandProfileReadiness, GyroConfig,
    ModelProviderConfig, RemovedProvider,
};
pub use council::{
    barrier_decision, build_synthesizer_user_prompt, built_in_council_presets,
    council_capability_allowed, council_run_dir, ensure_council_run_dir, final_run_status,
    parse_council_synthesis, read_council_run_manifest, read_seat_artifact, resolve_ready_seats,
    seat_label_map, successful_seat_answers, validate_seat_count, write_council_run_manifest,
    write_council_snapshot, write_seat_artifact, write_synthesis_artifact, CouncilAttachmentRef,
    CouncilBarrierDecision, CouncilConfig, CouncilContextSnapshot, CouncilDisagreement,
    CouncilDisagreementPosition, CouncilPreset, CouncilRun, CouncilRunStatus, CouncilRunTotals,
    CouncilSeat, CouncilSeatAnswer, CouncilSeatStatus, CouncilSynthesis, CouncilToolPolicy,
    CouncilUniqueInsight, COUNCIL_MAX_SEATS, COUNCIL_MIN_SEATS, COUNCIL_SCHEMA_V1,
    DEFAULT_SEAT_TIMEOUT_SECONDS, DEFAULT_SYNTHESIZER_TIMEOUT_SECONDS, SYNTHESIZER_SYSTEM_PROMPT,
};
pub use credentials::{
    apply_stored_provider_api_key, clear_stored_provider_api_key, credential_store_paths,
    env_name_is_credential, path_is_credential_store, provider_api_key_account,
    provider_api_key_env_name, provider_api_key_value, provider_credential_env_vars,
    provider_has_api_key, provider_id_from_program, provider_supports_api_key,
    relative_path_is_in_credential_store, set_stored_provider_api_key, stored_provider_api_key,
    stored_provider_api_key_env, try_apply_stored_provider_api_key, try_provider_api_key_value,
    try_stored_provider_api_key_env, CredentialPolicy,
};
pub use doctor::{DoctorCheck, DoctorReport, DoctorStatus};
pub use execution::{
    register_process_group, run_command, terminate_live_process_groups, unregister_process_group,
    CancellationToken, ExecutionChunk, ExecutionOutcome, ExecutionRequest, ExecutionStream,
    ExecutionTermination,
};
pub use file_review::{
    build_summary_prompt, cached_summaries, content_hash as file_review_content_hash,
    ensure_file_review_schema, fallback_summary, parse_summary_response, store_summaries,
    FileChangeInput, FileChangeSummary, FileReviewDecision, SummarySource,
    CHANGE_SUMMARY_SYSTEM_PROMPT, FILE_REVIEW_SCHEMA, MAX_SUMMARY_FILES,
};
pub use github::{
    create_pull_request, github_availability, list_pull_requests, list_workflow_runs,
    pull_request_for_branch, rerun_workflow, workflow_run_detail, workflow_run_logs,
    CreatePullRequestRequest, GithubAvailability, GithubPullRequest, GithubRunState,
    GithubWorkflowJob, GithubWorkflowRun, GithubWorkflowRunDetail, GithubWorkflowStep,
    GITHUB_SCHEMA_V1, MAX_PULL_REQUESTS, MAX_WORKFLOW_RUNS,
};
pub use harness::{
    decode_provider_resume_cursor, harness_payload_value, sanitize_harness_text,
    sanitize_provider_response_text, validate_harness_payload_value,
    validate_mutation_approval_policy, validate_provider_resume_cursor_value,
    ApprovalRequestPayload, DiffProposalPayload, FileEditProposalPayload, HarnessRunStatus,
    ProviderDiagnosticsPayload, ProviderResumeCursorPayload, ProviderRunPayload,
    TerminalRequestPayload, HARNESS_SCHEMA_V1,
};
pub use ipc::{
    app_not_running_message, request_app_automate, request_desktop_provider_capability,
    AppNotification, AppNotificationKind, AutomateAction, AutomateRequest, AutomateResponse,
    AutomateSummary, DesktopProviderApprovalBehavior, DesktopProviderApprovalRequest,
    DesktopProviderApprovalResponse, AUTOMATE_IPC_SCHEMA_V1,
    DESKTOP_PROVIDER_APPROVAL_IPC_SCHEMA_V1,
};
pub use kimi_acp::{
    check_acp_health, check_kimi_acp_health, discard_warm_acp, discover_acp_models,
    plan_mode_denies_approval, run_kimi_acp, warm_acp_capability_nonce, AcpModel,
    AcpModelDiscovery, KimiAcpActivity, KimiAcpApprovalDecision, KimiAcpApprovalKind,
    KimiAcpApprovalRequest, KimiAcpHealth, KimiAcpHealthStatus, KimiAcpMode, KimiAcpOutput,
    KimiAcpRequest,
};
pub use model_roles::{
    ModelRoleTarget, ModelRolesConfig, DEFAULT_MAX_ADVISOR_CALLS_PER_TURN,
    MAX_ADVISOR_CALLS_PER_TURN, MAX_REVIEWER_ROLES, MIN_ADVISOR_CALLS_PER_TURN,
};
pub use mutations::{
    apply_provider_mutation_transaction, apply_provider_mutation_transaction_with_cancellation,
    begin_provider_mutation_transaction, begin_provider_mutation_transaction_for_turn,
    begin_provider_mutation_transaction_with_cancellation, decide_mutation_proposal,
    decide_mutation_proposal_with_cancellation, measure_proposal_line_counts,
    mutation_approval_payload, mutation_decision_was_cancelled,
    prepare_claude_provider_mutation_transaction, prepare_provider_mutation_transaction,
    prepare_provider_text_replacement_transaction, recover_provider_mutation_transactions,
    review_mutation_proposal, MutationDecision, MutationDecisionResult, MutationReview,
    PendingProviderMutationCommit, PreparedProviderMutationTransaction, ProviderFileChange,
    ProviderFileChangeKind, ProviderMutationJournalContext, ProviderMutationRecoveryReport,
    ProviderMutationResult,
};
pub use ollama::{
    discover_ollama_model, discover_ollama_model_with_cancellation, discover_ollama_models,
    ollama_chat, ollama_chat_with_cancellation, ollama_endpoint, ollama_tool_chat,
    ollama_tool_chat_with_progress, OllamaChatRequest, OllamaChatResponse, OllamaDiscovery,
    OllamaModel, OllamaRuntimeStatus, OllamaToolCall, OllamaToolChatRequest,
    DEFAULT_OLLAMA_BASE_URL, OLLAMA_CANCELLED_MESSAGE,
};
pub use openai_compatible::{
    openai_compat_endpoint, openai_compat_host_is_loopback, openai_compat_list_model_metadata,
    openai_compat_list_models, openai_compat_tool_chat, openai_compat_tool_chat_with_progress,
    OpenAiCompatChatRequest, OpenAiCompatChatResponse, OpenAiCompatDiscovery, OpenAiCompatModel,
    OpenAiCompatToolCall, OPENAI_COMPAT_CANCELLED_MESSAGE,
};
pub use paths::GyroPaths;
pub use policy::{CommandDecision, PermissionPolicy};
pub use provider_contract::{
    audit_provider_args, executable_provider_contracts, is_cli_argument_error, probe_provider_args,
    provider_cli_contract, provider_cli_contracts, stream_contract_failure, ArgAcceptance,
    ArgContractViolation, PromptDelivery, ProviderCliContract, ARG_CONTRACT_MARKER, ARG_TERMINATOR,
    PROVIDER_ARG_PROBE_TIMEOUT, STREAM_CONTRACT_MARKER,
};
pub use provider_health::{
    invalidate_provider_health_cache, provider_account_label, provider_health, provider_mode_label,
    provider_runtime_status_from_output, provider_subscription_label,
    should_skip_codex_login_for_external_env, ProviderHealthCheck, ProviderHealthRequest,
    ProviderHealthService, PROVIDER_HEALTH_CACHE_TTL,
};
pub use provider_install::{
    install_command, install_guide, install_hint, ProviderInstallGuide, PROVIDER_INSTALL_GUIDES,
};
pub use provider_permissions::{
    acp_permission_args, approval_posture, approve_for_me_acp_request_requires_prompt,
    approve_for_me_argv_requires_prompt, approve_for_me_claude_request_requires_prompt,
    approve_for_me_command_requires_prompt, approve_for_me_keeps_escalations,
    approve_for_me_path_is_sensitive, approve_for_me_path_read_requires_prompt,
    approve_for_me_path_read_requires_prompt_in_workspace,
    approve_for_me_path_write_requires_prompt, claude_permission_mode, codex_execution_policy,
    grok_session_meta, ApprovalPosture,
};
pub use provider_registry::{
    execution_kind_for, health_kind_for, is_custom_provider_id, is_openai_compatible_provider,
    provider_accepts_images, provider_descriptor, provider_is_executable,
    provider_is_executable_for, provider_registry, ProviderDescriptor, ProviderExecutionKind,
    ProviderHealthKind, ProviderSupportTier, CUSTOM_PROVIDER_PREFIX, OPENAI_COMPATIBLE_KIND,
};
pub use provider_runtime::{discard_warm_codex, warm_codex_capability_nonce};
pub use provider_stream::{
    extract_codex_agent_message_text, extract_provider_session_id, extract_provider_text_chunk,
    extract_provider_text_value, ProviderTextChunk,
};
pub use sessions::{
    CreateSessionContext, MutationProposal, MutationProposalOperation, MutationProposalStatus,
    ProviderSessionBinding, Session, SessionEvent, SessionEventKind, SessionEventPage,
    SessionOrigin, SessionStore, SessionWorkspaceMode, WorkspaceIdentity, WorkspaceRootIdentity,
};
pub use sqlite::{
    checkpoint_wal_passive, configure_connection, is_busy_error, open_private_database,
    optimize_connection, quick_check, with_busy_retry, with_busy_retry_n, DEFAULT_BUSY_RETRIES,
    DEFAULT_BUSY_TIMEOUT,
};
pub use usage::{
    budget_decision, budget_state, call_ceiling_tokens, estimate_tokens, exceeds_call_ceiling,
    guard_decision, provider_rate_limits, provider_usage_totals_since, recent_usage,
    record_provider_rate_limits, replace_provider_rate_limits, session_usage_totals,
    set_auto_compact_percent, set_provider_budget, usage_totals_since, BudgetLevel, BudgetState,
    GuardVerdict, PauseReason, PauseScope, PauseState, ProviderRateLimitRecord, RecentUsage,
    UsageBudget, UsageEntry, UsageGuardConfig, UsageOrigin, UsageOriginTotals, UsageOutcome,
    UsageTokens, UsageTotals,
};
pub use web_fetch::{fetch_text, WebFetchPage, MAX_WEB_FETCH_BYTES};
pub use workspace_check::{
    check_workspace, check_workspace_with_timeout, is_workspace_unavailable_error,
    record_prepared_workspace, WorkspaceCheckReport, WorkspaceCheckStatus, WorkspaceGitBrief,
    WORKSPACE_CHECK_SCHEMA_V1, WORKSPACE_CHECK_TIMEOUT, WORKSPACE_UNAVAILABLE_MESSAGE,
};
pub use worktrees::{
    create_worktree, git_top_level, slugify as slugify_worktree_name, validate_branch_name,
    validate_worktree_name, WorktreeSessionPlan,
};

pub mod provider_runtime;

#[cfg(test)]
mod upgrade_bench;

use crate::provider_runtime::{
    host::{
        emit_provider_activity_event, emit_provider_chat_event, emit_provider_context_usage,
        RunnerHost,
    },
    limits::{PROVIDER_CHAT_INACTIVITY_TIMEOUT_SECS, PROVIDER_CHAT_MAX_RUNTIME_SECS},
    native_args::build_grok_acp_program_args,
    support::{
        provider_billed_usage_from_acp_tokens, provider_chat_cwd, provider_output_summary,
        provider_stream_failure_detail, sanitize_provider_approval_details,
    },
    types::{
        ChatMode, PromptTurn, ProviderActivity, ProviderApprovalDecision, ProviderChatRequest,
        ProviderContextUsage, ProviderResumeCursor, ProviderRunAttempt, ProviderRunnerOutput,
    },
};
use crate::{
    apply_provider_mutation_transaction_with_cancellation, kimi_acp::run_kimi_acp_with_context,
    CredentialPolicy, HarnessRunStatus, KimiAcpApprovalDecision, KimiAcpApprovalKind, KimiAcpMode,
    KimiAcpRequest, PreparedProviderMutationTransaction, ProviderSessionBinding,
};
use anyhow::Context;
use base64::Engine;
use std::{
    io::Write,
    path::Path,
    sync::{atomic::AtomicBool, Arc, Mutex},
    time::Duration,
};
#[derive(Clone, Copy)]
pub struct AcpProviderRuntime {
    pub label: &'static str,
    pub program: &'static str,
    pub args: &'static [&'static str],
    pub auth_methods: &'static [&'static str],
    pub cursor_kind: &'static str,
    pub default_model: &'static str,
    pub runner: &'static str,
}

fn normalize_acp_activity_path(workspace: &Path, raw: &str) -> String {
    let candidate = Path::new(raw);
    if let Ok(rel) = candidate.strip_prefix(workspace) {
        let text = rel.to_string_lossy().replace('\\', "/");
        if !text.is_empty() {
            return text;
        }
    }
    if candidate.is_absolute() {
        if let (Ok(canonical_ws), Ok(canonical_target)) = (
            std::fs::canonicalize(workspace),
            std::fs::canonicalize(candidate),
        ) {
            if let Ok(rel) = canonical_target.strip_prefix(&canonical_ws) {
                let text = rel.to_string_lossy().replace('\\', "/");
                if !text.is_empty() {
                    return text;
                }
            }
        }
    }
    raw.to_string()
}

fn merge_acp_tool_activity(
    activity: &mut ProviderActivity,
    previous: &ProviderActivity,
    provider_label: &str,
) {
    if activity.id != previous.id {
        return;
    }
    if activity.kind == "tool" && activity.label == format!("{provider_label} tool") {
        activity.kind = previous.kind.clone();
        activity.label = previous.label.clone();
    }
    if activity.detail.is_none() {
        activity.detail = previous.detail.clone();
    }
    if activity.file_counts.is_none() {
        activity.file_counts = previous.file_counts;
    }
}

#[cfg(test)]
mod activity_tests {
    use super::*;

    #[test]
    fn status_only_acp_updates_preserve_tool_identity_and_failure() {
        let previous = ProviderActivity {
            id: "fetch-1".into(),
            kind: "tool".into(),
            label: "gyro_web_fetch".into(),
            detail: Some("https://docs.example/models".into()),
            file_counts: None,
            note: None,
            status: "running".into(),
        };
        let mut update = ProviderActivity {
            label: "xAI tool".into(),
            detail: None,
            status: "failed".into(),
            ..previous.clone()
        };
        merge_acp_tool_activity(&mut update, &previous, "xAI");
        assert_eq!(update.label, "gyro_web_fetch");
        assert_eq!(update.detail, previous.detail);
        assert_eq!(update.status, "failed");

        let mut other = ProviderActivity {
            id: "fetch-2".into(),
            label: "xAI tool".into(),
            detail: None,
            ..update.clone()
        };
        merge_acp_tool_activity(&mut other, &previous, "xAI");
        assert_eq!(other.label, "xAI tool");
        assert_eq!(other.detail, None);
    }

    #[test]
    fn status_only_acp_updates_preserve_command_kind_and_diff_counts() {
        let previous = ProviderActivity {
            id: "edit-1".into(),
            kind: "file".into(),
            label: "Updated README.md".into(),
            detail: Some("README.md".into()),
            file_counts: Some((3, 1)),
            note: None,
            status: "running".into(),
        };
        let mut update = ProviderActivity {
            kind: "tool".into(),
            label: "Kimi tool".into(),
            detail: None,
            file_counts: None,
            status: "done".into(),
            ..previous.clone()
        };
        merge_acp_tool_activity(&mut update, &previous, "Kimi");
        assert_eq!(update.kind, "file");
        assert_eq!(update.label, previous.label);
        assert_eq!(update.file_counts, Some((3, 1)));
        assert_eq!(update.status, "done");
    }

    #[test]
    fn normalize_acp_activity_path_strips_workspace_prefix() {
        let ws = Path::new("/Users/wytze/Gyro");
        assert_eq!(
            normalize_acp_activity_path(ws, "/Users/wytze/Gyro/packages/ui/src/surfaces.tsx"),
            "packages/ui/src/surfaces.tsx"
        );
        assert_eq!(
            normalize_acp_activity_path(ws, "packages/ui/src/surfaces.tsx"),
            "packages/ui/src/surfaces.tsx"
        );
        assert_eq!(
            normalize_acp_activity_path(ws, "/tmp/outside.txt"),
            "/tmp/outside.txt"
        );
    }
}

pub fn acp_provider_runtime(provider_id: &str) -> Option<AcpProviderRuntime> {
    let identity = crate::acp_session::provider_identity(provider_id)?;
    Some(AcpProviderRuntime {
        label: identity.label,
        program: identity.program,
        args: identity.default_args,
        auth_methods: identity.auth_methods,
        cursor_kind: identity.cursor_kind,
        default_model: identity.default_model,
        runner: identity.runner,
    })
}

pub fn acp_auth_methods(runtime: AcpProviderRuntime) -> Vec<String> {
    let mut methods = runtime
        .auth_methods
        .iter()
        .map(ToString::to_string)
        .collect::<Vec<_>>();
    if runtime.program == "grok" {
        let preferred = if crate::provider_has_api_key("xai") {
            "xai.api_key"
        } else {
            "cached_token"
        };
        methods.sort_by_key(|method| usize::from(method != preferred));
    } else if runtime.program == "gemini" {
        let preferred = if crate::provider_has_api_key("gemini") {
            Some("gemini-api-key")
        } else if std::env::var_os("GOOGLE_GENAI_USE_VERTEXAI").is_some()
            || std::env::var_os("GOOGLE_APPLICATION_CREDENTIALS").is_some()
        {
            Some("vertex-ai")
        } else {
            None
        };
        if let Some(preferred) = preferred {
            methods.sort_by_key(|method| usize::from(method != preferred));
        }
    }
    methods
}

pub fn apply_acp_workspace_write(
    workspace: &Path,
    target: &Path,
    content: &str,
    observed_hash: Option<&str>,
    plan_mode: bool,
    require_approval: bool,
    cancellation: &crate::CancellationToken,
    approve: impl FnOnce(
        PreparedProviderMutationTransaction,
        serde_json::Value,
    ) -> anyhow::Result<ProviderApprovalDecision>,
) -> anyhow::Result<()> {
    if plan_mode {
        anyhow::bail!("ACP file writes are disabled in plan mode");
    }
    let (transaction, details) =
        crate::mutations::prepare_provider_text_replacement_review(workspace, target, content)?;
    transaction.assert_observed_base(observed_hash)?;
    if require_approval {
        // The resolver applies the exact reviewed transaction. Never reuse a
        // previous ACP permission grant or apply a committed transaction twice.
        if approve(transaction, details)? != ProviderApprovalDecision::AppliedByGyro {
            anyhow::bail!("ACP workspace write was not approved and applied");
        }
    } else {
        apply_provider_mutation_transaction_with_cancellation(&transaction, || {
            cancellation.is_cancelled()
        })?;
    }
    Ok(())
}

pub fn run_kimi_acp_chat(
    host: &dyn RunnerHost,
    request: &ProviderChatRequest,
    resume_cursor: Option<&ProviderResumeCursor>,
    attempt: &mut ProviderRunAttempt,
) -> anyhow::Result<ProviderRunnerOutput> {
    if crate::provider_runtime::advisory::is_advisory(request) {
        crate::provider_runtime::advisory::validate_advisory_request(
            crate::provider_runtime::types::ProviderAdapterKind::KimiAcp,
            request,
            resume_cursor,
        )?;
        if request.provider_id == "xai" {
            return run_grok_review(host, request);
        }
        anyhow::bail!("this provider has no verified no-tool review/extraction execution path");
    }
    let runtime = acp_provider_runtime(&request.provider_id)
        .ok_or_else(|| anyhow::anyhow!("{} does not have an ACP runtime", request.provider_id))?;
    let provider_label = request.provider_label.as_deref().unwrap_or(runtime.label);
    let workspace = provider_chat_cwd(request.workspace_path.as_deref())?;
    let cancellation = host.cancellation(&request.session_id)?;
    let mut prompt = Vec::new();
    for attachment in &request.attachments {
        if attachment.kind == "image" {
            let bytes = super::super::attachments::image(attachment)
                .with_context(|| format!("read image attachment {}", attachment.name))?;
            prompt.push(serde_json::json!({
                "type": "image",
                "data": base64::engine::general_purpose::STANDARD.encode(bytes),
                "mimeType": attachment.mime_type.as_deref().unwrap_or("application/octet-stream"),
            }));
        } else if attachment.kind == "workspace-file" {
            let content = super::super::attachments::workspace_text(attachment, &workspace)
                .with_context(|| format!("read workspace attachment {}", attachment.name))?;
            prompt.push(serde_json::json!({
                "type": "resource",
                "resource": {
                    "uri": format!("file://{}", attachment.path),
                    "mimeType": attachment.mime_type.as_deref().unwrap_or("text/plain"),
                    "text": content,
                },
            }));
        }
    }

    // Give ACP agents the same Gyro capability tools the Claude and Codex
    // adapters get. A missing capability bind used to drop the MCP server and
    // leave Grok/Kimi/Gemini with no Gyro tools for the whole turn.
    let mcp_servers = host.acp_mcp_servers(&request.session_id)?;

    // Grok runs in a private home; a session from before isolation lives in
    // `~/.grok`, so rebuild its context from Gyro's transcript instead.
    let grok_home = if request.provider_id == "xai" {
        Some(crate::provider_runtime::grok_home::env_for(&host.paths()?)?)
    } else {
        None
    };
    let resume_session_id = resume_cursor
        .filter(|cursor| {
            cursor.kind == runtime.cursor_kind
                && grok_home.as_ref().map_or(true, |(home, _)| {
                    crate::provider_runtime::grok_home::owns_session(home, &cursor.session_id)
                })
        })
        .map(|cursor| cursor.session_id.clone());
    let model_on_process = crate::acp_session::provider_identity(&request.provider_id)
        .is_some_and(|identity| identity.model_on_process);
    let launched_model = if model_on_process {
        let speed_config = host.config()?;
        crate::fast_mode::launch_model_id_with_override(
            &speed_config,
            "xai",
            request.model_id.as_deref(),
            request.fast_mode,
        )
    } else {
        None
    };
    let plan_mode = request.mode == ChatMode::Plan;
    let approval_posture = if plan_mode {
        crate::ApprovalPosture::Ask
    } else {
        crate::approval_posture(
            request.full_access,
            request.require_command_approval,
            request.require_file_edit_approval,
        )
    };
    let program_args = if model_on_process {
        build_grok_acp_program_args(
            launched_model.as_deref().or(request.model_id.as_deref()),
            request.reasoning_effort.as_deref(),
            approval_posture,
            host.reasoning_efforts(
                "xai",
                launched_model.as_deref().or(request.model_id.as_deref()),
            )
            .as_deref(),
        )
    } else if let Some(args) = crate::acp_permission_args(&request.provider_id, approval_posture) {
        args.iter().copied().map(Into::into).collect()
    } else {
        runtime.args.iter().map(Into::into).collect()
    };

    let (program, program_args) = host.acp_program(request, runtime.program, program_args);
    let activities = Arc::new(Mutex::new(Vec::<ProviderActivity>::new()));
    let activity_sink = activities.clone();
    let require_command_approval = request.require_command_approval;
    let require_file_approval = request.require_file_edit_approval;
    // Same quiet-period heartbeats as Claude/Codex so the desktop keeps the
    // turn marked live while ACP tools think without frames.
    let heartbeat_stop = Arc::new(AtomicBool::new(false));
    let heartbeat = host.start_heartbeat(
        request.clone(),
        cancellation.clone(),
        heartbeat_stop.clone(),
    );
    let opened_session = Arc::new(Mutex::new(None::<String>));
    let output = run_kimi_acp_with_context(
        KimiAcpRequest {
            opened_session: Some(opened_session.clone()),
            credentials: CredentialPolicy::for_provider(&request.provider_id),
            provider_label: provider_label.into(),
            program,
            program_args,
            env: grok_home
                .as_ref()
                .map(|(_, env)| env.clone())
                .unwrap_or_default(),
            auth_method_ids: acp_auth_methods(runtime),
            workspace: workspace.clone(),
            prompt,
            resumed_prompt: None,
            conversation_history_text: None,
            mcp_servers,
            model: request
                .model_id
                .clone()
                .filter(|model| !(request.provider_id == "xai" && model == runtime.default_model))
                .unwrap_or_else(|| {
                    if request.provider_id == "xai" {
                        String::new()
                    } else {
                        runtime.default_model.into()
                    }
                }),
            reasoning_effort: request.reasoning_effort.clone(),
            mode: if plan_mode {
                KimiAcpMode::Plan
            } else {
                KimiAcpMode::Normal
            },
            // Full Access answers permission requests inside the core, so a card
            // that cannot be shown can never become a declined tool. Plan mode
            // never auto-allows.
            auto_allow_permissions: !plan_mode
                && approval_posture == crate::ApprovalPosture::FullAccess,
            approval_posture,
            session_meta: if request.provider_id == "xai" && !plan_mode {
                crate::grok_session_meta(approval_posture)
            } else {
                None
            },
            resume_session_id,
            // Wall clock is the 24h chat max, not the 30m quiet-period constant.
            // Mis-wiring both to inactivity killed healthy Grok/Kimi/Gemini turns
            // at half an hour even when the agent was still working.
            timeout: Duration::from_secs(PROVIDER_CHAT_MAX_RUNTIME_SECS),
            // Quiet tools produce no ACP frames for long stretches. Silence is
            // not completion — only max runtime and user cancel end the turn.
            // Frame-level inactivity is set to the same ceiling so it cannot
            // undercut the wall clock.
            inactivity_timeout: Duration::from_secs(PROVIDER_CHAT_MAX_RUNTIME_SECS),
            cancellation: cancellation.clone(),
            retain_session_id: host
                .retain_warm_acp(request)
                .then(|| request.session_id.clone()),
            capability_nonce: host.capability_run_nonce(&request.session_id),
        },
        Some(&mut |resumed| {
            let prompt = host.context_message(
                request,
                None,
                PromptTurn {
                    resumed,
                    approvals_sent_separately: false,
                    standing_rules_sent_separately: false,
                },
            );
            // A successful resume already holds this conversation. Read the
            // local transcript only for a fresh session or failed reopen.
            let history =
                super::super::support::local_history_unless_vendor_resumed(resumed, || {
                    host.acp_conversation_history(&request.session_id)
                });
            (prompt, history)
        }),
        |delta| {
            emit_provider_chat_event(
                host,
                request,
                "delta",
                Some(HarnessRunStatus::Running),
                Some(delta.to_string()),
                None,
                None,
            );
        },
        |activity| {
            if let Some(context) = activity.context_usage {
                emit_provider_context_usage(
                    host,
                    request,
                    &ProviderContextUsage {
                        input_tokens: Some(context.used),
                        total_tokens: Some(context.used),
                        // Zero means this frame did not name a window. Some(0)
                        // would stick and block the catalog fill.
                        model_context_window: (context.size > 0).then_some(context.size),
                        estimated: context.estimated,
                        ..ProviderContextUsage::default()
                    },
                );
                return;
            }
            let detail = match activity.kind.as_str() {
                "file" | "read" => activity
                    .detail
                    .as_deref()
                    .map(|path| normalize_acp_activity_path(&workspace, path)),
                _ => activity.detail.clone(),
            };
            let mut activity = ProviderActivity {
                id: activity.id.clone(),
                kind: activity.kind.clone(),
                label: activity.label.clone(),
                detail,
                file_counts: activity.file_counts,
                note: None,
                status: activity.status.clone(),
            };
            // ACP tool updates are patches: a status-only frame must not
            // replace the tool's name, kind, target, or diff with placeholders.
            if let Ok(sink) = activity_sink.lock() {
                if let Some(previous) = sink.iter().find(|item| item.id == activity.id) {
                    merge_acp_tool_activity(&mut activity, previous, provider_label);
                }
            }
            emit_provider_activity_event(host, request, &activity, None);
            // Upsert by id so intermediate tool_call_update frames replace the
            // prior status instead of stacking dozens of "running" rows that
            // then persist after end_turn (every ACP provider, not only Grok).
            if let Ok(mut sink) = activity_sink.lock() {
                if let Some(existing) = sink.iter_mut().find(|item| item.id == activity.id) {
                    *existing = activity;
                } else {
                    sink.push(activity);
                }
            }
        },
        |approval| {
            // File writes stay blocked. Commands do not: Grok treats a shell
            // reject_once as the user declining the tool and cancels the turn.
            if plan_mode && crate::plan_mode_denies_approval(approval.kind) {
                return Ok(KimiAcpApprovalDecision::RejectOnce);
            }
            let approval_type = match approval.kind {
                KimiAcpApprovalKind::Command => "command",
                KimiAcpApprovalKind::FileChange => "file-change",
                KimiAcpApprovalKind::Other => "permissions",
            };
            // Under Approve for Me, routine / in-workspace / non-sensitive read
            // requests are auto-approved; only high-risk actions (sensitive
            // files, writes outside workspace, external pushes/publishes, or
            // destructive/system commands) show an approval card. Full Access
            // never prompts.
            let auto_allow = if approval_posture == crate::ApprovalPosture::ApproveForMe {
                !crate::approve_for_me_acp_request_requires_prompt(
                    approval_type,
                    &approval.tool_call,
                    &workspace,
                )
            } else {
                match approval.kind {
                    KimiAcpApprovalKind::Command => !require_command_approval,
                    KimiAcpApprovalKind::FileChange => !require_file_approval,
                    KimiAcpApprovalKind::Other => {
                        !require_command_approval && !require_file_approval
                    }
                }
            };
            let allowed = if auto_allow {
                true
            } else {
                host.request_approval(
                    request,
                    approval_type,
                    sanitize_provider_approval_details(approval.tool_call.clone()),
                    None,
                )? != ProviderApprovalDecision::Reject
            };
            Ok(if allowed {
                KimiAcpApprovalDecision::AllowOnce
            } else {
                KimiAcpApprovalDecision::RejectOnce
            })
        },
        |target, content, observed_hash| {
            apply_acp_workspace_write(
                &workspace,
                target,
                content,
                observed_hash,
                plan_mode,
                require_file_approval,
                &cancellation,
                |transaction, details| {
                    host.request_approval(
                        request,
                        "file-change",
                        sanitize_provider_approval_details(details),
                        Some(transaction),
                    )
                },
            )
        },
    );
    // Stop heartbeats on every exit path so a finished ACP turn never keeps
    // emitting "still working" after completed/failed/cancelled.
    drop(heartbeat);
    // Recorded before the error is propagated, as for Claude: a turn stopped
    // after the agent opened its session can still be resumed next time.
    let opened_session_id = opened_session.lock().ok().and_then(|slot| slot.clone());
    if let (Some((home, _)), Some(id)) = (&grok_home, &opened_session_id) {
        crate::provider_runtime::grok_home::remember_session(home, id)?;
    }
    attempt.resume_cursor = opened_session_id.map(|session_id| ProviderResumeCursor {
        kind: runtime.cursor_kind.into(),
        session_id,
    });
    // The ACP client reports a stop as its own "run cancelled" error. Name it
    // the way every other runner does, or a stop is recorded as a failure and
    // offered a retry.
    let output = output.map_err(|error| {
        if cancellation.is_cancelled() {
            error.context(host.stop_message(&request.session_id))
        } else {
            error
        }
    })?;
    let mut activities = activities
        .lock()
        .map_err(|_| anyhow::anyhow!("{provider_label} activity state is unavailable"))?
        .clone();
    // Settle any reasoning or tool activity still marked "running" once the
    // ACP turn has cleanly ended so completed turns never persist stuck spinners.
    for activity in &mut activities {
        if activity.status == "running" {
            activity.status = "done".into();
        }
    }
    let response = crate::sanitize_provider_response_text(&output.response);
    Ok(ProviderRunnerOutput {
        accounted_usage: Some(output.usage_observation.tokens),
        activities,
        context_usage: output.context_usage.map(|context| ProviderContextUsage {
            input_tokens: Some(context.used),
            total_tokens: Some(context.used),
            // Zero means this frame did not name a window. Some(0)
            // would stick and block the catalog fill.
            model_context_window: (context.size > 0).then_some(context.size),
            estimated: context.estimated,
            ..ProviderContextUsage::default()
        }),
        billed_usage: provider_billed_usage_from_acp_tokens(output.usage_observation.tokens),
        // ACP publishes no plan limits, so Kimi, Gemini, and Grok report none.
        rate_limits: Vec::new(),
        paused_at_tool_budget: false,
        // An agent that ran out of room kept its streamed text: the turn is
        // done, but the answer is not finished, and the transcript says so.
        answer_cut_off: output.truncated,
        response: response.clone(),
        resume_cursor: Some(ProviderResumeCursor {
            kind: runtime.cursor_kind.into(),
            session_id: output.session_id.clone(),
        }),
        retry_count: 0,
        resumed: output.resumed,
        streamed_text: None,
        output_summary: Some(provider_output_summary(
            runtime.runner,
            &output.stop_reason,
            Some(&output.session_id),
            response.chars().count(),
        )),
    })
}

// The review subprocess has no workspace, chat history, Gyro MCP server or resume
// cursor. Feed only the frozen input through `--prompt-file`, keeping source out of argv.
fn run_grok_review(
    host: &dyn RunnerHost,
    request: &ProviderChatRequest,
) -> anyhow::Result<ProviderRunnerOutput> {
    let directory = tempfile::tempdir()?;
    let mut input = tempfile::NamedTempFile::new()?;
    input.write_all(request.message.as_bytes())?;
    input.flush()?;
    let model = request
        .model_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .ok_or_else(|| anyhow::anyhow!("Choose an xAI reviewer model"))?;
    let mut command = host.provider_command("grok", "xai")?;
    command
        .current_dir(directory.path())
        .args(crate::grok::review_program_args(
            directory.path(),
            input.path(),
            model,
        ));
    let output = host.stream_command(
        command,
        None,
        Duration::from_secs(PROVIDER_CHAT_MAX_RUNTIME_SECS),
        Duration::from_secs(PROVIDER_CHAT_INACTIVITY_TIMEOUT_SECS),
        request,
        &mut None,
    )?;
    anyhow::ensure!(
        output.status_success,
        "xAI review failed: {}",
        crate::security::redact_secrets(&provider_stream_failure_detail(
            &output.stdout,
            &output.stderr
        ))
    );
    let (response, parsed_usage) = grok_review_result(&output.stdout)?;
    let response_chars = response.chars().count();
    Ok(ProviderRunnerOutput {
        accounted_usage: output.accounted_usage,
        activities: Vec::new(),
        context_usage: output.context_usage.or_else(|| parsed_usage.clone()),
        billed_usage: output.billed_usage.or(parsed_usage),
        rate_limits: output.rate_limits,
        paused_at_tool_budget: false,
        answer_cut_off: false,
        response,
        resume_cursor: None,
        retry_count: 0,
        resumed: false,
        streamed_text: None,
        output_summary: Some(provider_output_summary(
            "grok-review",
            output.status_label.as_str(),
            None,
            response_chars,
        )),
    })
}

fn grok_review_usage(usage: &serde_json::Value) -> Option<ProviderContextUsage> {
    let input = usage["input_tokens"].as_u64();
    let output = usage["output_tokens"].as_u64();
    let cache_read = usage["cache_read_input_tokens"].as_u64().unwrap_or(0);
    let cache_write = usage["cache_creation_input_tokens"].as_u64().unwrap_or(0);
    let cached = cache_read.saturating_add(cache_write);
    let total = input
        .unwrap_or(0)
        .saturating_add(output.unwrap_or(0))
        .saturating_add(cached);
    if input.is_none() && output.is_none() && cached == 0 {
        return None;
    }
    Some(ProviderContextUsage {
        input_tokens: input,
        cached_input_tokens: (cached > 0).then_some(cached),
        output_tokens: output,
        total_tokens: (total > 0).then_some(total),
        ..ProviderContextUsage::default()
    })
}

fn grok_review_result(stream: &str) -> anyhow::Result<(String, Option<ProviderContextUsage>)> {
    let mut initialized = false;
    let mut result = None;
    let mut usage = None;
    for line in stream.lines().filter(|line| !line.trim().is_empty()) {
        let event: serde_json::Value = serde_json::from_str(line)?;
        match (event["type"].as_str(), event["subtype"].as_str()) {
            (Some("system"), Some("init")) => {
                anyhow::ensure!(
                    event["tools"].as_array().is_some_and(Vec::is_empty)
                        && event["mcp_servers"].as_array().is_some_and(Vec::is_empty),
                    "xAI reviewer did not start with tools disabled"
                );
                initialized = true;
            }
            (Some("assistant"), _) => {
                anyhow::ensure!(
                    !event["message"]["content"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .any(|block| block["type"]
                            .as_str()
                            .is_some_and(|kind| kind.contains("tool"))),
                    "xAI reviewer attempted a tool call"
                );
            }
            (Some("result"), Some("success")) if event["is_error"] == false => {
                let web_searches = event["usage"]["server_tool_use"]["web_search_requests"]
                    .as_u64()
                    .unwrap_or(0);
                anyhow::ensure!(
                    web_searches == 0,
                    "xAI reviewer attempted web search during tool-free review"
                );
                usage = grok_review_usage(&event["usage"]);
                result = event["result"]
                    .as_str()
                    .map(str::trim)
                    .filter(|text| !text.is_empty())
                    .map(str::to_owned);
            }
            (Some("result"), _) if event["is_error"].as_bool() == Some(true) => {
                let detail = event["result"]
                    .as_str()
                    .map(str::trim)
                    .filter(|text| !text.is_empty())
                    .unwrap_or("xAI reported an error during the second opinion");
                anyhow::bail!("{}", crate::security::redact_secrets(detail));
            }
            _ => {}
        }
    }
    anyhow::ensure!(initialized, "xAI did not confirm tool-free review");
    let text = result.ok_or_else(|| anyhow::anyhow!("xAI did not finish the second opinion"))?;
    Ok((text, usage))
}

#[cfg(test)]
mod grok_review_tests {
    use super::grok_review_result;

    #[test]
    fn grok_review_requires_tool_free_init_and_successful_result() {
        let init = r#"{"type":"system","subtype":"init","tools":[],"mcp_servers":[]}"#;
        let assistant = r#"{"type":"assistant","message":{"content":[{"type":"thinking","thinking":"ok"},{"type":"text","text":"reviewed"}]}}"#;
        let result = r#"{"type":"result","subtype":"success","is_error":false,"result":"reviewed","usage":{"input_tokens":100,"output_tokens":20,"cache_read_input_tokens":10,"server_tool_use":{"web_search_requests":0}}}"#;
        let (text, usage) = grok_review_result(&[init, assistant, result].join("\n")).unwrap();
        assert_eq!(text, "reviewed");
        let usage = usage.expect("usage extracted");
        assert_eq!(usage.input_tokens, Some(100));
        assert_eq!(usage.output_tokens, Some(20));
        assert_eq!(usage.cached_input_tokens, Some(10));

        assert!(grok_review_result(result).is_err());
        assert!(grok_review_result(init).is_err());

        let with_tools = init.replace(r#""tools":[]"#, r#""tools":["read_file"]"#);
        assert!(grok_review_result(&[&with_tools, result].join("\n")).is_err());

        let with_mcp = init.replace(r#""mcp_servers":[]"#, r#""mcp_servers":["local"]"#);
        assert!(grok_review_result(&[&with_mcp, result].join("\n")).is_err());

        let tool_call = r#"{"type":"assistant","message":{"content":[{"type":"tool_use"}]}}"#;
        assert!(grok_review_result(&[init, tool_call, result].join("\n")).is_err());

        let web_search = result.replace(r#""web_search_requests":0"#, r#""web_search_requests":1"#);
        assert!(grok_review_result(&[init, assistant, &web_search].join("\n")).is_err());

        let errored = r#"{"type":"result","subtype":"error","is_error":true,"result":"failed"}"#;
        assert!(grok_review_result(&[init, errored].join("\n")).is_err());
    }
}

pub fn provider_resume_cursor_from_binding(
    binding: &ProviderSessionBinding,
) -> Option<ProviderResumeCursor> {
    serde_json::from_value::<ProviderResumeCursor>(binding.resume_cursor_json.clone()).ok()
}

/// A stored resume cursor is only usable when it was written for the same model
/// the user is sending with now. After a local model handoff the binding is
/// usually cleared already; this filter is the safety net for in-flight state.
pub fn compatible_provider_session_binding(
    binding: ProviderSessionBinding,
    request: &ProviderChatRequest,
) -> Option<ProviderSessionBinding> {
    if binding.provider_id != request.provider_id {
        return None;
    }
    match (&binding.model_id, &request.model_id) {
        (Some(bound), Some(wanted)) if bound != wanted => None,
        (Some(_), None) | (None, Some(_)) => None,
        _ => Some(binding),
    }
}

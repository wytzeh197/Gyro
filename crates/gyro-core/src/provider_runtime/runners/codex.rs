use crate::provider_runtime::warm_codex::{self, WarmCodexIo, WarmCodexKey, WarmCodexPark};
use crate::provider_runtime::{
    accounting,
    codex_client::{
        codex_app_server_result, receive_codex_turn_response, CodexCapacityRetry, CodexClient,
    },
    codex_home, codex_turn_completion, file_patch_counts,
    host::{
        self as host_services, emit_provider_activity_event, emit_provider_context_usage,
        publish_streamed_session_title, RunnerHost,
    },
    limits::{
        MAX_CHAT_RESPONSE_BYTES, MAX_CHAT_RESPONSE_CHARS, MAX_CODEX_APP_SERVER_ACTIVITIES,
        MAX_CODEX_APP_SERVER_PATCHES, MAX_CODEX_APP_SERVER_PATCH_BYTES,
        MAX_CODEX_APP_SERVER_PROTOCOL_BYTES, MAX_CODEX_APP_SERVER_PROTOCOL_MESSAGES,
        PROVIDER_CHAT_INACTIVITY_TIMEOUT_SECS, PROVIDER_CHAT_MAX_RUNTIME_SECS,
        PROVIDER_STREAM_FLUSH_INTERVAL,
    },
    native_args::{
        codex_chat_args, codex_image_config_arg, codex_model_arg, codex_reasoning_effort_arg,
    },
    prompts::{openai_codex_chat_prompt, provider_approval_instructions},
    support::{
        audit_provider_chat_args, codex_context_compaction_activity, generated_image_event_matches,
        image_generation_activity, is_model_capacity_error, local_history_unless_vendor_resumed,
        protocol_item, provider_activities_for_response, provider_chat_cwd,
        provider_output_summary, provider_run_failure, provider_stream_failure_detail,
        recover_streamed_provider_answer, TempFileGuard,
    },
    text::{push_bounded, sanitize_provider_chat_response, truncate_chars},
    types::{
        ChatMode, PromptTurn, ProviderActivity, ProviderApprovalDecision, ProviderChatRequest,
        ProviderContextUsage, ProviderResumeCursor, ProviderRunAttempt, ProviderRunnerOutput,
    },
};
use crate::{timing, timing::Stage as TimingStage};
use anyhow::Context;
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{Read, Write},
    path::Path,
    process::ChildStdin,
    sync::{atomic::AtomicBool, mpsc, Arc},
    time::{Duration, Instant},
};
use uuid::Uuid;
/// Unrestricted normal turns can use `codex exec`. Approvals, Gyro tools, or a
/// narrower posture stay on the app-server, which can ask Gyro.
pub(crate) fn codex_turn_uses_app_server(
    capabilities_available: bool,
    require_command_approval: bool,
    require_file_edit_approval: bool,
    full_access: bool,
) -> bool {
    capabilities_available || require_command_approval || require_file_edit_approval || !full_access
}

pub fn run_openai_codex_chat(
    host: &dyn RunnerHost,
    request: &ProviderChatRequest,
    resume_cursor: Option<&ProviderResumeCursor>,
    attempt: &mut ProviderRunAttempt,
) -> anyhow::Result<ProviderRunnerOutput> {
    if crate::provider_runtime::advisory::is_advisory(request) {
        crate::provider_runtime::advisory::validate_advisory_request(
            crate::provider_runtime::types::ProviderAdapterKind::OpenAiCodex,
            request,
            resume_cursor,
        )?;
        return run_codex_review(host, request);
    }
    if request.reasoning_effort.is_some()
        && codex_reasoning_effort_arg(
            request.model_id.as_deref(),
            request.reasoning_effort.as_deref(),
            host.reasoning_efforts(
                "openai",
                request
                    .model_id
                    .as_deref()
                    .map(str::trim)
                    .map(str::to_ascii_lowercase)
                    .as_deref(),
            )
            .as_deref(),
        )
        .is_none()
    {
        anyhow::bail!(
            "{} does not support the selected {} reasoning effort in this Gyro runtime.",
            request.model_label.as_deref().unwrap_or("This model"),
            request.reasoning_effort.as_deref().unwrap_or("unknown")
        );
    }
    if codex_turn_uses_app_server(
        crate::provider_capability_support("openai").available,
        request.require_command_approval,
        request.require_file_edit_approval,
        request.full_access,
    ) {
        return run_openai_codex_app_server_chat(host, request, resume_cursor, attempt);
    }
    if host.retain_warm_codex(request) {
        // `codex exec` cannot reuse the app-server. Drop a parked one so this
        // turn is still the only warm process.
        warm_codex::discard_warm_codex_any();
        crate::kimi_acp::discard_warm_acp_any();
    }
    let output_path =
        std::env::temp_dir().join(format!("gyro-codex-response-{}.txt", Uuid::new_v4()));
    // Removed on every exit, including the error returns before the read.
    let _output_file = TempFileGuard(output_path.clone());
    let cwd = provider_chat_cwd(request.workspace_path.as_deref())?;
    let mut process = host.provider_command("codex", "openai")?;
    host.apply_session_environment(&mut process, request)?;
    let codex_home = codex_home::configure(&mut process, &host.paths()?)?;
    let resume_cursor = resume_cursor.filter(|cursor| {
        cursor.kind == "codex-session" && codex_home::owns_thread(&codex_home, &cursor.session_id)
    });
    let can_resume = resume_cursor.is_some();
    let history =
        local_history_unless_vendor_resumed(can_resume, || host.conversation_history(request));
    let contextual_message = host.context_message(
        request,
        history.as_deref(),
        PromptTurn {
            resumed: can_resume,
            approvals_sent_separately: false,
            standing_rules_sent_separately: false,
        },
    );
    let prompt = openai_codex_chat_prompt(
        &contextual_message,
        request.workspace_path.as_deref(),
        request.model_label.as_deref(),
        request.suggest_title,
        request.mode == ChatMode::Normal
            && !request.require_command_approval
            && !request.require_file_edit_approval,
        can_resume,
    );

    crate::provider_observation::native_text_prompt(&prompt);
    process.current_dir(cwd);
    let speed_config = host.config()?;
    process.args(crate::fast_mode::cli_args_with_override(
        &speed_config,
        "openai",
        request.model_id.as_deref(),
        request.fast_mode,
    ));
    let args = codex_chat_args(
        resume_cursor.and_then(|cursor| {
            (cursor.kind == "codex-session").then_some(cursor.session_id.as_str())
        }),
        &output_path,
        request.model_id.as_deref(),
        request.reasoning_effort.as_deref(),
        &request.mode,
        request.require_command_approval,
        request.require_file_edit_approval,
        request.full_access,
        &request.attachments,
        &prompt,
        host.reasoning_efforts(
            "openai",
            request
                .model_id
                .as_deref()
                .map(str::trim)
                .map(str::to_ascii_lowercase)
                .as_deref(),
        )
        .as_deref(),
    );
    audit_provider_chat_args(&request.provider_id, &args)?;
    process.args(host.codex_mcp_args(request)?);
    process.args(args);

    let mut observed_session_id = None;
    let output = host.stream_command(
        process,
        None,
        Duration::from_secs(PROVIDER_CHAT_MAX_RUNTIME_SECS),
        Duration::from_secs(PROVIDER_CHAT_INACTIVITY_TIMEOUT_SECS),
        request,
        &mut observed_session_id,
    );
    if let Some(id) = observed_session_id.as_deref() {
        codex_home::remember_thread(&codex_home, id)?;
    }
    attempt.resume_cursor = observed_session_id.map(|session_id| ProviderResumeCursor {
        kind: "codex-session".into(),
        session_id,
    });
    let output = output.map_err(|error| {
        provider_run_failure(
            error,
            "Could not complete OpenAI through Codex CLI. Run `codex login` in Terminal if needed, then try again.",
        )
    })?;
    let last_message = read_bounded_optional_text_file(&output_path, MAX_CHAT_RESPONSE_BYTES)?;
    if output.status_success {
        let response = sanitize_provider_chat_response(last_message.trim());
        if !response.is_empty() {
            let response_chars = response.chars().count();
            let provider_session_id = output.provider_session_id.clone();
            return Ok(ProviderRunnerOutput {
                accounted_usage: None,
                activities: provider_activities_for_response(output.activities, &response),
                context_usage: output.context_usage,
                billed_usage: output.billed_usage,
                rate_limits: output.rate_limits,
                paused_at_tool_budget: false,
                answer_cut_off: false,
                response,
                resume_cursor: provider_session_id
                    .clone()
                    .map(|session_id| ProviderResumeCursor {
                        kind: "codex-session".into(),
                        session_id,
                    }),
                retry_count: 0,
                resumed: resume_cursor.is_some(),
                streamed_text: None,
                output_summary: Some(provider_output_summary(
                    "codex-cli",
                    output.status_label.as_str(),
                    provider_session_id.as_deref(),
                    response_chars,
                )),
            });
        }
        let stdout = sanitize_provider_chat_response(output.stdout.trim());
        if !stdout.is_empty() {
            let response_chars = stdout.chars().count();
            let provider_session_id = output.provider_session_id.clone();
            return Ok(ProviderRunnerOutput {
                accounted_usage: None,
                activities: provider_activities_for_response(output.activities, &stdout),
                context_usage: output.context_usage,
                billed_usage: output.billed_usage,
                rate_limits: output.rate_limits,
                paused_at_tool_budget: false,
                answer_cut_off: false,
                response: stdout,
                resume_cursor: provider_session_id
                    .clone()
                    .map(|session_id| ProviderResumeCursor {
                        kind: "codex-session".into(),
                        session_id,
                    }),
                retry_count: 0,
                resumed: resume_cursor.is_some(),
                streamed_text: None,
                output_summary: Some(provider_output_summary(
                    "codex-cli",
                    output.status_label.as_str(),
                    provider_session_id.as_deref(),
                    response_chars,
                )),
            });
        }
        anyhow::bail!("OpenAI finished, but Codex did not return a chat response.");
    }

    // Exit non-zero after a full streamed answer still completes the turn: the
    // process is done, the user has the reply, and failing here only freezes a
    // chat that already finished.
    let failure_detail = provider_stream_failure_detail(output.stdout.trim(), output.stderr.trim());
    if last_message.trim().is_empty() && is_model_capacity_error(&failure_detail) {
        attempt.activities = output.activities.clone();
        anyhow::bail!("{failure_detail}");
    }
    if let Some(response) = recover_streamed_provider_answer(&output, last_message.as_str()) {
        let response_chars = response.chars().count();
        let provider_session_id = output.provider_session_id.clone();
        return Ok(ProviderRunnerOutput {
            accounted_usage: None,
            activities: provider_activities_for_response(output.activities, &response),
            context_usage: output.context_usage,
            billed_usage: output.billed_usage,
            rate_limits: output.rate_limits,
            paused_at_tool_budget: false,
            // Codex writes its final message only once the answer is done, so
            // an answer recovered from the stream alone may be cut off.
            answer_cut_off: last_message.trim().is_empty(),
            response,
            resume_cursor: provider_session_id
                .clone()
                .map(|session_id| ProviderResumeCursor {
                    kind: "codex-session".into(),
                    session_id,
                }),
            retry_count: 0,
            resumed: resume_cursor.is_some(),
            streamed_text: None,
            output_summary: Some(provider_output_summary(
                "codex-cli",
                &format!(
                    "{} (answer kept after non-zero exit)",
                    output.status_label.as_str()
                ),
                provider_session_id.as_deref(),
                response_chars,
            )),
        });
    }

    let stdout = crate::security::redact_secrets(output.stdout.trim());
    let stderr = crate::security::redact_secrets(output.stderr.trim());
    if stdout.is_empty() && stderr.is_empty() {
        anyhow::bail!("OpenAI through Codex exited with {}", output.status_label);
    }
    anyhow::bail!("{}", provider_stream_failure_detail(&stdout, &stderr));
}

fn codex_review_args(model: &str, output_path: &Path) -> Vec<String> {
    let mut args = vec![
        "exec".into(),
        "--ephemeral".into(),
        "--ignore-user-config".into(),
        "--ignore-rules".into(),
        "--skip-git-repo-check".into(),
        "--sandbox".into(),
        "read-only".into(),
        "-c".into(),
        "features.shell_tool=false".into(),
        "-c".into(),
        "features.unified_exec=false".into(),
        "-c".into(),
        "features.multi_agent=false".into(),
        "-c".into(),
        "features.apps=false".into(),
        "-c".into(),
        "features.browser_use=false".into(),
        "-c".into(),
        "features.computer_use=false".into(),
        "-c".into(),
        "features.in_app_browser=false".into(),
        "-c".into(),
        "features.view_image=false".into(),
        "-c".into(),
        "features.image_generation=false".into(),
        "-c".into(),
        "features.memories=false".into(),
        "-c".into(),
        "features.hooks=false".into(),
        "-c".into(),
        "features.plugins=false".into(),
        "-c".into(),
        "features.sleep_tool=false".into(),
        "-c".into(),
        "features.skill_mcp_dependency_install=false".into(),
        "-c".into(),
        "features.skill_search=false".into(),
        "-c".into(),
        "mcp_servers={}".into(),
        "-c".into(),
        "web_search=\"disabled\"".into(),
        "--json".into(),
        "--output-last-message".into(),
        output_path.display().to_string(),
    ];
    if let Some(model_arg) = codex_model_arg(Some(model)) {
        args.push("--model".into());
        args.push(model_arg);
    }
    args.push("-".into());
    args
}

// The review subprocess has no workspace, chat history, Gyro MCP server or resume
// cursor. Feed only the frozen input on stdin, keeping source out of argv.
fn run_codex_review(
    host: &dyn RunnerHost,
    request: &ProviderChatRequest,
) -> anyhow::Result<ProviderRunnerOutput> {
    let directory = tempfile::tempdir()?;
    let mut input = tempfile::NamedTempFile::new()?;
    input.write_all(request.message.as_bytes())?;
    input.flush()?;
    let output_path = directory.path().join("last-message.txt");
    let model = request
        .model_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .ok_or_else(|| anyhow::anyhow!("Choose an OpenAI reviewer model"))?;
    let mut command = host.provider_command("codex", "openai")?;
    let _codex_home = codex_home::configure(&mut command, &host.paths()?)?;
    command
        .current_dir(directory.path())
        .args(codex_review_args(model, &output_path));
    let output = host.stream_command(
        command,
        Some(input.path()),
        Duration::from_secs(PROVIDER_CHAT_MAX_RUNTIME_SECS),
        Duration::from_secs(PROVIDER_CHAT_INACTIVITY_TIMEOUT_SECS),
        request,
        &mut None,
    )?;
    anyhow::ensure!(
        output.status_success,
        "OpenAI review failed: {}",
        provider_stream_failure_detail(&output.stdout, &output.stderr)
    );
    let last_message = read_bounded_optional_text_file(&output_path, MAX_CHAT_RESPONSE_BYTES)?;
    let response = codex_review_result(&output.stdout, &last_message)?;
    let response_chars = response.chars().count();
    Ok(ProviderRunnerOutput {
        accounted_usage: output.accounted_usage,
        activities: Vec::new(),
        context_usage: output.context_usage,
        billed_usage: output.billed_usage,
        rate_limits: output.rate_limits,
        paused_at_tool_budget: false,
        answer_cut_off: false,
        response,
        resume_cursor: None,
        retry_count: 0,
        resumed: false,
        streamed_text: None,
        output_summary: Some(provider_output_summary(
            "codex-cli",
            output.status_label.as_str(),
            None,
            response_chars,
        )),
    })
}

fn codex_review_result(stream: &str, last_message: &str) -> anyhow::Result<String> {
    let mut completed = false;
    let mut streamed_result = None;
    for line in stream.lines().filter(|line| !line.trim().is_empty()) {
        let event: serde_json::Value = serde_json::from_str(line)?;
        match event["type"].as_str() {
            Some("turn.failed") | Some("error") => {
                let detail = event["error"]["message"]
                    .as_str()
                    .or_else(|| event["message"].as_str())
                    .map(str::trim)
                    .filter(|text| !text.is_empty())
                    .unwrap_or("Codex reported an error during the second opinion");
                anyhow::bail!("{}", crate::security::redact_secrets(detail));
            }
            Some("turn.completed") => {
                completed = true;
            }
            Some("item.started" | "item.updated" | "item.completed") => {
                let item = &event["item"];
                let item_type = item["type"].as_str().unwrap_or("unknown");
                let role = item["role"].as_str();
                let allowed = matches!(
                    item_type,
                    "agent_message" | "assistant_message" | "reasoning"
                ) || (item_type == "message" && role == Some("assistant"));
                anyhow::ensure!(
                    allowed,
                    "Codex reviewer attempted a disallowed tool or action ({item_type})"
                );
                if event["type"].as_str() == Some("item.completed") {
                    if let Some(text) = crate::extract_codex_agent_message_text(&event) {
                        let trimmed = text.trim();
                        if !trimmed.is_empty() {
                            streamed_result = Some(trimmed.to_owned());
                        }
                    }
                }
            }
            _ => {}
        }
    }
    anyhow::ensure!(completed, "Codex did not finish the second opinion");
    let final_text = last_message.trim();
    if !final_text.is_empty() {
        return Ok(final_text.to_owned());
    }
    streamed_result.ok_or_else(|| anyhow::anyhow!("Codex did not return a second opinion"))
}

#[cfg(test)]
mod review_tests {
    use super::{codex_review_args, codex_review_result};
    use std::path::Path;

    #[test]
    fn codex_review_requires_completed_tool_free_turn() {
        let started = r#"{"type":"thread.started","thread_id":"t1"}"#;
        let turn_started = r#"{"type":"turn.started"}"#;
        let reasoning =
            r#"{"type":"item.completed","item":{"id":"i0","type":"reasoning","text":"checking"}}"#;
        let answer = r#"{"type":"item.completed","item":{"id":"i1","type":"agent_message","text":"{\"ok\":true}"}}"#;
        let done = r#"{"type":"turn.completed","usage":{"input_tokens":10,"output_tokens":4}}"#;
        assert_eq!(
            codex_review_result(
                &[started, turn_started, reasoning, answer, done].join("\n"),
                r#"{"ok":true}"#,
            )
            .unwrap(),
            r#"{"ok":true}"#
        );
        assert_eq!(
            codex_review_result(&[started, turn_started, answer, done].join("\n"), "").unwrap(),
            r#"{"ok":true}"#
        );
        assert!(codex_review_result(&[started, turn_started, answer].join("\n"), "ok").is_err());
        assert!(codex_review_result(&[started, turn_started, done].join("\n"), "").is_err());

        for disallowed in [
            r#"{"type":"item.completed","item":{"id":"i2","type":"command_execution","command":"ls"}}"#,
            r#"{"type":"item.started","item":{"id":"i2","type":"file_change","path":"a.rs"}}"#,
            r#"{"type":"item.completed","item":{"id":"i2","type":"mcp_tool_call","tool":"read"}}"#,
            r#"{"type":"item.completed","item":{"id":"i2","type":"web_search","query":"foo"}}"#,
        ] {
            assert!(
                codex_review_result(
                    &[started, turn_started, disallowed, answer, done].join("\n"),
                    r#"{"ok":true}"#,
                )
                .is_err(),
                "expected disallowed item to fail: {disallowed}"
            );
        }

        let failed = r#"{"type":"turn.failed","error":{"message":"rate limited"}}"#;
        assert!(codex_review_result(&[started, turn_started, failed].join("\n"), "").is_err());
    }

    #[test]
    fn codex_review_args_enforce_ephemeral_read_only_no_tools() {
        let args = codex_review_args("gpt-6-astra", Path::new("/tmp/last.txt"));
        assert_eq!(args.first().map(String::as_str), Some("exec"));
        assert_eq!(args.last().map(String::as_str), Some("-"));
        assert!(args.contains(&"--ephemeral".to_string()));
        assert!(args.contains(&"--ignore-user-config".to_string()));
        assert!(args.contains(&"--ignore-rules".to_string()));
        assert!(args.contains(&"features.shell_tool=false".to_string()));
        assert!(args.contains(&"features.unified_exec=false".to_string()));
        assert!(args.contains(&"mcp_servers={}".to_string()));
        assert!(args.contains(&"web_search=\"disabled\"".to_string()));
        assert!(args.contains(&"gpt-6-astra".to_string()));
    }
}

pub fn read_bounded_optional_text_file(path: &Path, max_bytes: usize) -> anyhow::Result<String> {
    let mut file = match fs::File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(String::new()),
        Err(error) => return Err(error).with_context(|| format!("open {}", path.display())),
    };
    let mut bytes = Vec::with_capacity(max_bytes.min(8 * 1024));
    Read::by_ref(&mut file)
        .take((max_bytes + 1) as u64)
        .read_to_end(&mut bytes)
        .with_context(|| format!("read {}", path.display()))?;
    if bytes.len() > max_bytes {
        anyhow::bail!("provider response file exceeded the {max_bytes} byte limit");
    }
    String::from_utf8(bytes).context("provider response file was not UTF-8")
}

pub fn run_openai_codex_app_server_chat(
    host: &dyn RunnerHost,
    request: &ProviderChatRequest,
    resume_cursor: Option<&ProviderResumeCursor>,
    attempt: &mut ProviderRunAttempt,
) -> anyhow::Result<ProviderRunnerOutput> {
    let cwd = provider_chat_cwd(request.workspace_path.as_deref())?;
    let mut process = host.provider_command("codex", "openai")?;
    host.apply_session_environment(&mut process, request)?;
    let codex_home = codex_home::configure(&mut process, &host.paths()?)?;
    let resume_cursor = resume_cursor.filter(|cursor| {
        cursor.kind == "codex-session" && codex_home::owns_thread(&codex_home, &cursor.session_id)
    });
    let speed_config = host.config()?;
    let fast_args = crate::fast_mode::cli_args_with_override(
        &speed_config,
        "openai",
        request.model_id.as_deref(),
        request.fast_mode,
    );
    let model = codex_model_arg(request.model_id.as_deref());
    let reasoning_effort = codex_reasoning_effort_arg(
        request.model_id.as_deref(),
        request.reasoning_effort.as_deref(),
        host.reasoning_efforts(
            "openai",
            request
                .model_id
                .as_deref()
                .map(str::trim)
                .map(str::to_ascii_lowercase)
                .as_deref(),
        )
        .as_deref(),
    );
    let retain = host.retain_warm_codex(request);
    let mut warm_key = retain.then(|| WarmCodexKey {
        gyro_session_id: request.session_id.clone(),
        program: process.get_program().to_os_string(),
        workspace: cwd.clone(),
        codex_home: codex_home.clone(),
        model: model.clone(),
        reasoning_effort: reasoning_effort.clone(),
        mode: request.mode,
        full_access: request.full_access,
        require_command_approval: request.require_command_approval,
        require_file_edit_approval: request.require_file_edit_approval,
        fast_args: fast_args.clone(),
        desktop_permissions: host.use_desktop_workspace_permissions(),
    });
    if retain {
        // One warm process. A parked Grok or Kimi gives way before Codex runs.
        crate::kimi_acp::discard_warm_acp_any();
    }
    let reused = warm_key.as_ref().and_then(warm_codex::checkout);
    let pooled = reused.is_some();
    let can_resume = pooled || resume_cursor.is_some();
    let history =
        local_history_unless_vendor_resumed(can_resume, || host.conversation_history(request));
    // Approval policy rides in developerInstructions on thread start/resume.
    let contextual_message = host.context_message(
        request,
        history.as_deref(),
        PromptTurn {
            resumed: can_resume,
            approvals_sent_separately: true,
            standing_rules_sent_separately: true,
        },
    );
    let prompt = openai_codex_chat_prompt(
        &contextual_message,
        request.workspace_path.as_deref(),
        request.model_label.as_deref(),
        request.suggest_title,
        request.mode == ChatMode::Normal,
        can_resume,
    );
    let capability_args = host.codex_mcp_args(request)?;
    process.args(&fast_args);
    process
        .current_dir(&cwd)
        .args(capability_args)
        .args(["-c", "features.multi_agent=false"])
        .args([
            "-c",
            if host.supports_generated_images() {
                codex_image_config_arg(&request.mode)
            } else {
                "features.image_generation=false"
            },
        ]);
    if host.use_desktop_workspace_permissions() && !request.full_access {
        process.args(["-c", "features.hooks=false"]);
        if request.require_command_approval {
            process.args(["-c", "features.shell_tool=false"]);
        }
    }
    let (mut child, capacity_retries, mut reused_io) = if let Some(warm) = reused {
        // Already running. Adjacent marks keep spawn-to-ready as bookkeeping.
        timing::mark(TimingStage::ProcessStart);
        timing::mark(TimingStage::ProcessSpawned);
        (warm.client, warm.capacity, Some(warm.io))
    } else {
        timing::mark(TimingStage::ProcessStart);
        let spawned = CodexClient::spawn_chat(process, host.codex_client_options())
            .map_err(|error| anyhow::anyhow!("could not start Codex app server: {error}"))?;
        timing::mark(TimingStage::ProcessSpawned);
        (spawned.0, spawned.1, None)
    };
    let cancellation = host.cancellation(&request.session_id).unwrap_or_default();
    let heartbeat_stop = Arc::new(AtomicBool::new(false));
    let heartbeat = host.start_heartbeat(request.clone(), cancellation, heartbeat_stop.clone());
    let mut billed = accounting::CodexTurnUsage::new(can_resume);
    let mut provider_completed = false;
    let mut kept: Option<WarmCodexIo> = None;
    let mut result = (|| -> anyhow::Result<ProviderRunnerOutput> {
        let (mut stdin, messages, parked) = if let Some(io) = reused_io.take() {
            (
                io.stdin,
                io.messages,
                Some((
                    io.thread_id,
                    io.thread,
                    io.usage_baseline,
                    io.next_request_id,
                )),
            )
        } else {
            let (stdin, messages) = child.take_io().map_err(anyhow::Error::msg)?;
            (stdin, messages, None)
        };
        let deadline = Instant::now() + Duration::from_secs(PROVIDER_CHAT_MAX_RUNTIME_SECS);
        // Developer instructions survive Codex's compaction; the prompt prefix does not.
        let mut approval_instructions = provider_approval_instructions(request);
        let standing_rules = crate::provider_runtime::prompts::standing_rules(&request.mode);
        approval_instructions.push(&standing_rules);
        let approval_instructions = Some(approval_instructions.join("\n"));
        let (approval_policy, sandbox_mode, sandbox_policy) = codex_app_server_policy(
            &request.mode,
            request.require_command_approval,
            request.require_file_edit_approval,
            request.full_access,
            &cwd,
        );
        let approval_policy = if host.use_desktop_workspace_permissions() {
            if request.full_access {
                "never"
            } else {
                "on-request"
            }
        } else {
            approval_policy
        };

        let (thread_id, thread_body, parked_baseline, turn_request_id) =
            if let Some((thread_id, thread_body, baseline, next_request_id)) = parked {
                // Drop frames that arrived after the previous turn completed.
                while messages.try_recv().is_ok() {}
                (thread_id, thread_body, baseline, next_request_id.max(3))
            } else {
                write_codex_turn_message(
                    host,
                    &mut stdin,
                    &serde_json::json!({
                        "id": 1,
                        "method": "initialize",
                        "params": {
                            "clientInfo": {
                                "name": "gyro",
                                "title": "Gyro",
                                "version": env!("CARGO_PKG_VERSION"),
                            },
                            "capabilities": { "experimentalApi": true },
                        },
                    }),
                )
                .map_err(anyhow::Error::msg)?;
                let initialize =
                    receive_codex_turn_response(host, request, &messages, 1, deadline)?;
                codex_app_server_result(&initialize).map_err(anyhow::Error::msg)?;
                write_codex_turn_message(
                    host,
                    &mut stdin,
                    &serde_json::json!({ "method": "initialized" }),
                )
                .map_err(anyhow::Error::msg)?;

                let resume_id = resume_cursor.and_then(|cursor| {
                    (cursor.kind == "codex-session").then_some(cursor.session_id.as_str())
                });
                let thread_request = if let Some(thread_id) = resume_id {
                    serde_json::json!({
                        "id": 2,
                        "method": "thread/resume",
                        "params": {
                            "threadId": thread_id,
                            "cwd": cwd,
                            "model": model,
                            "approvalPolicy": approval_policy,
                            "approvalsReviewer": "user",
                            "sandbox": sandbox_mode,
                            "developerInstructions": approval_instructions,
                        },
                    })
                } else {
                    serde_json::json!({
                        "id": 2,
                        "method": "thread/start",
                        "params": {
                            "cwd": cwd,
                            "model": model,
                            "approvalPolicy": approval_policy,
                            "approvalsReviewer": "user",
                            "sandbox": sandbox_mode,
                            "developerInstructions": approval_instructions,
                            "ephemeral": false,
                        },
                    })
                };
                write_codex_turn_message(host, &mut stdin, &thread_request)
                    .map_err(anyhow::Error::msg)?;
                let thread_response =
                    receive_codex_turn_response(host, request, &messages, 2, deadline)?;
                let thread_result =
                    codex_app_server_result(&thread_response).map_err(anyhow::Error::msg)?;
                let thread_id = thread_result
                    .pointer("/thread/id")
                    .and_then(serde_json::Value::as_str)
                    .filter(|id| !id.is_empty())
                    .ok_or_else(|| anyhow::anyhow!("Codex did not return a thread id"))?
                    .to_string();
                anyhow::ensure!(
                    resume_id.is_none_or(|expected| expected == thread_id),
                    "Codex resumed a different thread than requested"
                );
                (thread_id, thread_result["thread"].clone(), None, 3u64)
            };
        codex_home::remember_thread(&codex_home, &thread_id)?;
        // The thread exists from here on, so a turn that is stopped or fails
        // below still leaves a cursor the retry can resume.
        attempt.resume_cursor = Some(ProviderResumeCursor {
            kind: "codex-session".into(),
            session_id: thread_id.clone(),
        });

        timing::mark(TimingStage::ProtocolReady);
        billed.bind_thread(&thread_body);
        if pooled {
            billed.set_baseline(parked_baseline);
        } else if can_resume {
            billed.set_baseline(accounting::codex_usage_baseline(&thread_body));
        }
        crate::provider_observation::native_text_prompt(&prompt);
        let mut input = vec![serde_json::json!({ "type": "text", "text": prompt })];
        for attachment in request
            .attachments
            .iter()
            .filter(|item| item.kind == "image")
        {
            input.push(serde_json::json!({
                "type": "localImage",
                "path": attachment.path,
            }));
        }
        let mut turn_params = serde_json::json!({
            "threadId": thread_id,
            "input": input,
            "cwd": cwd,
            "model": model,
            "serviceTier": crate::fast_mode::codex_service_tier_with_override(&speed_config, request.model_id.as_deref(), request.fast_mode),
            "approvalPolicy": approval_policy,
            "approvalsReviewer": "user",
            "sandboxPolicy": sandbox_policy,
        });
        if let Some(effort) = reasoning_effort.clone() {
            turn_params["effort"] = serde_json::Value::String(effort);
        }
        if pooled {
            while messages.try_recv().is_ok() {}
        }
        write_codex_turn_message(
            host,
            &mut stdin,
            &serde_json::json!({
                "id": turn_request_id,
                "method": "turn/start",
                "params": turn_params,
            }),
        )
        .map_err(anyhow::Error::msg)?;

        let mut response_text = String::new();
        let mut response_text_chars = 0_usize;
        let mut response_text_truncated = false;
        timing::mark(TimingStage::PromptSent);
        let mut commentary_stream = CodexAppServerCommentaryStream::new();
        let mut reply = CodexTurnReply::default();
        let mut activities = Vec::new();
        let mut completed_activity_ids = HashSet::new();
        let mut patches = HashMap::<String, serde_json::Value>::new();
        let mut context_usage = None;
        let mut pending_usage = None;
        let mut provider_turn_id = None;
        let mut turn_started = false;
        let mut capacity_wait = None;
        loop {
            if host.is_cancelled(&request.session_id) {
                anyhow::bail!("{}", host.stop_message(&request.session_id));
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                anyhow::bail!("Codex app server turn timed out");
            }
            // Quiet tools often produce no protocol frames for long stretches.
            // The pipe is still open (Disconnected would fire), so silence is
            // not completion — only max runtime, cancel, and real disconnect end
            // the turn.
            let message = match messages.recv_timeout(remaining.min(Duration::from_millis(250))) {
                Ok(message) => message.map_err(anyhow::Error::msg)?,
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    for (turn_id, retry) in capacity_retries.try_iter() {
                        if provider_turn_id.as_deref() == Some(turn_id.as_str())
                            && retry
                                .deadline
                                .is_none_or(|deadline| deadline > Instant::now())
                        {
                            capacity_wait = Some(retry);
                            host.codex_capacity_retry(request, retry, true);
                        }
                    }
                    flush_codex_app_server_commentary(
                        host,
                        request,
                        &mut commentary_stream,
                        &activities,
                        false,
                    );
                    continue;
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    anyhow::bail!("Codex app server disconnected")
                }
            };
            // No per-turn message total: a healthy multi-hour turn streams far
            // more deltas than any fixed count. Frame size and the queue bound
            // memory; max runtime and Stop bound a child that never ends.
            let method = message.get("method").and_then(serde_json::Value::as_str);
            let params = &message["params"];
            if method.is_some()
                && !codex_message_matches_turn(params, &thread_id, provider_turn_id.as_deref())
            {
                if let Some(id) = message.get("id") {
                    write_codex_turn_message(
                        host,
                        &mut stdin,
                        &serde_json::json!({
                            "id": id,
                            "error": {"code": -32602, "message": "Request belongs to a different Codex turn"},
                        }),
                    )
                    .map_err(anyhow::Error::msg)?;
                }
                continue;
            }
            if let Some(method) = method.filter(|_| message.get("id").is_some()) {
                handle_codex_app_server_request(
                    host, request, &mut stdin, &message, method, params, &patches,
                )?;
                continue;
            }
            if message.get("id").and_then(serde_json::Value::as_u64) == Some(turn_request_id) {
                let result = codex_app_server_result(&message).map_err(anyhow::Error::msg)?;
                provider_turn_id = result
                    .pointer("/turn/id")
                    .and_then(serde_json::Value::as_str)
                    .filter(|id| !id.is_empty())
                    .map(str::to_string);
                billed.bind_turn(provider_turn_id.as_deref());
                turn_started = true;
                if let Some(params) = pending_usage.take() {
                    context_usage = host_services::observe_codex_turn_usage(
                        host,
                        request,
                        &mut billed,
                        &params,
                        &thread_id,
                        provider_turn_id.as_deref(),
                    )
                    .or(context_usage);
                }
                continue;
            }
            let Some(method) = method else { continue };
            if generated_image_event_matches(params, &thread_id, provider_turn_id.as_deref()) {
                if method == "error" && codex_turn_completion::reports_capacity_retry(params) {
                    if capacity_wait.is_none() {
                        // The protocol identifies the cause but can omit the retry deadline.
                        let retry = CodexCapacityRetry {
                            deadline: None,
                            attempt: 0,
                            max_attempts: 0,
                        };
                        capacity_wait = Some(retry);
                        host.codex_capacity_retry(request, retry, true);
                    }
                } else if matches!(
                    method,
                    "item/started"
                        | "item/completed"
                        | "item/agentMessage/delta"
                        | "item/reasoning/summaryTextDelta"
                ) {
                    if let Some(retry) = capacity_wait.take() {
                        host.codex_capacity_retry(request, retry, false);
                    }
                }
            }
            match method {
                "thread/tokenUsage/updated" => {
                    if !turn_started {
                        if params.get("threadId").and_then(serde_json::Value::as_str)
                            == Some(&thread_id)
                        {
                            pending_usage = Some(params.clone());
                        }
                    } else {
                        context_usage = host_services::observe_codex_turn_usage(
                            host,
                            request,
                            &mut billed,
                            params,
                            &thread_id,
                            provider_turn_id.as_deref(),
                        )
                        .or(context_usage);
                    }
                }
                "thread/compacted" => {
                    let activity = codex_context_compaction_activity(params, "done");
                    record_codex_app_server_activity(
                        host,
                        request,
                        &mut activities,
                        &mut completed_activity_ids,
                        activity,
                    );
                }
                "item/agentMessage/delta" => {
                    if let Some(delta) = params.get("delta").and_then(serde_json::Value::as_str) {
                        if !response_text_truncated {
                            let pushed = push_bounded(
                                &mut response_text,
                                &mut response_text_chars,
                                delta,
                                MAX_CHAT_RESPONSE_CHARS,
                            );
                            response_text_truncated = pushed.truncated;
                        }
                        publish_streamed_session_title(host, request, &response_text, false);
                        commentary_stream.push_delta(
                            &mut activities,
                            params.get("itemId").and_then(serde_json::Value::as_str),
                            delta,
                        );
                        flush_codex_app_server_commentary(
                            host,
                            request,
                            &mut commentary_stream,
                            &activities,
                            false,
                        );
                    }
                }
                "item/fileChange/patchUpdated" => {
                    if let Some(item_id) = params.get("itemId").and_then(serde_json::Value::as_str)
                    {
                        // A `fileChange` item can start before its patch is
                        // available. The later patchUpdated notification is
                        // authoritative; retaining the empty start payload
                        // loses the paths and makes the UI fall back to the
                        // whole workspace diff.
                        insert_codex_app_server_patch(&mut patches, item_id, params.clone())?;
                    }
                }
                "item/started" => {
                    if let Some(item) = params.get("item") {
                        protocol_item(item, "running");
                        match item.get("type").and_then(serde_json::Value::as_str) {
                            Some("imageGeneration")
                                if generated_image_event_matches(
                                    params,
                                    &thread_id,
                                    provider_turn_id.as_deref(),
                                ) =>
                            {
                                emit_provider_activity_event(
                                    host,
                                    request,
                                    &image_generation_activity(
                                        item,
                                        "Generating image",
                                        "running",
                                        None,
                                    ),
                                    None,
                                );
                            }
                            Some("fileChange") => {
                                if let Some(item_id) =
                                    item.get("id").and_then(serde_json::Value::as_str)
                                {
                                    insert_codex_app_server_patch(
                                        &mut patches,
                                        item_id,
                                        serde_json::json!({
                                            "itemId": item_id,
                                            "changes": item.get("changes").cloned().unwrap_or_default(),
                                        }),
                                    )?;
                                }
                            }
                            Some("contextCompaction") => emit_provider_activity_event(
                                host,
                                request,
                                &codex_context_compaction_activity(params, "running"),
                                None,
                            ),
                            _ => {}
                        }
                    }
                }
                "item/completed" => {
                    if let Some(item) = params.get("item") {
                        protocol_item(item, "done");
                        match item.get("type").and_then(serde_json::Value::as_str) {
                            Some("imageGeneration")
                                if generated_image_event_matches(
                                    params,
                                    &thread_id,
                                    provider_turn_id.as_deref(),
                                ) =>
                            {
                                let paths = host.paths()?;
                                if let Some(activity) = host.complete_generated_image(
                                    request,
                                    item,
                                    &paths.sessions_dir,
                                ) {
                                    record_codex_app_server_activity(
                                        host,
                                        request,
                                        &mut activities,
                                        &mut completed_activity_ids,
                                        activity,
                                    );
                                }
                            }
                            Some("agentMessage") => {
                                let text = item.get("text").and_then(serde_json::Value::as_str);
                                if let Some(text) = text {
                                    publish_streamed_session_title(host, request, text, true);
                                    reply.record(
                                        item.get("phase").and_then(serde_json::Value::as_str),
                                        text,
                                    );
                                }
                                commentary_stream.complete_message(
                                    &mut activities,
                                    item.get("id").and_then(serde_json::Value::as_str),
                                    text,
                                );
                                flush_codex_app_server_commentary(
                                    host,
                                    request,
                                    &mut commentary_stream,
                                    &activities,
                                    true,
                                );
                                commentary_stream.finish_message();
                            }
                            Some("commandExecution") => {
                                let activity = codex_item_activity(item, "command", "Ran command");
                                record_codex_app_server_activity(
                                    host,
                                    request,
                                    &mut activities,
                                    &mut completed_activity_ids,
                                    activity,
                                );
                            }
                            Some("fileChange") => {
                                let patch = item
                                    .get("id")
                                    .and_then(serde_json::Value::as_str)
                                    .and_then(|item_id| patches.get(item_id));
                                for activity in codex_file_change_activities(item, patch) {
                                    record_codex_app_server_activity(
                                        host,
                                        request,
                                        &mut activities,
                                        &mut completed_activity_ids,
                                        activity,
                                    );
                                }
                            }
                            Some("reasoning") => {
                                if let Some(activity) = codex_reasoning_activity(item) {
                                    record_codex_app_server_activity(
                                        host,
                                        request,
                                        &mut activities,
                                        &mut completed_activity_ids,
                                        activity,
                                    );
                                }
                            }
                            Some("contextCompaction") => {
                                let activity = codex_context_compaction_activity(params, "done");
                                record_codex_app_server_activity(
                                    host,
                                    request,
                                    &mut activities,
                                    &mut completed_activity_ids,
                                    activity,
                                );
                            }
                            _ => {}
                        }
                    }
                }
                "turn/completed" => {
                    if !turn_started {
                        continue;
                    }
                    let Some(status) = codex_turn_completion::completion_status(
                        method,
                        params,
                        &thread_id,
                        provider_turn_id.as_deref(),
                    ) else {
                        continue;
                    };
                    commentary_stream.complete_message(&mut activities, None, None);
                    flush_codex_app_server_commentary(
                        host,
                        request,
                        &mut commentary_stream,
                        &activities,
                        true,
                    );
                    commentary_stream.finish_message();
                    if status != "completed" {
                        attempt.activities = activities.clone();
                        let detail = codex_turn_completion::failure_message(params);
                        anyhow::bail!("{detail}");
                    }
                    provider_completed = true;
                    break;
                }
                _ => {}
            }
        }
        if !turn_started {
            anyhow::bail!("Codex did not start the requested turn");
        }
        let completed_message = reply.text();
        let response = sanitize_provider_chat_response(if completed_message.trim().is_empty() {
            response_text.trim()
        } else {
            completed_message.trim()
        });
        let response = host.generated_image_reply(&response);
        if response.is_empty() {
            anyhow::bail!("OpenAI finished, but Codex did not return a chat response.");
        }
        let response_chars = response.chars().count();
        if retain && !host.is_cancelled(&request.session_id) {
            kept = Some(WarmCodexIo {
                stdin,
                messages,
                thread_id: thread_id.clone(),
                thread: thread_body,
                usage_baseline: billed.carried_baseline(),
                next_request_id: turn_request_id.saturating_add(1),
            });
        }
        Ok(ProviderRunnerOutput {
            accounted_usage: billed.tokens(),
            activities: provider_activities_for_response(activities, &response),
            // Last-request occupancy is not the turn's billed usage.
            billed_usage: None,
            context_usage,
            rate_limits: Vec::new(),
            paused_at_tool_budget: false,
            answer_cut_off: false,
            response,
            resume_cursor: Some(ProviderResumeCursor {
                kind: "codex-session".into(),
                session_id: thread_id.clone(),
            }),
            retry_count: 0,
            resumed: can_resume,
            streamed_text: None,
            output_summary: Some(provider_output_summary(
                "codex-app-server",
                "completed",
                Some(&thread_id),
                response_chars,
            )),
        })
    })();
    drop(heartbeat);
    if let Some(tokens) = billed.recover() {
        crate::provider_observation::native_usage(tokens);
        if let Ok(output) = &mut result {
            output.accounted_usage = Some(tokens);
        }
        if let Some(io) = kept.as_mut() {
            io.usage_baseline = billed.carried_baseline();
        }
        host_services::emit_turn_tokens(host, request, tokens);
    }
    if result.is_ok() && retain && !host.is_cancelled(&request.session_id) {
        if let (Some(key), Some(io)) = (warm_key.take(), kept.take()) {
            warm_codex::park(WarmCodexPark {
                key,
                client: child,
                capacity: capacity_retries,
                io,
                capability_nonce: host.capability_run_nonce(&request.session_id),
            });
        } else {
            drop(capacity_retries);
            drop(child);
        }
    } else {
        drop(capacity_retries);
        drop(child);
    }
    if result.is_err() && !provider_completed {
        if let Some(tokens) = billed.interrupt() {
            crate::provider_observation::native_usage(tokens);
            host_services::emit_turn_tokens(host, request, tokens);
        }
    }
    result
}

/// The turn's reply, read from the agent messages Codex reports as complete.
///
/// `agentMessage` carries progress narration as well as the answer, and Codex
/// labels each message with a phase. Keeping whichever message finished last
/// meant a model that narrated once more after answering ended the turn with
/// that narration: the app loaded the end message and showed a different
/// message than the one the person had watched stream. The message the provider
/// calls the final answer wins; a message with no phase (older builds) keeps the
/// previous last-message behavior, and a turn that only reports progress falls
/// back to the last of those rather than losing its text.
#[derive(Default)]
struct CodexTurnReply {
    final_answer: Option<String>,
    unphased: Option<String>,
    last: Option<String>,
}

impl CodexTurnReply {
    fn record(&mut self, phase: Option<&str>, text: &str) {
        let text = truncate_chars(text, MAX_CHAT_RESPONSE_CHARS);
        match phase {
            Some("final_answer") => self.final_answer = Some(text.clone()),
            Some(_) => {}
            None => self.unphased = Some(text.clone()),
        }
        self.last = Some(text);
    }

    fn text(&self) -> &str {
        self.final_answer
            .as_deref()
            .or(self.unphased.as_deref())
            .or(self.last.as_deref())
            .unwrap_or_default()
    }
}

fn codex_message_matches_turn(
    params: &serde_json::Value,
    thread: &str,
    turn: Option<&str>,
) -> bool {
    let reported_thread = params.get("threadId").and_then(serde_json::Value::as_str);
    let reported_turn = params
        .get("turnId")
        .or_else(|| params.pointer("/turn/id"))
        .and_then(serde_json::Value::as_str);
    reported_thread.is_none_or(|id| id == thread)
        && turn.is_none_or(|turn| reported_turn.is_none_or(|id| id == turn))
}

#[derive(Default)]
struct CodexCompactionUsage {
    turn_id: Option<String>,
    billed: Option<accounting::CodexTurnUsage>,
    occupancy: Option<ProviderContextUsage>,
}

impl CodexCompactionUsage {
    fn observe(
        &mut self,
        thread_id: &str,
        params: &serde_json::Value,
    ) -> Option<crate::UsageTokens> {
        if !accounting::codex_usage_matches(params, thread_id, self.turn_id.as_deref()) {
            return None;
        }
        if let Some(occupancy) = accounting::provider_context_usage_from_app_server(params) {
            self.occupancy = Some(occupancy);
        }
        // The last bucket can be a fresh estimate of the compacted context.
        // With a pre-operation baseline, only the cumulative delta is spend.
        params
            .pointer("/tokenUsage/total")
            .and_then(accounting::parse_counts)?;
        self.billed
            .as_mut()?
            .observe(params)
            .filter(|usage| usage.total_tokens > 0)
    }
}

#[test]
fn native_compaction_bills_the_matching_cumulative_delta_not_the_recomputed_context() {
    use serde_json::json;
    let counts = |input, output, total| {
        json!({
            "inputTokens":input, "outputTokens":output, "totalTokens":total,
            "cachedInputTokens":0, "reasoningOutputTokens":0,
        })
    };
    let baseline = counts(100, 20, 120);
    let mut billed = accounting::CodexTurnUsage::new(true);
    billed.set_baseline(accounting::parse_counts(&baseline));
    let mut usage = CodexCompactionUsage {
        turn_id: Some("compact".into()),
        billed: Some(billed),
        ..Default::default()
    };
    let mut event = json!({"threadId":"thread","turnId":"seed", "tokenUsage": {
        "total":baseline, "last":baseline, "modelContextWindow":258_400,
    }});
    assert!(usage.observe("thread", &event).is_none());
    assert!(usage.occupancy.is_none());
    event["turnId"] = "compact".into();
    assert!(usage.observe("other-thread", &event).is_none());
    assert!(usage.observe("thread", &event).is_none());

    event["tokenUsage"]["total"] = counts(270, 50, 320);
    event["tokenUsage"]["last"] = counts(170, 30, 200);
    let reported = usage.observe("thread", &event).unwrap();
    assert_eq!(
        (
            reported.input_tokens,
            reported.output_tokens,
            reported.total_tokens
        ),
        (170, 30, 200)
    );
    assert!(reported.measured);

    event["tokenUsage"]["last"] = counts(0, 0, 5_665);
    assert_eq!(usage.observe("thread", &event).unwrap().total_tokens, 200);
    assert_eq!(usage.occupancy.as_ref().unwrap().total_tokens, Some(5_665));

    usage.billed = None;
    assert!(usage.observe("thread", &event).is_none());
    assert_eq!(usage.occupancy.unwrap().total_tokens, Some(5_665));
}

/// Execute Codex's explicit `thread/compact/start` request against a persisted
/// thread. Compaction starts its own app-server and does not borrow the warm
/// chat process. A fresh chat process still resumes the durable thread.
pub fn run_openai_codex_context_compaction(
    host: &dyn RunnerHost,
    request: &ProviderChatRequest,
    resume_cursor: &ProviderResumeCursor,
) -> anyhow::Result<Option<ProviderContextUsage>> {
    let cwd = provider_chat_cwd(request.workspace_path.as_deref())?;
    let mut process = host.provider_command("codex", "openai")?;
    host.apply_session_environment(&mut process, request)?;
    let codex_home = codex_home::configure(&mut process, &host.paths()?)?;
    anyhow::ensure!(
        codex_home::owns_thread(&codex_home, &resume_cursor.session_id),
        "This chat needs a message in Gyro before native Codex compaction is available."
    );
    process.current_dir(&cwd);
    let mut child = CodexClient::spawn(process, host.codex_client_options())
        .map_err(|error| anyhow::anyhow!("could not start Codex app server: {error}"))?;
    let mut usage = CodexCompactionUsage::default();
    let result = (|| -> anyhow::Result<Option<ProviderContextUsage>> {
        let (mut stdin, messages) = child.take_io().map_err(anyhow::Error::msg)?;
        let deadline = Instant::now() + Duration::from_secs(PROVIDER_CHAT_MAX_RUNTIME_SECS);

        write_codex_turn_message(
            host,
            &mut stdin,
            &serde_json::json!({
                "id": 1,
                "method": "initialize",
                "params": {
                    "clientInfo": {
                        "name": "gyro",
                        "title": "Gyro",
                        "version": env!("CARGO_PKG_VERSION"),
                    },
                    "capabilities": { "experimentalApi": true },
                },
            }),
        )
        .map_err(anyhow::Error::msg)?;
        let initialize = receive_codex_turn_response(host, request, &messages, 1, deadline)?;
        codex_app_server_result(&initialize).map_err(anyhow::Error::msg)?;
        write_codex_turn_message(
            host,
            &mut stdin,
            &serde_json::json!({ "method": "initialized" }),
        )
        .map_err(anyhow::Error::msg)?;

        let model = codex_model_arg(request.model_id.as_deref());
        let approval_instructions = provider_approval_instructions(request).join("\n");
        let approval_instructions =
            (!approval_instructions.is_empty()).then_some(approval_instructions);
        let (approval_policy, sandbox_mode, _) = codex_app_server_policy(
            &request.mode,
            request.require_command_approval,
            request.require_file_edit_approval,
            request.full_access,
            &cwd,
        );
        write_codex_turn_message(
            host,
            &mut stdin,
            &serde_json::json!({
                "id": 2,
                "method": "thread/resume",
                "params": {
                    "threadId": resume_cursor.session_id,
                    "cwd": cwd,
                    "model": model,
                    "approvalPolicy": approval_policy,
                    "approvalsReviewer": "user",
                    "sandbox": sandbox_mode,
                    "developerInstructions": approval_instructions,
                },
            }),
        )
        .map_err(anyhow::Error::msg)?;
        let thread_response = receive_codex_turn_response(host, request, &messages, 2, deadline)?;
        let thread_result =
            codex_app_server_result(&thread_response).map_err(anyhow::Error::msg)?;
        let thread_id = thread_result
            .pointer("/thread/id")
            .and_then(serde_json::Value::as_str)
            .ok_or_else(|| anyhow::anyhow!("Codex did not return a thread id"))?;
        anyhow::ensure!(
            thread_id == resume_cursor.session_id,
            "Codex resumed a different thread for compaction"
        );
        let baseline = thread_result
            .get("thread")
            .and_then(accounting::codex_usage_baseline);
        usage.billed = baseline.map(|baseline| {
            let mut billed = accounting::CodexTurnUsage::new(true);
            billed.set_baseline(Some(baseline));
            billed
        });

        write_codex_turn_message(
            host,
            &mut stdin,
            &serde_json::json!({
                "id": 3,
                "method": "thread/compact/start",
                "params": { "threadId": thread_id },
            }),
        )
        .map_err(anyhow::Error::msg)?;
        host.note_provider_call(request);
        crate::provider_observation::attempt();
        crate::provider_observation::native_usage(crate::UsageTokens::unavailable(
            if baseline.is_some() {
                crate::usage::UsageReason::MissingUsage
            } else {
                crate::usage::UsageReason::MissingBaseline
            },
        ));

        let observe_usage = |usage: &mut CodexCompactionUsage, params: &serde_json::Value| {
            if let Some(billed) = usage.observe(thread_id, params) {
                crate::provider_observation::native_usage(billed);
                host_services::emit_turn_tokens(host, request, billed);
            }
        };

        let mut request_confirmed = false;
        let mut compaction_completed = false;
        let mut protocol_messages = 0usize;
        let mut protocol_bytes = 0usize;
        loop {
            if host.is_cancelled(&request.session_id) {
                anyhow::bail!("{}", host.stop_message(&request.session_id));
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                anyhow::bail!("Codex context compaction timed out");
            }
            let message = match messages.recv_timeout(remaining.min(Duration::from_millis(250))) {
                Ok(message) => message.map_err(anyhow::Error::msg)?,
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    anyhow::bail!("Codex app server disconnected")
                }
            };
            protocol_messages = protocol_messages.saturating_add(1);
            protocol_bytes =
                protocol_bytes.saturating_add(crate::json_bytes::serialized_json_bytes(&message)?);
            if protocol_messages > MAX_CODEX_APP_SERVER_PROTOCOL_MESSAGES
                || protocol_bytes > MAX_CODEX_APP_SERVER_PROTOCOL_BYTES
            {
                anyhow::bail!("Codex app server exceeded its protocol activity budget");
            }
            if message.get("id").and_then(serde_json::Value::as_u64) == Some(3) {
                codex_app_server_result(&message).map_err(anyhow::Error::msg)?;
                request_confirmed = true;
                if compaction_completed {
                    break;
                }
                continue;
            }
            let method = message.get("method").and_then(serde_json::Value::as_str);
            let params = &message["params"];
            if params.get("threadId").and_then(serde_json::Value::as_str) != Some(thread_id) {
                continue;
            }
            let event_turn = if matches!(method, Some("turn/started" | "turn/completed")) {
                params.pointer("/turn/id")
            } else {
                params.get("turnId")
            }
            .and_then(serde_json::Value::as_str);
            let compaction_item = params
                .pointer("/item/type")
                .and_then(serde_json::Value::as_str)
                == Some("contextCompaction");
            if usage.turn_id.is_none()
                && (matches!(method, Some("turn/started" | "thread/compacted"))
                    || (matches!(method, Some("item/started" | "item/completed"))
                        && compaction_item))
            {
                usage.turn_id = event_turn.map(str::to_owned);
            }
            let same_turn = event_turn.is_some() && event_turn == usage.turn_id.as_deref();
            match method {
                Some("thread/tokenUsage/updated") => observe_usage(&mut usage, params),
                Some("thread/compacted") if same_turn || event_turn.is_none() => {
                    compaction_completed = true;
                }
                Some("item/completed")
                    if compaction_item && (same_turn || event_turn.is_none()) =>
                {
                    compaction_completed = true;
                }
                // Older servers may send only the terminal turn. After the
                // acknowledgement, accept it on this exact resumed thread.
                Some("turn/completed")
                    if same_turn || (request_confirmed && usage.turn_id.is_none()) =>
                {
                    usage.turn_id = event_turn.map(str::to_owned);
                    let status = params
                        .pointer("/turn/status")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or("failed");
                    if status == "completed" {
                        compaction_completed = true;
                    } else {
                        let detail = params
                            .pointer("/turn/error/message")
                            .and_then(serde_json::Value::as_str)
                            .unwrap_or("Codex context compaction did not complete");
                        anyhow::bail!("{detail}");
                    }
                }
                _ => {}
            }
            if request_confirmed && compaction_completed {
                break;
            }
        }
        // The fresh reading can trail the completion notice; wait briefly for
        // it rather than persisting a result the meter cannot use.
        let usage_deadline = Instant::now() + Duration::from_millis(750);
        while usage.occupancy.is_none() {
            let remaining = usage_deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                break;
            }
            let Ok(Ok(message)) = messages.recv_timeout(remaining) else {
                break;
            };
            if message.get("method").and_then(serde_json::Value::as_str)
                == Some("thread/tokenUsage/updated")
            {
                let params = &message["params"];
                observe_usage(&mut usage, params);
            }
        }
        if let Some(occupancy) = usage.occupancy.as_ref() {
            emit_provider_context_usage(host, request, occupancy);
        }
        Ok(usage.occupancy.take())
    })();
    if result.is_err() {
        if let Some(tokens) = usage
            .billed
            .as_mut()
            .and_then(accounting::CodexTurnUsage::interrupt)
            .filter(|tokens| tokens.total_tokens > 0)
        {
            crate::provider_observation::native_usage(tokens);
        }
    }
    drop(child);
    result
}

pub fn codex_app_server_policy(
    mode: &ChatMode,
    require_command_approval: bool,
    require_file_edit_approval: bool,
    full_access: bool,
    cwd: &Path,
) -> (&'static str, &'static str, serde_json::Value) {
    crate::codex_execution_policy(
        matches!(mode, ChatMode::Plan | ChatMode::Council),
        require_command_approval,
        require_file_edit_approval,
        full_access,
        cwd,
    )
}

// Codex uses agentMessage for both progress updates and the final answer. Keep
// each live message in the activity timeline; the final matching commentary is
// removed when the durable assistant response is assembled.
#[derive(Debug)]
pub struct CodexAppServerActiveCommentary {
    pub activity_index: usize,
    pub chars: usize,
    pub truncated: bool,
}

#[derive(Debug)]
pub struct CodexAppServerCommentaryStream {
    pub active: Option<CodexAppServerActiveCommentary>,
    pub dirty: bool,
    pub last_emit_at: Option<Instant>,
    pub next_fallback_id: u64,
}

impl CodexAppServerCommentaryStream {
    pub fn new() -> Self {
        Self {
            active: None,
            dirty: false,
            last_emit_at: None,
            next_fallback_id: 0,
        }
    }

    pub fn push_delta(
        &mut self,
        activities: &mut Vec<ProviderActivity>,
        item_id: Option<&str>,
        delta: &str,
    ) {
        if delta.is_empty() {
            return;
        }
        let Some(active) = self.ensure_active(activities, item_id) else {
            return;
        };
        if active.truncated {
            return;
        }
        let Some(activity) = activities.get_mut(active.activity_index) else {
            return;
        };
        let pushed = push_bounded(
            &mut activity.label,
            &mut active.chars,
            delta,
            MAX_CHAT_RESPONSE_CHARS,
        );
        active.truncated = pushed.truncated;
        self.dirty |= pushed.accepted_chars > 0;
    }

    pub fn complete_message(
        &mut self,
        activities: &mut Vec<ProviderActivity>,
        item_id: Option<&str>,
        text: Option<&str>,
    ) {
        if self.active.is_none() && text.map_or(true, str::is_empty) {
            return;
        }
        let Some(active) = self.ensure_active(activities, item_id) else {
            return;
        };
        let Some(activity) = activities.get_mut(active.activity_index) else {
            return;
        };
        if let Some(text) = text {
            activity.label = truncate_chars(text, MAX_CHAT_RESPONSE_CHARS);
            active.chars = activity.label.chars().count();
            active.truncated = text.chars().count() > MAX_CHAT_RESPONSE_CHARS;
        }
        activity.status = "done".into();
        self.dirty |= !activity.label.is_empty();
    }

    pub fn finish_message(&mut self) {
        self.active = None;
        self.dirty = false;
    }

    pub fn take_snapshot(
        &mut self,
        activities: &[ProviderActivity],
        force: bool,
    ) -> Option<(ProviderActivity, u64)> {
        if !self.dirty
            || (!force
                && self
                    .last_emit_at
                    .is_some_and(|at| at.elapsed() < PROVIDER_STREAM_FLUSH_INTERVAL))
        {
            return None;
        }
        let active = self.active.as_ref()?;
        let activity = activities.get(active.activity_index)?.clone();
        if activity.label.is_empty() {
            return None;
        }
        self.dirty = false;
        self.last_emit_at = Some(Instant::now());
        Some((activity, active.activity_index as u64))
    }

    pub fn ensure_active<'a>(
        &'a mut self,
        activities: &mut Vec<ProviderActivity>,
        item_id: Option<&str>,
    ) -> Option<&'a mut CodexAppServerActiveCommentary> {
        if self.active.is_none() {
            if activities.len() >= MAX_CODEX_APP_SERVER_ACTIVITIES {
                return None;
            }
            let id = item_id
                .map(str::trim)
                .filter(|id| !id.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| {
                    let id = format!("codex-commentary-{}", self.next_fallback_id);
                    self.next_fallback_id = self.next_fallback_id.saturating_add(1);
                    id
                });
            let activity_index = activities.len();
            activities.push(ProviderActivity {
                id,
                kind: "commentary".into(),
                label: String::new(),
                detail: None,
                file_counts: None,
                note: None,
                status: "running".into(),
            });
            self.active = Some(CodexAppServerActiveCommentary {
                activity_index,
                chars: 0,
                truncated: false,
            });
        }
        self.active.as_mut()
    }
}

pub fn flush_codex_app_server_commentary(
    host: &dyn RunnerHost,
    request: &ProviderChatRequest,
    commentary_stream: &mut CodexAppServerCommentaryStream,
    activities: &[ProviderActivity],
    force: bool,
) {
    if let Some((activity, sequence)) = commentary_stream.take_snapshot(activities, force) {
        emit_provider_activity_event(host, request, &activity, Some(sequence));
    }
}

pub fn insert_codex_app_server_patch(
    patches: &mut HashMap<String, serde_json::Value>,
    item_id: &str,
    patch: serde_json::Value,
) -> anyhow::Result<()> {
    if !patches.contains_key(item_id) && patches.len() >= MAX_CODEX_APP_SERVER_PATCHES {
        anyhow::bail!(
            "Codex returned more than {MAX_CODEX_APP_SERVER_PATCHES} file-change records"
        );
    }
    if !crate::json_bytes::fits_json_byte_limit(&patch, MAX_CODEX_APP_SERVER_PATCH_BYTES)? {
        anyhow::bail!(
            "Codex file-change record exceeded the {MAX_CODEX_APP_SERVER_PATCH_BYTES} byte limit"
        );
    }
    patches.insert(item_id.to_string(), patch);
    Ok(())
}

pub fn codex_item_activity(
    item: &serde_json::Value,
    kind: &str,
    fallback_label: &str,
) -> ProviderActivity {
    let id = item
        .get("id")
        .and_then(serde_json::Value::as_str)
        .unwrap_or(fallback_label)
        .to_string();
    let label = item
        .get("command")
        .and_then(serde_json::Value::as_str)
        .filter(|value| !value.trim().is_empty())
        .unwrap_or(fallback_label)
        .to_string();
    let mut status = item
        .get("status")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("done")
        .to_string();
    let exit_code = item.get("exitCode").and_then(serde_json::Value::as_i64);
    if kind == "command"
        && !matches!(status.as_str(), "running" | "in_progress" | "inProgress")
        && exit_code.is_some_and(|code| code != 0)
    {
        status = "failed".into();
    }
    // The existing note travels through both live and saved activity events.
    // Failed commands use it for diagnostics rather than losing the result at
    // the adapter boundary. Successful/running commands keep their old shape.
    let note = (kind == "command" && status == "failed")
        .then(|| codex_command_failure_note(item, exit_code));
    ProviderActivity {
        id,
        kind: kind.into(),
        label,
        detail: None,
        file_counts: None,
        note,
        status,
    }
}

fn codex_command_failure_note(item: &serde_json::Value, exit_code: Option<i64>) -> String {
    let header = exit_code.map_or_else(
        || "Command failed; exit code unavailable.".to_string(),
        |code| format!("Exit code: {code}"),
    );
    let output = item
        .get("aggregatedOutput")
        .and_then(serde_json::Value::as_str)
        .unwrap_or_default()
        .trim();
    if output.is_empty() {
        return header;
    }
    // Redact before shortening so a cut cannot expose a partial credential.
    let output = crate::security::redact_secrets(output);
    let excerpt = if output.chars().count() > 4_000 {
        let head: String = output.chars().take(2_000).collect();
        let tail: String = output
            .chars()
            .rev()
            .take(2_000)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect();
        format!("{head}\n[output truncated]\n{tail}")
    } else {
        output
    };
    format!("{header}\n{excerpt}")
}

#[cfg(test)]
mod launch_tests {
    use super::codex_turn_uses_app_server;

    #[test]
    fn unrestricted_turns_use_exec_and_every_other_posture_uses_the_app_server() {
        assert!(!codex_turn_uses_app_server(false, false, false, true));
        assert!(codex_turn_uses_app_server(true, false, false, true));
        assert!(codex_turn_uses_app_server(false, true, false, true));
        assert!(codex_turn_uses_app_server(false, false, true, true));
        assert!(codex_turn_uses_app_server(false, false, false, false));
    }
}

#[cfg(test)]
mod agent_message_tests {
    use super::CodexTurnReply;

    #[test]
    fn a_progress_note_after_the_answer_does_not_become_the_reply() {
        let mut reply = CodexTurnReply::default();
        reply.record(
            Some("final_answer"),
            "Capped the retry loop; 12 tests pass.",
        );
        reply.record(Some("commentary"), "Let me verify the build compiles.");
        reply.record(Some("partial_answer"), "The build comp");
        assert_eq!(reply.text(), "Capped the retry loop; 12 tests pass.");
    }

    #[test]
    fn the_last_marked_answer_wins() {
        let mut reply = CodexTurnReply::default();
        reply.record(Some("final_answer"), "First pass.");
        reply.record(Some("final_answer"), "Second pass.");
        assert_eq!(reply.text(), "Second pass.");
    }

    #[test]
    fn a_provider_without_phases_keeps_the_last_message() {
        let mut reply = CodexTurnReply::default();
        reply.record(None, "Looking at retry.rs.");
        reply.record(None, "Fixed it.");
        assert_eq!(reply.text(), "Fixed it.");
    }

    #[test]
    fn progress_only_turns_still_answer_with_the_last_message() {
        let mut reply = CodexTurnReply::default();
        reply.record(Some("commentary"), "Reading the retry loop.");
        reply.record(Some("commentary"), "Running the tests now.");
        assert_eq!(reply.text(), "Running the tests now.");
    }

    #[test]
    fn an_unmarked_message_cannot_replace_a_marked_answer() {
        let mut reply = CodexTurnReply::default();
        reply.record(Some("final_answer"), "The parser handles it.");
        reply.record(None, "Progress without a phase.");
        assert_eq!(reply.text(), "The parser handles it.");
    }
}

#[cfg(test)]
mod command_failure_tests {
    use super::*;

    #[test]
    fn completed_command_with_nonzero_exit_keeps_failure_evidence() {
        let activity = codex_item_activity(
            &serde_json::json!({
                "id": "command-1", "command": "node check.mjs", "status": "completed",
                "exitCode": 1, "aggregatedOutput": "Error: browser unavailable"
            }),
            "command",
            "Ran command",
        );
        assert_eq!(activity.status, "failed");
        assert_eq!(activity.label, "node check.mjs");
        assert_eq!(
            activity.note.as_deref(),
            Some("Exit code: 1\nError: browser unavailable")
        );
    }

    #[test]
    fn failure_excerpt_is_redacted_bounded_and_keeps_both_ends() {
        let output = format!(
            "password=private-fixture-value\nSTART {} END",
            "界".repeat(8_000)
        );
        let activity = codex_item_activity(
            &serde_json::json!({
                "status": "failed", "exitCode": 2, "aggregatedOutput": output
            }),
            "command",
            "Ran command",
        );
        let note = activity.note.unwrap();
        assert!(!note.contains("private-fixture-value"));
        assert!(note.contains("START"));
        assert!(note.ends_with("END"));
        assert!(note.contains("[output truncated]"));
        assert!(note.chars().count() < 4_100);
    }

    #[test]
    fn successful_running_and_unknown_outcomes_are_not_invented_failures() {
        for status in ["completed", "inProgress", "in_progress", "running"] {
            let activity = codex_item_activity(
                &serde_json::json!({
                    "status": status, "exitCode": 0, "aggregatedOutput": "ok"
                }),
                "command",
                "Ran command",
            );
            assert_eq!(activity.status, status);
            assert_eq!(activity.note, None);
        }
        let running = codex_item_activity(
            &serde_json::json!({
                "status": "inProgress", "exitCode": 1
            }),
            "command",
            "Ran command",
        );
        assert_eq!(running.status, "inProgress");
        assert_eq!(running.note, None);
        let unknown = codex_item_activity(
            &serde_json::json!({"status": "completed"}),
            "command",
            "Ran command",
        );
        assert_eq!(unknown.note, None);
        let failed = codex_item_activity(
            &serde_json::json!({"status": "failed"}),
            "command",
            "Ran command",
        );
        assert_eq!(
            failed.note.as_deref(),
            Some("Command failed; exit code unavailable.")
        );
        let tool = codex_item_activity(
            &serde_json::json!({"status": "completed", "exitCode": 1}),
            "tool",
            "Tool",
        );
        assert_eq!(tool.status, "completed");
        assert_eq!(tool.note, None);
    }
}

/// Turn a Codex app-server file-change record into path-specific activity.
///
/// A workspace is shared by every chat pane, so a pathless “Updated files” row
/// has no reliable way to claim the current Git diff. Codex provides exact
/// paths in the accumulated patch; retain those instead of attributing every
/// dirty file to this turn.
pub fn codex_file_change_activities(
    item: &serde_json::Value,
    patch: Option<&serde_json::Value>,
) -> Vec<ProviderActivity> {
    let id = item
        .get("id")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("file-change");
    let status = item
        .get("status")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("done");
    let changes = patch
        .and_then(|patch| patch.get("changes"))
        .or_else(|| item.get("changes"))
        .and_then(serde_json::Value::as_array);

    changes
        .into_iter()
        .flatten()
        .filter_map(|change| {
            let path = change.get("path")?.as_str()?.trim();
            (!path.is_empty()).then_some((path, change))
        })
        .enumerate()
        .map(|(index, (path, change))| {
            let path = truncate_chars(path, 1_024);
            ProviderActivity {
                id: format!("{id}-file-{index}"),
                kind: "file".into(),
                label: format!("Updated {path}"),
                detail: Some(path),
                file_counts: change
                    .get("diff")
                    .and_then(serde_json::Value::as_str)
                    .and_then(file_patch_counts::from_unified_diff),
                note: None,
                status: status.into(),
            }
        })
        .collect()
}

/// The headline of a Codex reasoning summary, as a muted status beat.
///
/// Codex writes each summary part as a bold headline over prose
/// (`**Checking file sizes**\n\n…`). Only the headline reaches the rail: it says
/// what the model is doing, while the prose underneath is its reasoning and
/// stays out of the transcript. An empty summary — most items when summaries
/// are off — produces nothing rather than a blank row.
pub fn codex_reasoning_activity(item: &serde_json::Value) -> Option<ProviderActivity> {
    let summary = item.get("summary")?.as_array()?;
    let label = summary.iter().rev().find_map(|part| {
        part.as_str()
            .or_else(|| part.get("text").and_then(serde_json::Value::as_str))
            .and_then(reasoning_summary_headline)
    })?;
    let id = item
        .get("id")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("reasoning");
    Some(ProviderActivity {
        id: format!("reasoning-{id}"),
        kind: "reasoning".into(),
        label,
        detail: None,
        file_counts: None,
        note: None,
        status: "done".into(),
    })
}

pub fn reasoning_summary_headline(text: &str) -> Option<String> {
    let first = text.lines().map(str::trim).find(|line| !line.is_empty())?;
    let headline = first
        .trim_start_matches("**")
        .split("**")
        .next()
        .unwrap_or(first)
        .trim();
    (!headline.is_empty()).then(|| headline.chars().take(80).collect())
}

pub fn record_codex_app_server_activity(
    host: &dyn RunnerHost,
    request: &ProviderChatRequest,
    activities: &mut Vec<ProviderActivity>,
    completed_activity_ids: &mut HashSet<String>,
    activity: ProviderActivity,
) {
    if activities.len() >= MAX_CODEX_APP_SERVER_ACTIVITIES
        || !completed_activity_ids.insert(activity.id.clone())
    {
        return;
    }
    emit_provider_activity_event(host, request, &activity, Some(activities.len() as u64));
    activities.push(activity);
}

fn codex_approval_command(params: &serde_json::Value) -> Option<String> {
    for key in ["command", "rawCommand", "cmd"] {
        if let Some(cmd) = params.get(key).and_then(serde_json::Value::as_str) {
            if !cmd.trim().is_empty() {
                return Some(cmd.trim().to_string());
            }
        }
    }
    for key in ["command", "argv", "parsedCmd"] {
        if let Some(argv) = params.get(key).and_then(serde_json::Value::as_array) {
            let parts: Vec<&str> = argv.iter().filter_map(serde_json::Value::as_str).collect();
            if !parts.is_empty() {
                return Some(parts.join(" "));
            }
        }
    }
    None
}

fn codex_file_change_paths(details: &serde_json::Value) -> Vec<String> {
    let mut paths = Vec::new();
    if let Some(changes) = details.pointer("/patch/changes") {
        if let Some(map) = changes.as_object() {
            paths.extend(map.keys().cloned());
        } else if let Some(list) = changes.as_array() {
            for item in list {
                if let Some(path) = item.get("path").and_then(serde_json::Value::as_str) {
                    paths.push(path.to_string());
                }
            }
        }
    }
    if let Some(path) = details.get("path").and_then(serde_json::Value::as_str) {
        paths.push(path.to_string());
    }
    paths
}

pub fn handle_codex_app_server_request(
    host: &dyn RunnerHost,
    request: &ProviderChatRequest,
    stdin: &mut ChildStdin,
    message: &serde_json::Value,
    method: &str,
    params: &serde_json::Value,
    patches: &HashMap<String, serde_json::Value>,
) -> anyhow::Result<()> {
    let request_id = message
        .get("id")
        .cloned()
        .ok_or_else(|| anyhow::anyhow!("Codex approval request did not include an id"))?;
    let workspace = request
        .workspace_path
        .as_deref()
        .map(Path::new)
        .unwrap_or_else(|| Path::new("."));
    let (decision, response) = match method {
        "item/commandExecution/requestApproval" => {
            let decision = if request.full_access && !request.require_command_approval {
                ProviderApprovalDecision::Approve
            } else if !request.require_command_approval {
                // Approve for Me: auto-approve routine commands and prompt only
                // for high-risk actions (pushes, publishes, sudo, sensitive
                // files, or destructive commands outside the workspace). Fail
                // closed if the command payload cannot be extracted.
                let needs_prompt = codex_approval_command(params).map_or(true, |cmd| {
                    crate::approve_for_me_command_requires_prompt(&cmd, workspace)
                });
                if needs_prompt {
                    host.request_native_approval(request, "command", params.clone())?
                } else {
                    ProviderApprovalDecision::Approve
                }
            } else if host.use_desktop_workspace_permissions() {
                // In Ask mode with desktop permissions, shell_tool is disabled
                // and commands go through Gyro's Workspace command tool.
                ProviderApprovalDecision::Reject
            } else {
                host.request_native_approval(request, "command", params.clone())?
            };
            let response = codex_provider_approval_response(decision);
            (decision, serde_json::json!({ "decision": response }))
        }
        "item/fileChange/requestApproval" => {
            let mut details = params.clone();
            if let Some(item_id) = params.get("itemId").and_then(serde_json::Value::as_str) {
                if let Some(patch) = patches.get(item_id) {
                    details["patch"] = patch.clone();
                }
            }
            let decision = if request.require_file_edit_approval {
                host.request_native_approval(request, "file-change", details)?
            } else if !request.full_access {
                // Approve for Me: auto-approve in-workspace non-sensitive file
                // changes; prompt for sensitive files, writes outside the
                // workspace, or unparseable change sets (fail closed).
                let paths = codex_file_change_paths(&details);
                let needs_prompt = paths.is_empty()
                    || paths.iter().any(|path| {
                        crate::approve_for_me_path_write_requires_prompt(path, workspace)
                    });
                if needs_prompt {
                    host.request_native_approval(request, "file-change", details)?
                } else {
                    ProviderApprovalDecision::Approve
                }
            } else {
                ProviderApprovalDecision::Approve
            };
            let response = codex_provider_approval_response(decision);
            (decision, serde_json::json!({ "decision": response }))
        }
        "item/permissions/requestApproval" => {
            let decision = if request.full_access {
                ProviderApprovalDecision::Approve
            } else if host.use_desktop_workspace_permissions() {
                ProviderApprovalDecision::Reject
            } else {
                host.request_native_approval(request, "permissions", params.clone())?
            };
            let response = if decision != ProviderApprovalDecision::Reject {
                serde_json::json!({
                    "permissions": params.get("permissions").cloned().unwrap_or_default(),
                    "scope": "turn",
                    "strictAutoReview": true,
                })
            } else {
                serde_json::json!({
                    "permissions": {},
                    "scope": "turn",
                    "strictAutoReview": true,
                })
            };
            (decision, response)
        }
        _ => {
            write_codex_turn_message(
                host,
                stdin,
                &serde_json::json!({
                    "id": request_id,
                    "error": { "code": -32601, "message": "unsupported Gyro client request" }
                }),
            )
            .map_err(anyhow::Error::msg)?;
            return Ok(());
        }
    };
    let _ = decision;
    write_codex_turn_message(
        host,
        stdin,
        &serde_json::json!({ "id": request_id, "result": response }),
    )
    .map_err(anyhow::Error::msg)
}

pub fn codex_provider_approval_response(decision: ProviderApprovalDecision) -> &'static str {
    match decision {
        ProviderApprovalDecision::Approve => "accept",
        ProviderApprovalDecision::Reject | ProviderApprovalDecision::AppliedByGyro => "decline",
    }
}

fn write_codex_turn_message(
    host: &dyn RunnerHost,
    stdin: &mut ChildStdin,
    message: &serde_json::Value,
) -> Result<(), String> {
    crate::provider_runtime::codex_client::write_message(
        stdin,
        message,
        host.codex_client_options(),
    )
}

#[cfg(all(test, unix))]
mod warm_tests {
    use super::run_openai_codex_app_server_chat;
    use crate::provider_runtime::host::{ProviderHeartbeat, RunEvent, RunnerHost};
    use crate::provider_runtime::types::{
        ProviderChatRequest, ProviderResumeCursor, ProviderRunAttempt,
    };
    use crate::provider_runtime::{discard_warm_codex, warm_codex_capability_nonce};
    use crate::{GyroConfig, GyroPaths};
    use std::path::{Path, PathBuf};
    use std::sync::{atomic::AtomicBool, Arc};

    struct Host {
        program: PathBuf,
        paths: GyroPaths,
        codex_source: PathBuf,
    }

    impl RunnerHost for Host {
        fn paths(&self) -> anyhow::Result<GyroPaths> {
            Ok(self.paths.clone())
        }
        fn config(&self) -> anyhow::Result<GyroConfig> {
            Ok(GyroConfig::default())
        }
        fn tool_catalog(&self) -> &dyn crate::provider_runtime::catalog::ToolCatalog {
            unimplemented!("catalog")
        }
        fn context_sections(&self, _: &ProviderChatRequest, _: bool, _: bool) -> (String, String) {
            (String::new(), String::new())
        }
        fn model_context_window(&self, _: &str, _: Option<&str>) -> Option<u64> {
            None
        }
        fn allow_delegation(&self, _: &ProviderChatRequest) -> bool {
            false
        }
        fn expand_browser_images(
            &self,
            request: &ProviderChatRequest,
            _: bool,
        ) -> anyhow::Result<ProviderChatRequest> {
            Ok(request.clone())
        }
        fn browser_result_image(
            &self,
            _: &GyroPaths,
            _: &crate::CapabilityResponse,
        ) -> anyhow::Result<Option<String>> {
            Ok(None)
        }
        fn provider_command(&self, _: &str, _: &str) -> anyhow::Result<std::process::Command> {
            let mut command = std::process::Command::new(&self.program);
            command.env("CODEX_HOME", &self.codex_source);
            Ok(command)
        }
        fn apply_session_environment(
            &self,
            _: &mut std::process::Command,
            _: &ProviderChatRequest,
        ) -> anyhow::Result<()> {
            Ok(())
        }
        fn complete_generated_image(
            &self,
            _: &ProviderChatRequest,
            _: &serde_json::Value,
            _: &Path,
        ) -> Option<crate::provider_runtime::types::ProviderActivity> {
            None
        }
        fn generated_image_reply(&self, text: &str) -> String {
            text.to_string()
        }
        fn context_message(
            &self,
            request: &ProviderChatRequest,
            _: Option<&str>,
            _: crate::provider_runtime::types::PromptTurn,
        ) -> String {
            request.message.clone()
        }
        fn reasoning_efforts(&self, _: &str, _: Option<&str>) -> Option<Vec<String>> {
            None
        }
        fn claude_capability_tools(&self, _: crate::provider_runtime::types::ChatMode) -> String {
            String::new()
        }
        fn cancellation(&self, _: &str) -> anyhow::Result<crate::CancellationToken> {
            Ok(crate::CancellationToken::default())
        }
        fn emit(&self, _: &ProviderChatRequest, _: RunEvent<'_>) {}
        fn conversation_history(&self, _: &ProviderChatRequest) -> Option<String> {
            None
        }
        fn save_checkpoint(&self, _: &ProviderChatRequest) {}
        fn start_heartbeat(
            &self,
            _: ProviderChatRequest,
            _: crate::CancellationToken,
            stop: Arc<AtomicBool>,
        ) -> ProviderHeartbeat {
            ProviderHeartbeat::without_worker(stop)
        }
        fn invoke_capability(
            &self,
            _: &str,
            _: crate::CapabilityId,
            _: serde_json::Value,
        ) -> anyhow::Result<crate::CapabilityResponse> {
            unimplemented!("invoke")
        }
        fn execute_capabilities(
            &self,
            _: &str,
            _: &[(crate::CapabilityId, serde_json::Value)],
        ) -> anyhow::Result<Vec<crate::CapabilityResponse>> {
            unimplemented!("execute")
        }
        fn acp_mcp_servers(&self, _: &str) -> anyhow::Result<Vec<serde_json::Value>> {
            Ok(Vec::new())
        }
        fn acp_conversation_history(&self, _: &str) -> Option<String> {
            None
        }
        fn request_approval(
            &self,
            _: &ProviderChatRequest,
            _: &str,
            _: serde_json::Value,
            _: Option<crate::PreparedProviderMutationTransaction>,
        ) -> anyhow::Result<crate::provider_runtime::types::ProviderApprovalDecision> {
            unimplemented!("approval")
        }
        fn stop_message(&self, _: &str) -> String {
            "stopped".into()
        }
        fn stream_command(
            &self,
            _: std::process::Command,
            _: Option<&Path>,
            _: std::time::Duration,
            _: std::time::Duration,
            _: &ProviderChatRequest,
            _: &mut Option<String>,
        ) -> anyhow::Result<crate::provider_runtime::types::StreamingCommandOutput> {
            unimplemented!("stream")
        }
        fn claude_mcp_config(&self, _: &ProviderChatRequest) -> anyhow::Result<String> {
            Ok(String::new())
        }
        fn codex_mcp_args(&self, _: &ProviderChatRequest) -> anyhow::Result<Vec<String>> {
            Ok(Vec::new())
        }
        fn is_cancelled(&self, _: &str) -> bool {
            false
        }
        fn request_native_approval(
            &self,
            _: &ProviderChatRequest,
            _: &str,
            _: serde_json::Value,
        ) -> anyhow::Result<crate::provider_runtime::types::ProviderApprovalDecision> {
            unimplemented!("native approval")
        }
        fn retain_warm_codex(&self, _: &ProviderChatRequest) -> bool {
            true
        }
        fn capability_run_nonce(&self, _: &str) -> Option<String> {
            Some("nonce-1".into())
        }
    }

    fn request(workspace: &Path, model: &str) -> ProviderChatRequest {
        serde_json::from_value(serde_json::json!({
            "sessionId": "warm-codex",
            "providerId": "openai",
            "message": "hello",
            "modelId": model,
            "workspacePath": workspace,
            "requireCommandApproval": false,
            "requireFileEditApproval": false,
            "fullAccess": true,
            "suggestTitle": false
        }))
        .unwrap()
    }

    #[test]
    fn warm_follow_up_skips_initialize_until_stop_or_a_key_change() {
        let _guard = crate::warm_process::test_lock();
        discard_warm_codex("warm-codex");
        let temp = tempfile::tempdir().unwrap();
        let program = temp.path().join("fake-codex");
        std::fs::write(
            &program,
            r#"#!/bin/sh
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*)
      printf 'i' >> inits
      printf '%s\n' '{"id":1,"result":{}}'
      ;;
    *'"method":"thread/start"'*)
      printf 't' >> threads
      printf '%s\n' "$line" >> thread-requests
      printf '%s\n' '{"id":2,"result":{"thread":{"id":"warm-thread"}}}'
      ;;
    *'"method":"thread/resume"'*)
      printf '%s\n' "$line" >> thread-requests
      if test -f wrong-resume; then
        printf '%s\n' '{"id":2,"result":{"thread":{"id":"unrelated-thread"}}}'
      else
        printf '%s\n' '{"id":2,"error":{"message":"no rollout found"}}'
      fi
      ;;
    *'"method":"turn/start"'*)
      printf '%s\n' "$line" >> turn-requests
      n=0
      test ! -f prompts || n=$(cat prompts)
      n=$((n + 1))
      printf '%s' "$n" > prompts
      req_id=$(printf '%s\n' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
      test -n "$req_id" || req_id=3
      printf '%s\n' '{"id":'"$req_id"',"result":{"turn":{"id":"turn-'"$n"'"}}}'
      printf '%s\n' '{"method":"item/agentMessage/delta","params":{"threadId":"foreign-thread","turnId":"turn-'"$n"'","delta":"wrong thread"}}'
      printf '%s\n' '{"method":"item/completed","params":{"item":{"type":"agentMessage","text":"warm-'"$n"'","phase":"final_answer"}}}'
      printf '%s\n' '{"method":"item/completed","params":{"item":{"type":"agentMessage","text":"verifying warm-'"$n"'","phase":"commentary"}}}'
      printf '%s\n' '{"method":"item/completed","params":{"threadId":"warm-thread","turnId":"previous-turn","item":{"type":"agentMessage","text":"wrong turn"}}}'
      printf '%s\n' '{"method":"turn/completed","params":{"turn":{"id":"turn-'"$n"'","status":"completed"}}}'
      ;;
    *'"method":"initialized"'*)
      ;;
    *)
      printf '%s\n' "$line" >&2
      exit 1
      ;;
  esac
done
"#,
        )
        .unwrap();
        let mut permissions = std::fs::metadata(&program).unwrap().permissions();
        use std::os::unix::fs::PermissionsExt;
        permissions.set_mode(0o700);
        std::fs::set_permissions(&program, permissions).unwrap();
        let codex_source = temp.path().join("codex-source");
        std::fs::create_dir(&codex_source).unwrap();
        let paths = GyroPaths::from_base_dir(temp.path().join("gyro"));
        let host = Host {
            program,
            paths,
            codex_source,
        };
        let workspace = temp.path().join("workspace");
        std::fs::create_dir(&workspace).unwrap();
        let ask = |host: &Host, model: &str, cursor: Option<&ProviderResumeCursor>| {
            let mut attempt = ProviderRunAttempt::default();
            run_openai_codex_app_server_chat(
                host,
                &request(&workspace, model),
                cursor,
                &mut attempt,
            )
        };
        // The fake server answers and then reports a progress note, the shape
        // that used to replace a finished answer with its own narration.
        let first = ask(&host, "gpt-test", None).expect("first codex turn");
        assert_eq!(first.response, "warm-1");
        assert!(!first.resumed);
        let second = ask(&host, "gpt-test", None).expect("warm codex follow-up");
        assert_eq!(second.response, "warm-2");
        assert!(second.resumed);
        // The standing rules ride in developer instructions, which survive
        // Codex's compaction, and are not repeated in the prompt.
        let threads = std::fs::read_to_string(workspace.join("thread-requests")).unwrap();
        let turns = std::fs::read_to_string(workspace.join("turn-requests")).unwrap();
        for rule in [
            crate::provider_runtime::prompts::SHORT_REPLY_INSTRUCTION,
            crate::provider_runtime::prompts::LEAN_CODE_INSTRUCTION,
        ] {
            let json = serde_json::to_string(rule).unwrap();
            let json = json.trim_matches('"');
            assert!(
                threads.contains(json),
                "developer instructions lack {rule:?}"
            );
            assert!(!turns.contains(json), "prompt repeats {rule:?}");
        }
        assert_eq!(
            std::fs::read_to_string(workspace.join("inits")).unwrap(),
            "i"
        );
        assert_eq!(
            std::fs::read_to_string(workspace.join("threads")).unwrap(),
            "t"
        );
        assert_eq!(
            warm_codex_capability_nonce("warm-codex").as_deref(),
            Some("nonce-1")
        );
        discard_warm_codex("warm-codex");
        assert!(warm_codex_capability_nonce("warm-codex").is_none());
        let cursor = ProviderResumeCursor {
            kind: "codex-session".into(),
            session_id: "warm-thread".into(),
        };
        let resumed = ask(&host, "gpt-test", Some(&cursor)).unwrap_err();
        assert!(
            resumed.to_string().contains("no rollout found"),
            "{resumed}"
        );
        assert_eq!(
            std::fs::read_to_string(workspace.join("inits")).unwrap(),
            "ii"
        );
        assert!(warm_codex_capability_nonce("warm-codex").is_none());
        std::fs::write(workspace.join("wrong-resume"), "").unwrap();
        let mismatch = ask(&host, "gpt-test", Some(&cursor)).unwrap_err();
        assert!(mismatch.to_string().contains("resumed a different thread"));
        assert_eq!(
            std::fs::read_to_string(workspace.join("prompts")).unwrap(),
            "2",
            "a mismatched thread must not receive the prompt"
        );
        let _changed = ask(&host, "other-model", None).expect("model change cold start");
        assert_eq!(
            std::fs::read_to_string(workspace.join("inits")).unwrap(),
            "iiii"
        );
        assert_eq!(
            std::fs::read_to_string(workspace.join("threads")).unwrap(),
            "tt"
        );
        discard_warm_codex("warm-codex");
    }
}

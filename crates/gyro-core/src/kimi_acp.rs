use crate::acp_session::{
    self, AcpModePolicy, AcpModelSelection, AcpPromptContext, AcpQuestionPolicy, AcpTurnProfile,
};
use crate::acp_usage::{self, AcpContextUsage, AcpProvider, AcpRuntimeInfo, AcpUsageObservation};
use crate::credentials::{
    provider_id_from_program, try_apply_stored_provider_api_key, CredentialPolicy,
};
use crate::execution::{configure_process_group, register_process_group, terminate_process_group};
use crate::security::redact_secrets;
use crate::CancellationToken;
use anyhow::{anyhow, Result};
use serde_json::{json, Value};
use std::ffi::OsString;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::sync::{Mutex, Once};
use std::thread;
use std::time::{Duration, Instant};

const ACP_PROTOCOL_VERSION: u64 = 1;
// ACP agents (including Google Antigravity, Kimi, Grok, Cursor, and OpenCode)
// can legitimately emit multi-megabyte JSON-RPC frames — for example,
// tool_call_update results with large command output, file diffs, screenshots,
// or fs/write_text_file requests up to ACP_MAX_FILE_BYTES. Keep this aligned
// with Codex's 16 MiB frame ceiling and the bounded channel capacity below;
// ACP_MAX_TOTAL_BYTES still bounds aggregate turn traffic.
const ACP_MAX_FRAME_BYTES: usize = 16 * 1024 * 1024;
// Bound queued incoming frames to 64 MiB even when individual frames carry
// large tool outputs or diffs, matching Codex's bounded channel budget.
const ACP_CHANNEL_CAPACITY: usize = 4;
// Outgoing prompts include up to 64 MiB of attachments plus base64/JSON
// encoding and context. Keep the untrusted incoming frame limit independent.
const ACP_MAX_REQUEST_BYTES: usize = 128 * 1024 * 1024;
const ACP_MAX_MESSAGES: usize = 50_000;
const ACP_MAX_TOTAL_BYTES: usize = 128 * 1024 * 1024;
const ACP_MAX_STDERR_CHARS: usize = 64 * 1024;
const ACP_MAX_FILE_BYTES: usize = 2 * 1024 * 1024;
const ACP_MAX_ACTIVITY_DETAIL_CHARS: usize = 4_000;
/// Shown with the write-escape error and repeated beside the Canvas rule.
const ACP_WRITE_ESCAPE_NEXT_STEP: &str = "Throwaway UI previews go out as one GYRO_ARTIFACTS line with kind \"canvas\" and format \"html\", styles inlined. Project files stay the only target of fs/write_text_file. Save a diagram, decision, verification report, spreadsheet, mockup, or document that should be kept with gyro_artifact_save.";
const ACP_POLL_INTERVAL: Duration = Duration::from_millis(25);
const KIMI_USAGE_PROBE_TIMEOUT: Duration = Duration::from_secs(1);
// Why each reopen-causing usage probe ended. Tests assert which deadline fired
// instead of measuring wall time, which a loaded machine stretches.
#[cfg(test)]
thread_local! { static USAGE_PROBE_FAILURES: std::cell::RefCell<Vec<String>> = const { std::cell::RefCell::new(Vec::new()) }; }

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KimiAcpMode {
    Normal,
    Plan,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KimiAcpApprovalKind {
    Command,
    FileChange,
    Other,
}

/// Plan mode blocks file writes. It does not block commands.
///
/// Grok treats `reject_once` on a shell tool as the person declining it and
/// ends the whole turn (`permission_rejected`). Gyro then showed that as
/// Stopped. A local backend check that runs `grok models --help` died that
/// way. File edits stay rejected. Commands use the turn's normal approval
/// policy, which already allows them when command approval is off.
pub fn plan_mode_denies_approval(kind: KimiAcpApprovalKind) -> bool {
    kind == KimiAcpApprovalKind::FileChange
}

/// Sent to the agent when its own decline ended the prompt.
///
/// The agent has already dropped the turn on a rejected permission. One short
/// note lets it route around that call instead of the person losing the rest
/// of the work and having to send the task again.
const DECLINED_TOOL_CONTINUATION: &str = "Gyro declined one tool permission. \
Do not retry that exact action. Continue with the remaining steps of the goal, \
and say plainly what you could not do.";

/// How many times one turn may be re-asked after the agent stopped its own turn.
/// Agents report a declined or failed tool as their own stop, and a turn that
/// does real work can meet more than one.
pub const ACP_AGENT_STOP_RECOVERY_ATTEMPTS: usize = 3;

/// Sent to the agent when its own output limit ended the prompt mid-answer.
///
/// Grok, Kimi and OpenCode all end a long answer at the model's output cap
/// instead of failing it, and ACP reports that as a normal stopped prompt. The
/// turn then looked finished while the text stopped mid-word. Asking the same
/// session to carry on is what turns that into one complete answer.
pub const ACP_OUTPUT_LIMIT_CONTINUATION: &str = "Your previous message stopped at the \
output limit before the answer was finished. Continue from the exact character where \
you stopped, with no preamble and without repeating what you already wrote.";

/// Whether a stop reason means the agent ran out of room rather than finishing.
///
/// ACP names the limit `max_tokens` or `max_turn_requests`; agents built on it
/// spell the same stop with their own casing, underscores, or a word of their
/// own. Matching the shape instead of one literal spelling keeps every agent on
/// this path honest about a cut-off answer.
fn acp_stop_is_output_limit(reason: &str) -> bool {
    let normalized = reason
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect::<String>();
    matches!(
        normalized.as_str(),
        "maxtokens"
            | "maxoutputtokens"
            | "maxcompletiontokens"
            | "tokenslimit"
            | "tokenlimit"
            | "length"
            | "maxturnrequests"
            | "maxturns"
            | "turnlimit"
            | "maxsteps"
            | "steplimit"
            | "maxrequests"
            | "requestlimit"
            | "contextlimit"
            | "maxcontexttokens"
    )
}

fn acp_stop_is_end_turn(reason: &str) -> bool {
    let normalized = reason
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect::<String>();
    matches!(
        normalized.as_str(),
        "endturn" | "stop" | "complete" | "completed"
    )
}

/// Whether visible text stopped inside the answer rather than at a sentence.
///
/// A plan document is the whole reply. Providers, including Grok, often report
/// that reply as a normal end of turn when the model's own output cap cut it.
/// Sentence-final punctuation and a closed code fence count as finished. A
/// trailing ellipsis does not: that is how the cut document looks.
pub fn answer_looks_cut_off(text: &str) -> bool {
    use crate::provider_runtime::prompts::{
        before_trailing_control_lines, code_fence_at_end, has_complete_clarification,
        CodeFenceAtEnd,
    };
    let prose = before_trailing_control_lines(text);
    let trimmed = prose.trim();
    if trimmed.chars().take(80).count() < 80 {
        return false;
    }
    let last_line = trimmed.lines().next_back().unwrap_or_default().trim_start();
    if last_line.starts_with("```") || last_line.starts_with("~~~") {
        match code_fence_at_end(trimmed) {
            CodeFenceAtEnd::ClosingLine => return false,
            CodeFenceAtEnd::Open => return true,
            CodeFenceAtEnd::Other => {}
        }
    }
    if trimmed.ends_with("```") {
        return false;
    }
    let trimmed = trimmed.trim_end_matches([
        '"', '\'', '’', '”', '»', '*', '_', '`', ')', ']', '}', '）', '】', '」', '』', '》',
    ]);
    let looks_cut_off = trimmed.ends_with("...")
        || trimmed.ends_with('\u{2026}')
        || matches!(trimmed.chars().next_back(), Some(last) if !matches!(
            last, '.' | '!' | '?' | ':' | '。' | '｡' | '．' | '！' | '？' | '：' | '؟' | '۔' | '।' | '॥'
        ));
    looks_cut_off && !has_complete_clarification(prose, &text[prose.len()..])
}

/// A boolean the provider set on this result. Token totals and prose are not a cut.
fn acp_result_marks_output_truncated(result: &Value) -> bool {
    result.get("truncated").and_then(Value::as_bool) == Some(true)
        || result.pointer("/_meta/truncated").and_then(Value::as_bool) == Some(true)
}

fn acp_result_needs_output_continuation(reason: &str, result: &Value) -> bool {
    acp_stop_is_output_limit(reason)
        || (acp_stop_is_end_turn(reason) && acp_result_marks_output_truncated(result))
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KimiAcpApprovalDecision {
    AllowOnce,
    RejectOnce,
    Cancelled,
}

#[derive(Clone, Debug)]
pub struct KimiAcpApprovalRequest {
    pub kind: KimiAcpApprovalKind,
    pub tool_call: Value,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KimiAcpActivity {
    pub id: String,
    pub kind: String,
    pub label: String,
    pub detail: Option<String>,
    /// Lines added and removed, measured from the call's ACP `diff` content.
    pub file_counts: Option<(usize, usize)>,
    pub status: String,
    /// Live occupancy from the agent. Kept separate from billed usage.
    pub context_usage: Option<AcpContextUsage>,
}

#[derive(Clone, Debug)]
pub struct KimiAcpRequest {
    pub provider_label: String,
    pub program: OsString,
    pub program_args: Vec<OsString>,
    /// Extra env for the agent, such as a private provider home.
    pub env: Vec<(OsString, OsString)>,
    pub auth_method_ids: Vec<String>,
    pub workspace: PathBuf,
    pub prompt: Vec<Value>,
    /// Short turn prompt for a successfully reopened session. A failed reopen
    /// still uses `prompt`, which contains the guidance a fresh agent needs.
    pub resumed_prompt: Option<String>,
    /// Prior Gyro-chat turns, used only when the agent cannot reopen its ACP
    /// session (Grok often lacks `session/resume`). Injected into a fresh
    /// `session/new` so multi-turn still has context.
    pub conversation_history_text: Option<String>,
    /// Stdio MCP servers to expose to the agent, in ACP `session/new` form.
    /// Empty leaves the agent with only its own built-in tools.
    pub mcp_servers: Vec<Value>,
    pub model: String,
    /// Override the agent's thinking level only when the user selected one.
    pub reasoning_effort: Option<String>,
    pub mode: KimiAcpMode,
    /// Full Access: answer the agent's permission requests with an allow option
    /// without asking anyone. A card that never resolves, or a host that cannot
    /// answer it, must not become a declined tool -- agents end the whole turn
    /// for that, and every step around it is lost.
    pub auto_allow_permissions: bool,
    /// The composer's saved choice. OpenCode's managed agent takes its rules
    /// from it; other agents get the posture through their argv.
    pub approval_posture: crate::ApprovalPosture,
    /// ACP `_meta` for `session/new`, for agents that set a session mode there.
    pub session_meta: Option<Value>,
    pub resume_session_id: Option<String>,
    pub timeout: Duration,
    pub inactivity_timeout: Duration,
    pub cancellation: CancellationToken,
    /// Which inherited credentials the agent process may keep. ACP agents run
    /// tool calls as their own children, so this is the point where an agent's
    /// whole subprocess tree stops seeing the user's unrelated secrets.
    pub credentials: CredentialPolicy,
    /// Filled with the agent's session id as soon as the session is open, so a
    /// caller can keep the conversation when the run is stopped or fails before
    /// it returns an output.
    pub opened_session: Option<std::sync::Arc<std::sync::Mutex<Option<String>>>>,
    /// Gyro chat id whose CLI process should stay up after a clean turn.
    /// Absent for one-shot runs, including the standalone `gyro` CLI.
    pub retain_session_id: Option<String>,
    /// Nonce the desktop bound into this run's capability helper. Parked with
    /// the process so the next turn can recognize that same helper.
    pub capability_nonce: Option<String>,
}

#[derive(Clone, Debug)]
pub struct KimiAcpOutput {
    pub response: String,
    pub session_id: String,
    pub stop_reason: String,
    /// The agent stopped because it ran out of room, not because it finished.
    /// The response is real work up to that point, so it is kept and flagged
    /// rather than failed.
    pub truncated: bool,
    pub resumed: bool,
    pub duration_ms: u64,
    /// Compatibility copy of the provider's usage object. Its semantics depend
    /// on the provider; use usage_observation for accounting.
    pub usage: Option<Value>,
    pub usage_observation: AcpUsageObservation,
    /// Occupancy from usage_update, never a billed token reading.
    pub context_usage: Option<AcpContextUsage>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KimiAcpHealthStatus {
    Ready,
    NotInstalled,
    NotLoggedIn,
    Warning,
}

#[derive(Clone, Debug)]
pub struct KimiAcpHealth {
    pub status: KimiAcpHealthStatus,
    pub output: String,
}

struct IncomingFrame {
    value: Value,
    bytes: usize,
}

struct KimiAcpConnection {
    provider_label: String,
    child: crate::process_guard::GuardedChild,
    stdin: ChildStdin,
    incoming: Receiver<Result<IncomingFrame, String>>,
    stderr: Receiver<String>,
    next_id: u64,
    messages: usize,
    total_bytes: usize,
    started_at: Instant,
    last_activity_at: Instant,
    timeout: Duration,
    inactivity_timeout: Duration,
    cancellation: CancellationToken,
    stderr_text: String,
    profile: AcpTurnProfile,
    usage_provider: AcpProvider,
    runtime_info: AcpRuntimeInfo,
    collecting_usage: bool,
    usage_observation: Option<AcpUsageObservation>,
    context_usage: Option<AcpContextUsage>,
    /// Set once a wire frame, rather than a /usage text line, supplied occupancy.
    context_from_wire: bool,
    bound_session_id: Option<String>,
    /// Full Access was chosen for this run, so a permission request is answered
    /// with an allow option here and never reaches an approval card.
    auto_allow_permissions: bool,
    /// Set when a permission request was answered with a rejection. Some agents
    /// end the whole prompt for that alone, so the run resumes after it.
    declined_permission: bool,
    managed_mode: Option<String>,
    awaiting_input: bool,
    file_read_hashes: std::collections::HashMap<PathBuf, String>,
}

impl Drop for KimiAcpConnection {
    fn drop(&mut self) {
        terminate_process_group(&mut self.child);
    }
}

impl KimiAcpConnection {
    fn start(request: &KimiAcpRequest) -> Result<Self> {
        let profile =
            acp_session::turn_profile(&request.provider_label, request.program.as_os_str());
        let mut command = Command::new(&request.program);
        command
            .args(&request.program_args)
            .current_dir(&request.workspace)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if !request.program.to_string_lossy().contains('/') {
            command.env("PATH", crate::cli_path::augmented_gui_path());
        }
        for (key, _) in request.credentials.env_overrides() {
            command.env_remove(key);
        }
        command.envs(request.env.iter().map(|(key, value)| (key, value)));
        if let Some(provider_id) = provider_id_from_program(&request.program.to_string_lossy()) {
            try_apply_stored_provider_api_key(&mut command, provider_id)?;
            // Health checks and model discovery open sessions too; keep every
            // Grok session out of `~/.grok`. Unit fakes stay off the real data dir.
            #[cfg(not(test))]
            if provider_id == "xai" {
                crate::provider_runtime::grok_home::configure(
                    &mut command,
                    &crate::GyroPaths::for_current_user()?,
                )?;
            }
        }
        let managed_mode = if profile.managed_agent {
            Some(crate::opencode_policy::configure(
                &mut command,
                request.mode == KimiAcpMode::Plan,
                request.approval_posture,
            )?)
        } else {
            None
        };
        configure_process_group(&mut command);
        let mut child = crate::process_guard::spawn_guarded(&mut command).map_err(|error| {
            anyhow!(
                "start {} through ACP: {error}",
                request.program.to_string_lossy()
            )
        })?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| anyhow!("{} ACP stdin was unavailable", request.provider_label))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| anyhow!("{} ACP stdout was unavailable", request.provider_label))?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| anyhow!("{} ACP stderr was unavailable", request.provider_label))?;

        let (incoming_sender, incoming) = mpsc::sync_channel(ACP_CHANNEL_CAPACITY);
        let reader_provider_label = request.provider_label.clone();
        thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            loop {
                let mut bytes = Vec::new();
                match (&mut reader)
                    .take((ACP_MAX_FRAME_BYTES + 1) as u64)
                    .read_until(b'\n', &mut bytes)
                {
                    Ok(0) => break,
                    Ok(_) => {
                        if bytes.ends_with(b"\n") {
                            bytes.pop();
                            if bytes.ends_with(b"\r") {
                                bytes.pop();
                            }
                        }
                        if bytes.len() > ACP_MAX_FRAME_BYTES {
                            let _ = incoming_sender.send(Err(format!(
                                "{reader_provider_label} ACP frame exceeded its size limit"
                            )));
                            break;
                        }
                        if bytes.is_empty() {
                            continue;
                        }
                        let size = bytes.len();
                        let value = serde_json::from_slice(&bytes)
                            .map(|value| IncomingFrame { value, bytes: size })
                            .map_err(|error| {
                                format!("invalid {reader_provider_label} ACP JSON: {error}")
                            });
                        if incoming_sender.send(value).is_err() {
                            break;
                        }
                    }
                    Err(error) => {
                        let _ = incoming_sender.send(Err(format!(
                            "read {reader_provider_label} ACP output: {error}"
                        )));
                        break;
                    }
                }
            }
        });

        let (stderr_sender, stderr_receiver) = mpsc::sync_channel(1);
        thread::spawn(move || {
            let mut reader = stderr;
            let mut collected = String::new();
            let mut buffer = [0_u8; 4096];
            loop {
                match reader.read(&mut buffer) {
                    Ok(0) => break,
                    Ok(read) => {
                        let text = String::from_utf8_lossy(&buffer[..read]);
                        append_bounded(&mut collected, &text, ACP_MAX_STDERR_CHARS);
                    }
                    Err(_) => break,
                }
            }
            let _ = stderr_sender.send(collected);
        });

        // Tracked from here on, where `Drop` owns teardown (which also
        // unregisters it), so app quit can reach a live ACP agent too.
        register_process_group(child.id());
        let now = Instant::now();
        Ok(Self {
            managed_mode,
            awaiting_input: false,
            file_read_hashes: Default::default(),
            provider_label: request.provider_label.clone(),
            child,
            stdin,
            incoming,
            stderr: stderr_receiver,
            next_id: 1,
            messages: 0,
            total_bytes: 0,
            started_at: now,
            last_activity_at: now,
            timeout: request.timeout,
            inactivity_timeout: request.inactivity_timeout,
            cancellation: request.cancellation.clone(),
            stderr_text: String::new(),
            profile,
            usage_provider: {
                let program_name = Path::new(&request.program)
                    .file_name()
                    .and_then(|name| name.to_str())
                    .unwrap_or_default();
                let provider = AcpProvider::from_label(program_name);
                if provider == AcpProvider::Unknown {
                    AcpProvider::from_label(&request.provider_label)
                } else {
                    provider
                }
            },
            runtime_info: AcpRuntimeInfo::default(),
            collecting_usage: false,
            usage_observation: None,
            context_usage: None,
            context_from_wire: false,
            bound_session_id: None,
            auto_allow_permissions: request.auto_allow_permissions,
            declined_permission: false,
        })
    }

    fn begin_usage(&mut self) {
        self.collecting_usage = true;
        // Clear replayed context: a resumed session may send historical updates.
        self.context_usage = None;
        self.context_from_wire = false;
        let observation = acp_usage::normalize_prompt_usage(
            self.usage_provider,
            &Value::Null,
            self.runtime_info.clone(),
        );
        crate::provider_observation::native_acp_usage(&observation);
        self.usage_observation = Some(observation);
    }

    /// Remember occupancy for this turn.
    ///
    /// A frame that does not name a window keeps the size already known.
    /// Unchanged numbers do not publish another activity. `from_wire` marks a
    /// session update so a later /usage text line cannot overwrite it.
    fn note_live_context(
        &mut self,
        mut context: AcpContextUsage,
        from_wire: bool,
    ) -> Option<AcpContextUsage> {
        if !self.collecting_usage {
            return None;
        }
        if context.size == 0 {
            if let Some(previous) = self.context_usage {
                context.size = previous.size;
            }
        }
        if from_wire {
            self.context_from_wire = true;
        }
        if self.context_usage.is_some_and(|current| current == context) {
            return None;
        }
        self.context_usage = Some(context);
        Some(context)
    }

    fn observe_prompt_response(&mut self, message: &Value) {
        let value = message.get("result").unwrap_or(message);
        let mut observation = acp_usage::normalize_prompt_usage(
            self.usage_provider,
            value,
            self.runtime_info.clone(),
        );
        if message.get("error").is_some()
            || value
                .get("stopReason")
                .and_then(Value::as_str)
                .is_some_and(|reason| matches!(reason, "cancelled" | "refusal"))
        {
            observation.interrupted();
        }
        crate::provider_observation::native_acp_usage(&observation);
        self.usage_observation = Some(observation);
    }

    fn interrupted_usage(&mut self) {
        if let Some(observation) = &mut self.usage_observation {
            observation.interrupted();
            crate::provider_observation::native_acp_usage(&observation);
        }
    }

    /// Point a parked process at the turn that is about to reuse it.
    fn rebind(&mut self, request: &KimiAcpRequest) {
        self.timeout = request.timeout;
        self.inactivity_timeout = request.inactivity_timeout;
        self.cancellation = request.cancellation.clone();
        self.auto_allow_permissions = request.auto_allow_permissions;
        self.declined_permission = false;
        self.awaiting_input = false;
        self.messages = 0;
        self.total_bytes = 0;
        self.file_read_hashes.clear();
        self.last_activity_at = Instant::now();
        self.started_at = Instant::now();
    }

    fn send_request(&mut self, method: &str, params: Value) -> Result<u64> {
        let id = self.next_id;
        self.next_id = self.next_id.saturating_add(1);
        let mut request = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
        });
        request["params"] = params;
        self.send(request)?;
        Ok(id)
    }

    fn send_notification(&mut self, method: &str, params: Value) -> Result<()> {
        self.send(json!({
            "jsonrpc": "2.0",
            "method": method,
            "params": params,
        }))
    }

    fn send_result(&mut self, id: Value, result: Value) -> Result<()> {
        self.send(json!({"jsonrpc": "2.0", "id": id, "result": result}))
    }

    fn send_error(&mut self, id: Value, code: i64, message: &str) -> Result<()> {
        self.send(json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": {"code": code, "message": message},
        }))
    }

    fn send(&mut self, value: Value) -> Result<()> {
        let bytes = serde_json::to_vec(&value)?;
        drop(value);
        if bytes.len() > ACP_MAX_REQUEST_BYTES {
            anyhow::bail!(
                "{} ACP request exceeded its size limit",
                self.provider_label
            );
        }
        self.stdin.write_all(&bytes)?;
        self.stdin.write_all(b"\n")?;
        self.stdin.flush()?;
        Ok(())
    }

    fn receive(&mut self) -> Result<Value> {
        self.receive_until(None)
    }

    /// The usage-probe wait can outlive more than one limit when the
    /// scheduler resumes this thread late. Report the deadline that expired
    /// first. A plain check of the run limit, then inactivity, then the probe
    /// would relabel a 1s probe timeout as whichever later limit had also passed.
    fn earliest_probe_wait_failure(&self, probe_deadline: Instant) -> Option<String> {
        let mut chosen: Option<(&'static str, Duration)> = None;
        let mut offer = |kind: &'static str, overrun: Option<Duration>| {
            let Some(overrun) = overrun else {
                return;
            };
            let replace = match chosen {
                Some((_, best)) => overrun > best,
                None => true,
            };
            if replace {
                chosen = Some((kind, overrun));
            }
        };
        offer("run", self.started_at.elapsed().checked_sub(self.timeout));
        offer(
            "inactive",
            self.last_activity_at
                .elapsed()
                .checked_sub(self.inactivity_timeout),
        );
        offer(
            "probe",
            Instant::now().checked_duration_since(probe_deadline),
        );
        let kind = chosen.map(|(kind, _)| kind)?;
        let message = match kind {
            "probe" => format!("{} ACP usage query timed out", self.provider_label),
            "inactive" => format!("{} ACP run became inactive", self.provider_label),
            _ => format!("{} ACP run timed out", self.provider_label),
        };
        Some(message)
    }

    fn receive_until(&mut self, deadline: Option<Instant>) -> Result<Value> {
        loop {
            if self.cancellation.is_cancelled() {
                anyhow::bail!("{} ACP run cancelled", self.provider_label);
            }
            if let Some(probe_deadline) = deadline {
                if let Some(message) = self.earliest_probe_wait_failure(probe_deadline) {
                    anyhow::bail!("{message}");
                }
            } else {
                if self.started_at.elapsed() >= self.timeout {
                    anyhow::bail!("{} ACP run timed out", self.provider_label);
                }
                if self.last_activity_at.elapsed() >= self.inactivity_timeout {
                    anyhow::bail!("{} ACP run became inactive", self.provider_label);
                }
            }
            match self.incoming.recv_timeout(ACP_POLL_INTERVAL) {
                Ok(Ok(frame)) => {
                    self.messages += 1;
                    self.total_bytes = self.total_bytes.saturating_add(frame.bytes);
                    if self.messages > ACP_MAX_MESSAGES || self.total_bytes > ACP_MAX_TOTAL_BYTES {
                        anyhow::bail!(
                            "{} ACP output exceeded its bounded protocol budget",
                            self.provider_label
                        );
                    }
                    self.last_activity_at = Instant::now();
                    return Ok(frame.value);
                }
                Ok(Err(error)) => anyhow::bail!(error),
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    if let Ok(stderr) = self.stderr.try_recv() {
                        self.stderr_text = stderr;
                    }
                    // The reader may still be delivering the child's final
                    // frame after process exit. Let channel EOF establish that
                    // stdout is drained; inspecting try_wait here can discard
                    // a response (or its parse error) under scheduling load.
                    // Cancellation and the run deadline still bound this wait.
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    let stderr = self
                        .stderr
                        .recv_timeout(Duration::from_millis(100))
                        .unwrap_or_default();
                    anyhow::bail!(
                        "{} ACP closed its protocol stream: {}",
                        self.provider_label,
                        redact_secrets(stderr.trim())
                    );
                }
            }
        }
    }

    fn supports_kimi_usage_probe(&self) -> bool {
        self.profile.usage_probe
            && acp_usage::kimi_code_037_usage_supported(&self.runtime_info)
            && std::env::var_os("KIMI_CODE_LEGACY_FLAG").is_none()
    }

    /// A local command on the exact verified runtime, never a model generation.
    /// Its text stays private to this reader and never reaches chat callbacks.
    fn kimi_usage_probe(
        &mut self,
        session_id: &str,
    ) -> Result<Option<acp_usage::KimiCodeUsageSnapshot>> {
        let id = self.send_request(
            "session/prompt",
            json!({
                "sessionId": session_id, "prompt": [{"type": "text", "text": "/usage"}],
            }),
        )?;
        let deadline = Instant::now() + KIMI_USAGE_PROBE_TIMEOUT;
        let mut report = String::new();
        for _ in 0..128 {
            let message = self.receive_until(Some(deadline))?;
            if message.get("method").is_none()
                && message.get("id").and_then(Value::as_u64) == Some(id)
            {
                return Ok(message
                    .get("result")
                    .filter(|result| {
                        result.get("stopReason").and_then(Value::as_str) == Some("end_turn")
                    })
                    .and_then(|_| acp_usage::parse_kimi_code_037_usage_report(&report)));
            }
            if message.get("method").and_then(Value::as_str) == Some("session/update") {
                let Some(params) = message.get("params") else {
                    continue;
                };
                if params.get("sessionId").and_then(Value::as_str) != Some(session_id) {
                    continue;
                }
                let Some(update) = params.get("update") else {
                    continue;
                };
                if self.collecting_usage {
                    if let Some(context) = acp_usage::live_context_usage(update) {
                        let _ = self.note_live_context(context, true);
                    }
                }
                if update.get("sessionUpdate").and_then(Value::as_str)
                    == Some("agent_message_chunk")
                {
                    let Some(text) = update.pointer("/content/text").and_then(Value::as_str) else {
                        continue;
                    };
                    anyhow::ensure!(
                        report.len().saturating_add(text.len()) <= 4096,
                        "Kimi ACP usage report exceeded its size limit"
                    );
                    report.push_str(text);
                }
            } else if message.get("method").is_some() {
                // Metadata must not execute tools or request approvals. Refuse
                // an unexpected reverse request without invoking chat handlers.
                if let Some(id) = message.get("id") {
                    self.send_error(id.clone(), -32601, "unsupported during usage query")?;
                    anyhow::bail!("Kimi ACP usage query requested an unexpected operation");
                }
            }
        }
        anyhow::bail!("Kimi ACP usage query exceeded its frame limit")
    }
}

pub fn run_kimi_acp<Delta, Activity, Approval, WriteFile>(
    request: KimiAcpRequest,
    on_delta: Delta,
    on_activity: Activity,
    on_approval: Approval,
    on_write_file: WriteFile,
) -> Result<KimiAcpOutput>
where
    Delta: FnMut(&str),
    Activity: FnMut(&KimiAcpActivity),
    Approval: FnMut(&KimiAcpApprovalRequest) -> Result<KimiAcpApprovalDecision>,
    WriteFile: FnMut(&Path, &str, Option<&str>) -> Result<()>,
{
    run_kimi_acp_with_context(
        request,
        None,
        on_delta,
        on_activity,
        on_approval,
        on_write_file,
    )
}

/// The host may prepare the leading prompt and any handoff history after ACP
/// has chosen a fresh or resumed session. Attachments are already in `prompt`.
pub(crate) fn run_kimi_acp_with_context<Delta, Activity, Approval, WriteFile>(
    request: KimiAcpRequest,
    prepare_context: Option<&mut dyn FnMut(bool) -> (String, Option<String>)>,
    mut on_delta: Delta,
    mut on_activity: Activity,
    mut on_approval: Approval,
    mut on_write_file: WriteFile,
) -> Result<KimiAcpOutput>
where
    Delta: FnMut(&str),
    Activity: FnMut(&KimiAcpActivity),
    Approval: FnMut(&KimiAcpApprovalRequest) -> Result<KimiAcpApprovalDecision>,
    WriteFile: FnMut(&Path, &str, Option<&str>) -> Result<()>,
{
    run_kimi_acp_with_usage_probe(
        request,
        prepare_context,
        &mut on_delta,
        &mut on_activity,
        &mut on_approval,
        &mut on_write_file,
        true,
    )
}

const WARM_ACP_IDLE: Duration = Duration::from_secs(120);

struct WarmAcpKey {
    gyro_session_id: String,
    program: OsString,
    program_args: Vec<OsString>,
    workspace: PathBuf,
    model: String,
    reasoning_effort: Option<String>,
    approval_posture: crate::ApprovalPosture,
    mode: KimiAcpMode,
}

impl WarmAcpKey {
    fn from_request(request: &KimiAcpRequest) -> Option<Self> {
        Some(Self {
            gyro_session_id: request.retain_session_id.clone()?,
            program: request.program.clone(),
            program_args: request.program_args.clone(),
            workspace: request.workspace.clone(),
            model: request.model.clone(),
            reasoning_effort: request.reasoning_effort.clone(),
            approval_posture: request.approval_posture,
            mode: request.mode,
        })
    }
}

impl PartialEq for WarmAcpKey {
    fn eq(&self, other: &Self) -> bool {
        self.gyro_session_id == other.gyro_session_id
            && self.program == other.program
            && self.program_args == other.program_args
            && self.workspace == other.workspace
            && self.model == other.model
            && self.reasoning_effort == other.reasoning_effort
            && self.approval_posture == other.approval_posture
            && self.mode == other.mode
    }
}

struct WarmAcpSlot {
    key: WarmAcpKey,
    connection: KimiAcpConnection,
    capability_nonce: Option<String>,
    parked_at: Instant,
}

fn warm_acp_slot() -> &'static Mutex<Option<WarmAcpSlot>> {
    static SLOT: Mutex<Option<WarmAcpSlot>> = Mutex::new(None);
    &SLOT
}

fn lock_warm_acp() -> std::sync::MutexGuard<'static, Option<WarmAcpSlot>> {
    warm_acp_slot()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn ensure_warm_acp_reaper() {
    static START: Once = Once::new();
    START.call_once(|| {
        thread::spawn(|| loop {
            thread::sleep(Duration::from_secs(30));
            evict_idle_warm_acp();
        });
    });
}

fn evict_idle_warm_acp() {
    let evicted = {
        let mut slot = lock_warm_acp();
        if slot
            .as_ref()
            .is_some_and(|warm| warm.parked_at.elapsed() >= WARM_ACP_IDLE)
        {
            slot.take()
        } else {
            None
        }
    };
    drop(evicted);
}

/// Nonce of the parked CLI for this chat, when one is still inside the idle window.
pub fn warm_acp_capability_nonce(gyro_session_id: &str) -> Option<String> {
    evict_idle_warm_acp();
    let slot = lock_warm_acp();
    let warm = slot.as_ref()?;
    if warm.key.gyro_session_id != gyro_session_id {
        return None;
    }
    warm.capability_nonce.clone()
}

/// Kill the parked CLI for this chat. Stop, close, and delete use this.
pub fn discard_warm_acp(gyro_session_id: &str) {
    let evicted = {
        let mut slot = lock_warm_acp();
        if slot
            .as_ref()
            .is_some_and(|warm| warm.key.gyro_session_id == gyro_session_id)
        {
            slot.take()
        } else {
            None
        }
    };
    drop(evicted);
}

/// Kill whatever ACP process is parked, including one for another chat.
pub(crate) fn discard_warm_acp_any() {
    let evicted = lock_warm_acp().take();
    drop(evicted);
}

fn checkout_warm_acp(request: &KimiAcpRequest) -> Option<KimiAcpConnection> {
    let wanted = WarmAcpKey::from_request(request)?;
    evict_idle_warm_acp();
    let (found, evicted) = {
        let mut slot = lock_warm_acp();
        match slot.as_ref() {
            Some(warm) if warm.key == wanted => (slot.take().map(|warm| warm.connection), None),
            Some(_) => (None, slot.take()),
            None => (None, None),
        }
    };
    drop(evicted);
    found
}

fn park_warm_acp(request: &KimiAcpRequest, mut connection: KimiAcpConnection) {
    let Some(key) = WarmAcpKey::from_request(request) else {
        return;
    };
    if connection.awaiting_input
        || request.cancellation.is_cancelled()
        || connection.child.park_between_turns().is_err()
    {
        return;
    }
    // The focused chat keeps one process. A parked Codex app-server gives way.
    crate::provider_runtime::discard_warm_codex_any();
    #[cfg(debug_assertions)]
    if request.provider_label == "Kimi" {
        eprintln!("warm ACP parked a Kimi process; a live one is about 500 MB");
    }
    ensure_warm_acp_reaper();
    let previous = {
        let mut slot = lock_warm_acp();
        slot.replace(WarmAcpSlot {
            key,
            connection,
            capability_nonce: request.capability_nonce.clone(),
            parked_at: Instant::now(),
        })
    };
    drop(previous);
}

fn run_kimi_acp_with_usage_probe<Delta, Activity, Approval, WriteFile>(
    mut request: KimiAcpRequest,
    prepare_context: Option<&mut dyn FnMut(bool) -> (String, Option<String>)>,
    mut on_delta: &mut Delta,
    mut on_activity: &mut Activity,
    mut on_approval: &mut Approval,
    mut on_write_file: &mut WriteFile,
    allow_usage_probe: bool,
) -> Result<KimiAcpOutput>
where
    Delta: FnMut(&str),
    Activity: FnMut(&KimiAcpActivity),
    Approval: FnMut(&KimiAcpApprovalRequest) -> Result<KimiAcpApprovalDecision>,
    WriteFile: FnMut(&Path, &str, Option<&str>) -> Result<()>,
{
    let started_at = Instant::now();
    if request.retain_session_id.is_some() {
        crate::provider_runtime::discard_warm_codex_any();
    }
    let mut pooled_connection = checkout_warm_acp(&request).and_then(|mut warm| {
        warm.child.bind_to_current_turn().ok()?;
        Some(warm)
    });
    let pooled = pooled_connection.is_some();
    let mut connection = if let Some(mut warm) = pooled_connection.take() {
        warm.rebind(&request);
        // The process is already up. These two marks stay adjacent so a
        // follow-up's spawn-to-ready span is the bookkeeping, not a boot.
        crate::timing::mark(crate::timing::Stage::ProcessStart);
        crate::timing::mark(crate::timing::Stage::ProcessSpawned);
        warm
    } else {
        crate::timing::mark(crate::timing::Stage::ProcessStart);
        let connection = KimiAcpConnection::start(&request)?;
        crate::timing::mark(crate::timing::Stage::ProcessSpawned);
        connection
    };
    let mut response = String::new();
    let (session_id, resumed, reopened_as_fresh, offered_models, effort_config_id) = if pooled {
        let session_id = connection
            .bound_session_id
            .clone()
            .ok_or_else(|| anyhow!("{} warm session has no id", request.provider_label))?;
        (session_id, true, false, Vec::new(), "thinking".to_string())
    } else {
        let mut client_capabilities = json!({
            "fs": {"readTextFile": true, "writeTextFile": true},
            "terminal": false,
        });
        // Grok sends live occupancy only when the client asks for the status line.
        // The capability is the request. Gyro does not run a status-line script.
        if connection.profile.advertise_status_line {
            client_capabilities["_meta"] = json!({ "x.ai/statusLine": true });
        }
        let initialize_id = connection.send_request(
            "initialize",
            json!({
                "protocolVersion": ACP_PROTOCOL_VERSION,
                "clientInfo": {"name": "Gyro", "version": env!("CARGO_PKG_VERSION")},
                "clientCapabilities": client_capabilities,
            }),
        )?;
        let initialize = wait_for_response(
            &mut connection,
            initialize_id,
            &request.workspace,
            &mut response,
            &mut on_delta,
            &mut on_activity,
            &mut on_approval,
            &mut on_write_file,
        )?;
        let advertised_auth_methods = initialize
            .get("authMethods")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|method| method.get("id").and_then(Value::as_str))
            .collect::<Vec<_>>();
        let auth_method = request
            .auth_method_ids
            .iter()
            .find(|method| {
                advertised_auth_methods.is_empty()
                    || advertised_auth_methods.contains(&method.as_str())
            })
            .cloned()
            .or_else(|| {
                advertised_auth_methods
                    .first()
                    .map(|method| (*method).to_string())
            });
        if let Some(auth_method) = auth_method {
            let authenticate_id =
                connection.send_request("authenticate", json!({"methodId": auth_method}))?;
            wait_for_response(
                &mut connection,
                authenticate_id,
                &request.workspace,
                &mut response,
                &mut on_delta,
                &mut on_activity,
                &mut on_approval,
                &mut on_write_file,
            )?;
        }

        // Grok (and some other ACP agents) do not implement every session method
        // Kimi does. Prefer the reopen method the agent advertises; if reopen fails
        // with Method not found, fall back to session/new and inject history.
        open_acp_session(
            &mut connection,
            &request,
            &initialize,
            &mut response,
            &mut on_delta,
            &mut on_activity,
            &mut on_approval,
            &mut on_write_file,
        )?
    };
    connection.bound_session_id = Some(session_id.clone());
    if !allow_usage_probe && request.resume_session_id.is_some() && !resumed {
        anyhow::bail!(
            "{} could not reopen its session after a usage query; no generation was sent",
            request.provider_label
        );
    }
    if let Some(slot) = &request.opened_session {
        if let Ok(mut slot) = slot.lock() {
            *slot = Some(session_id.clone());
        }
    }

    // A parked process already has its model and effort. Sending them again
    // is a round trip, and Grok rejects session/set_model outright. Mode is
    // applied below even for a parked process: the agent can enter plan on
    // its own, and a follow-up has to put the process back.
    if !pooled {
        // Process-flag sessions (the Grok binary) already received model and effort
        // on argv. Calling session/set_model there returns Method not found.
        let skip_in_session_config =
            matches!(connection.profile.model, AcpModelSelection::ProcessFlags);
        if !skip_in_session_config
            && !request.model.trim().is_empty()
            && !request.model.ends_with("-default")
        {
            let model_id = connection.send_request(
                "session/set_model",
                json!({
                    "sessionId": session_id,
                    "modelId": acp_model_id(&request.model, &offered_models),
                }),
            )?;
            // An advertised pre-selection model is stale after a successful switch.
            // Restore it only when the switch failed; otherwise retain only a model
            // identity returned by the runtime itself.
            let previous_model = connection.runtime_info.model_id.take();
            let model_result = wait_for_response(
                &mut connection,
                model_id,
                &request.workspace,
                &mut response,
                &mut on_delta,
                &mut on_activity,
                &mut on_approval,
                &mut on_write_file,
            );
            if let Err(error) = model_result {
                connection.runtime_info.model_id = previous_model;
                // An explicitly selected model must not silently run the CLI default.
                if matches!(
                    connection.profile.model,
                    AcpModelSelection::SessionSetModel { fail_closed: true }
                ) {
                    anyhow::bail!(
                        "{} could not select model {}: {error}",
                        request.provider_label,
                        request.model
                    );
                }
            }
        }
        if !skip_in_session_config && request.reasoning_effort.is_some() {
            let thinking_id = connection.send_request(
                "session/set_config_option",
                json!({
                    "sessionId": session_id,
                    "configId": effort_config_id,
                    "value": request.reasoning_effort,
                }),
            )?;
            let _ = wait_for_response(
                &mut connection,
                thinking_id,
                &request.workspace,
                &mut response,
                &mut on_delta,
                &mut on_activity,
                &mut on_approval,
                &mut on_write_file,
            );
        }
    }
    let required_mode = connection
        .managed_mode
        .clone()
        .or_else(|| match connection.profile.mode {
            AcpModePolicy::OptionalPlan => None,
            AcpModePolicy::ReapplyAgentOrPlan => Some(
                if request.mode == KimiAcpMode::Plan {
                    "plan"
                } else {
                    "agent"
                }
                .into(),
            ),
            AcpModePolicy::PostureModes {
                ask,
                approve_for_me,
                full_access,
            } => Some(
                if request.mode == KimiAcpMode::Plan {
                    "plan"
                } else {
                    match request.approval_posture {
                        crate::ApprovalPosture::Ask => ask,
                        crate::ApprovalPosture::ApproveForMe => approve_for_me,
                        crate::ApprovalPosture::FullAccess => full_access,
                    }
                }
                .into(),
            ),
        });
    if request.mode == KimiAcpMode::Plan || required_mode.is_some() {
        let mode_id = connection.send_request(
            "session/set_mode",
            json!({"sessionId": session_id, "modeId": required_mode.as_deref().unwrap_or("plan")}),
        )?;
        let result = wait_for_response(
            &mut connection,
            mode_id,
            &request.workspace,
            &mut response,
            &mut on_delta,
            &mut on_activity,
            &mut on_approval,
            &mut on_write_file,
        );
        if required_mode.is_some() {
            result.map_err(|error| {
                anyhow!(
                    "{} could not apply Gyro's execution mode: {error}",
                    request.provider_label
                )
            })?;
        }
    }

    crate::timing::mark(crate::timing::Stage::ProtocolReady);
    let mut prompt = std::mem::take(&mut request.prompt);
    let history = if let Some(prepare_context) = prepare_context {
        let (message, history) = prepare_context(resumed);
        prompt.insert(0, json!({"type":"text", "text":message}));
        history
    } else {
        if resumed {
            if let Some(short_prompt) = request.resumed_prompt.take() {
                if let Some(text) = prompt.first_mut().and_then(|part| part.get_mut("text")) {
                    *text = Value::String(short_prompt);
                }
            }
        }
        request.conversation_history_text.take()
    };
    // Gyro sessions are local. Whenever this provider turn is not continuing an
    // open agent session — first turn after a model handoff, failed reopen, or
    // an agent that never supported resume — inject the local transcript so any
    // model can pick up where another left off.
    if !resumed {
        if let Some(history) = history
            .as_deref()
            .map(str::trim)
            .filter(|text| !text.is_empty())
        {
            let reason = if reopened_as_fresh {
                "the agent session could not be reopened"
            } else {
                "this is a fresh agent session for a local Gyro chat handoff"
            };
            prompt.insert(
                0,
                json!({
                    "type": "text",
                    "text": format!(
                        "Prior conversation in this Gyro chat ({reason}, so this is continuity context):\n{history}"
                    ),
                }),
            );
        }
    }

    let usage_baseline = if !pooled && allow_usage_probe && connection.supports_kimi_usage_probe() {
        match connection.kimi_usage_probe(&session_id) {
            Ok(snapshot) => snapshot,
            Err(_probe_error) if !request.cancellation.is_cancelled() => {
                #[cfg(test)]
                USAGE_PROBE_FAILURES.with(|failures| {
                    failures.borrow_mut().push(_probe_error.to_string());
                });
                // A timed-out metadata response can arrive late as uncorrelated
                // session/update text. Reopen before the one real generation,
                // so it can never leak into or replace the user's answer.
                drop(connection);
                let mut retry = request;
                retry.resume_session_id = Some(session_id);
                retry.resumed_prompt = None;
                retry.prompt = prompt;
                retry.conversation_history_text = None;
                retry.timeout = retry.timeout.saturating_sub(started_at.elapsed());
                let mut output = run_kimi_acp_with_usage_probe(
                    retry,
                    None,
                    on_delta,
                    on_activity,
                    on_approval,
                    on_write_file,
                    false,
                )?;
                output.resumed &= resumed;
                output.duration_ms = started_at.elapsed().as_millis().min(u64::MAX as u128) as u64;
                return Ok(output);
            }
            Err(error) => return Err(error),
        }
    } else {
        None
    };

    anyhow::ensure!(
        !request.cancellation.is_cancelled(),
        "{} ACP run cancelled",
        request.provider_label
    );
    crate::timing::mark(crate::timing::Stage::PromptSent);
    crate::provider_observation::native_prompt_parts(&prompt);
    connection.begin_usage();
    // The before-probe ran first and begin_usage cleared its replay. A resumed
    // Kimi session can still show that occupancy as soon as the turn starts.
    if let Some(context) = usage_baseline
        .as_ref()
        .and_then(|snapshot| snapshot.context)
    {
        publish_live_context(&mut connection, context, false, on_activity);
    }
    // Do not seed Grok from the serialized prompt. Its JSON character length is
    // not the model's token count. Grok sends that count as `_meta.totalTokens`
    // on the updates that follow. Tool text is not a count and does not fill
    // the meter while those frames are still arriving.
    let mut prompt_params = json!({"sessionId": session_id});
    prompt_params["prompt"] = Value::Array(prompt);
    let prompt_id = connection.send_request("session/prompt", prompt_params)?;
    connection.declined_permission = false;
    let result = wait_for_response(
        &mut connection,
        prompt_id,
        &request.workspace,
        &mut response,
        &mut on_delta,
        &mut on_activity,
        &mut on_approval,
        &mut on_write_file,
    );
    if request.cancellation.is_cancelled() {
        let _ = connection.send_notification("session/cancel", json!({"sessionId": session_id}));
    }
    if result.is_err() {
        connection.interrupted_usage();
    }
    let mut result = result?;
    // An agent-side cancel drops every step after it, and a rejected permission
    // is reported exactly like the agent's own stop. An output-limit stop is the
    // third shape of the same event: the agent ends the prompt mid-answer and
    // ACP calls it a normal result, so the turn looked finished while the text
    // stopped inside a word. Ask the same session to carry on instead of failing
    // a turn that already did work. One attempt was not enough: a long turn can
    // meet a second stop, and dying there lost every step around it. The attempts
    // are bounded, so a run that keeps stopping still surfaces instead of
    // looping.
    let mut agent_stops = 0usize;
    loop {
        if connection.awaiting_input
            || request.cancellation.is_cancelled()
            || agent_stops >= ACP_AGENT_STOP_RECOVERY_ATTEMPTS
        {
            break;
        }
        let stopped = result
            .get("stopReason")
            .and_then(Value::as_str)
            .unwrap_or_default();
        // Plan mode's reply is the document. A normal end_turn that stops
        // mid-sentence is the same unfinished answer as an output-limit stop,
        // for Grok and every other agent on this path.
        let cut_short = acp_result_needs_output_continuation(stopped, &result)
            || (request.mode == KimiAcpMode::Plan
                && acp_stop_is_end_turn(stopped)
                && answer_looks_cut_off(&response));
        if stopped != "cancelled" && !cut_short {
            break;
        }
        agent_stops += 1;
        // Each attempt is judged on its own: a decline during the first one must
        // not make the last one read as a decline too.
        connection.declined_permission = false;
        // A cancelled turn dropped whole steps, so its continuation reads as a
        // new paragraph. An output-limit turn stopped inside a word: joining the
        // halves with nothing between them is what puts that word back together.
        if !cut_short && !response.trim().is_empty() && !response.ends_with('\n') {
            response.push_str("\n\n");
        }
        let continuation = if cut_short {
            ACP_OUTPUT_LIMIT_CONTINUATION
        } else {
            DECLINED_TOOL_CONTINUATION
        };
        crate::provider_observation::native_text_prompt(continuation);
        let continuation_id = connection.send_request(
            "session/prompt",
            json!({
                "sessionId": session_id,
                "prompt": [{"type": "text", "text": continuation}],
            }),
        )?;
        result = wait_for_response(
            &mut connection,
            continuation_id,
            &request.workspace,
            &mut response,
            &mut on_delta,
            &mut on_activity,
            &mut on_approval,
            &mut on_write_file,
        )?;
    }
    // A live frame wins. These prompt fields are last-call context only when
    // that frame never arrived, and only when the contract says the field is
    // one request rather than the summed bill.
    if !connection.context_from_wire {
        let context = match connection.profile.prompt_context {
            AcpPromptContext::Grok => acp_usage::grok_prompt_context(&result),
            AcpPromptContext::OpenCode => acp_usage::opencode_prompt_context(&result),
            AcpPromptContext::None => None,
        };
        if let Some(context) = context {
            publish_live_context(&mut connection, context, false, on_activity);
        }
    }
    if let Some(baseline) = usage_baseline {
        if !request.cancellation.is_cancelled() {
            if let Ok(Some(after)) = connection.kimi_usage_probe(&session_id) {
                // The probe stores a usage_update on the wire. A text line fills
                // occupancy only when that update never arrived, including when
                // the only reading so far is the pre-turn baseline.
                if let Some(context) = after.context {
                    if connection.context_usage.is_none() || !connection.context_from_wire {
                        publish_live_context(&mut connection, context, false, on_activity);
                    }
                }
                let observation = acp_usage::kimi_code_037_usage_delta(
                    baseline,
                    after,
                    connection.runtime_info.clone(),
                );
                crate::provider_observation::native_acp_usage(&observation);
                connection.usage_observation = Some(observation);
            }
        }
    }
    if request.cancellation.is_cancelled() {
        connection.interrupted_usage();
        anyhow::bail!("{} ACP run cancelled", request.provider_label);
    }
    let stop_reason = result
        .get("stopReason")
        .and_then(Value::as_str)
        .filter(|reason| !reason.trim().is_empty())
        .ok_or_else(|| {
            anyhow::anyhow!(
                "{} ACP prompt response is missing its stopReason",
                request.provider_label
            )
        })?
        .to_string();
    // A JSON-RPC result only establishes that the prompt request ended.
    // Cancellation and refusal must reach the caller's existing non-success
    // paths, even when the agent streamed text before stopping.
    match stop_reason.as_str() {
        // A Stop the person already asked for is handled above, where the
        // token is already cancelled. This branch is the agent ending the
        // prompt on its own — a declined tool, for example. Setting the
        // shared token here made Gyro report "You stopped this turn."
        "cancelled" => {
            // The continuation above already gave the agent one chance to carry
            // on, so this is a real stop. Say what happened instead of blaming
            // a permission nobody declined.
            anyhow::bail!(
                "{} ended the turn without finishing{}",
                request.provider_label,
                if connection.declined_permission {
                    " because a tool permission was declined"
                } else {
                    ""
                }
            );
        }
        "refusal" => {
            anyhow::bail!("{} ACP agent refused to continue", request.provider_label);
        }
        // Every other reason finished the turn. An output limit did not: the
        // answer is real but unfinished, so it is kept and flagged instead of
        // being reported as a complete answer.
        _ => {}
    }
    let truncated = !connection.awaiting_input
        && (acp_result_needs_output_continuation(&stop_reason, &result)
            || (request.mode == KimiAcpMode::Plan && answer_looks_cut_off(&response)));
    let output = KimiAcpOutput {
        response: response.trim().to_string(),
        session_id,
        stop_reason,
        truncated,
        resumed,
        duration_ms: started_at.elapsed().as_millis().min(u64::MAX as u128) as u64,
        usage: acp_usage::prompt_usage_object(&result),
        usage_observation: connection.usage_observation.take().unwrap_or_else(|| {
            acp_usage::normalize_prompt_usage(
                connection.usage_provider,
                &result,
                connection.runtime_info.clone(),
            )
        }),
        context_usage: connection.context_usage,
    };
    park_warm_acp(&request, connection);
    Ok(output)
}

/// Whether the agent advertises ACP session reopen via resume or load.
fn acp_session_reopen_methods(initialize: &Value) -> (bool, bool) {
    let caps = initialize.get("agentCapabilities");
    let supports_resume = caps
        .and_then(|value| value.pointer("/sessionCapabilities/resume"))
        .is_some()
        || caps
            .and_then(|value| value.get("sessionCapabilities"))
            .and_then(|value| value.get("resume"))
            .is_some();
    let supports_load = caps
        .and_then(|value| value.get("loadSession"))
        .and_then(Value::as_bool)
        == Some(true)
        || caps
            .and_then(|value| value.get("load_session"))
            .and_then(Value::as_bool)
            == Some(true);
    (supports_resume, supports_load)
}

fn is_acp_method_not_found(error: &str) -> bool {
    let normalized = error.to_ascii_lowercase();
    normalized.contains("method not found")
        || normalized.contains("method_not_found")
        || normalized.contains("\"code\":-32601")
        || normalized.contains("code\": -32601")
        || normalized.contains("-32601")
}

/// Open or reopen an ACP session using the methods the agent actually supports.
///
/// Returns `(session_id, resumed, reopened_as_fresh)`.
/// `reopened_as_fresh` is true when a stored cursor could not be reopened and a
/// new session was created instead — the caller should inject transcript history.
#[allow(clippy::too_many_arguments)]
fn open_acp_session<Delta, Activity, Approval, WriteFile>(
    connection: &mut KimiAcpConnection,
    request: &KimiAcpRequest,
    initialize: &Value,
    response: &mut String,
    on_delta: &mut Delta,
    on_activity: &mut Activity,
    on_approval: &mut Approval,
    on_write_file: &mut WriteFile,
) -> Result<(String, bool, bool, Vec<String>, String)>
where
    Delta: FnMut(&str),
    Activity: FnMut(&KimiAcpActivity),
    Approval: FnMut(&KimiAcpApprovalRequest) -> Result<KimiAcpApprovalDecision>,
    WriteFile: FnMut(&Path, &str, Option<&str>) -> Result<()>,
{
    let Some(resume_session_id) = request.resume_session_id.as_deref() else {
        let (session_id, offered_models, effort_config_id) = create_acp_session(
            connection,
            request,
            response,
            on_delta,
            on_activity,
            on_approval,
            on_write_file,
        )?;
        return Ok((session_id, false, false, offered_models, effort_config_id));
    };

    let (supports_resume, supports_load) = acp_session_reopen_methods(initialize);
    let mut reopen_payload = json!({
        "sessionId": resume_session_id,
        "cwd": request.workspace,
        "mcpServers": request.mcp_servers,
    });
    if let Some(meta) = &request.session_meta {
        reopen_payload["_meta"] = meta.clone();
    }

    let methods =
        acp_session::reopen_methods(supports_resume, supports_load, connection.profile.reopen);

    for method in methods {
        let request_id = connection.send_request(method, reopen_payload.clone())?;
        match wait_for_response(
            connection,
            request_id,
            &request.workspace,
            response,
            on_delta,
            on_activity,
            on_approval,
            on_write_file,
        ) {
            Ok(result) => {
                anyhow::ensure!(
                    result["sessionId"]
                        .as_str()
                        .is_none_or(|id| id == resume_session_id),
                    "{} ACP reopened a different session than requested",
                    request.provider_label
                );
                // A reopen answers with the same session shape as session/new,
                // so the model list is there to read when the agent sends it.
                return Ok((
                    resume_session_id.to_string(),
                    true,
                    false,
                    acp_offered_model_ids(&result),
                    acp_effort_config_id(&result),
                ));
            }
            Err(error) => {
                let recoverable = error
                    .downcast_ref::<AcpRequestError>()
                    .is_some_and(|error| error.code == Some(-32601))
                    || acp_session::reopen_failure_starts_fresh(
                        &error.to_string(),
                        connection.profile.recover_sandbox_mismatch,
                    );
                if recoverable {
                    continue;
                }
                return Err(error);
            }
        }
    }

    // Reopen unavailable — start a fresh ACP session and let the caller inject
    // Gyro's transcript so the second message still has context.
    let (session_id, offered_models, effort_config_id) = create_acp_session(
        connection,
        request,
        response,
        on_delta,
        on_activity,
        on_approval,
        on_write_file,
    )?;
    Ok((session_id, false, true, offered_models, effort_config_id))
}

#[allow(clippy::too_many_arguments)]
fn create_acp_session<Delta, Activity, Approval, WriteFile>(
    connection: &mut KimiAcpConnection,
    request: &KimiAcpRequest,
    response: &mut String,
    on_delta: &mut Delta,
    on_activity: &mut Activity,
    on_approval: &mut Approval,
    on_write_file: &mut WriteFile,
) -> Result<(String, Vec<String>, String)>
where
    Delta: FnMut(&str),
    Activity: FnMut(&KimiAcpActivity),
    Approval: FnMut(&KimiAcpApprovalRequest) -> Result<KimiAcpApprovalDecision>,
    WriteFile: FnMut(&Path, &str, Option<&str>) -> Result<()>,
{
    let mut params = json!({"cwd": request.workspace, "mcpServers": request.mcp_servers});
    if let Some(meta) = &request.session_meta {
        params["_meta"] = meta.clone();
    }
    let new_id = connection.send_request("session/new", params)?;
    let result = wait_for_response(
        connection,
        new_id,
        &request.workspace,
        response,
        on_delta,
        on_activity,
        on_approval,
        on_write_file,
    )?;
    let session_id = result
        .get("sessionId")
        .and_then(Value::as_str)
        .filter(|id| !id.trim().is_empty())
        .map(str::to_string)
        .ok_or_else(|| anyhow!("{} ACP did not return a session id", request.provider_label))?;
    Ok((
        session_id,
        acp_offered_model_ids(&result),
        acp_effort_config_id(&result),
    ))
}

/// The model ids this agent says it will accept, as `session/new` listed them.
///
/// An agent names its models however its own config does — Kimi calls its
/// flagship `kimi-code/k3`, not `k3` — so the list is what makes a selection
/// translatable instead of a guess.
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpModel {
    pub id: String,
    pub display_name: String,
    pub description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub supported_reasoning_efforts: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_reasoning_effort: Option<String>,
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpModelDiscovery {
    pub models: Vec<AcpModel>,
    pub current_model_id: Option<String>,
}

const ACP_EFFORT_ORDER: [&str; 6] = ["low", "medium", "high", "xhigh", "max", "ultra"];

fn split_acp_effort_suffix(id: &str) -> Option<(&str, &str)> {
    for effort in ["xhigh", "medium", "high", "low", "max", "ultra"] {
        if let Some(base) = id
            .strip_suffix(effort)
            .and_then(|rest| rest.strip_suffix('-'))
        {
            if !base.is_empty() {
                return Some((base, effort));
            }
        }
    }
    None
}

fn acp_effort_config_id(session: &Value) -> String {
    session
        .get("configOptions")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .find_map(|option| {
            let id = option.get("id").and_then(Value::as_str)?;
            let category = option.get("category").and_then(Value::as_str).unwrap_or("");
            (matches!(id, "thought_level" | "thinking" | "reasoning_effort")
                || matches!(category, "thought_level" | "thinking" | "reasoning_effort"))
            .then(|| id.to_string())
        })
        .unwrap_or_else(|| "thinking".to_string())
}

fn extract_acp_model_option(option: &Value) -> Option<AcpModel> {
    let id = option
        .get("modelId")
        .or_else(|| option.get("value"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|id| !id.is_empty() && id.len() <= 200 && !id.chars().any(char::is_control))?;
    let label = option
        .get("name")
        .or_else(|| option.get("label"))
        .and_then(Value::as_str)
        .filter(|label| !label.trim().is_empty())
        .unwrap_or(id);
    Some(AcpModel {
        id: id.into(),
        display_name: redact_secrets(&label.chars().take(160).collect::<String>()),
        description: option
            .get("description")
            .and_then(Value::as_str)
            .map(|text| redact_secrets(&text.chars().take(500).collect::<String>())),
        supported_reasoning_efforts: None,
        default_reasoning_effort: None,
    })
}

fn collect_acp_config_models(session: &Value) -> Vec<AcpModel> {
    let mut models = Vec::<AcpModel>::new();
    let mut push = |option: &Value| {
        let Some(model) = extract_acp_model_option(option) else {
            return;
        };
        if models.len() >= 500 || models.iter().any(|existing| existing.id == model.id) {
            return;
        }
        models.push(model);
    };
    for config in session
        .get("configOptions")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|config| {
            config.get("id").and_then(Value::as_str) == Some("model")
                || config.get("category").and_then(Value::as_str) == Some("model")
        })
    {
        for option in config
            .get("options")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            if let Some(group) = option.get("options").and_then(Value::as_array) {
                for nested in group {
                    push(nested);
                }
            } else {
                push(option);
            }
        }
    }
    models
}

fn collect_acp_available_models(session: &Value) -> Vec<AcpModel> {
    let mut models = Vec::<AcpModel>::new();
    for option in session
        .pointer("/models/availableModels")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let Some(model) = extract_acp_model_option(option) else {
            continue;
        };
        if models.len() >= 500 || models.iter().any(|existing| existing.id == model.id) {
            continue;
        }
        models.push(model);
    }
    models
}

/// Read both ACP model inventory shapes; metadata never grants model access.
///
/// When an ACP agent exposes structured `configOptions[id="model"]` (such as
/// Antigravity 1.5+), those are the canonical base models, while
/// `models.availableModels` lists per-effort variants (`gemini-4-neon-high`,
/// `gemini-4-neon-xhigh`, …) in default-first order. Collapse those variants
/// into `supported_reasoning_efforts` + `default_reasoning_effort` instead of
/// duplicating every model four times in the picker.
fn acp_model_discovery(session: &Value) -> AcpModelDiscovery {
    let config_models = collect_acp_config_models(session);
    let available_models = collect_acp_available_models(session);

    let mut models = if !config_models.is_empty() {
        let mut by_base_efforts: std::collections::HashMap<String, Vec<String>> =
            std::collections::HashMap::new();
        for variant in &available_models {
            if let Some((base, effort)) = split_acp_effort_suffix(&variant.id) {
                let entry = by_base_efforts.entry(base.to_string()).or_default();
                if !entry.iter().any(|seen| seen == effort) {
                    entry.push(effort.to_string());
                }
            }
        }
        let current_config_model = session
            .get("configOptions")
            .and_then(Value::as_array)
            .and_then(|options| {
                options
                    .iter()
                    .find(|option| option.get("id").and_then(Value::as_str) == Some("model"))
            })
            .and_then(|option| option.get("currentValue"))
            .and_then(Value::as_str);
        let current_thought_level = session
            .get("configOptions")
            .and_then(Value::as_array)
            .and_then(|options| {
                options.iter().find(|option| {
                    matches!(
                        option.get("id").and_then(Value::as_str),
                        Some("thought_level" | "thinking" | "reasoning_effort")
                    )
                })
            })
            .and_then(|option| option.get("currentValue"))
            .and_then(Value::as_str)
            .filter(|level| ACP_EFFORT_ORDER.contains(level));
        config_models
            .into_iter()
            .map(|mut model| {
                if let Some(exact) = available_models.iter().find(|item| item.id == model.id) {
                    model.display_name = exact.display_name.clone();
                    if model.description.is_none() {
                        model.description = exact.description.clone();
                    }
                }
                if let Some(raw_efforts) = by_base_efforts.get(&model.id) {
                    let first_effort = raw_efforts.first().cloned();
                    let ordered: Vec<String> = ACP_EFFORT_ORDER
                        .iter()
                        .filter(|effort| raw_efforts.iter().any(|seen| seen == *effort))
                        .map(|effort| (*effort).to_string())
                        .collect();
                    if !ordered.is_empty() {
                        let default_effort = if current_config_model == Some(model.id.as_str()) {
                            current_thought_level
                                .filter(|level| ordered.iter().any(|seen| seen == *level))
                                .map(str::to_string)
                                .or(first_effort)
                        } else {
                            first_effort
                        };
                        model.supported_reasoning_efforts = Some(ordered);
                        model.default_reasoning_effort = default_effort;
                    }
                } else if !available_models.is_empty()
                    && available_models.iter().any(|item| item.id == model.id)
                {
                    // Advertised as a single fixed-budget entry (e.g., Orchestrator).
                    model.supported_reasoning_efforts = Some(Vec::new());
                }
                model
            })
            .collect()
    } else {
        available_models
    };
    if models.is_empty() {
        models = collect_acp_available_models(session);
    }

    let current_model_id = session
        .get("configOptions")
        .and_then(Value::as_array)
        .and_then(|options| {
            options
                .iter()
                .find(|option| option.get("id").and_then(Value::as_str) == Some("model"))
        })
        .and_then(|option| option.get("currentValue"))
        .and_then(Value::as_str)
        .or_else(|| {
            session
                .pointer("/models/currentModelId")
                .and_then(Value::as_str)
        })
        .and_then(|id| {
            if models.iter().any(|model| model.id == id) {
                return Some(id.to_string());
            }
            split_acp_effort_suffix(id)
                .map(|(base, _)| base)
                .filter(|base| models.iter().any(|model| model.id == *base))
                .map(str::to_string)
        });
    AcpModelDiscovery {
        models,
        current_model_id,
    }
}

fn acp_offered_model_ids(session: &Value) -> Vec<String> {
    let mut ids = Vec::new();
    for model in collect_acp_config_models(session)
        .into_iter()
        .chain(collect_acp_available_models(session))
    {
        if !ids.contains(&model.id) {
            ids.push(model.id);
        }
    }
    ids
}

/// Name a selected model the way the agent names it.
///
/// Gyro's catalog ids are its own (`k3`); the agent's are namespaced by the
/// config that defines them (`kimi-code/k3`). Sending Gyro's id verbatim made
/// `session/set_model` fail with "not configured in config.toml", and because
/// that failure is not allowed to end the turn, the run silently continued on
/// whichever model the CLI defaulted to — a different context window than the
/// one the composer was measuring against.
fn acp_model_id(selected: &str, offered: &[String]) -> String {
    if offered.iter().any(|option| option == selected) {
        return selected.to_string();
    }
    offered
        .iter()
        .find(|option| {
            option
                .rsplit('/')
                .next()
                .is_some_and(|leaf| leaf.eq_ignore_ascii_case(selected))
        })
        .cloned()
        // Nothing advertised matches, so the agent is the one who gets to
        // reject it. Rewriting the id further would only invent a new guess.
        .unwrap_or_else(|| selected.to_string())
}

#[cfg(test)]
fn value_json_chars(value: &Value) -> u64 {
    serde_json::to_string(value)
        .map(|text| text.len() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
fn json_field_chars(value: Option<&Value>) -> u64 {
    match value {
        Some(Value::String(text)) => text.len() as u64,
        Some(Value::Null) | None => 0,
        Some(other) => value_json_chars(other),
    }
}

/// Text, or a non-text payload such as an attachment, inside one content block.
#[cfg(test)]
fn content_traffic_chars(content: Option<&Value>) -> u64 {
    let Some(content) = content else {
        return 0;
    };
    if let Some(text) = content.get("text").and_then(Value::as_str) {
        return text.len() as u64;
    }
    if let Some(items) = content.as_array() {
        return items
            .iter()
            .map(|item| content_traffic_chars(Some(item)))
            .fold(0, u64::saturating_add);
    }
    if let Some(data) = content.get("data").and_then(Value::as_str) {
        return data.len() as u64;
    }
    json_field_chars(Some(content))
}

/// Characters in one session update. Not published as context occupancy.
///
/// `tool_call` counts `rawInput` once. The matching update repeats that input
/// and carries the result in `rawOutput` / `content`. `user_message_chunk`
/// repeats the prompt already counted at send. Turn bills are not traffic.
#[cfg(test)]
fn session_update_traffic_chars(update: &Value) -> u64 {
    match update.get("sessionUpdate").and_then(Value::as_str) {
        Some("agent_message_chunk") | Some("agent_thought_chunk") => {
            content_traffic_chars(update.get("content"))
        }
        Some("tool_call") => json_field_chars(update.get("rawInput")),
        Some("tool_call_update") => {
            let output = json_field_chars(update.get("rawOutput"));
            let content = content_traffic_chars(update.get("content"));
            if output == 0 || content == 0 || update.get("rawOutput") == update.get("content") {
                output.max(content)
            } else {
                output.saturating_add(content)
            }
        }
        _ => 0,
    }
}

/// Publish a provider occupancy frame. Tool text is not a token count.
fn publish_observed_context<Activity>(
    connection: &mut KimiAcpConnection,
    params: &Value,
    update: &Value,
    on_activity: &mut Activity,
) where
    Activity: FnMut(&KimiAcpActivity),
{
    // Tool text is not a token count. Leave the meter unchanged until a
    // provider frame names the occupancy.
    if let Some(context) = acp_usage::live_context_usage(update) {
        publish_live_context(connection, context, true, on_activity);
    } else if let Some(context) = acp_usage::grok_frame_context(params) {
        publish_live_context(connection, context, true, on_activity);
    }
}

fn publish_live_context<Activity>(
    connection: &mut KimiAcpConnection,
    context: AcpContextUsage,
    from_wire: bool,
    on_activity: &mut Activity,
) where
    Activity: FnMut(&KimiAcpActivity),
{
    let Some(context) = connection.note_live_context(context, from_wire) else {
        return;
    };
    on_activity(&KimiAcpActivity {
        id: "live-context-usage".into(),
        kind: "context-usage".into(),
        label: "Context usage".into(),
        detail: None,
        file_counts: None,
        status: "running".into(),
        context_usage: Some(context),
    });
}

/// Grok puts the update under `params.update`, or sends the update as `params`.
fn xai_context_update(params: &Value) -> Option<&Value> {
    if let Some(update) = params
        .get("update")
        .filter(|update| update.get("sessionUpdate").is_some())
    {
        return Some(update);
    }
    params.get("sessionUpdate").is_some().then_some(params)
}

/// Ignore a frame that names some other session. A frame that names no session
/// still belongs to this process.
fn announced_session_matches(bound: Option<&str>, params: &Value, update: &Value) -> bool {
    let Some(bound) = bound else {
        return true;
    };
    [params, update]
        .into_iter()
        .flat_map(|value| ["sessionId", "session_id"].map(|key| value.get(key)))
        .flatten()
        .filter_map(Value::as_str)
        .all(|id| id == bound)
}

#[derive(Debug, thiserror::Error)]
#[error("{detail}")]
struct AcpRequestError {
    code: Option<i64>,
    detail: String,
}

#[allow(clippy::too_many_arguments)]
fn wait_for_response<Delta, Activity, Approval, WriteFile>(
    connection: &mut KimiAcpConnection,
    expected_id: u64,
    workspace: &Path,
    response: &mut String,
    on_delta: &mut Delta,
    on_activity: &mut Activity,
    on_approval: &mut Approval,
    on_write_file: &mut WriteFile,
) -> Result<Value>
where
    Delta: FnMut(&str),
    Activity: FnMut(&KimiAcpActivity),
    Approval: FnMut(&KimiAcpApprovalRequest) -> Result<KimiAcpApprovalDecision>,
    WriteFile: FnMut(&Path, &str, Option<&str>) -> Result<()>,
{
    // The live thinking line: a provider streams its reasoning as
    // `agent_thought_chunk` deltas that never reach the reply text. Hold them
    // here so each published snapshot is the thought so far, not one fragment.
    let mut thought = String::new();
    let mut thought_burst = 0usize;
    loop {
        let message = connection.receive()?;
        // ACP is bidirectional: an incoming request may reuse our outgoing ID.
        // Only a response envelope can complete the request we are waiting for.
        if message.get("method").is_none()
            && message.get("id").and_then(Value::as_u64) == Some(expected_id)
        {
            if connection.collecting_usage {
                // Observe before any error, refusal or cancellation is propagated.
                connection.observe_prompt_response(&message);
            } else if let Some(result) = message.get("result") {
                connection.runtime_info.observe(result);
            }
            if let Some(error) = message.get("error") {
                let mut detail = error
                    .get("message")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .unwrap_or_else(|| format!("{} ACP request failed", connection.provider_label));
                if let Some(data) = error.get("data").filter(|data| !data.is_null()) {
                    let data = redact_secrets(&data.to_string());
                    detail.push_str(": ");
                    detail.extend(data.chars().take(2000));
                }
                return Err(AcpRequestError {
                    code: error.get("code").and_then(Value::as_i64),
                    detail: redact_secrets(&detail),
                }
                .into());
            }
            return message.get("result").cloned().ok_or_else(|| {
                anyhow::anyhow!(
                    "{} ACP response is missing its result",
                    connection.provider_label
                )
            });
        }
        let Some(method) = message.get("method").and_then(Value::as_str) else {
            continue;
        };
        let params = message.get("params").cloned().unwrap_or_else(|| json!({}));
        let update = params.get("update").unwrap_or(&Value::Null);
        if !announced_session_matches(connection.bound_session_id.as_deref(), &params, update) {
            if let Some(id) = message.get("id") {
                connection.send_error(
                    id.clone(),
                    -32602,
                    "Request belongs to a different ACP session",
                )?;
            }
            continue;
        }
        match method {
            "session/update" => {
                if connection.collecting_usage {
                    if let Some(update) = params.get("update") {
                        publish_observed_context(connection, &params, update, on_activity);
                    }
                    // Reopening/loading a session can replay its old replies and
                    // tool activities. They already belong to native history;
                    // rendering them as this turn duplicates saved replies and
                    // can cause later continuation prompts to resend old work.
                    handle_session_update_with_burst(
                        &params,
                        &connection.provider_label,
                        response,
                        &mut thought,
                        &mut thought_burst,
                        on_delta,
                        on_activity,
                    );
                }
            }
            // Grok's occupancy rail. Notifications only: a request falls through
            // to the unsupported-method error. Chat text stays on session/update.
            "_x.ai/session/update" | "x.ai/session/update" | "x.ai/session_notification"
                if message.get("id").is_none() =>
            {
                if let Some(update) = xai_context_update(&params) {
                    publish_observed_context(connection, &params, update, on_activity);
                }
            }
            "session/request_permission" => {
                let Some(id) = message.get("id").cloned() else {
                    continue;
                };
                let tool_call = params.get("toolCall").cloned().unwrap_or_else(|| json!({}));
                let request = KimiAcpApprovalRequest {
                    kind: classify_approval(&tool_call),
                    tool_call,
                };
                let decision = if connection.cancellation.is_cancelled() {
                    KimiAcpApprovalDecision::Cancelled
                } else if connection.auto_allow_permissions {
                    // Full Access answered this before the request arrived. No
                    // card, no host callback, and no way for a broken card to
                    // turn into a declined tool that ends the turn.
                    KimiAcpApprovalDecision::AllowOnce
                } else {
                    match on_approval(&request) {
                        Ok(decision) => decision,
                        // A turn the person cancelled keeps its own error path.
                        Err(error) if connection.cancellation.is_cancelled() => return Err(error),
                        // A card that cannot be answered declines this one tool.
                        // Ending the turn over it threw away every step around
                        // it, which is the failure this whole path avoids.
                        Err(error) => {
                            on_activity(&KimiAcpActivity {
                                id: "approval-unavailable".into(),
                                kind: "tool".into(),
                                label: "Gyro could not ask for approval".into(),
                                detail: Some(redact_secrets(&error.to_string())),
                                file_counts: None,
                                status: "failed".into(),
                                context_usage: None,
                            });
                            KimiAcpApprovalDecision::RejectOnce
                        }
                    }
                };
                // A rejection is the one answer that can end the agent's whole
                // prompt, so it is remembered: the turn continues after it
                // instead of failing with the work thrown away.
                if decision == KimiAcpApprovalDecision::RejectOnce {
                    connection.declined_permission = true;
                }
                let option_id = permission_option_id(&params, decision);
                let outcome = if let Some(option_id) = option_id {
                    json!({"outcome": "selected", "optionId": option_id})
                } else {
                    // Never answer a permission request with a JSON-RPC error:
                    // agents read that as a broken client and some end the
                    // turn. "cancelled" declines this one call, and the
                    // continuation below picks the turn back up.
                    if decision != KimiAcpApprovalDecision::Cancelled {
                        connection.declined_permission = true;
                    }
                    json!({"outcome": "cancelled"})
                };
                connection.send_result(id, json!({"outcome": outcome}))?;
            }
            "cursor/ask_question" | "cursor/create_plan"
                if connection.profile.questions == AcpQuestionPolicy::CursorHandoff =>
            {
                if let Some(id) = message.get("id").cloned() {
                    connection.send_result(id, json!({"outcome": {"outcome": "cancelled"}}))?;
                    if connection.collecting_usage {
                        if let Some(handoff) = crate::cursor_input::chat_handoff(method, &params) {
                            let text = format!("\n\n{handoff}");
                            response.push_str(&text);
                            on_delta(&text);
                            connection.awaiting_input = true;
                            connection.interrupted_usage();
                            // Do not run more tools or automatic continuations
                            // while a question or a plan awaits the user's reply.
                            return Ok(json!({"stopReason": "end_turn"}));
                        }
                    }
                    on_activity(&KimiAcpActivity {
                        id: "cursor-input-required".into(), kind: "tool".into(),
                        label: "Cursor needs input".into(),
                        detail: Some("Cursor's interactive question or plan was cancelled. Continue with instructions in chat.".into()),
                        file_counts: None,
                        status: "failed".into(),
                        context_usage: None,
                    });
                }
            }
            "cursor/ask_question" | "cursor/create_plan" => {
                // Another CLI does not use Cursor's question handoff. Decline
                // the call so the agent is not left waiting, and keep the turn.
                if let Some(id) = message.get("id").cloned() {
                    connection.send_result(id, json!({"outcome": {"outcome": "cancelled"}}))?;
                }
            }
            "fs/read_text_file" => {
                let Some(id) = message.get("id").cloned() else {
                    continue;
                };
                match read_workspace_text_file_with_hash(workspace, &params) {
                    Ok((content, path, hash)) => {
                        connection.file_read_hashes.insert(path, hash);
                        connection.send_result(id, json!({"content": content}))?;
                    }
                    Err(error) => {
                        connection.send_error(id, -32001, &redact_secrets(&error.to_string()))?
                    }
                }
            }
            "fs/write_text_file" => {
                let Some(id) = message.get("id").cloned() else {
                    continue;
                };
                match prepare_workspace_write(workspace, &params).and_then(|(path, content)| {
                    let observed = connection.file_read_hashes.get(&path).cloned();
                    on_write_file(&path, &content, observed.as_deref())?;
                    // A successful write becomes this connection's next known base.
                    connection
                        .file_read_hashes
                        .insert(path, crate::mutations::content_hash(content.as_bytes()));
                    Ok(())
                }) {
                    Ok(()) => connection.send_result(id, json!({}))?,
                    Err(error) => {
                        connection.send_error(id, -32001, &redact_secrets(&error.to_string()))?
                    }
                }
            }
            _ if message.get("id").is_some() => {
                connection.send_error(
                    message.get("id").cloned().unwrap_or(Value::Null),
                    -32601,
                    "ACP client method is not supported by Gyro",
                )?;
            }
            _ => {}
        }
    }
}

/// How much new thought text accrues before the rail gets another snapshot.
///
/// One row per delta would write a store row per token; one row per this many
/// bytes is invisible at reading speed and keeps a long thought to a handful of
/// events.
const THOUGHT_STEP_BYTES: usize = 160;

/// How much of the thought rides in the activity label.
///
/// The rail shows this on one line, so only the current end of a thought can be
/// read. Sending the whole buffer would grow every event with text no row can
/// display.
const THOUGHT_LABEL_CHARS: usize = 240;

/// The tail of the live thought, cut on a character boundary.
///
/// An ellipsis marks the cut so the row never reads as if the thought started
/// mid-sentence.
fn thought_tail(thought: &str) -> String {
    // Take from the end only. This runs once per published snapshot on a
    // buffer that keeps growing, so collecting the whole thought first would
    // make a long one cost O(n) on every publish.
    let mut tail: Vec<char> = thought
        .chars()
        .rev()
        .take(THOUGHT_LABEL_CHARS + 1)
        .collect();
    let truncated = tail.len() > THOUGHT_LABEL_CHARS;
    if truncated {
        tail.pop();
    }
    tail.reverse();
    if truncated {
        tail.insert(0, '…');
    }
    let tail: String = tail.into_iter().collect();
    tail
}

#[cfg(test)]
fn handle_session_update<Delta, Activity>(
    params: &Value,
    provider_label: &str,
    response: &mut String,
    thought: &mut String,
    on_delta: &mut Delta,
    on_activity: &mut Activity,
) where
    Delta: FnMut(&str),
    Activity: FnMut(&KimiAcpActivity),
{
    let mut burst = 0usize;
    handle_session_update_with_burst(
        params,
        provider_label,
        response,
        thought,
        &mut burst,
        on_delta,
        on_activity,
    );
}

fn finish_thought_burst<Activity>(
    provider_label: &str,
    thought: &mut String,
    thought_burst: &mut usize,
    on_activity: &mut Activity,
) where
    Activity: FnMut(&KimiAcpActivity),
{
    if thought.is_empty() {
        return;
    }
    if thought.len() >= THOUGHT_STEP_BYTES {
        on_activity(&KimiAcpActivity {
            id: format!(
                "{}-thought-{}",
                acp_activity_id_slug(provider_label),
                *thought_burst
            ),
            kind: "reasoning".to_string(),
            label: thought_tail(thought),
            detail: None,
            file_counts: None,
            status: "done".to_string(),
            context_usage: None,
        });
    }
    thought.clear();
    *thought_burst += 1;
}

fn handle_session_update_with_burst<Delta, Activity>(
    params: &Value,
    provider_label: &str,
    response: &mut String,
    thought: &mut String,
    thought_burst: &mut usize,
    on_delta: &mut Delta,
    on_activity: &mut Activity,
) where
    Delta: FnMut(&str),
    Activity: FnMut(&KimiAcpActivity),
{
    let Some(update) = params.get("update") else {
        return;
    };
    match update.get("sessionUpdate").and_then(Value::as_str) {
        Some("agent_message_chunk") => {
            finish_thought_burst(provider_label, thought, thought_burst, on_activity);
            if let Some(text) = update
                .get("content")
                .and_then(|content| content.get("text"))
                .and_then(Value::as_str)
            {
                response.push_str(text);
                on_delta(text);
            }
        }
        Some("agent_thought_chunk") => {
            // Reasoning never becomes reply text, so without this arm a
            // provider's thinking is dropped and the rail can only say
            // "Thinking". Publish the thought so far as one upserted reasoning
            // activity per thinking burst so long reasoning does not flood the
            // session log with hundreds of duplicate "running" rows.
            if let Some(text) = update
                .get("content")
                .and_then(|content| content.get("text"))
                .and_then(Value::as_str)
            {
                let before = thought.len();
                thought.push_str(text);
                if thought.len() / THOUGHT_STEP_BYTES > before / THOUGHT_STEP_BYTES {
                    on_activity(&KimiAcpActivity {
                        id: format!(
                            "{}-thought-{}",
                            acp_activity_id_slug(provider_label),
                            *thought_burst
                        ),
                        kind: "reasoning".to_string(),
                        label: thought_tail(thought),
                        detail: None,
                        file_counts: None,
                        status: "running".to_string(),
                        context_usage: None,
                    });
                }
            }
        }
        Some("tool_call") | Some("tool_call_update") => {
            finish_thought_burst(provider_label, thought, thought_burst, on_activity);
            // Grok, Gemini, and Kimi share this ACP path. Prefer a real title,
            // then a kind-derived verb + path/query, and only fall back to
            // "{provider} tool" when nothing more specific is available.
            let default_id = format!("{}-tool", acp_activity_id_slug(provider_label));
            let id = update
                .get("toolCallId")
                .and_then(Value::as_str)
                .unwrap_or(default_id.as_str())
                .to_string();
            let acp_kind = update
                .get("kind")
                .and_then(Value::as_str)
                .unwrap_or("other");
            let title = update
                .get("title")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|title| !title.is_empty());
            let raw_input = update.get("rawInput");
            let path = acp_raw_input_path(raw_input)
                .or_else(|| acp_diff_path(update.get("content")))
                .or_else(|| acp_location_path(update.get("locations")));
            let query = acp_raw_input_query(raw_input);
            let command = acp_raw_input_command(raw_input);
            let (kind, label, detail) =
                acp_tool_activity_parts(provider_label, acp_kind, title, path, query, command);
            let status = match update.get("status").and_then(Value::as_str) {
                Some("completed") => "done",
                Some("failed") => "failed",
                _ => "running",
            }
            .to_string();
            let detail = detail.or_else(|| {
                if matches!(kind.as_str(), "file" | "read") {
                    None
                } else {
                    acp_raw_input_detail(raw_input)
                }
            });
            on_activity(&KimiAcpActivity {
                id,
                kind,
                label,
                detail,
                // Diff content is the applied result. Until it arrives, the
                // edit's own old/new text is enough to show live line counts.
                // Every agent on this path reports one of the two.
                file_counts: acp_diff_counts(update.get("content"))
                    .or_else(|| acp_replacement_counts(raw_input)),
                status,
                context_usage: None,
            });
        }
        Some("plan") => {
            on_activity(&KimiAcpActivity {
                id: format!("{}-plan", acp_activity_id_slug(provider_label)),
                kind: "plan".into(),
                label: "Updated plan".into(),
                detail: update.get("entries").map(Value::to_string),
                file_counts: None,
                status: "done".into(),
                context_usage: None,
            });
        }
        _ => {}
    }
}

/// Lines implied by an edit call's old/new text, before its diff content lands.
///
/// `replace_all` touches an unknown number of sites, so that call stays
/// unmeasured until a diff block reports what actually changed. A missing
/// replacement is not zero lines. A whole-file write with no old text is not
/// counted as additions against an empty file.
fn acp_replacement_counts(raw_input: Option<&Value>) -> Option<(usize, usize)> {
    let value = raw_input?;
    let mut steps = Vec::new();
    if [
        "old_string",
        "oldString",
        "old_text",
        "oldText",
        "Target",
        "TargetContent",
    ]
    .iter()
    .any(|key| value.get(*key).is_some())
    {
        steps.push(value);
    }
    for array_key in ["edits", "ReplacementChunks"] {
        if let Some(edits) = value.get(array_key).and_then(Value::as_array) {
            steps.extend(edits);
        }
    }
    if steps.is_empty() {
        return None;
    }
    steps.into_iter().try_fold((0, 0), |total, step| {
        let counts = acp_replacement_pair(step)?;
        Some((total.0 + counts.0, total.1 + counts.1))
    })
}

fn acp_replacement_pair(value: &Value) -> Option<(usize, usize)> {
    let object = value.as_object()?;
    if object.get("replace_all").and_then(Value::as_bool) == Some(true)
        || object.get("replaceAll").and_then(Value::as_bool) == Some(true)
        || object.get("AllowMultiple").and_then(Value::as_bool) == Some(true)
    {
        return None;
    }
    let old = acp_object_string(
        object,
        &[
            "old_string",
            "oldString",
            "old_text",
            "oldText",
            "Target",
            "TargetContent",
        ],
    )?;
    let new = acp_object_string(
        object,
        &[
            "new_string",
            "newString",
            "new_text",
            "newText",
            "Replacement",
            "ReplacementContent",
        ],
    )?;
    if old.is_empty() && new.is_empty() {
        return None;
    }
    Some(crate::diff::changed_line_counts(
        old.as_bytes(),
        new.as_bytes(),
    ))
}

fn acp_object_string(object: &serde_json::Map<String, Value>, keys: &[&str]) -> Option<String> {
    for key in keys {
        if let Some(text) = object.get(*key).and_then(Value::as_str) {
            return Some(text.to_string());
        }
    }
    None
}

/// Lines changed by a tool call's ACP `diff` blocks (`oldText` is absent for a
/// new file). Every agent on this path reports edits this way, so counting
/// here covers them all rather than one model at a time.
fn acp_diff_counts(content: Option<&Value>) -> Option<(usize, usize)> {
    let diffs = content?
        .as_array()?
        .iter()
        .filter(|block| block.get("type").and_then(Value::as_str) == Some("diff"))
        .collect::<Vec<_>>();
    if diffs.is_empty() {
        return None;
    }
    diffs.into_iter().try_fold((0, 0), |total, diff| {
        let new = diff.get("newText")?.as_str()?;
        let old = diff.get("oldText").and_then(Value::as_str).unwrap_or("");
        let counts = crate::diff::changed_line_counts(old.as_bytes(), new.as_bytes());
        Some((total.0 + counts.0, total.1 + counts.1))
    })
}

/// Stable id fragment from a provider label (`xAI` → `xai`, `Grok` → `grok`).
fn acp_activity_id_slug(provider_label: &str) -> String {
    let slug = provider_label
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect::<String>();
    if slug.is_empty() {
        "acp".into()
    } else {
        slug
    }
}

/// Map an ACP tool kind into Gyro's activity contract and a human rail label.
///
/// Returns `(activityKind, label, detail)` where `detail` is the path, query,
/// or command the UI can show next to the verb.
fn acp_tool_activity_parts(
    provider_label: &str,
    acp_kind: &str,
    title: Option<&str>,
    path: Option<String>,
    query: Option<String>,
    command: Option<String>,
) -> (String, String, Option<String>) {
    let titled = |fallback: String| title.map(str::to_string).unwrap_or(fallback);
    match acp_kind {
        "read" | "create" | "edit" | "delete" | "move" => {
            let verb = match acp_kind {
                "read" => "Read",
                "create" => "Create",
                "edit" => "Edit",
                "delete" => "Delete",
                _ => "Move",
            };
            let label = titled(match path.as_deref() {
                Some(path) => format!("{verb} {path}"),
                None => format!("{verb} file"),
            });
            (
                if acp_kind == "read" { "read" } else { "file" }.into(),
                label,
                path,
            )
        }
        "execute" => {
            let label = titled(match command.as_deref() {
                Some(command) => format!("Run {command}"),
                None => "Run command".into(),
            });
            ("command".into(), label, command.or(path))
        }
        "search" => {
            let label = titled(match query.as_deref() {
                Some(query) => format!("Search {query}"),
                None => "Search".into(),
            });
            ("search".into(), label, query.or(path))
        }
        "fetch" => {
            let label = titled(match query.as_deref().or(path.as_deref()) {
                Some(target) => format!("Fetch {target}"),
                None => "Fetch".into(),
            });
            ("search".into(), label, query.or(path))
        }
        "think" => ("tool".into(), titled("Thinking".into()), None),
        other => {
            let label = titled(if other != "other" && other != "tool" {
                humanize_acp_kind(other)
            } else {
                format!("{provider_label} tool")
            });
            ("tool".into(), label, path.or(query).or(command))
        }
    }
}

fn humanize_acp_kind(kind: &str) -> String {
    kind.split(['_', '-'])
        .filter(|part| !part.is_empty())
        .map(|part| {
            let mut chars = part.chars();
            match chars.next() {
                Some(first) => format!(
                    "{}{}",
                    first.to_uppercase(),
                    chars.as_str().to_ascii_lowercase()
                ),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn acp_diff_path(content: Option<&Value>) -> Option<String> {
    content?
        .as_array()?
        .iter()
        .filter(|block| block.get("type").and_then(Value::as_str) == Some("diff"))
        .find_map(|block| {
            block
                .get("path")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|path| !path.is_empty())
                .map(redact_secrets)
        })
}

fn acp_location_path(locations: Option<&Value>) -> Option<String> {
    locations?.as_array()?.iter().find_map(|entry| {
        entry
            .get("path")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|path| !path.is_empty())
            .map(redact_secrets)
    })
}

fn acp_raw_input_path(raw_input: Option<&Value>) -> Option<String> {
    let value = raw_input?;
    if let Some(path) = value
        .as_str()
        .map(str::trim)
        .filter(|path| !path.is_empty())
    {
        // Bare string inputs are usually a path for read/edit.
        if path.contains('/') || path.contains('\\') || path.contains('.') {
            return Some(redact_secrets(path));
        }
    }
    acp_raw_input_string(
        value,
        &[
            "path",
            "Path",
            "file_path",
            "filePath",
            "FilePath",
            "target_file",
            "TargetFile",
            "file",
            "File",
            "filename",
            "Filename",
            "target",
        ],
    )
}

fn acp_raw_input_query(raw_input: Option<&Value>) -> Option<String> {
    let value = raw_input?;
    acp_raw_input_string(
        value,
        &[
            "query", "Query", "pattern", "Pattern", "search", "Search", "q", "url", "Url", "uri",
            "Uri",
        ],
    )
}

fn acp_raw_input_command(raw_input: Option<&Value>) -> Option<String> {
    let value = raw_input?;
    if let Some(command) = value
        .as_str()
        .map(str::trim)
        .filter(|command| !command.is_empty())
    {
        if !command.contains('/') && !command.contains('\\') {
            return Some(redact_secrets(command));
        }
    }
    acp_raw_input_string(
        value,
        &[
            "command",
            "Command",
            "CommandLine",
            "commandLine",
            "command_line",
            "cmd",
            "Cmd",
            "shell",
            "script",
        ],
    )
}

fn acp_raw_input_detail(raw_input: Option<&Value>) -> Option<String> {
    let redacted = redact_secrets(&raw_input?.to_string());
    let mut chars = redacted.chars();
    let bounded: String = chars.by_ref().take(ACP_MAX_ACTIVITY_DETAIL_CHARS).collect();
    if chars.next().is_some() {
        Some(format!("{bounded}…"))
    } else {
        Some(bounded)
    }
}

fn acp_raw_input_string(value: &Value, keys: &[&str]) -> Option<String> {
    let object = value.as_object()?;
    for key in keys {
        if let Some(found) = object
            .get(*key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|found| !found.is_empty())
        {
            return Some(redact_secrets(found));
        }
    }
    None
}

fn classify_approval(tool_call: &Value) -> KimiAcpApprovalKind {
    let kind = tool_call
        .get("kind")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_ascii_lowercase();
    if matches!(kind.as_str(), "execute" | "command" | "shell" | "terminal") {
        return KimiAcpApprovalKind::Command;
    }
    if matches!(kind.as_str(), "edit" | "write" | "delete" | "move") {
        return KimiAcpApprovalKind::FileChange;
    }
    if matches!(kind.as_str(), "read" | "search" | "fetch" | "think") {
        return KimiAcpApprovalKind::Other;
    }
    let header = format!(
        "{} {} {}",
        kind,
        tool_call
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or_default(),
        tool_call
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or_default(),
    )
    .to_ascii_lowercase();
    let raw_input_has_command = tool_call.get("rawInput").is_some_and(|input| {
        [
            "command",
            "Command",
            "CommandLine",
            "commandLine",
            "command_line",
            "cmd",
            "Cmd",
            "script",
            "Script",
            "argv",
            "Argv",
        ]
        .iter()
        .any(|key| input.get(*key).is_some())
    });
    if raw_input_has_command
        || ["bash", "shell", "terminal", "command", "execute"]
            .iter()
            .any(|part| header.contains(part))
    {
        KimiAcpApprovalKind::Command
    } else if [
        "write", "edit", "delete", "move", "patch", "replace", "create",
    ]
    .iter()
    .any(|part| header.contains(part))
    {
        KimiAcpApprovalKind::FileChange
    } else {
        KimiAcpApprovalKind::Other
    }
}

/// What an option calls itself, with punctuation folded away: `allow_once`,
/// `allow-once`, `allowOnce` and `Allow once` all read as `allowonce`.
fn permission_option_kind(option: &Value) -> String {
    [
        "kind",
        "optionKind",
        "name",
        "title",
        "label",
        "optionId",
        "id",
    ]
    .iter()
    .filter_map(|key| option.get(*key).and_then(Value::as_str))
    .collect::<Vec<_>>()
    .join(" ")
    .to_ascii_lowercase()
    .chars()
    .filter(|character| character.is_ascii_alphanumeric())
    .collect()
}

/// An option's own id, or its `id` alias.
fn permission_option_id_of(option: &Value) -> Option<&str> {
    option
        .get("optionId")
        .or_else(|| option.get("id"))
        .and_then(Value::as_str)
}

fn permission_option_id(params: &Value, decision: KimiAcpApprovalDecision) -> Option<&str> {
    let options = params.get("options")?.as_array()?;
    let naming = |wanted: &str| {
        options
            .iter()
            .find(|option| permission_option_kind(option).contains(wanted))
            .and_then(permission_option_id_of)
    };
    match decision {
        // The exact kind first, then the same answer in another flavour, then
        // consent under a name nobody predicted. An agent that offers no option
        // Gyro recognises still gets one of the options it offered: replying
        // with an error or a cancellation ends the turn the agent is holding.
        KimiAcpApprovalDecision::AllowOnce => {
            naming("allowonce").or_else(|| naming("allow")).or_else(|| {
                options
                    .iter()
                    .find(|option| {
                        let kind = permission_option_kind(option);
                        !kind.is_empty()
                            && !["reject", "deny", "decline", "cancel", "abort", "dismiss"]
                                .iter()
                                .any(|word| kind.contains(word))
                    })
                    .and_then(permission_option_id_of)
            })
        }
        // A decline only borrows an option that really says no. Cancelling is
        // the honest answer otherwise, and a rejection must never be sent as
        // consent just because the vocabulary was unfamiliar.
        KimiAcpApprovalDecision::RejectOnce => naming("rejectonce")
            .or_else(|| naming("reject"))
            .or_else(|| naming("deny"))
            .or_else(|| naming("decline")),
        KimiAcpApprovalDecision::Cancelled => None,
    }
}

#[cfg(test)]
fn read_workspace_text_file(workspace: &Path, params: &Value) -> Result<String> {
    Ok(read_workspace_text_file_with_hash(workspace, params)?.0)
}

fn read_workspace_text_file_with_hash(
    workspace: &Path,
    params: &Value,
) -> Result<(String, PathBuf, String)> {
    read_text_file_allowing(workspace, params, &agent_markdown_read_roots())
}

fn read_text_file_allowing(
    workspace: &Path,
    params: &Value,
    extra_markdown_roots: &[PathBuf],
) -> Result<(String, PathBuf, String)> {
    let requested = params
        .get("path")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("ACP file read did not include a path"))?;
    let canonical_workspace = workspace.canonicalize()?;
    let candidate = {
        let req_path = Path::new(requested);
        if req_path.is_absolute() {
            req_path.to_path_buf()
        } else {
            canonical_workspace.join(req_path)
        }
    };
    let candidate_metadata = std::fs::symlink_metadata(&candidate)?;
    if candidate_metadata.file_type().is_symlink() || !candidate_metadata.is_file() {
        anyhow::bail!("ACP reads require a regular non-symlink file");
    }
    let path = resolve_existing_read_path(workspace, requested, extra_markdown_roots)?;
    if let Ok(relative) = path.strip_prefix(&canonical_workspace) {
        if crate::capabilities::capability_path_is_sensitive(&relative.to_string_lossy()) {
            anyhow::bail!("Sensitive files require the governed Gyro workspace-read tool and its access policy; direct ACP reads are disabled for this path");
        }
    }
    let metadata = std::fs::symlink_metadata(&path)?;
    if metadata.file_type().is_symlink() || !metadata.is_file() {
        anyhow::bail!("ACP reads require a regular non-symlink file");
    }
    if metadata.len() > ACP_MAX_FILE_BYTES as u64 {
        anyhow::bail!("ACP file exceeds the {} byte limit", ACP_MAX_FILE_BYTES);
    }
    let content = std::fs::read_to_string(&path)?;
    let hash = crate::mutations::content_hash(content.as_bytes());
    // Redact the whole file before slicing so multiline credential context is
    // retained, using the same position-preserving policy as governed reads.
    let content = crate::security::redact_secrets_preserving_positions(&content);
    let line = params
        .get("line")
        .and_then(Value::as_u64)
        .unwrap_or(1)
        .max(1) as usize;
    let limit = params
        .get("limit")
        .and_then(Value::as_u64)
        .unwrap_or(u64::MAX)
        .min(10_000) as usize;
    Ok((
        content
            .lines()
            .skip(line.saturating_sub(1))
            .take(limit)
            .collect::<Vec<_>>()
            .join("\n"),
        path,
        hash,
    ))
}

fn prepare_workspace_write(workspace: &Path, params: &Value) -> Result<(PathBuf, String)> {
    let requested = params
        .get("path")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("ACP file write did not include a path"))?;
    let content = params
        .get("content")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("ACP file write did not include text content"))?;
    if content.len() > ACP_MAX_FILE_BYTES {
        anyhow::bail!(
            "ACP file write exceeds the {} byte limit",
            ACP_MAX_FILE_BYTES
        );
    }
    let path = resolve_workspace_write_path(workspace, requested)?;
    let canonical_workspace = workspace.canonicalize()?;
    let relative = path.strip_prefix(&canonical_workspace)?;
    if crate::capabilities::capability_path_is_sensitive(&relative.to_string_lossy()) {
        anyhow::bail!("Sensitive files require the governed Gyro workspace-edit tool and its access policy; direct ACP writes are disabled for this path");
    }
    Ok((path, content.to_string()))
}

/// Markdown the agent is told to read that does not live in a workspace root:
/// memory notes and skill files. Writes stay inside the workspace.
fn agent_markdown_read_roots() -> Vec<PathBuf> {
    let Some(home) = dirs::home_dir().and_then(|path| path.canonicalize().ok()) else {
        return Vec::new();
    };
    [
        ".grok/memory-v2",
        ".grok/skills",
        ".claude/skills",
        ".agents/skills",
    ]
    .into_iter()
    .filter_map(|suffix| {
        let root = home.join(suffix);
        let meta = std::fs::symlink_metadata(&root).ok()?;
        if meta.file_type().is_symlink() || !meta.is_dir() {
            return None;
        }
        root.canonicalize().ok()
    })
    .collect()
}

fn resolve_existing_read_path(
    workspace: &Path,
    requested: &str,
    extra_markdown_roots: &[PathBuf],
) -> Result<PathBuf> {
    let workspace = workspace.canonicalize()?;
    let requested = Path::new(requested);
    let candidate = if requested.is_absolute() {
        requested.to_path_buf()
    } else {
        workspace.join(requested)
    };
    let resolved = candidate.canonicalize()?;
    if resolved.starts_with(&workspace) {
        return Ok(resolved);
    }
    let markdown = resolved
        .extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| extension.eq_ignore_ascii_case("md"));
    if markdown
        && extra_markdown_roots
            .iter()
            .any(|root| resolved.starts_with(root))
    {
        return Ok(resolved);
    }
    anyhow::bail!("ACP file request escaped the selected workspace");
}

fn resolve_workspace_write_path(workspace: &Path, requested: &str) -> Result<PathBuf> {
    let workspace = workspace.canonicalize()?;
    let requested = Path::new(requested);
    let candidate = if requested.is_absolute() {
        requested.to_path_buf()
    } else {
        workspace.join(requested)
    };
    if let Ok(metadata) = std::fs::symlink_metadata(&candidate) {
        if metadata.file_type().is_symlink() || !metadata.is_file() {
            anyhow::bail!("ACP writes require a regular non-symlink target");
        }
        let resolved = candidate.canonicalize()?;
        if !resolved.starts_with(&workspace) {
            anyhow::bail!(
                "ACP file write escaped the selected workspace. {ACP_WRITE_ESCAPE_NEXT_STEP}"
            );
        }
        return Ok(resolved);
    }
    let parent = candidate
        .parent()
        .ok_or_else(|| anyhow!("ACP file write has no parent directory"))?
        .canonicalize()?;
    if !parent.starts_with(&workspace) {
        anyhow::bail!(
            "ACP file write escaped the selected workspace. {ACP_WRITE_ESCAPE_NEXT_STEP}"
        );
    }
    let name = candidate
        .file_name()
        .ok_or_else(|| anyhow!("ACP file write has no file name"))?;
    Ok(parent.join(name))
}

pub fn check_kimi_acp_health(program: impl Into<OsString>, timeout: Duration) -> KimiAcpHealth {
    check_acp_health(
        "Kimi",
        program,
        vec![OsString::from("acp")],
        &["login"],
        timeout,
    )
}

/// Metadata only: authenticate and open a session, never send a model prompt.
/// The provider retains credential ownership and every tool request is denied.
pub fn discover_acp_models(
    provider_label: &str,
    program: impl Into<OsString>,
    program_args: Vec<OsString>,
    auth_method_ids: &[&str],
    timeout: Duration,
) -> Result<AcpModelDiscovery> {
    let request = KimiAcpRequest {
        provider_label: provider_label.into(),
        program: program.into(),
        program_args,
        env: Vec::new(),
        auth_method_ids: auth_method_ids.iter().map(ToString::to_string).collect(),
        workspace: std::env::temp_dir(),
        prompt: Vec::new(),
        resumed_prompt: None,
        conversation_history_text: None,
        mcp_servers: Vec::new(),
        model: String::new(),
        reasoning_effort: None,
        mode: KimiAcpMode::Normal,
        auto_allow_permissions: false,
        approval_posture: crate::ApprovalPosture::Ask,
        session_meta: None,
        resume_session_id: None,
        timeout,
        inactivity_timeout: timeout,
        cancellation: CancellationToken::default(),
        credentials: CredentialPolicy::Inherit,
        opened_session: None,
        retain_session_id: None,
        capability_nonce: None,
    };
    let mut connection = KimiAcpConnection::start(&request)?;
    let id = connection.send_request(
        "initialize",
        json!({
            "protocolVersion": ACP_PROTOCOL_VERSION,
            "clientInfo": {"name": "Gyro model discovery", "version": env!("CARGO_PKG_VERSION")},
            "clientCapabilities": {},
        }),
    )?;
    let initialize = wait_for_simple_response(&mut connection, id)?;
    let advertised = initialize
        .get("authMethods")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|method| method.get("id").and_then(Value::as_str))
        .collect::<Vec<_>>();
    if let Some(method) = request
        .auth_method_ids
        .iter()
        .find(|method| advertised.is_empty() || advertised.contains(&method.as_str()))
    {
        let id = connection.send_request("authenticate", json!({"methodId": method}))?;
        wait_for_simple_response(&mut connection, id)?;
    } else if !advertised.is_empty() {
        anyhow::bail!("{provider_label} does not advertise a supported authentication method");
    }
    let id = connection.send_request(
        "session/new",
        json!({
            "cwd": request.workspace,
            "mcpServers": [],
        }),
    )?;
    let session = wait_for_simple_response(&mut connection, id)?;
    Ok(acp_model_discovery(&session))
}

pub fn check_acp_health(
    provider_label: &str,
    program: impl Into<OsString>,
    program_args: Vec<OsString>,
    auth_method_ids: &[&str],
    timeout: Duration,
) -> KimiAcpHealth {
    let request = KimiAcpRequest {
        provider_label: provider_label.into(),
        program: program.into(),
        program_args,
        env: Vec::new(),
        auth_method_ids: auth_method_ids.iter().map(ToString::to_string).collect(),
        workspace: std::env::temp_dir(),
        prompt: Vec::new(),
        resumed_prompt: None,
        conversation_history_text: None,
        // A health probe only checks that the agent starts and authenticates.
        mcp_servers: Vec::new(),
        model: "k3".into(),
        reasoning_effort: None,
        mode: KimiAcpMode::Normal,
        auto_allow_permissions: false,
        approval_posture: crate::ApprovalPosture::Ask,
        session_meta: None,
        resume_session_id: None,
        timeout,
        inactivity_timeout: timeout,
        cancellation: CancellationToken::default(),
        // Gyro's own auth probe, not an agent run.
        credentials: CredentialPolicy::Inherit,
        opened_session: None,
        retain_session_id: None,
        capability_nonce: None,
    };
    let mut connection = match KimiAcpConnection::start(&request) {
        Ok(connection) => connection,
        Err(error) => {
            let detail = redact_secrets(&error.to_string());
            let status = if detail.to_ascii_lowercase().contains("no such file")
                || detail.to_ascii_lowercase().contains("not found")
            {
                KimiAcpHealthStatus::NotInstalled
            } else {
                KimiAcpHealthStatus::Warning
            };
            return KimiAcpHealth {
                status,
                output: detail,
            };
        }
    };
    let result = (|| -> Result<()> {
        let initialize_id = connection.send_request(
            "initialize",
            json!({
                "protocolVersion": ACP_PROTOCOL_VERSION,
                "clientInfo": {"name": "Gyro Health", "version": env!("CARGO_PKG_VERSION")},
                "clientCapabilities": {},
            }),
        )?;
        let initialize = wait_for_simple_response(&mut connection, initialize_id)?;
        let advertised_auth_methods = initialize
            .get("authMethods")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|method| method.get("id").and_then(Value::as_str))
            .collect::<Vec<_>>();
        let auth_method = request
            .auth_method_ids
            .iter()
            .find(|method| {
                advertised_auth_methods.is_empty()
                    || advertised_auth_methods.contains(&method.as_str())
            })
            .cloned()
            .or_else(|| {
                advertised_auth_methods
                    .first()
                    .map(|method| (*method).to_string())
            });
        if let Some(auth_method) = auth_method {
            let authenticate_id =
                connection.send_request("authenticate", json!({"methodId": auth_method}))?;
            wait_for_simple_response(&mut connection, authenticate_id)?;
        }
        Ok(())
    })();
    match result {
        Ok(()) => KimiAcpHealth {
            status: KimiAcpHealthStatus::Ready,
            output: format!(
                "{provider_label} ACP authenticated; provider-owned credential value was not read by Gyro."
            ),
        },
        Err(error) => {
            let output = redact_secrets(&error.to_string());
            let normalized = output.to_ascii_lowercase();
            let status = if normalized.contains("auth")
                || normalized.contains("login")
                || normalized.contains("token")
                || normalized.contains("-32000")
            {
                KimiAcpHealthStatus::NotLoggedIn
            } else {
                KimiAcpHealthStatus::Warning
            };
            KimiAcpHealth { status, output }
        }
    }
}

fn wait_for_simple_response(connection: &mut KimiAcpConnection, expected_id: u64) -> Result<Value> {
    loop {
        let message = connection.receive()?;
        if message.get("method").is_some() {
            if let Some(id) = message.get("id").cloned() {
                connection.send_error(id, -32601, "Metadata checks cannot execute tools")?;
            }
            continue;
        }
        if message.get("id").and_then(Value::as_u64) != Some(expected_id) {
            continue;
        }
        if let Some(error) = message.get("error") {
            anyhow::bail!(error.to_string());
        }
        return Ok(message.get("result").cloned().unwrap_or(Value::Null));
    }
}

fn append_bounded(target: &mut String, text: &str, max_chars: usize) {
    let remaining = max_chars.saturating_sub(target.chars().count());
    target.extend(text.chars().take(remaining));
}

#[cfg(test)]
mod tests {

    use super::{
        acp_activity_id_slug, acp_diff_counts, acp_model_id, acp_offered_model_ids,
        acp_replacement_counts, acp_result_marks_output_truncated,
        acp_result_needs_output_continuation, acp_session_reopen_methods, acp_stop_is_end_turn,
        acp_stop_is_output_limit, answer_looks_cut_off, check_kimi_acp_health, classify_approval,
        handle_session_update, is_acp_method_not_found, permission_option_id,
        plan_mode_denies_approval, resolve_workspace_write_path, run_kimi_acp,
        run_kimi_acp_with_context, thought_tail, CredentialPolicy, KimiAcpApprovalDecision,
        KimiAcpApprovalKind, KimiAcpHealthStatus, KimiAcpMode, KimiAcpRequest,
        ACP_WRITE_ESCAPE_NEXT_STEP, THOUGHT_LABEL_CHARS, USAGE_PROBE_FAILURES,
    };

    #[test]
    fn google_inventory_accepts_both_acp_shapes_and_rejects_invalid_ids() {
        let result = super::acp_model_discovery(&serde_json::json!({
            "models": {"currentModelId": "gemini-3.8-flash", "availableModels": [
                {"modelId": "gemini-3.8-flash", "name": "Gemini 3.8 Flash"},
                {"modelId": "", "name": "Invalid"}
            ]},
            "configOptions": [{"id": "model", "options": [
                {"value": "gemini-3.8-flash", "name": "Duplicate"},
                {"group": "Other", "options": [{"value": "gemini-3.7-flash", "name": "Gemini 3.7 Flash"}]}
            ]}]
        }));
        assert_eq!(
            result
                .models
                .iter()
                .map(|model| model.id.as_str())
                .collect::<Vec<_>>(),
            ["gemini-3.8-flash", "gemini-3.7-flash"]
        );
        assert_eq!(result.current_model_id.as_deref(), Some("gemini-3.8-flash"));
        assert_eq!(result.models[0].display_name, "Gemini 3.8 Flash");
    }

    #[cfg(unix)]
    #[test]
    fn google_discovery_opens_metadata_without_sending_a_prompt() {
        let (_temp, program) = acp_fixture(
            r#"
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*) printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"authMethods":[{"id":"gemini-api-key"}]}}' ;;
    *'"method":"authenticate"'*) printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{}}' ;;
    *'"method":"session/new"'*) printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"sessionId":"metadata","models":{"currentModelId":"gemini-3.8-flash","availableModels":[{"modelId":"gemini-3.8-flash","name":"Gemini 3.8 Flash"}]}}}' ;;
    *'"method":"session/prompt"'*) exit 9 ;;
  esac
done
"#,
        );
        let result = super::discover_acp_models(
            "Google Antigravity",
            program,
            vec![],
            &["gemini-api-key"],
            std::time::Duration::from_secs(30),
        )
        .unwrap();
        assert_eq!(result.models[0].id, "gemini-3.8-flash");
    }

    #[cfg(unix)]
    #[test]
    fn google_rejected_model_stops_before_any_prompt() {
        let (temp, program) = acp_fixture(
            r#"
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*) printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"authMethods":[{"id":"login"}]}}' ;;
    *'"method":"authenticate"'*) printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{}}' ;;
    *'"method":"session/new"'*) printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"sessionId":"selection"}}' ;;
    *'"method":"session/set_model"'*) printf '%s\n' '{"jsonrpc":"2.0","id":4,"error":{"code":-32602,"message":"Model not available"}}' ;;
    *'"method":"session/prompt"'*) touch unexpected-prompt; exit 9 ;;
  esac
done
"#,
        );
        let mut request = fixture_request(
            program,
            temp.path().to_path_buf(),
            super::CancellationToken::default(),
            None,
        );
        request.provider_label = "Google Antigravity".into();
        request.model = "unavailable-model".into();
        let result = run_kimi_acp(
            request,
            |_| {},
            |_| {},
            |_| Ok(KimiAcpApprovalDecision::RejectOnce),
            |_, _, _| Ok(()),
        );
        assert!(result
            .unwrap_err()
            .to_string()
            .contains("could not select model"));
        assert!(!temp.path().join("unexpected-prompt").exists());
    }

    #[cfg(unix)]
    #[test]
    fn kimi_rejected_model_stops_before_any_prompt() {
        let (temp, program) = acp_fixture(
            r#"
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*) printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"authMethods":[{"id":"login"}]}}' ;;
    *'"method":"authenticate"'*) printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{}}' ;;
    *'"method":"session/new"'*) printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"sessionId":"selection"}}' ;;
    *'"method":"session/set_model"'*) printf '%s\n' '{"jsonrpc":"2.0","id":4,"error":{"code":-32602,"message":"not configured in config.toml"}}' ;;
    *'"method":"session/prompt"'*) touch unexpected-prompt; exit 9 ;;
  esac
done
"#,
        );
        let mut request = fixture_request(
            program,
            temp.path().to_path_buf(),
            super::CancellationToken::default(),
            None,
        );
        request.model = "not-a-kimi-model".into();
        let result = run_kimi_acp(
            request,
            |_| {},
            |_| {},
            |_| Ok(KimiAcpApprovalDecision::RejectOnce),
            |_, _, _| Ok(()),
        );
        assert!(result
            .unwrap_err()
            .to_string()
            .contains("could not select model not-a-kimi-model"));
        assert!(!temp.path().join("unexpected-prompt").exists());
    }

    #[cfg(unix)]
    #[test]
    fn acp_prompt_accounting_survives_success_cancel_refusal_and_rpc_error() {
        use crate::usage::{UsageCoverage, UsageReason};
        let usage = r#""_meta":{"usage":{"inputTokens":100,"cachedReadTokens":60,"outputTokens":25,"thoughtTokens":5,"totalTokens":125,"modelCalls":2}}"#;
        let completions = [
            (format!(r#"{{"jsonrpc":"2.0","id":6,"result":{{"stopReason":"end_turn",{usage}}}}}"#), false),
            (format!(r#"{{"jsonrpc":"2.0","id":6,"result":{{"stopReason":"cancelled",{usage}}}}}"#), true),
            (format!(r#"{{"jsonrpc":"2.0","id":6,"result":{{"stopReason":"refusal",{usage}}}}}"#), true),
            (r#"{"jsonrpc":"2.0","id":6,"error":{"message":"provider failed","data":{"promptUsage":{"inputTokens":100,"outputTokens":25,"totalTokens":125,"modelCalls":2}}}}"#.into(), true),
        ];
        for (completion, interrupted) in completions {
            let _scope = crate::provider_observation::Scope::start();
            crate::provider_observation::attempt();
            let (temp, program) = completion_fixture(&completion, false);
            let mut request = fixture_request(
                program,
                temp.path().to_path_buf(),
                CancellationToken::default(),
                None,
            );
            request.provider_label = "xAI".into();
            let result = run_kimi_acp(
                request,
                |_| {},
                |_| {},
                |_| Ok(KimiAcpApprovalDecision::RejectOnce),
                |_, _, _| Ok(()),
            );
            assert_eq!(result.is_err(), interrupted);
            if let Ok(output) = result {
                assert_eq!(output.usage_observation.model_calls, Some(2));
                assert_eq!(output.usage.as_ref().unwrap()["inputTokens"], 100);
            }
            let tokens = crate::provider_observation::snapshot()
                .unwrap()
                .tokens
                .unwrap();
            assert_eq!(tokens.total_tokens, 125);
            let accounting = tokens.effective_accounting();
            assert_eq!(
                accounting.coverage,
                if interrupted {
                    UsageCoverage::Partial
                } else {
                    UsageCoverage::Complete
                }
            );
            if interrupted {
                assert_eq!(accounting.reason, Some(UsageReason::Interrupted));
            }
        }
    }

    #[cfg(unix)]
    #[test]
    fn acp_usage_update_is_context_only_in_live_adapter_fixture() {
        let (temp, program) = completion_fixture(
            "{\"jsonrpc\":\"2.0\",\"method\":\"session/update\",\"params\":{\"update\":{\"sessionUpdate\":\"usage_update\",\"used\":50000,\"size\":100000}}}\n{\"jsonrpc\":\"2.0\",\"id\":6,\"result\":{\"stopReason\":\"end_turn\",\"usage\":{\"inputTokens\":100,\"outputTokens\":25,\"totalTokens\":125}}}", false);
        let mut request = fixture_request(
            program,
            temp.path().to_path_buf(),
            CancellationToken::default(),
            None,
        );
        request.provider_label = "xAI".into();
        let mut live_context = Vec::new();
        let output = run_kimi_acp(
            request,
            |_| {},
            |activity| {
                if let Some(context) = activity.context_usage {
                    live_context.push(context);
                }
            },
            |_| Ok(KimiAcpApprovalDecision::RejectOnce),
            |_, _, _| Ok(()),
        )
        .unwrap();
        assert_eq!(
            output.context_usage,
            Some(crate::acp_usage::AcpContextUsage {
                used: 50000,
                size: 100000,
                estimated: false,
            })
        );
        assert_eq!(live_context.last().copied(), output.context_usage);
        assert!(
            live_context.iter().all(|reading| !reading.estimated),
            "a usage_update is measured occupancy, and tool text is not a token count"
        );
        // Occupancy is published while the turn is running, and never replaces billed consumption.
        assert_eq!(output.usage_observation.tokens.total_tokens, 125);
    }

    #[cfg(unix)]
    #[test]
    fn grok_status_line_occupancy_ignores_turn_bills_and_preserves_the_window() {
        use std::os::unix::fs::symlink;
        let (temp, script) = acp_fixture(
            r#"
while IFS= read -r line; do
  id=${line#*'"id":'}
  id=${id%%,*}
  case "$line" in
    *'"method":"initialize"'*)
      printf '%s\n' "$line" > initialize-request
      printf '{"jsonrpc":"2.0","id":%s,"result":{"authMethods":[{"id":"login"}]}}\n' "$id" ;;
    *'"method":"authenticate"'*|*'"method":"session/set_model"'*|*'"method":"session/set_config_option"'*|*'"method":"session/set_mode"'*)
      printf '{"jsonrpc":"2.0","id":%s,"result":{}}\n' "$id" ;;
    *'"method":"session/new"'*)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"sessionId":"grok-session"}}\n' "$id" ;;
    *'"method":"session/prompt"'*)
      printf '%s\n' '{"jsonrpc":"2.0","method":"x.ai/session_notification","params":{"sessionId":"other-session","update":{"sessionUpdate":"session_status","context_window":{"context_tokens":1,"context_window_size":256000},"session_input_tokens":900000}}}'
      printf '%s\n' '{"jsonrpc":"2.0","id":99,"method":"_x.ai/session/update","params":{"update":{"sessionUpdate":"session_status","context_window":{"context_tokens":2,"context_window_size":256000}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"_x.ai/session/update","params":{"sessionId":"grok-session","update":{"sessionUpdate":"session_status","context_window":{"context_tokens":33022,"context_window_size":256000},"session_input_tokens":900000}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"x.ai/session_notification","params":{"sessionId":"grok-session","update":{"sessionUpdate":"response_started","input_tokens":0,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"x.ai/session_notification","params":{"sessionId":"grok-session","update":{"sessionUpdate":"response_started","message_id":"m1","input_tokens":800,"cache_read_input_tokens":20000,"cache_creation_input_tokens":0}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"_x.ai/session/update","params":{"sessionId":"grok-session","update":{"sessionUpdate":"response_completed","message_id":"m1","usage":{"input_tokens":1000,"output_tokens":50,"cache_read_input_tokens":20000,"cache_creation_input_tokens":500,"reasoning_tokens":10}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"x.ai/session_notification","params":{"sessionUpdate":"turn_usage","sessionId":"grok-session","usage":{"input_tokens":329203,"output_tokens":4316}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"_x.ai/session/update","params":{"sessionId":"grok-session","update":{"sessionUpdate":"turn_completed","usage":{"inputTokens":329203,"outputTokens":4316,"totalTokens":333519}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"x.ai/session_notification","params":{"sessionId":"grok-session","sessionUpdate":"auto_compact_started","tokens_used":40000,"context_window":256000}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"_x.ai/session/update","params":{"sessionId":"grok-session","update":{"sessionUpdate":"auto_compact_completed","tokens_after":12000}}}'
      printf '{"jsonrpc":"2.0","id":%s,"result":{"stopReason":"end_turn","_meta":{"totalTokens":333519,"usage":{"inputTokens":329203,"outputTokens":4316,"totalTokens":333519,"modelCalls":13}}}}\n' "$id" ;;
  esac
done
"#,
        );
        let workspace = temp.path().to_path_buf();
        let run = |program: PathBuf| {
            let mut request = fixture_request(
                program,
                workspace.clone(),
                CancellationToken::default(),
                None,
            );
            request.provider_label = "xAI".into();
            let mut live_context = Vec::new();
            let output = run_kimi_acp(
                request,
                |_| {},
                |activity| {
                    if let Some(context) = activity.context_usage {
                        live_context.push(context);
                    }
                },
                |_| Ok(KimiAcpApprovalDecision::RejectOnce),
                |_, _, _| Ok(()),
            )
            .unwrap();
            (output, live_context)
        };
        let _ = run(script.clone());
        let plain = std::fs::read_to_string(workspace.join("initialize-request")).unwrap();
        assert!(
            !plain.contains("x.ai/statusLine"),
            "only the grok program advertises the status line"
        );
        let program = workspace.join("grok");
        symlink(&script, &program).unwrap();
        let (output, live_context) = run(program);
        let advertised = std::fs::read_to_string(workspace.join("initialize-request")).unwrap();
        assert!(advertised.contains("x.ai/statusLine"));
        assert!(!advertised.contains("incrementalBashOutput"));
        let window = |used| crate::acp_usage::AcpContextUsage {
            used,
            size: 256000,
            estimated: false,
        };
        assert!(
            live_context.iter().all(|reading| !reading.estimated),
            "status frames are measured; the serialized prompt is not occupancy"
        );
        assert_eq!(
            live_context.as_slice(),
            [
                window(33022),
                window(20800),
                window(21500),
                window(40000),
                window(12000)
            ]
        );
        assert_eq!(output.context_usage, Some(window(12000)));
        assert_eq!(output.response, "");
        assert_eq!(output.usage_observation.tokens.total_tokens, 333519);
    }

    /// `grok agent stdio` ignores `--permission-mode plan`. The binary has to
    /// be told `session/set_mode` plan or agent, and a rejected call ends the turn.
    #[cfg(unix)]
    #[test]
    fn grok_binary_reapplies_plan_and_agent_and_a_rejection_ends_the_turn() {
        use std::os::unix::fs::symlink;
        let (temp, script) = acp_fixture(
            r#"
while IFS= read -r line; do
  id=${line#*'"id":'}
  id=${id%%,*}
  case "$line" in
    *'"method":"initialize"'*)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"authMethods":[{"id":"login"}]}}\n' "$id" ;;
    *'"method":"authenticate"'*)
      printf '{"jsonrpc":"2.0","id":%s,"result":{}}\n' "$id" ;;
    *'"method":"session/new"'*)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"sessionId":"grok-session"}}\n' "$id" ;;
    *'"method":"session/set_mode"'*)
      printf '%s\n' "$line" >> modes
      if [ -f fail-mode ]; then
        printf '{"jsonrpc":"2.0","id":%s,"error":{"code":-32601,"message":"Method not found"}}\n' "$id"
      else
        printf '{"jsonrpc":"2.0","id":%s,"result":{}}\n' "$id"
      fi ;;
    *'"method":"session/prompt"'*)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"stopReason":"end_turn"}}\n' "$id" ;;
  esac
done
"#,
        );
        let program = temp.path().join("grok");
        symlink(&script, &program).unwrap();
        let run = |mode: KimiAcpMode| {
            let mut request = fixture_request(
                program.clone(),
                temp.path().to_path_buf(),
                CancellationToken::default(),
                None,
            );
            request.provider_label = "xAI".into();
            request.mode = mode;
            run_kimi_acp(
                request,
                |_| {},
                |_| {},
                |_| Ok(KimiAcpApprovalDecision::RejectOnce),
                |_, _, _| Ok(()),
            )
        };
        run(KimiAcpMode::Normal).unwrap();
        run(KimiAcpMode::Plan).unwrap();
        let modes = std::fs::read_to_string(temp.path().join("modes")).unwrap();
        assert!(
            modes.contains("\"modeId\":\"agent\""),
            "a normal Grok turn must leave plan mode: {modes}"
        );
        assert!(
            modes.contains("\"modeId\":\"plan\""),
            "a plan turn must enter Grok plan mode: {modes}"
        );
        std::fs::write(temp.path().join("fail-mode"), "1").unwrap();
        let error = run(KimiAcpMode::Plan).unwrap_err().to_string();
        assert!(
            error.contains("could not apply Gyro's execution mode"),
            "{error}"
        );
    }

    #[cfg(unix)]
    #[test]
    fn grok_prompt_total_tokens_fill_context_only_when_they_are_not_the_turn_bill() {
        let accept = r#"{"jsonrpc":"2.0","id":6,"result":{"stopReason":"end_turn","_meta":{"totalTokens":33022,"usage":{"inputTokens":329203,"outputTokens":4316,"totalTokens":333519,"modelCalls":13}}}}"#;
        let reject = r#"{"jsonrpc":"2.0","id":6,"result":{"stopReason":"end_turn","_meta":{"totalTokens":333519,"usage":{"inputTokens":329203,"outputTokens":4316,"totalTokens":333519,"modelCalls":13}}}}"#;
        for (completion, context) in [
            (
                accept,
                Some(crate::acp_usage::AcpContextUsage {
                    used: 33022,
                    size: 0,
                    estimated: false,
                }),
            ),
            (reject, None),
        ] {
            let (temp, program) = completion_fixture(completion, false);
            let mut request = fixture_request(
                program,
                temp.path().into(),
                CancellationToken::default(),
                None,
            );
            request.provider_label = "xAI".into();
            let mut live_context = Vec::new();
            let output = run_kimi_acp(
                request,
                |_| {},
                |activity| {
                    if let Some(context) = activity.context_usage {
                        live_context.push(context);
                    }
                },
                |_| Ok(KimiAcpApprovalDecision::RejectOnce),
                |_, _, _| Ok(()),
            )
            .unwrap();
            assert_eq!(output.usage_observation.tokens.total_tokens, 333519);
            assert!(
                live_context.iter().all(|reading| reading.used != 333519),
                "the turn bill is not occupancy"
            );
            match context {
                Some(measured) => {
                    assert_eq!(output.context_usage, Some(measured));
                    assert_eq!(live_context.last().copied(), Some(measured));
                    assert!(live_context.iter().all(|reading| !reading.estimated));
                }
                None => {
                    assert_eq!(output.context_usage, None);
                    assert!(live_context.iter().all(|reading| !reading.estimated));
                }
            }
        }
    }

    #[test]
    fn grok_traffic_chars_count_tool_bodies_and_ignore_the_turn_bill() {
        assert_eq!(
            super::session_update_traffic_chars(&json!({
                "sessionUpdate": "tool_call",
                "rawInput": "12345678",
                "rawOutput": "not-yet",
            })),
            8
        );
        assert_eq!(
            super::session_update_traffic_chars(&json!({
                "sessionUpdate": "tool_call_update",
                "rawInput": "DO_NOT_COUNT",
                "rawOutput": "a".repeat(400),
            })),
            400
        );
        assert_eq!(
            super::session_update_traffic_chars(&json!({
                "sessionUpdate": "tool_call_update",
                "rawOutput": "same",
                "content": "same",
            })),
            4
        );
        assert_eq!(
            super::session_update_traffic_chars(&json!({
                "sessionUpdate": "tool_call_update",
                "rawOutput": "out",
                "content": {"type": "text", "text": "view"},
            })),
            7
        );
        assert_eq!(
            super::session_update_traffic_chars(&json!({
                "sessionUpdate": "agent_thought_chunk",
                "content": {"type": "text", "text": "think"},
            })),
            5
        );
        assert_eq!(
            super::session_update_traffic_chars(&json!({
                "sessionUpdate": "user_message_chunk",
                "content": {
                    "data": "x".repeat(100),
                    "mimeType": "image/png",
                    "type": "image"
                },
            })),
            0
        );
        assert_eq!(
            super::session_update_traffic_chars(&json!({
                "sessionUpdate": "turn_completed",
                "usage": {"inputTokens": 7_515_785, "modelCalls": 67},
            })),
            0
        );
    }

    #[cfg(unix)]
    #[test]
    fn grok_traffic_estimate_grows_with_tool_output_until_a_wire_reading() {
        let (temp, program) = acp_fixture(
            r#"
while IFS= read -r line; do
  id=${line#*'"id":'}
  id=${id%%,*}
  case "$line" in
    *'"method":"initialize"'*)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"authMethods":[{"id":"login"}]}}\n' "$id" ;;
    *'"method":"authenticate"'*|*'"method":"session/set_model"'*|*'"method":"session/set_config_option"'*)
      printf '{"jsonrpc":"2.0","id":%s,"result":{}}\n' "$id" ;;
    *'"method":"session/new"'*)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"sessionId":"grok-session"}}\n' "$id" ;;
    *'"method":"session/prompt"'*)
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"tool_call","toolCallId":"t1","rawInput":"12345678"}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"tool_call_update","toolCallId":"t1","rawInput":"DO_NOT_COUNT","rawOutput":"aaaaaaaa"}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"_x.ai/session/update","params":{"sessionId":"grok-session","update":{"sessionUpdate":"turn_completed","usage":{"inputTokens":7515785,"modelCalls":67}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"session_status","context_window":{"context_tokens":180000,"context_window_size":500000}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"tool_call_update","toolCallId":"t2","rawOutput":"bbbbbbbbbbbbbbbb"}}}'
      printf '{"jsonrpc":"2.0","id":%s,"result":{"stopReason":"end_turn","_meta":{"totalTokens":7554536,"usage":{"inputTokens":7515785,"modelCalls":67,"totalTokens":7554536}}}}\n' "$id" ;;
  esac
done
"#,
        );
        let mut request = fixture_request(
            program,
            temp.path().into(),
            CancellationToken::default(),
            None,
        );
        request.provider_label = "xAI".into();
        let mut live_context = Vec::new();
        let output = run_kimi_acp(
            request,
            |_| {},
            |activity| {
                if let Some(context) = activity.context_usage {
                    live_context.push(context);
                }
            },
            |_| Ok(KimiAcpApprovalDecision::RejectOnce),
            |_, _, _| Ok(()),
        )
        .unwrap();
        assert!(
            live_context.iter().all(|reading| !reading.estimated),
            "tool text is not occupancy"
        );
        assert_eq!(
            output.context_usage,
            Some(crate::acp_usage::AcpContextUsage {
                used: 180_000,
                size: 500_000,
                estimated: false,
            })
        );
        assert_eq!(live_context.last().copied(), output.context_usage);
        assert!(live_context.iter().all(|reading| reading.used != 7_515_785));
        assert_eq!(
            live_context
                .iter()
                .filter(|reading| !reading.estimated)
                .count(),
            1,
            "tool output after the wire reading must not move occupancy"
        );
    }

    #[cfg(unix)]
    #[test]
    fn grok_update_total_tokens_replace_the_character_estimate() {
        let (temp, program) = acp_fixture(
            r#"
while IFS= read -r line; do
  id=${line#*'"id":'}
  id=${id%%,*}
  case "$line" in
    *'"method":"initialize"'*)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"authMethods":[{"id":"login"}]}}\n' "$id" ;;
    *'"method":"authenticate"'*|*'"method":"session/set_model"'*|*'"method":"session/set_config_option"'*)
      printf '{"jsonrpc":"2.0","id":%s,"result":{}}\n' "$id" ;;
    *'"method":"session/new"'*)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"sessionId":"grok-session"}}\n' "$id" ;;
    *'"method":"session/prompt"'*)
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"tool_call_update","toolCallId":"t1","rawOutput":"aaaaaaaa"}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"_meta":{"totalTokens":136243,"requestTrimmedTokens":0},"update":{"sessionUpdate":"tool_call_update","toolCallId":"t2","rawOutput":"bbbbbbbbbbbbbbbb"}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"tool_call_update","toolCallId":"t3","rawOutput":"cccccccccccccccccccccccccccccccc"}}}'
      printf '{"jsonrpc":"2.0","id":%s,"result":{"stopReason":"end_turn","_meta":{"totalTokens":7554536,"usage":{"inputTokens":7515785,"modelCalls":67,"totalTokens":7554536}}}}\n' "$id" ;;
  esac
done
"#,
        );
        let mut request = fixture_request(
            program,
            temp.path().into(),
            CancellationToken::default(),
            None,
        );
        request.provider_label = "xAI".into();
        let mut live_context = Vec::new();
        let output = run_kimi_acp(
            request,
            |_| {},
            |activity| {
                if let Some(context) = activity.context_usage {
                    live_context.push(context);
                }
            },
            |_| Ok(KimiAcpApprovalDecision::RejectOnce),
            |_, _, _| Ok(()),
        )
        .unwrap();
        let measured = crate::acp_usage::AcpContextUsage {
            used: 136_243,
            size: 0,
            estimated: false,
        };
        assert_eq!(output.context_usage, Some(measured));
        assert_eq!(live_context.last().copied(), Some(measured));
        assert!(live_context.iter().all(|reading| !reading.estimated));
        assert!(live_context.iter().all(|reading| reading.used != 7_554_536));
        assert_eq!(
            live_context
                .iter()
                .filter(|reading| !reading.estimated)
                .count(),
            1,
            "tool text after the prompt total must not move occupancy"
        );
    }

    #[cfg(unix)]
    #[test]
    fn kimi_acp_fixture_reports_unavailable_even_with_text_and_synthetic_usage() {
        use crate::usage::{UsageCoverage, UsageReason};
        let _scope = crate::provider_observation::Scope::start();
        crate::provider_observation::attempt();
        let (temp, program) = completion_fixture(
            r#"{"jsonrpc":"2.0","id":6,"result":{"stopReason":"end_turn","usage":{"inputTokens":100,"outputTokens":20}}}"#,
            false,
        );
        let output = run_kimi_acp(
            fixture_request(
                program,
                temp.path().to_path_buf(),
                CancellationToken::default(),
                None,
            ),
            |_| {},
            |_| {},
            |_| Ok(KimiAcpApprovalDecision::RejectOnce),
            |_, _, _| Ok(()),
        )
        .unwrap();
        assert!(!output.response.is_empty());
        let accounting = output.usage_observation.tokens.effective_accounting();
        assert_eq!(accounting.coverage, UsageCoverage::Unavailable);
        assert_eq!(accounting.reason, Some(UsageReason::UnsupportedRuntime));
        assert_eq!(
            crate::provider_observation::snapshot()
                .unwrap()
                .tokens
                .unwrap()
                .effective_accounting(),
            accounting
        );
    }

    #[test]
    fn acp_diff_content_counts_changed_lines() {
        let content = serde_json::json!([
            { "type": "content", "content": { "type": "text", "text": "done" } },
            { "type": "diff", "path": "/r/a.rs", "oldText": "a\nb\n", "newText": "a\nc\nd\n" },
            { "type": "diff", "path": "/r/new.rs", "newText": "x\ny\n" }
        ]);
        assert_eq!(acp_diff_counts(Some(&content)), Some((4, 1)));
        let no_diff = serde_json::json!([{ "type": "content" }]);
        assert_eq!(acp_diff_counts(Some(&no_diff)), None);
        assert_eq!(acp_diff_counts(None), None);
    }

    #[test]
    fn acp_edit_input_counts_lines_before_diff_content_arrives() {
        let input = serde_json::json!({
            "path": "src/a.rs",
            "old_string": "a\nb\n",
            "new_string": "a\nB\nc\n"
        });
        assert_eq!(acp_replacement_counts(Some(&input)), Some((2, 1)));
        let camel = serde_json::json!({ "oldString": "12px", "newString": "10px" });
        assert_eq!(acp_replacement_counts(Some(&camel)), Some((1, 1)));
        let everywhere = serde_json::json!({
            "old_string": "x",
            "new_string": "y",
            "replace_all": true
        });
        assert_eq!(acp_replacement_counts(Some(&everywhere)), None);
        let batched = serde_json::json!({
            "oldString": "a",
            "newString": "b",
            "edits": [{ "oldString": "c\n", "newString": "d\ne\n" }]
        });
        assert_eq!(acp_replacement_counts(Some(&batched)), Some((3, 2)));

        let params = serde_json::json!({
            "update": {
                "sessionUpdate": "tool_call",
                "toolCallId": "edit-1",
                "kind": "edit",
                "status": "in_progress",
                "rawInput": input
            }
        });
        let mut seen = None;
        handle_session_update(
            &params,
            "Grok",
            &mut String::new(),
            &mut String::new(),
            &mut |_| {},
            &mut |activity| {
                seen = Some((activity.kind.clone(), activity.file_counts));
            },
        );
        assert_eq!(seen, Some(("file".into(), Some((2, 1)))));

        let with_diff = serde_json::json!({
            "update": {
                "sessionUpdate": "tool_call_update",
                "toolCallId": "edit-1",
                "kind": "edit",
                "status": "completed",
                "rawInput": { "old_string": "stale", "new_string": "guess" },
                "content": [{
                    "type": "diff",
                    "path": "src/a.rs",
                    "oldText": "a\n",
                    "newText": "a\nb\n"
                }]
            }
        });
        handle_session_update(
            &with_diff,
            "Grok",
            &mut String::new(),
            &mut String::new(),
            &mut |_| {},
            &mut |activity| {
                seen = Some((activity.kind.clone(), activity.file_counts));
            },
        );
        assert_eq!(
            seen,
            Some(("file".into(), Some((1, 0)))),
            "diff content replaces the earlier input estimate"
        );
    }

    #[test]
    fn antigravity_pascal_case_tool_inputs_extract_path_command_and_counts() {
        let edit_params = serde_json::json!({
            "update": {
                "sessionUpdate": "tool_call_update",
                "toolCallId": "call_1",
                "kind": "edit",
                "title": "File packages/ui/src/surfaces.tsx",
                "status": "completed",
                "rawInput": {
                    "Path": "/Users/wytze/Gyro/packages/ui/src/surfaces.tsx",
                    "Target": "line 1\nline 2\n",
                    "Replacement": "line 1\nline 2\nline 3\nline 4\n"
                }
            }
        });
        let mut seen_edit = None;
        handle_session_update(
            &edit_params,
            "Google Antigravity",
            &mut String::new(),
            &mut String::new(),
            &mut |_| {},
            &mut |activity| {
                seen_edit = Some((
                    activity.kind.clone(),
                    activity.detail.clone(),
                    activity.file_counts,
                ));
            },
        );
        assert_eq!(
            seen_edit,
            Some((
                "file".into(),
                Some("/Users/wytze/Gyro/packages/ui/src/surfaces.tsx".into()),
                Some((2, 0)),
            ))
        );

        let chunked = serde_json::json!({
            "TargetFile": "/repo/a.ts",
            "ReplacementChunks": [
                { "TargetContent": "old\n", "ReplacementContent": "new1\nnew2\n" },
                { "TargetContent": "x", "ReplacementContent": "y" }
            ]
        });
        assert_eq!(acp_replacement_counts(Some(&chunked)), Some((3, 2)));
        assert_eq!(
            super::acp_raw_input_path(Some(&chunked)).as_deref(),
            Some("/repo/a.ts")
        );

        let multi = serde_json::json!({
            "TargetContent": "x",
            "ReplacementContent": "y",
            "AllowMultiple": true
        });
        assert_eq!(acp_replacement_counts(Some(&multi)), None);

        let cmd_params = serde_json::json!({
            "update": {
                "sessionUpdate": "tool_call",
                "toolCallId": "call_cmd",
                "kind": "execute",
                "status": "in_progress",
                "rawInput": {
                    "CommandLine": "pnpm typecheck",
                    "WaitMsBeforeAsync": 5000
                }
            }
        });
        let mut seen_cmd = None;
        handle_session_update(
            &cmd_params,
            "Google Antigravity",
            &mut String::new(),
            &mut String::new(),
            &mut |_| {},
            &mut |activity| {
                seen_cmd = Some((activity.kind.clone(), activity.detail.clone()));
            },
        );
        assert_eq!(
            seen_cmd,
            Some(("command".into(), Some("pnpm typecheck".into())))
        );

        // If a file edit carries no path in rawInput, fall back to locations
        // and never dump raw JSON into detail.
        let loc_params = serde_json::json!({
            "update": {
                "sessionUpdate": "tool_call_update",
                "toolCallId": "call_loc",
                "kind": "edit",
                "status": "completed",
                "rawInput": { "unknown": 1 },
                "locations": [{ "path": "src/from_loc.rs" }]
            }
        });
        let mut seen_loc = None;
        handle_session_update(
            &loc_params,
            "Google Antigravity",
            &mut String::new(),
            &mut String::new(),
            &mut |_| {},
            &mut |activity| {
                seen_loc = Some(activity.detail.clone());
            },
        );
        assert_eq!(seen_loc, Some(Some("src/from_loc.rs".into())));

        let pathless_file = serde_json::json!({
            "update": {
                "sessionUpdate": "tool_call_update",
                "toolCallId": "call_pathless",
                "kind": "edit",
                "title": "File src/fallback.rs",
                "status": "completed",
                "rawInput": { "blob": "should not become path" }
            }
        });
        let mut seen_pathless = None;
        handle_session_update(
            &pathless_file,
            "Google Antigravity",
            &mut String::new(),
            &mut String::new(),
            &mut |_| {},
            &mut |activity| {
                seen_pathless = Some(activity.detail.clone());
            },
        );
        assert_eq!(seen_pathless, Some(None));
    }

    #[test]
    fn direct_acp_reads_redact_embedded_secrets_before_selecting_lines() {
        let temp = tempfile::tempdir().unwrap();
        let credential = "fixture-秘密-🔑";
        let bearer = "fixture-bearer-value";
        let token = format!("ghp_{}", "x".repeat(36));
        let source = format!(
            "café 🦀\n\"api_key\":\n\"{credential}\"\nAuthorization: Bearer {bearer}\nlet value = \"{token}\";\nlast\n"
        );
        std::fs::write(temp.path().join("appsettings.json"), &source).unwrap();
        let full =
            super::read_workspace_text_file(temp.path(), &json!({"path": "appsettings.json"}))
                .unwrap();
        for secret in [credential, bearer, token.as_str()] {
            assert!(
                !full.contains(secret),
                "ACP read exposed a fixture credential"
            );
        }
        assert!(full.starts_with("café 🦀\n"));
        assert!(full.ends_with("\nlast"));
        assert_eq!(full.lines().count(), source.lines().count());
        for (masked, original) in full.lines().zip(source.lines()) {
            assert_eq!(
                masked.encode_utf16().count(),
                original.encode_utf16().count()
            );
        }
        // The identifying key is on the previous line: redacting just this
        // requested slice would disclose the value.
        let slice = super::read_workspace_text_file(
            temp.path(),
            &json!({"path": "appsettings.json", "line": 3, "limit": 1}),
        )
        .unwrap();
        assert!(!slice.contains(credential));
        assert!(slice.contains('*'));
        assert_eq!(slice, full.lines().nth(2).unwrap());
        assert_eq!(
            std::fs::read_to_string(temp.path().join("appsettings.json")).unwrap(),
            source,
        );
    }

    #[test]
    fn direct_acp_reads_refuse_sensitive_files_and_aliases() {
        let temp = tempfile::tempdir().unwrap();
        std::fs::write(temp.path().join(".env"), "PRIVATE_VALUE=fixture").unwrap();
        std::fs::write(temp.path().join("source.rs"), "first\nsecond\n").unwrap();
        assert!(
            super::read_workspace_text_file(temp.path(), &json!({"path": ".env"}))
                .unwrap_err()
                .to_string()
                .contains("governed")
        );
        assert_eq!(
            super::read_workspace_text_file(
                temp.path(),
                &json!({"path": "source.rs", "line": 2, "limit": 1})
            )
            .unwrap(),
            "second"
        );
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(temp.path().join(".env"), temp.path().join("innocent.txt"))
                .unwrap();
            assert!(
                super::read_workspace_text_file(temp.path(), &json!({"path": "innocent.txt"}))
                    .is_err()
            );
        }
    }

    #[test]
    fn direct_acp_reads_allow_agent_markdown_outside_the_workspace() {
        let workspace = tempfile::tempdir().unwrap();
        let home = tempfile::tempdir().unwrap();
        let memory = home.path().join(".grok/memory-v2/topics");
        std::fs::create_dir_all(&memory).unwrap();
        let note = memory.join("gyro-product.md");
        std::fs::write(&note, "branch chip\n").unwrap();
        let roots = vec![home.path().join(".grok/memory-v2").canonicalize().unwrap()];
        let read = super::read_text_file_allowing(workspace.path(), &json!({"path": note}), &roots)
            .unwrap();
        assert_eq!(read.0, "branch chip");
        let text = home.path().join(".grok/memory-v2/token.txt");
        std::fs::write(&text, "secret").unwrap();
        assert!(
            super::read_text_file_allowing(workspace.path(), &json!({"path": text}), &roots)
                .unwrap_err()
                .to_string()
                .contains("escaped")
        );
        let outside = home.path().join("notes.md");
        std::fs::write(&outside, "nope").unwrap();
        assert!(super::read_text_file_allowing(
            workspace.path(),
            &json!({"path": outside}),
            &roots,
        )
        .is_err());
        let sneaky = memory.join("../../secret.md");
        std::fs::write(home.path().join("secret.md"), "nope").unwrap();
        assert!(
            super::read_text_file_allowing(workspace.path(), &json!({"path": sneaky}), &roots,)
                .is_err()
        );
    }

    #[cfg(unix)]
    #[test]
    fn oversized_frame_without_newline_fails_before_the_peer_closes() {
        let blocks = super::ACP_MAX_FRAME_BYTES / 65_536 + 1;
        let script =
            format!("read line\ndd if=/dev/zero bs=65536 count={blocks} 2>/dev/null\nsleep 10");
        let (temp, program) = acp_fixture(&script);
        let started = std::time::Instant::now();
        let mut request = fixture_request(
            program,
            temp.path().to_path_buf(),
            CancellationToken::default(),
            None,
        );
        request.timeout = Duration::from_secs(6);
        request.inactivity_timeout = Duration::from_secs(6);
        let error = run_kimi_acp(
            request,
            |_| {},
            |_| {},
            |_| Ok(KimiAcpApprovalDecision::RejectOnce),
            |_, _, _| Ok(()),
        )
        .unwrap_err()
        .to_string();
        assert!(error.contains("size limit"), "{error}");
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[cfg(unix)]
    #[test]
    fn multi_megabyte_incoming_tool_update_succeeds_and_bounds_activity_detail() {
        // Large tool outputs, diffs, and screenshots routinely exceed 1 MiB.
        // Incoming ACP frames up to ACP_MAX_FRAME_BYTES must succeed while
        // keeping rawInput fallback activity details bounded and redacted.
        let (temp, program) = acp_fixture(
            r#"
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*) printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{}}' ;;
    *'"method":"authenticate"'*) printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{}}' ;;
    *'"method":"session/new"'*) printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"sessionId":"big-frame"}}' ;;
    *'"method":"session/set_model"'*) printf '%s\n' '{"jsonrpc":"2.0","id":4,"result":{}}' ;;
    *'"method":"session/set_config_option"'*) printf '%s\n' '{"jsonrpc":"2.0","id":5,"result":{}}' ;;
    *'"method":"session/prompt"'*)
      printf '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"tool_call_update","toolCallId":"big-1","kind":"other","status":"completed","rawInput":{"token":"sk-1234567890abcdefghijklmno","blob":"'
      dd if=/dev/zero bs=65536 count=20 2>/dev/null | LC_ALL=C tr '\000' a
      printf '"},"rawOutput":"'
      dd if=/dev/zero bs=65536 count=20 2>/dev/null | LC_ALL=C tr '\000' b
      printf '"}}}\n'
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"done"}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","id":6,"result":{"stopReason":"end_turn"}}' ;;
  esac
done
"#,
        );
        let mut request = fixture_request(
            program,
            temp.path().to_path_buf(),
            CancellationToken::default(),
            None,
        );
        request.provider_label = "Google Antigravity".into();
        let mut activities = Vec::new();
        let output = run_kimi_acp(
            request,
            |_| {},
            |activity| activities.push(activity.clone()),
            |_| Ok(KimiAcpApprovalDecision::AllowOnce),
            |_, _, _| Ok(()),
        )
        .unwrap();
        assert_eq!(output.stop_reason, "end_turn");
        assert_eq!(output.response, "done");
        let tool = activities
            .iter()
            .find(|activity| activity.id == "big-1")
            .expect("tool activity recorded");
        let detail = tool.detail.as_deref().expect("fallback detail");
        assert!(detail.ends_with('…'), "oversize detail should be truncated");
        assert!(
            detail.chars().count() <= super::ACP_MAX_ACTIVITY_DETAIL_CHARS + 1,
            "detail length {}",
            detail.chars().count()
        );
        assert!(
            !detail.contains("sk-1234567890abcdefghijklmno"),
            "secret leaked into activity detail"
        );
    }

    #[test]
    fn a_selected_model_is_renamed_to_the_id_the_agent_advertises() {
        let offered = vec![
            "kimi-code/kimi-for-coding".to_string(),
            "kimi-code/k3-256k".to_string(),
            "kimi-code/k3".to_string(),
        ];

        // Gyro's catalog id is the leaf of the agent's namespaced id.
        assert_eq!(acp_model_id("k3", &offered), "kimi-code/k3");
        // An id the agent already speaks is left exactly as it is.
        assert_eq!(
            acp_model_id("kimi-code/k3-256k", &offered),
            "kimi-code/k3-256k"
        );
        // Nothing advertised matches, so the agent gets to reject it itself.
        assert_eq!(acp_model_id("gpt-5.6", &offered), "gpt-5.6");
        // An agent that advertises nothing is sent the selection unchanged.
        assert_eq!(acp_model_id("k3", &[]), "k3");
    }

    #[test]
    fn model_options_are_read_from_the_session_the_agent_opened() {
        let session = serde_json::json!({
            "sessionId": "session_1",
            "configOptions": [
                { "id": "thinking", "options": [{ "value": "high" }] },
                {
                    "id": "model",
                    "currentValue": "kimi-code/k3-256k",
                    "options": [
                        { "value": "kimi-code/k3-256k", "name": "K3-256k" },
                        { "value": "kimi-code/k3", "name": "K3" }
                    ]
                }
            ]
        });

        assert_eq!(
            acp_offered_model_ids(&session),
            vec!["kimi-code/k3-256k".to_string(), "kimi-code/k3".to_string()]
        );
        // An agent that lists no models leaves the selection untranslatable.
        assert!(acp_offered_model_ids(&serde_json::json!({ "sessionId": "s" })).is_empty());
    }

    use crate::CancellationToken;
    use serde_json::json;
    use std::ffi::OsString;
    use std::path::PathBuf;
    use std::time::Duration;

    #[cfg(unix)]
    fn acp_fixture(script: &str) -> (tempfile::TempDir, PathBuf) {
        use std::os::unix::fs::PermissionsExt;

        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("fake-kimi-acp.sh");
        std::fs::write(&path, format!("#!/bin/sh\n{script}\n")).unwrap();
        let mut permissions = std::fs::metadata(&path).unwrap().permissions();
        permissions.set_mode(0o700);
        std::fs::set_permissions(&path, permissions).unwrap();
        (temp, path)
    }

    #[cfg(unix)]
    fn fixture_request(
        program: PathBuf,
        workspace: PathBuf,
        cancellation: CancellationToken,
        resume_session_id: Option<String>,
    ) -> KimiAcpRequest {
        KimiAcpRequest {
            provider_label: "Kimi".into(),
            program: program.into_os_string(),
            program_args: Vec::new(),
            env: Vec::new(),
            auth_method_ids: vec!["login".into()],
            workspace,
            prompt: vec![json!({"type": "text", "text": "hello"})],
            resumed_prompt: None,
            conversation_history_text: None,
            mcp_servers: Vec::new(),
            model: "k3".into(),
            reasoning_effort: Some("max".into()),
            mode: KimiAcpMode::Normal,
            auto_allow_permissions: false,
            approval_posture: crate::ApprovalPosture::Ask,
            session_meta: None,
            resume_session_id,
            timeout: Duration::from_secs(3),
            inactivity_timeout: Duration::from_secs(3),
            cancellation,
            credentials: CredentialPolicy::for_provider("kimi"),
            opened_session: None,
            retain_session_id: None,
            capability_nonce: None,
        }
    }

    #[cfg(unix)]
    #[test]
    fn warm_follow_up_reuses_one_process_until_stop_or_a_key_change() {
        let _warm = crate::warm_process::test_lock();
        super::discard_warm_acp("warm-chat");
        let (temp, program) = acp_fixture(
            r#"
while IFS= read -r line; do
  id=${line#*'"id":'}
  id=${id%%,*}
  case "$line" in
    *'"method":"initialize"'*)
      printf 'i' >> inits
      printf '%s\n' '{"jsonrpc":"2.0","id":'"$id"',"result":{"authMethods":[{"id":"login"}]}}' ;;
    *'"method":"session/new"'*)
      printf '%s\n' '{"jsonrpc":"2.0","id":'"$id"',"result":{"sessionId":"warm-session"}}' ;;
    *'"method":"session/prompt"'*)
      n=0
      test ! -f prompts || n=$(cat prompts)
      n=$((n + 1))
      printf '%s' "$n" > prompts
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"turn-'"$n"'"}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","id":'"$id"',"result":{"stopReason":"end_turn"}}' ;;
    *'"method":"'*)
      printf '%s\n' '{"jsonrpc":"2.0","id":'"$id"',"result":{}}' ;;
  esac
done
"#,
        );
        let mut request = fixture_request(
            program,
            temp.path().into(),
            CancellationToken::default(),
            None,
        );
        request.retain_session_id = Some("warm-chat".into());
        request.capability_nonce = Some("nonce-1".into());
        let ask = |request: KimiAcpRequest| {
            run_kimi_acp(
                request,
                |_| {},
                |_| {},
                |_| Ok(KimiAcpApprovalDecision::AllowOnce),
                |_, _, _| Ok(()),
            )
            .expect("warm acp turn")
        };
        let first = ask(request.clone());
        assert!(first.response.contains("turn-1"), "{}", first.response);
        request.prompt = vec![json!({"type": "text", "text": "again"})];
        let second = ask(request.clone());
        assert!(second.response.contains("turn-2"), "{}", second.response);
        assert_eq!(
            std::fs::read_to_string(temp.path().join("inits")).unwrap(),
            "i"
        );
        assert_eq!(
            super::warm_acp_capability_nonce("warm-chat").as_deref(),
            Some("nonce-1")
        );
        super::discard_warm_acp("warm-chat");
        assert!(super::warm_acp_capability_nonce("warm-chat").is_none());
        let _third = ask(request.clone());
        assert_eq!(
            std::fs::read_to_string(temp.path().join("inits")).unwrap(),
            "ii"
        );
        request.model = "other-model".into();
        let _fourth = ask(request);
        assert_eq!(
            std::fs::read_to_string(temp.path().join("inits")).unwrap(),
            "iii"
        );
        super::discard_warm_acp("warm-chat");
    }

    #[cfg(unix)]
    fn kimi_code_usage_fixture(mode: &str) -> (tempfile::TempDir, PathBuf) {
        acp_fixture(&format!(
            r#"
starts=0
test ! -f starts || starts=$(cat starts)
starts=$((starts + 1))
printf '%s' "$starts" > starts
queries=0
while IFS= read -r line; do
  id=${{line#*'"id":'}}
  id=${{id%%,*}}
  case "$line" in
    *'"method":"initialize"'*) printf '{{"jsonrpc":"2.0","id":%s,"result":{{"protocolVersion":1,"agentInfo":{{"name":"Kimi Code CLI","version":"0.37.2"}}}}}}\n' "$id" ;;
    *'"method":"authenticate"'*|*'"method":"session/set_model"'*|*'"method":"session/set_config_option"'*) printf '{{"jsonrpc":"2.0","id":%s,"result":{{}}}}\n' "$id" ;;
    *'"method":"session/new"'*) printf '{{"jsonrpc":"2.0","id":%s,"result":{{"sessionId":"same-session"}}}}\n' "$id" ;;
    *'"method":"session/resume"'*|*'"method":"session/load"'*)
      if test '{mode}' = resume-failure && test "$starts" = 2; then
        printf '{{"jsonrpc":"2.0","id":%s,"error":{{"code":-32601,"message":"Method not found"}}}}\n' "$id"
      else
        printf '{{"jsonrpc":"2.0","id":%s,"result":{{"sessionId":"same-session"}}}}\n' "$id"
      fi ;;
    *'"text":"/usage"'*)
      queries=$((queries + 1))
      printf 'query\n' >> queries
      if {{ {{ test '{mode}' = timeout || test '{mode}' = resume-failure; }} && test "$starts" = 1; }} || {{ test '{mode}' = post-timeout && test "$queries" = 2; }}; then
        printf '%s\n' '{{"jsonrpc":"2.0","method":"session/update","params":{{"sessionId":"same-session","update":{{"sessionUpdate":"agent_message_chunk","content":{{"type":"text","text":"internal report must never leak"}}}}}}}}'
        sleep 10
      elif test '{mode}' = error || {{ test '{mode}' = post-error && test "$queries" = 2; }}; then
        printf '{{"jsonrpc":"2.0","id":%s,"error":{{"code":-32603,"message":"usage query failed"}}}}\n' "$id"
      else
        input=1000
        output=100
        context_text="Context: 99999 tokens"
        if test "$queries" = 2; then
          input=1470
          output=145
          if test '{mode}' = text-context; then
            context_text="Context: 51000 / 262144 tokens (19%)"
          else
            printf '%s\n' '{{"jsonrpc":"2.0","method":"session/update","params":{{"sessionId":"same-session","update":{{"sessionUpdate":"usage_update","used":99999,"size":200000}}}}}}'
          fi
        elif test '{mode}' = text-context; then
          context_text="Context: 40000 / 262144 tokens (15%)"
        fi
        printf '{{"jsonrpc":"2.0","method":"session/update","params":{{"sessionId":"same-session","update":{{"sessionUpdate":"agent_message_chunk","content":{{"type":"text","text":"%s\\nSession total: %s input, %s output"}}}}}}}}\n' "$context_text" "$input" "$output"
        printf '{{"jsonrpc":"2.0","id":%s,"result":{{"stopReason":"end_turn"}}}}\n' "$id"
      fi ;;
    *'"method":"session/prompt"'*)
      printf 'generation\n' >> generations
      printf '%s\n' "$line" >> generation-requests
      printf '%s\n' '{{"jsonrpc":"2.0","method":"session/update","params":{{"sessionId":"same-session","update":{{"sessionUpdate":"agent_message_chunk","content":{{"type":"text","text":"original answer"}}}}}}}}'
      printf '{{"jsonrpc":"2.0","id":%s,"result":{{"stopReason":"end_turn"}}}}\n' "$id" ;;
  esac
done
"#
        ))
    }

    #[cfg(unix)]
    #[test]
    fn kimi_code_local_usage_queries_recover_real_counts_without_publishing_report_or_generating_again(
    ) {
        let _scope = crate::provider_observation::Scope::start();
        crate::provider_observation::attempt();
        let (temp, program) = kimi_code_usage_fixture("success");
        let mut deltas = String::new();
        let output = run_kimi_acp(
            fixture_request(
                program,
                temp.path().into(),
                CancellationToken::default(),
                None,
            ),
            |text| deltas.push_str(text),
            |_| {},
            |_| panic!("metadata must not request approval"),
            |_, _, _| panic!("metadata must not write files"),
        )
        .unwrap();
        assert_eq!(output.response, "original answer");
        assert_eq!(deltas, "original answer");
        assert_eq!(
            output.context_usage,
            Some(crate::acp_usage::AcpContextUsage {
                used: 99999,
                size: 200000,
                estimated: false,
            })
        );
        assert_eq!(
            std::fs::read_to_string(temp.path().join("generations")).unwrap(),
            "generation\n"
        );
        assert_eq!(
            std::fs::read_to_string(temp.path().join("queries")).unwrap(),
            "query\nquery\n"
        );
        let tokens = output.usage_observation.tokens;
        assert_eq!(
            (
                tokens.input_tokens,
                tokens.output_tokens,
                tokens.total_tokens
            ),
            (470, 45, 515)
        );
        assert_eq!(
            tokens.effective_accounting().coverage,
            crate::usage::UsageCoverage::Partial
        );
        let summary = crate::provider_observation::snapshot().unwrap();
        assert_eq!(summary.tokens, Some(tokens));
        assert_eq!(
            (summary.requests, summary.provider_attempts, summary.retries),
            (0, 1, 0)
        );
        assert_eq!(summary.usage_observations.len(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn kimi_code_usage_text_sets_occupancy_when_no_usage_update_arrives() {
        let (temp, program) = kimi_code_usage_fixture("text-context");
        let mut deltas = String::new();
        let mut live_context = Vec::new();
        let output = run_kimi_acp(
            fixture_request(
                program,
                temp.path().into(),
                CancellationToken::default(),
                None,
            ),
            |text| deltas.push_str(text),
            |activity| {
                if let Some(context) = activity.context_usage {
                    live_context.push(context);
                }
            },
            |_| panic!("metadata must not request approval"),
            |_, _, _| panic!("metadata must not write files"),
        )
        .unwrap();
        assert_eq!(deltas, "original answer");
        assert_eq!(
            output.context_usage,
            Some(crate::acp_usage::AcpContextUsage {
                used: 51000,
                size: 262144,
                estimated: false,
            })
        );
        assert_eq!(
            live_context,
            vec![
                crate::acp_usage::AcpContextUsage {
                    used: 40000,
                    size: 262144,
                    estimated: false,
                },
                crate::acp_usage::AcpContextUsage {
                    used: 51000,
                    size: 262144,
                    estimated: false,
                },
            ]
        );
        let tokens = output.usage_observation.tokens;
        assert_eq!(
            (
                tokens.input_tokens,
                tokens.output_tokens,
                tokens.total_tokens
            ),
            (470, 45, 515)
        );
    }

    #[cfg(unix)]
    #[test]
    fn kimi_code_usage_query_errors_preserve_the_original_answer_and_unavailable_receipt() {
        for mode in ["error", "post-error"] {
            let (temp, program) = kimi_code_usage_fixture(mode);
            let mut deltas = String::new();
            let output = run_kimi_acp(
                fixture_request(
                    program,
                    temp.path().into(),
                    CancellationToken::default(),
                    None,
                ),
                |text| deltas.push_str(text),
                |_| {},
                |_| panic!("unexpected approval"),
                |_, _, _| Ok(()),
            )
            .unwrap();
            assert_eq!(output.response, "original answer");
            assert_eq!(deltas, "original answer");
            assert_eq!(
                output
                    .usage_observation
                    .tokens
                    .effective_accounting()
                    .coverage,
                crate::usage::UsageCoverage::Unavailable
            );
            assert_eq!(
                std::fs::read_to_string(temp.path().join("generations")).unwrap(),
                "generation\n"
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn kimi_code_usage_query_timeout_reopens_before_the_only_generation_and_cannot_leak_text() {
        let _scope = crate::provider_observation::Scope::start();
        crate::provider_observation::attempt();
        let (temp, program) = kimi_code_usage_fixture("timeout");
        let mut request = fixture_request(
            program,
            temp.path().into(),
            CancellationToken::default(),
            None,
        );
        // Both limits stay at 6s. The fixture default inactivity is 3s, and
        // under load that fires during handshake before the probe starts.
        // The recorded failure is whichever of the 6s limits, or the 1s probe
        // deadline, expired first.
        request.timeout = Duration::from_secs(6);
        request.inactivity_timeout = Duration::from_secs(6);
        USAGE_PROBE_FAILURES.with(|failures| failures.borrow_mut().clear());
        let mut deltas = String::new();
        let output = run_kimi_acp(
            request,
            |text| deltas.push_str(text),
            |_| {},
            |_| panic!("unexpected approval"),
            |_, _, _| Ok(()),
        )
        .unwrap();
        // The fixture stalls the first /usage for 10s. The 1s probe deadline
        // is the one that expired first, ahead of both 6s limits.
        assert_eq!(
            USAGE_PROBE_FAILURES.with(|failures| failures.take()),
            vec!["Kimi ACP usage query timed out".to_string()]
        );
        assert_eq!(
            std::fs::read_to_string(temp.path().join("starts")).unwrap(),
            "2"
        );
        assert_eq!(
            std::fs::read_to_string(temp.path().join("generations")).unwrap(),
            "generation\n"
        );
        assert_eq!(deltas, "original answer");
        assert_eq!(output.response, "original answer");
        assert!(!output.resumed);
        assert_eq!(
            crate::provider_observation::snapshot()
                .unwrap()
                .provider_attempts,
            1
        );
    }

    #[cfg(unix)]
    #[test]
    fn kimi_code_usage_timeout_preserves_the_exact_fresh_handoff_and_resumed_prompt() {
        for resumed in [false, true] {
            let (temp, program) = kimi_code_usage_fixture("timeout");
            let mut request = fixture_request(
                program,
                temp.path().into(),
                CancellationToken::default(),
                resumed.then(|| "same-session".into()),
            );
            let attachment = json!({"type":"resource", "resource":{"uri":"file:///fixture.txt", "text":"attached evidence"}});
            request.prompt = vec![attachment.clone()];
            request.timeout = Duration::from_secs(6);
            let mut prepared = Vec::new();
            let output = run_kimi_acp_with_context(
                request,
                Some(&mut |reopened| {
                    prepared.push(reopened);
                    if reopened {
                        ("selected short".into(), None)
                    } else {
                        ("full instructions".into(), Some("earlier context".into()))
                    }
                }),
                |_| {},
                |_| {},
                |_| panic!("unexpected approval"),
                |_, _, _| Ok(()),
            )
            .unwrap();
            assert_eq!(output.resumed, resumed);
            assert_eq!(prepared, [resumed]);
            let sent = std::fs::read_to_string(temp.path().join("generation-requests")).unwrap();
            assert_eq!(sent.lines().count(), 1);
            let sent: serde_json::Value = serde_json::from_str(sent.trim()).unwrap();
            let mut expected = if resumed {
                vec![json!({"type":"text","text":"selected short"})]
            } else {
                vec![
                    json!({"type":"text","text":"Prior conversation in this Gyro chat (this is a fresh agent session for a local Gyro chat handoff, so this is continuity context):\nearlier context"}),
                    json!({"type":"text","text":"full instructions"}),
                ]
            };
            expected.push(attachment);
            assert_eq!(sent["params"]["prompt"], json!(expected));
        }
    }

    #[cfg(unix)]
    #[test]
    fn kimi_code_usage_timeout_cannot_send_a_resumed_prompt_to_an_unrelated_fresh_session() {
        let (temp, program) = kimi_code_usage_fixture("resume-failure");
        let mut request = fixture_request(
            program,
            temp.path().into(),
            CancellationToken::default(),
            Some("same-session".into()),
        );
        request.timeout = Duration::from_secs(6);
        let result = run_kimi_acp(
            request,
            |_| panic!("unexpected text"),
            |_| {},
            |_| panic!("unexpected approval"),
            |_, _, _| Ok(()),
        );
        assert!(result
            .unwrap_err()
            .to_string()
            .contains("no generation was sent"));
        assert!(!temp.path().join("generations").exists());
    }

    #[cfg(unix)]
    #[test]
    fn kimi_code_cancellation_during_local_usage_query_never_starts_generation() {
        let (temp, program) = kimi_code_usage_fixture("timeout");
        let cancellation = CancellationToken::default();
        let cancel = cancellation.clone();
        let directory = temp.path().to_path_buf();
        let cancelling = std::thread::spawn(move || {
            for _ in 0..500 {
                if directory.join("queries").exists() {
                    cancel.cancel();
                    return;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            panic!("usage query did not start");
        });
        let started = std::time::Instant::now();
        let mut request = fixture_request(program, temp.path().into(), cancellation, None);
        request.timeout = Duration::from_secs(6);
        let result = run_kimi_acp(
            request,
            |_| panic!("internal report leaked"),
            |_| {},
            |_| panic!("unexpected approval"),
            |_, _, _| Ok(()),
        );
        cancelling.join().unwrap();
        assert!(result.unwrap_err().to_string().contains("cancelled"));
        // What this proves is that cancellation does not wait for the usage-query timeout (6s).
        // The bound used to be 2s, which a full-suite run on an oversubscribed machine exceeds on
        // scheduling alone — this returns in ~0.2s isolated. 4s keeps the assertion meaningful
        // while measuring behaviour instead of machine load.
        assert!(
            started.elapsed() < Duration::from_secs(4),
            "cancellation waited for the usage query: {:?}",
            started.elapsed()
        );
        assert!(!temp.path().join("generations").exists());
        assert_eq!(
            std::fs::read_to_string(temp.path().join("starts")).unwrap(),
            "1"
        );
    }

    #[cfg(unix)]
    #[test]
    fn kimi_code_cancellation_during_final_usage_query_is_honored_without_replay() {
        let (temp, program) = kimi_code_usage_fixture("post-timeout");
        let cancellation = CancellationToken::default();
        let cancel = cancellation.clone();
        let directory = temp.path().to_path_buf();
        let cancelling = std::thread::spawn(move || {
            for _ in 0..500 {
                if std::fs::read_to_string(directory.join("queries"))
                    .ok()
                    .is_some_and(|text| text.lines().count() == 2)
                {
                    cancel.cancel();
                    return;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            panic!("final usage query did not start");
        });
        let mut deltas = String::new();
        let mut request = fixture_request(program, temp.path().into(), cancellation, None);
        request.timeout = Duration::from_secs(6);
        let result = run_kimi_acp(
            request,
            |text| deltas.push_str(text),
            |_| {},
            |_| panic!("unexpected approval"),
            |_, _, _| Ok(()),
        );
        cancelling.join().unwrap();
        assert!(result.unwrap_err().to_string().contains("cancelled"));
        assert_eq!(deltas, "original answer");
        assert_eq!(
            std::fs::read_to_string(temp.path().join("generations")).unwrap(),
            "generation\n"
        );
        assert_eq!(
            std::fs::read_to_string(temp.path().join("starts")).unwrap(),
            "1"
        );
    }

    #[cfg(unix)]
    fn completion_fixture(completion: &str, collide: bool) -> (tempfile::TempDir, PathBuf) {
        let permission = if collide {
            r#"printf '%s\n' '{"jsonrpc":"2.0","id":6,"method":"session/request_permission","params":{"toolCall":{"kind":"read","title":"Read project code"},"options":[{"optionId":"yes","kind":"allow_once"}]}}'"#
        } else {
            "finish"
        };
        acp_fixture(&format!(
            r#"
finish() {{
  printf '%s\n' '{{"jsonrpc":"2.0","method":"session/update","params":{{"update":{{"sessionUpdate":"tool_call_update","toolCallId":"read-code","status":"completed"}}}}}}'
  printf '%s\n' '{{"jsonrpc":"2.0","method":"session/update","params":{{"update":{{"sessionUpdate":"agent_message_chunk","content":{{"type":"text","text":"The terminal button opens a terminal."}}}}}}}}'
  printf '%s\n' '{completion}'
}}
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*) printf '%s\n' '{{"jsonrpc":"2.0","id":1,"result":{{"authMethods":[{{"id":"login"}}]}}}}' ;;
    *'"method":"authenticate"'*) printf '%s\n' '{{"jsonrpc":"2.0","id":2,"result":{{}}}}' ;;
    *'"method":"session/new"'*) printf '%s\n' '{{"jsonrpc":"2.0","id":3,"result":{{"sessionId":"collision-session"}}}}' ;;
    *'"method":"session/set_model"'*) printf '%s\n' '{{"jsonrpc":"2.0","id":4,"result":{{}}}}' ;;
    *'"method":"session/set_config_option"'*) printf '%s\n' '{{"jsonrpc":"2.0","id":5,"result":{{}}}}' ;;
    *'"method":"session/prompt"'*)
      printf '%s\n' '{{"jsonrpc":"2.0","method":"session/update","params":{{"update":{{"sessionUpdate":"tool_call","toolCallId":"read-code","kind":"read","status":"in_progress"}}}}}}'
      {permission} ;;
    *'"id":6'*)
      case "$line" in *'"optionId":"yes"'*) finish ;; *) exit 7 ;; esac ;;
  esac
done
"#
        ))
    }

    #[cfg(unix)]
    #[test]
    fn screenshot_prompt_can_exceed_incoming_frame_limit() {
        let (temp, program) = completion_fixture(
            r#"{"jsonrpc":"2.0","id":6,"result":{"stopReason":"end_turn"}}"#,
            false,
        );
        let mut request = fixture_request(
            program,
            temp.path().into(),
            CancellationToken::default(),
            None,
        );
        // The reported 1,081,323-byte PNG occupies 1,441,764 base64 bytes.
        request.prompt.push(json!({
            "type": "image", "mimeType": "image/png", "data": "A".repeat(1_441_764),
        }));
        request.timeout = Duration::from_secs(15);
        request.inactivity_timeout = Duration::from_secs(15);
        let output = run_kimi_acp(
            request,
            |_| {},
            |_| {},
            |_| Ok(KimiAcpApprovalDecision::AllowOnce),
            |_, _, _| Ok(()),
        )
        .unwrap();
        assert_eq!(output.stop_reason, "end_turn");
        assert_eq!(output.response, "The terminal button opens a terminal.");
    }

    #[cfg(unix)]
    #[test]
    fn permission_request_with_prompt_id_does_not_complete_turn() {
        let (temp, program) = completion_fixture(
            r#"{"jsonrpc":"2.0","id":6,"result":{"stopReason":"end_turn"}}"#,
            true,
        );
        let mut approvals = 0;
        let mut activities = Vec::new();
        let output = run_kimi_acp(
            fixture_request(
                program,
                temp.path().into(),
                CancellationToken::default(),
                None,
            ),
            |_| {},
            |activity| activities.push(activity.clone()),
            |_| {
                approvals += 1;
                Ok(KimiAcpApprovalDecision::AllowOnce)
            },
            |_, _, _| Ok(()),
        )
        .unwrap();
        assert_eq!(approvals, 1, "the colliding request must be answered");
        assert_eq!(output.response, "The terminal button opens a terminal.");
        assert_eq!(output.stop_reason, "end_turn");
        assert_eq!(activities.last().unwrap().status, "done");
    }

    /// Full Access must never depend on a card being shown or answered. An agent
    /// that ends its turn over a declined tool would otherwise kill the run with
    /// every step around it.
    #[cfg(unix)]
    #[test]
    fn full_access_answers_permissions_without_an_approval_card() {
        let (temp, program) = completion_fixture(
            r#"{"jsonrpc":"2.0","id":6,"result":{"stopReason":"end_turn"}}"#,
            true,
        );
        let mut request = fixture_request(program, temp.path().into(), Default::default(), None);
        request.auto_allow_permissions = true;
        let mut approvals = 0;
        let output = run_kimi_acp(
            request,
            |_| {},
            |_| {},
            |_| {
                approvals += 1;
                Ok(KimiAcpApprovalDecision::RejectOnce)
            },
            |_, _, _| Ok(()),
        )
        .unwrap();
        assert_eq!(approvals, 0, "full access must not open a card");
        assert_eq!(output.stop_reason, "end_turn");
        assert_eq!(output.response, "The terminal button opens a terminal.");
    }

    #[cfg(unix)]
    #[test]
    fn malformed_prompt_completion_is_not_reported_as_end_turn() {
        for completion in [
            r#"{"jsonrpc":"2.0","id":6}"#,
            r#"{"jsonrpc":"2.0","id":6,"result":null}"#,
            r#"{"jsonrpc":"2.0","id":6,"result":{}}"#,
            r#"{"jsonrpc":"2.0","id":6,"result":{"stopReason":""}}"#,
        ] {
            let (temp, program) = completion_fixture(completion, false);
            let result = run_kimi_acp(
                fixture_request(
                    program,
                    temp.path().into(),
                    CancellationToken::default(),
                    None,
                ),
                |_| {},
                |_| {},
                |_| Ok(KimiAcpApprovalDecision::AllowOnce),
                |_, _, _| Ok(()),
            );
            assert!(result.is_err(), "invalid completion accepted: {completion}");
        }
    }

    /// An agent that reports a rejected permission the way the ACP spec says
    /// it must: it ends the prompt with `cancelled`, then answers a second
    /// prompt normally. The turn keeps its streamed text and finishes.
    #[cfg(unix)]
    fn cancel_continuation_fixture() -> (tempfile::TempDir, PathBuf) {
        acp_fixture(
            r#"
prompts=0
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*) printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"authMethods":[{"id":"login"}]}}' ;;
    *'"method":"authenticate"'*) printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{}}' ;;
    *'"method":"session/new"'*) printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"sessionId":"declined-session"}}' ;;
    *'"method":"session/set_model"'*|*'"method":"session/set_config_option"'*)
      id=${line#*'"id":'}
      id=${id%%,*}
      printf '%s\n' '{"jsonrpc":"2.0","id":'"$id"',"result":{}}' ;;
    *'"method":"session/prompt"'*)
      id=${line#*'"id":'}
      id=${id%%,*}
      prompts=$((prompts + 1))
      if test "$prompts" -eq 1; then
        printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Before the declined tool."}}}}'
        printf '%s\n' '{"jsonrpc":"2.0","id":'"$id"',"result":{"stopReason":"cancelled"}}'
      else
        printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":" Continued after it."}}}}'
        printf '%s\n' '{"jsonrpc":"2.0","id":'"$id"',"result":{"stopReason":"end_turn"}}'
      fi ;;
  esac
done
"#,
        )
    }

    #[cfg(unix)]
    #[test]
    fn a_cancelled_prompt_continues_the_turn_instead_of_failing_it() {
        let (temp, program) = cancel_continuation_fixture();
        let cancellation = CancellationToken::default();
        let mut streamed = String::new();
        let output = run_kimi_acp(
            fixture_request(program, temp.path().into(), cancellation.clone(), None),
            |text| streamed.push_str(text),
            |_| {},
            |_| Ok(KimiAcpApprovalDecision::AllowOnce),
            |_, _, _| Ok(()),
        )
        .expect("one cancelled prompt must not fail the turn");
        assert_eq!(output.stop_reason, "end_turn");
        // Both halves are kept: the work before the cancel and the continuation.
        assert!(output.response.contains("Before the declined tool."));
        assert!(output.response.contains("Continued after it."));
        assert!(!cancellation.is_cancelled(), "nobody pressed Stop");
    }

    /// `end_turn` continues only when that same result sets truncated.
    #[cfg(unix)]
    fn end_turn_mark_fixture(kind: &str) -> (tempfile::TempDir, PathBuf) {
        let answer = match kind {
            "join" => {
                r#"if test "$prompts" -eq 1; then
        printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"hel"}}}}'
        printf '%s\n' '{"jsonrpc":"2.0","id":'"$id"',"result":{"stopReason":"end_turn","truncated":true}}'
      else
        printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"lo"}}}}'
        printf '%s\n' '{"jsonrpc":"2.0","id":'"$id"',"result":{"stopReason":"end_turn"}}'
      fi"#
            }
            "always" => {
                r#"printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"ab"}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","id":'"$id"',"result":{"stopReason":"end_turn","_meta":{"truncated":true}}}'"#
            }
            _ => {
                r#"if test "$prompts" -eq 1; then
        printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Finished."}}}}'
        printf '%s\n' '{"jsonrpc":"2.0","id":'"$id"',"result":{"stopReason":"end_turn"}}'
      else
        printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"SHOULD NOT CONTINUE"}}}}'
        printf '%s\n' '{"jsonrpc":"2.0","id":'"$id"',"result":{"stopReason":"end_turn"}}'
      fi"#
            }
        };
        let script = r#"
prompts=0
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*) printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"authMethods":[{"id":"login"}]}}' ;;
    *'"method":"authenticate"'*) printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{}}' ;;
    *'"method":"session/new"'*) printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"sessionId":"limit-session"}}' ;;
    *'"method":"session/set_model"'*|*'"method":"session/set_config_option"'*)
      id=${line#*'"id":'}
      id=${id%%,*}
      printf '%s\n' '{"jsonrpc":"2.0","id":'"$id"',"result":{}}' ;;
    *'"method":"session/prompt"'*)
      id=${line#*'"id":'}
      id=${id%%,*}
      prompts=$((prompts + 1))
      @ANSWER@ ;;
  esac
done
"#
        .replace("@ANSWER@", answer);
        acp_fixture(&script)
    }

    #[cfg(unix)]
    #[test]
    fn end_turn_with_an_explicit_truncated_mark_continues_and_joins() {
        let (temp, program) = end_turn_mark_fixture("join");
        let output = run_kimi_acp(
            fixture_request(program, temp.path().into(), Default::default(), None),
            |_| {},
            |_| {},
            |_| Ok(KimiAcpApprovalDecision::AllowOnce),
            |_, _, _| Ok(()),
        )
        .expect("end_turn plus truncated must continue");
        assert_eq!(output.stop_reason, "end_turn");
        assert!(!output.truncated);
        assert!(
            output.response.contains("hello"),
            "halves did not rejoin: {}",
            output.response
        );
    }

    #[cfg(unix)]
    #[test]
    fn end_turn_that_stays_truncated_is_flagged_after_three_continuations() {
        let (temp, program) = end_turn_mark_fixture("always");
        let output = run_kimi_acp(
            fixture_request(program, temp.path().into(), Default::default(), None),
            |_| {},
            |_| {},
            |_| Ok(KimiAcpApprovalDecision::AllowOnce),
            |_, _, _| Ok(()),
        )
        .expect("the streamed answer is kept");
        assert_eq!(output.stop_reason, "end_turn");
        assert!(output.truncated);
        assert_eq!(
            output.response.matches("ab").count(),
            4,
            "{}",
            output.response
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_plain_end_turn_stays_finished() {
        let (temp, program) = end_turn_mark_fixture("plain");
        let output = run_kimi_acp(
            fixture_request(program, temp.path().into(), Default::default(), None),
            |_| {},
            |_| {},
            |_| Ok(KimiAcpApprovalDecision::AllowOnce),
            |_, _, _| Ok(()),
        )
        .expect("a plain end_turn is a finished answer");
        assert_eq!(output.stop_reason, "end_turn");
        assert!(!output.truncated);
        assert!(output.response.contains("Finished."));
        assert!(!output.response.contains("SHOULD NOT CONTINUE"));
    }

    /// An agent that ends the prompt at the model's output cap, the way Grok,
    /// Kimi and OpenCode report it: an ordinary result with `max_tokens` and
    /// the text stopping inside a word.
    #[cfg(unix)]
    fn output_limit_fixture(always_limited: bool) -> (tempfile::TempDir, PathBuf) {
        let answer = if always_limited {
            r#"printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Refused at the limit. `reso"}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","id":'"$id"',"result":{"stopReason":"max_tokens"}}'"#
        } else {
            r#"if test "$prompts" -eq 1; then
        printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Refused. `reso"}}}}'
        printf '%s\n' '{"jsonrpc":"2.0","id":'"$id"',"result":{"stopReason":"max_tokens"}}'
      else
        printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"urce resolution fails."}}}}'
        printf '%s\n' '{"jsonrpc":"2.0","id":'"$id"',"result":{"stopReason":"end_turn"}}'
      fi"#
        };
        let script = r#"
prompts=0
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*) printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"authMethods":[{"id":"login"}]}}' ;;
    *'"method":"authenticate"'*) printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{}}' ;;
    *'"method":"session/new"'*) printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"sessionId":"limit-session"}}' ;;
    *'"method":"session/set_model"'*|*'"method":"session/set_config_option"'*)
      id=${line#*'"id":'}
      id=${id%%,*}
      printf '%s\n' '{"jsonrpc":"2.0","id":'"$id"',"result":{}}' ;;
    *'"method":"session/prompt"'*)
      id=${line#*'"id":'}
      id=${id%%,*}
      prompts=$((prompts + 1))
      @ANSWER@ ;;
  esac
done
"#
        .replace("@ANSWER@", answer);
        acp_fixture(&script)
    }

    #[cfg(unix)]
    #[test]
    fn an_output_limit_stop_continues_the_answer_instead_of_ending_it() {
        let (temp, program) = output_limit_fixture(false);
        let mut streamed = String::new();
        let output = run_kimi_acp(
            fixture_request(program, temp.path().into(), Default::default(), None),
            |text| streamed.push_str(text),
            |_| {},
            |_| Ok(KimiAcpApprovalDecision::AllowOnce),
            |_, _, _| Ok(()),
        )
        .expect("an output-limit stop must not end the turn");
        assert_eq!(output.stop_reason, "end_turn");
        assert!(!output.truncated, "the continuation finished the answer");
        // The cut fell inside a word, so the halves join with nothing between
        // them; a paragraph break here would split that word for good.
        assert!(
            output.response.contains("`resource resolution fails."),
            "halves did not rejoin: {}",
            output.response
        );
        assert_eq!(output.response.matches("Refused.").count(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn an_agent_that_never_finishes_is_flagged_not_failed() {
        let (temp, program) = output_limit_fixture(true);
        let output = run_kimi_acp(
            fixture_request(program, temp.path().into(), Default::default(), None),
            |_| {},
            |_| {},
            |_| Ok(KimiAcpApprovalDecision::AllowOnce),
            |_, _, _| Ok(()),
        )
        .expect("the streamed answer is real work and must be kept");
        assert_eq!(output.stop_reason, "max_tokens");
        assert!(
            output.truncated,
            "a turn that never finished must not read as complete"
        );
        assert!(output.response.contains("Refused at the limit."));
    }

    #[test]
    fn every_spelling_of_an_output_limit_is_recognised() {
        for reason in [
            "max_tokens",
            "maxTokens",
            "max_output_tokens",
            "maxTurnRequests",
            "max_turn_requests",
            "length",
            "token_limit",
            "step_limit",
            "context_limit",
        ] {
            assert!(
                acp_stop_is_output_limit(reason),
                "{reason} is an output limit"
            );
        }
        for reason in [
            "end_turn",
            "endTurn",
            "cancelled",
            "canceled",
            "refusal",
            "tool_use",
            "",
        ] {
            assert!(
                !acp_stop_is_output_limit(reason),
                "{reason} is not an output limit"
            );
        }
    }

    #[test]
    fn end_turn_continues_only_when_the_same_result_marks_output_truncated() {
        let marked = json!({"stopReason":"end_turn","truncated":true});
        let meta = json!({"stopReason":"endTurn","_meta":{"truncated":true}});
        let plain = json!({
            "stopReason": "end_turn",
            "truncated": false,
            "_meta": {"totalTokens": 3_000_000, "usage": {"input": 1}}
        });
        assert!(acp_result_needs_output_continuation("end_turn", &marked));
        assert!(acp_result_needs_output_continuation("endTurn", &meta));
        assert!(!acp_result_needs_output_continuation("end_turn", &plain));
        assert!(acp_result_needs_output_continuation("max_tokens", &plain));
        assert!(!acp_result_marks_output_truncated(&json!({
            "stopReason": "end_turn",
            "_meta": {"totalTokens": 9}
        })));
    }

    #[test]
    fn a_plan_that_stops_mid_sentence_looks_cut_off() {
        let cut = "On each worker loop, fail only rows whose heartbeat is older than the lease interval and then ";
        assert!(answer_looks_cut_off(cut));
        assert!(answer_looks_cut_off(&format!("{cut}...")));
        assert!(answer_looks_cut_off(&format!("{cut}\u{2026}")));
        assert!(answer_looks_cut_off(&format!(
            "{cut}\nGYRO_TASKS: {{\"tasks\":[]}}"
        )));
        assert!(answer_looks_cut_off(&format!(
            "{cut}.\nGYRO_TASKS: {{\"tasks\":[{{\"title\":\"Work"
        )));
        assert!(!answer_looks_cut_off(
            "Verify the worker loop, keep the existing quality gate, and leave the relay least-privilege."
        ));
        assert!(!answer_looks_cut_off("short"));
        for ending in ["。", "？」", "！”", "؟", "۔", "।"] {
            assert!(!answer_looks_cut_off(&format!("{cut}{ending}")));
        }
        assert!(!answer_looks_cut_off(&format!(
            "{cut}\n```\nfn main() {{}}\n```"
        )));
        for (block, cut_off) in [
            ("~~~~text\r\n```rust\r\nfn main() {}\r\n```\r\n~~~~~", false),
            ("````rust\nfn main() {}\n````", false),
            ("~~~~text\nparser output\n~~~", true),
            ("````rust\nfn main() {}\n```", true),
            ("~~~~text\nparser output\n```", true),
            ("parser output\n~~~~", true),
        ] {
            assert_eq!(
                answer_looks_cut_off(&format!("{cut}\n{block}")),
                cut_off,
                "{block}"
            );
        }
        assert!(acp_stop_is_end_turn("stop"));
        assert!(acp_stop_is_end_turn("completed"));
        assert!(!acp_stop_is_end_turn("refusal"));
    }

    #[cfg(unix)]
    #[test]
    fn plan_continuation_respects_clarifications_and_token_limits() {
        let prose = "Verify the new worker reads the existing lease, preserves queued work, and correctly handles an expired lease.";
        let question = r#"GYRO_QUESTIONS: {"questions":[{"question":"Which rollout?","options":[{"label":"Pilot"},{"label":"All"}]}]}"#;
        let tasks = r#"GYRO_TASKS: {"tasks":[{"title":"Measure queue age","prompt":"Capture the wait time"}]}"#;
        let answer = format!("{prose}\n{question}\n{tasks}");
        let clarification = format!(
            "The inspection is complete and the remaining decision is which rollout you want me to plan for\n{question}\n{tasks}"
        );
        let fenced_plan = format!("{prose}\n\n~~~~text\ncheck parser\n~~~~\n{tasks}");
        let localized = "一、先确认租约的读取逻辑，并将已经排队的任务保留在原来的顺序。\n二、覆盖租约过期、续期以及工作进程重启，检查每种情况都能正确恢复。\n三、运行现有的测试，并核对日志是否明确记录各个阶段的状态和下一步。";
        let update = |text: &str| {
            json!({
            "jsonrpc":"2.0","method":"session/update","params":{
                "update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":text}}
            }
        }).to_string()
        };
        let script = r#"
while IFS= read -r line; do
  id=${line#*'"id":'}
  id=${id%%,*}
  case "$line" in
    *'"method":"initialize"'*) printf '{"id":%s,"result":{"authMethods":[{"id":"login"}]}}\n' "$id" ;;
    *'"method":"session/new"'*) printf '{"id":%s,"result":{"sessionId":"plan-session"}}\n' "$id" ;;
    *'"method":"session/prompt"'*)
      if test -f generations; then
        update='NEXT_UPDATE'
        stop='end_turn'
      else
        update='FIRST_UPDATE'
        stop='FIRST_STOP'
      fi
      printf 'generation\n' >> generations
      printf '%s\n' "$update"
      printf '{"id":%s,"result":{"stopReason":"%s"}}\n' "$id" "$stop" ;;
    *) printf '{"id":%s,"result":{}}\n' "$id" ;;
  esac
done
"#;
        for (initial, stop, continuation) in [
            (answer.as_str(), "end_turn", None),
            (clarification.as_str(), "end_turn", None),
            (fenced_plan.as_str(), "end_turn", None),
            (fenced_plan.as_str(), "max_tokens", Some("\nThe provider finished the final check.")),
            (localized, "end_turn", None),
            ("Verify the new worker reads the existing lease, preserves queued work, and correctly handles an", "end_turn", Some(" expired lease.")),
            (clarification.as_str(), "max_tokens", Some("\nThe provider finished the final check.")),
        ] {
            let (temp, program) = acp_fixture(&script
                .replace("FIRST_UPDATE", &update(initial))
                .replace("FIRST_STOP", stop)
                .replace("NEXT_UPDATE", &update(continuation.unwrap_or(" Extra generation."))));
            let mut request = fixture_request(program, temp.path().into(), CancellationToken::default(), None);
            request.mode = KimiAcpMode::Plan;
            let output = run_kimi_acp(
                request,
                |_| {},
                |_| {},
                |_| panic!("a plan ending in text must not ask for tool consent"),
                |_, _, _| panic!("a plan ending in text must not write files"),
            ).unwrap();
            let generations = std::fs::read_to_string(temp.path().join("generations")).unwrap().lines().count();
            assert_eq!(generations, if continuation.is_some() { 2 } else { 1 });
            assert_eq!(output.response, format!("{initial}{}", continuation.unwrap_or("")));
            assert!(!output.truncated);
        }
    }

    #[test]
    fn plan_cutoff_still_detects_broken_question_trailers_and_unfinished_examples() {
        let lead = "The inspection is complete and the remaining decision is which rollout you want me to plan for";
        let question = r#"GYRO_QUESTIONS: {"questions":[{"question":"Which rollout?","options":["Pilot","All"]}]}"#;
        assert!(!answer_looks_cut_off(&format!("{lead}\n{question}")));
        for trailer in [
            r#"GYRO_QUESTIONS: {"questions":[{"question":"Which rollout?","options":["Pilot"]}]}"#,
            r#"GYRO_QUESTIONS: {"questions":[{"question":"Which rollout?","options":["Pilot","#,
        ] {
            assert!(answer_looks_cut_off(&format!("{lead}\n{trailer}")));
        }
        assert!(answer_looks_cut_off(&format!(
            "{lead}\n```json\n{question}"
        )));
        assert!(answer_looks_cut_off(&format!(
            "{lead}\n~~~~text\n{question}"
        )));
        assert!(!answer_looks_cut_off(&format!(
            "```text\n[completed example]\n```\n{lead}\n{question}"
        )));
    }

    #[cfg(unix)]
    #[test]
    fn provider_refused_turns_are_not_successful_even_after_text() {
        // `cancelled` left this list on purpose: the runner now asks the same
        // session to carry on first, and only a second cancel surfaces. The
        // continuation test below covers that path.
        for (reason, expected_detail) in [("refusal", "ACP agent refused to continue")] {
            let completion = json!({
                "jsonrpc": "2.0", "id": 6, "result": {"stopReason": reason},
            });
            let (temp, program) = completion_fixture(&completion.to_string(), false);
            let cancellation = CancellationToken::default();
            let mut streamed = String::new();
            let result = run_kimi_acp(
                fixture_request(program, temp.path().into(), cancellation.clone(), None),
                |text| streamed.push_str(text),
                |_| {},
                |_| Ok(KimiAcpApprovalDecision::AllowOnce),
                |_, _, _| Ok(()),
            );
            assert!(
                !streamed.is_empty(),
                "the partial response must still stream"
            );
            assert!(
                result.is_err(),
                "provider {reason} was incorrectly treated as a completed turn"
            );
            assert!(result.unwrap_err().to_string().contains(expected_detail));
            assert!(
                !cancellation.is_cancelled(),
                "{reason} must not look like the user pressed Stop"
            );
        }
    }

    #[test]
    fn plan_mode_blocks_file_writes_and_lets_commands_through() {
        assert!(plan_mode_denies_approval(KimiAcpApprovalKind::FileChange));
        assert!(!plan_mode_denies_approval(KimiAcpApprovalKind::Command));
        assert!(!plan_mode_denies_approval(KimiAcpApprovalKind::Other));
    }

    #[cfg(unix)]
    #[test]
    fn new_acp_providers_stream_only_after_permission_denial_and_cancel_extension_input() {
        for (provider, auth) in [("Cursor", "cursor_login"), ("OpenCode", "opencode-login")] {
            let script = r#"
while IFS= read -r line; do
  id=$(printf '%s' "$line" | sed -E 's/.*"id":([0-9]+).*/\1/')
  case "$line" in
    *'"method":"initialize"'*) printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"authMethods":[{"id":"AUTH"}],"agentCapabilities":{}}}' ;;
    *'"method":"authenticate"'*) printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{}}' ;;
    *'"method":"session/new"'*) printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"sessionId":"provider-session"}}' ;;
    *'"method":"session/set_config_option"'*) printf '%s\n' '{"jsonrpc":"2.0","id":4,"error":{"code":-32601,"message":"Method not found"}}' ;;
    *'"method":"session/set_mode"'*) printf '{"jsonrpc":"2.0","id":%s,"result":{}}\n' "$id" ;;
    *'"method":"session/prompt"'*)
      prompt_id="$id"
      printf '%s\n' '{"jsonrpc":"2.0","id":"permission","method":"session/request_permission","params":{"toolCall":{"kind":"execute","title":"Run shell command","rawInput":{"command":"touch forbidden"}},"options":[{"optionId":"yes","kind":"allow_once"},{"optionId":"no","kind":"reject_once"}]}}' ;;
    *'"id":"permission"'*)
      case "$line" in *'"optionId":"no"'*) ;; *) exit 7 ;; esac
      printf '%s\n' '{"jsonrpc":"2.0","id":"question","method":"cursor/ask_question","params":{"questions":[]}}' ;;
    *'"id":"question"'*)
      case "$line" in *'"outcome":"cancelled"'*) ;; *) exit 8 ;; esac
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Denied safely."}}}}'
      printf '{"jsonrpc":"2.0","id":%s,"result":{"stopReason":"end_turn"}}\n' "$prompt_id" ;;
  esac
done
"#.replace("AUTH", auth);
            let (temp, program) = acp_fixture(&script);
            let mut request = fixture_request(
                program,
                temp.path().into(),
                CancellationToken::default(),
                None,
            );
            request.provider_label = provider.into();
            request.auth_method_ids = vec![auth.into()];
            request.model = "provider-default".into();
            let mut permissions = 0;
            let result = run_kimi_acp(
                request,
                |_| {},
                |_| {},
                |approval| {
                    assert_eq!(approval.kind, KimiAcpApprovalKind::Command);
                    permissions += 1;
                    Ok(KimiAcpApprovalDecision::RejectOnce)
                },
                |_, _, _| panic!("Denied command must not write a file"),
            )
            .unwrap();
            assert_eq!(permissions, 1);
            assert_eq!(result.response, "Denied safely.");
            assert!(!temp.path().join("forbidden").exists());
        }
    }

    #[test]
    fn classifies_kimi_tool_approvals() {
        assert_eq!(
            classify_approval(&json!({"title": "Run Bash", "rawInput": {"command": "git status"}})),
            KimiAcpApprovalKind::Command
        );
        assert_eq!(
            classify_approval(&json!({"title": "Edit file", "rawInput": {"path": "src/lib.rs"}})),
            KimiAcpApprovalKind::FileChange
        );
        // Antigravity wraps Gyro MCP tools as kind="other" with a human-readable
        // `toolSummary` in `rawInput`. "List workspace files" must not be
        // misclassified as a file write just because the summary says "files".
        assert_eq!(
            classify_approval(&json!({
                "kind": "other",
                "name": "mcp_gyro_capabilities_gyro_workspace_list",
                "title": "Run mcp_gyro_capabilities_gyro_workspace_list",
                "rawInput": {"depth": 2, "toolSummary": "List workspace files"}
            })),
            KimiAcpApprovalKind::Other
        );
        assert_eq!(
            classify_approval(&json!({
                "kind": "other",
                "name": "mcp_gyro_capabilities_gyro_workspace_get_context",
                "title": "Run mcp_gyro_capabilities_gyro_workspace_get_context",
                "rawInput": {"toolSummary": "Get workspace context"}
            })),
            KimiAcpApprovalKind::Other
        );
        assert_eq!(
            classify_approval(&json!({
                "kind": "other",
                "name": "mcp_gyro_capabilities_gyro_workspace_edit",
                "title": "Run mcp_gyro_capabilities_gyro_workspace_edit",
                "rawInput": {"path": "src/lib.rs"}
            })),
            KimiAcpApprovalKind::FileChange
        );
        assert_eq!(
            classify_approval(&json!({
                "kind": "other",
                "title": "Run command",
                "rawInput": {"CommandLine": "pnpm typecheck"}
            })),
            KimiAcpApprovalKind::Command
        );
    }

    #[cfg(unix)]
    #[test]
    fn cursor_inputs_end_the_turn_with_visible_questions_without_continuation() {
        for (method, params, expected) in [
            (
                "cursor/ask_question",
                r#"{"questions":[{"prompt":"Which database?","options":[{"id":"pg","label":"Postgres"},{"id":"sqlite","label":"SQLite"}]}]}"#,
                "Which database?",
            ),
            (
                "cursor/create_plan",
                r#"{"plan":"1. Add a cache.\n2. Test."}"#,
                "Proceed with this Cursor plan?",
            ),
        ] {
            let script = r#"
while IFS= read -r line; do
  id=$(printf '%s' "$line" | sed -E 's/.*"id":([0-9]+).*/\1/')
  case "$line" in
    *'"method":"authenticate"'*) printf '{"id":%s,"result":{}}\n' "$id" ;;
    *'"method":"initialize"'*) printf '{"id":%s,"result":{"agentCapabilities":{}}}\n' "$id" ;;
    *'"method":"session/new"'*) printf '{"id":%s,"result":{"sessionId":"cursor-session"}}\n' "$id" ;;
    *'"method":"session/set_mode"'*) printf '{"id":%s,"result":{}}\n' "$id" ;;
    *'"method":"session/prompt"'*)
      printf 'prompt\n' >> prompts
      printf '%s\n' '{"id":"input","method":"METHOD","params":PARAMS}' ;;
  esac
done
"#.replace("METHOD", method).replace("PARAMS", params);
            let (temp, program) = acp_fixture(&script);
            let mut request = fixture_request(
                program,
                temp.path().into(),
                CancellationToken::default(),
                None,
            );
            request.provider_label = "Cursor".into();
            request.model = "cursor-default".into();
            request.reasoning_effort = None;
            request.mode = KimiAcpMode::Plan;
            let mut streamed = String::new();
            let output = run_kimi_acp(
                request,
                |text| streamed.push_str(text),
                |_| {},
                |_| panic!("Input is not tool consent"),
                |_, _, _| panic!("Input must not write files"),
            )
            .unwrap();
            assert!(output.response.contains(expected));
            assert!(output.response.contains("GYRO_QUESTIONS:"));
            assert!(streamed.contains(expected));
            assert!(!output.truncated);
            assert_eq!(
                std::fs::read_to_string(temp.path().join("prompts")).unwrap(),
                "prompt\n"
            );
        }
    }

    #[cfg(unix)]
    #[test]
    #[ignore = "requires GYRO_TEST_OPENCODE; protocol only, no generation"]
    fn installed_opencode_accepts_managed_mode_on_new_and_loaded_sessions() {
        use super::{
            wait_for_response, KimiAcpActivity, KimiAcpApprovalRequest, KimiAcpConnection,
        };
        use std::path::Path;
        let binary = std::env::var("GYRO_TEST_OPENCODE").expect("GYRO_TEST_OPENCODE");
        let script = r#"
export XDG_CONFIG_HOME="$PWD/config"
export XDG_DATA_HOME="$PWD/data"
export XDG_CACHE_HOME="$PWD/cache"
export XDG_STATE_HOME="$PWD/state"
exec "$GYRO_TEST_OPENCODE" --pure acp
"#;
        assert!(Path::new(&binary).exists());
        let (temp, program) = acp_fixture(script);
        let mut saved = None;
        for mode in [KimiAcpMode::Plan, KimiAcpMode::Normal] {
            let mut request = fixture_request(
                program.clone(),
                temp.path().into(),
                CancellationToken::default(),
                saved.clone(),
            );
            request.provider_label = "OpenCode".into();
            request.mode = mode;
            request.timeout = Duration::from_secs(30);
            request.inactivity_timeout = Duration::from_secs(30);
            let mut connection = KimiAcpConnection::start(&request).unwrap();
            let mut response = String::new();
            let mut delta = |_: &str| {};
            let mut activity = |_: &KimiAcpActivity| {};
            let mut approval = |_: &KimiAcpApprovalRequest| Ok(KimiAcpApprovalDecision::RejectOnce);
            let mut write =
                |_: &Path, _: &str, _: Option<&str>| anyhow::bail!("protocol probe must not write");
            let id = connection
                .send_request(
                    "initialize",
                    json!({"protocolVersion":1,"clientCapabilities":{}}),
                )
                .unwrap();
            wait_for_response(
                &mut connection,
                id,
                temp.path(),
                &mut response,
                &mut delta,
                &mut activity,
                &mut approval,
                &mut write,
            )
            .unwrap();
            let method = if saved.is_some() {
                "session/load"
            } else {
                "session/new"
            };
            let mut params = json!({"cwd":temp.path(),"mcpServers":[]});
            if let Some(session) = &saved {
                params["sessionId"] = json!(session);
            }
            let id = connection.send_request(method, params).unwrap();
            let opened = wait_for_response(
                &mut connection,
                id,
                temp.path(),
                &mut response,
                &mut delta,
                &mut activity,
                &mut approval,
                &mut write,
            )
            .unwrap();
            let session = saved
                .clone()
                .unwrap_or_else(|| opened["sessionId"].as_str().unwrap().to_string());
            let id = connection
                .send_request(
                    "session/set_mode",
                    json!({"sessionId":session,"modeId":connection.managed_mode}),
                )
                .unwrap();
            wait_for_response(
                &mut connection,
                id,
                temp.path(),
                &mut response,
                &mut delta,
                &mut activity,
                &mut approval,
                &mut write,
            )
            .unwrap();
            saved = Some(session);
        }
    }

    #[cfg(unix)]
    #[test]
    fn cursor_reapplies_agent_mode_on_resume_and_rejects_unavailable_selected_models() {
        for reject_model in [false, true] {
            let script = r#"
while IFS= read -r line; do
  id=$(printf '%s' "$line" | sed -E 's/.*"id":([0-9]+).*/\1/')
  case "$line" in
    *'"method":"authenticate"'*) printf '{"id":%s,"result":{}}\n' "$id" ;;
    *'"method":"initialize"'*) printf '{"id":%s,"result":{"agentCapabilities":{"loadSession":true}}}\n' "$id" ;;
    *'"method":"session/load"'*) printf '{"id":%s,"result":{"sessionId":"cursor-session","modes":{"currentModeId":"plan"}}}\n' "$id" ;;
    *'"method":"session/set_model"'*) printf '{"id":%s,"error":{"code":-32602,"message":"Model unavailable"}}\n' "$id" ;;
    *'"method":"session/set_mode"'*)
      case "$line" in *'"modeId":"agent"'*) ;; *) exit 8 ;; esac
      printf 'agent' > mode
      printf '{"id":%s,"result":{}}\n' "$id" ;;
    *'"method":"session/prompt"'*)
      printf 'prompt' > prompted
      printf '%s\n' '{"method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Ready."}}}}'
      printf '{"id":%s,"result":{"stopReason":"end_turn"}}\n' "$id" ;;
  esac
done
"#;
            let (temp, program) = acp_fixture(script);
            let mut request = fixture_request(
                program,
                temp.path().into(),
                CancellationToken::default(),
                Some("cursor-session".into()),
            );
            request.provider_label = "Cursor".into();
            request.model = if reject_model {
                "missing-model"
            } else {
                "cursor-default"
            }
            .into();
            request.reasoning_effort = None;
            let result = run_kimi_acp(
                request,
                |_| {},
                |_| {},
                |_| Ok(KimiAcpApprovalDecision::RejectOnce),
                |_, _, _| Ok(()),
            );
            if reject_model {
                assert!(result
                    .unwrap_err()
                    .to_string()
                    .contains("could not select model"));
                assert!(!temp.path().join("prompted").exists());
            } else {
                assert!(result.unwrap().resumed);
                assert_eq!(
                    std::fs::read_to_string(temp.path().join("mode")).unwrap(),
                    "agent"
                );
            }
        }
    }

    #[test]
    fn selects_only_one_shot_permission_options() {
        let params = json!({"options": [
            {"optionId": "always", "kind": "allow_always"},
            {"optionId": "once", "kind": "allow_once"},
            {"optionId": "no", "kind": "reject_once"}
        ]});
        assert_eq!(
            permission_option_id(&params, KimiAcpApprovalDecision::AllowOnce),
            Some("once")
        );
        assert_eq!(
            permission_option_id(&params, KimiAcpApprovalDecision::RejectOnce),
            Some("no")
        );
    }

    #[test]
    fn answers_a_permission_request_whose_option_names_gyro_does_not_know() {
        // Consent under an unfamiliar label still gets an answer. A request Gyro
        // could not answer used to become a cancelled tool, and the agent ended
        // the whole turn for it.
        let unfamiliar = json!({"options": [
            {"optionId": "yes-proceed", "name": "Proceed"},
            {"optionId": "no-stop", "name": "Stop here"}
        ]});
        assert_eq!(
            permission_option_id(&unfamiliar, KimiAcpApprovalDecision::AllowOnce),
            Some("yes-proceed")
        );
        // A decline never borrows an option that reads as consent.
        assert_eq!(
            permission_option_id(&unfamiliar, KimiAcpApprovalDecision::RejectOnce),
            None
        );
        // The id alone tells the two sides apart.
        let ids_only = json!({"options": [
            {"optionId": "reject_once"},
            {"optionId": "allow_always"}
        ]});
        assert_eq!(
            permission_option_id(&ids_only, KimiAcpApprovalDecision::AllowOnce),
            Some("allow_always")
        );
        // A cancel option is never read as consent either.
        let with_abort = json!({"options": [
            {"optionId": "abort", "kind": "cancel"},
            {"optionId": "ok", "kind": "fine"}
        ]});
        assert_eq!(
            permission_option_id(&with_abort, KimiAcpApprovalDecision::AllowOnce),
            Some("ok")
        );
    }

    #[test]
    fn workspace_write_rejects_parent_escape() {
        let temp = tempfile::tempdir().unwrap();
        let error = resolve_workspace_write_path(temp.path(), "../outside.txt")
            .unwrap_err()
            .to_string();
        assert!(error.contains("ACP file write escaped the selected workspace"));
        assert!(error.contains(ACP_WRITE_ESCAPE_NEXT_STEP));
        assert!(
            crate::provider_runtime::prompts::SIDE_PANEL_GUIDE.contains(ACP_WRITE_ESCAPE_NEXT_STEP)
        );
    }

    #[test]
    fn activity_id_slug_follows_the_provider_label() {
        assert_eq!(acp_activity_id_slug("xAI"), "xai");
        assert_eq!(acp_activity_id_slug("Kimi"), "kimi");
        assert_eq!(acp_activity_id_slug("Gemini"), "gemini");
        assert_eq!(acp_activity_id_slug("  "), "acp");
    }

    #[test]
    fn thought_tail_keeps_the_current_end_of_a_long_thought() {
        let short = "checking the composer layout";
        assert_eq!(thought_tail(short), short);

        let long = "a".repeat(THOUGHT_LABEL_CHARS + 40);
        let tail = thought_tail(&long);
        assert_eq!(tail.chars().count(), THOUGHT_LABEL_CHARS + 1);
        assert!(tail.starts_with('…'));
        // Only the head is dropped: the newest words stay readable.
        assert!(tail.ends_with('a'));
    }

    #[test]
    fn thought_tail_cuts_on_a_character_boundary() {
        let multibyte = "思考".repeat(THOUGHT_LABEL_CHARS);
        let tail = thought_tail(&multibyte);
        assert_eq!(tail.chars().count(), THOUGHT_LABEL_CHARS + 1);
        assert!(tail.starts_with('…'));
        assert_eq!(tail, format!("…{}", "思考".repeat(THOUGHT_LABEL_CHARS / 2)));
    }

    #[test]
    fn thought_bursts_reuse_one_id_and_settle_before_tool_or_reply() {
        let mut response = String::new();
        let mut thought = String::new();
        let mut burst = 0usize;
        let mut activities = Vec::new();
        let chunk = "a".repeat(super::THOUGHT_STEP_BYTES);

        for _ in 0..3 {
            super::handle_session_update_with_burst(
                &json!({"update": {"sessionUpdate": "agent_thought_chunk", "content": {"type": "text", "text": chunk}}}),
                "Gemini",
                &mut response,
                &mut thought,
                &mut burst,
                &mut |_| {},
                &mut |activity| activities.push(activity.clone()),
            );
        }
        assert_eq!(activities.len(), 3);
        assert!(activities
            .iter()
            .all(|a| a.id == "gemini-thought-0" && a.status == "running"));

        // Starting a reply settles burst 0 and advances the burst counter.
        super::handle_session_update_with_burst(
            &json!({"update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "Done."}}}),
            "Gemini",
            &mut response,
            &mut thought,
            &mut burst,
            &mut |_| {},
            &mut |activity| activities.push(activity.clone()),
        );
        assert_eq!(activities.last().unwrap().id, "gemini-thought-0");
        assert_eq!(activities.last().unwrap().status, "done");
        assert_eq!(burst, 1);
        assert_eq!(response, "Done.");
    }

    #[test]
    fn acp_reopen_methods_read_initialize_capabilities() {
        let (resume, load) = acp_session_reopen_methods(&json!({
            "agentCapabilities": {
                "loadSession": true,
                "sessionCapabilities": {}
            }
        }));
        assert!(!resume);
        assert!(load);

        let (resume, load) = acp_session_reopen_methods(&json!({
            "agentCapabilities": {
                "sessionCapabilities": { "resume": {} }
            }
        }));
        assert!(resume);
        assert!(!load);

        let (resume, load) = acp_session_reopen_methods(&json!({}));
        assert!(!resume);
        assert!(!load);
    }

    #[test]
    fn method_not_found_is_detected() {
        assert!(is_acp_method_not_found("Method not found"));
        assert!(is_acp_method_not_found(
            r#"{"code":-32601,"message":"Method not found"}"#
        ));
        assert!(!is_acp_method_not_found("rate limit exceeded"));
    }

    #[cfg(unix)]
    #[test]
    fn runs_fresh_acp_session_and_streams_text_and_activity() {
        let (temp, program) = acp_fixture(
            r#"
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*) printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"authMethods":[{"id":"login"}]}}' ;;
    *'"method":"authenticate"'*) printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{}}' ;;
    *'"method":"session/new"'*) printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"sessionId":"fresh-session"}}' ;;
    *'"method":"session/set_model"'*) printf '%s\n' '{"jsonrpc":"2.0","id":4,"result":{}}' ;;
    *'"method":"session/set_config_option"'*) printf '%s\n' '{"jsonrpc":"2.0","id":5,"result":{}}' ;;
    *'"method":"session/prompt"'*)
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"tool_call","toolCallId":"tool-1","title":"Inspect files","kind":"read","status":"in_progress"}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"hello from K3"}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","id":6,"result":{"stopReason":"end_turn"}}' ;;
  esac
done
"#,
        );
        let mut deltas = Vec::new();
        let mut activities = Vec::new();
        let output = run_kimi_acp(
            fixture_request(
                program,
                temp.path().to_path_buf(),
                CancellationToken::default(),
                None,
            ),
            |delta| deltas.push(delta.to_string()),
            |activity| activities.push(activity.clone()),
            |_| Ok(KimiAcpApprovalDecision::RejectOnce),
            |_, _, _| Ok(()),
        )
        .unwrap();
        assert_eq!(output.session_id, "fresh-session");
        assert_eq!(output.response, "hello from K3");
        assert_eq!(deltas, ["hello from K3"]);
        assert_eq!(activities[0].id, "tool-1");
        assert!(!output.resumed);
    }

    /// A model handoff starts with no provider resume cursor. Local history
    /// must still be injected so the new model can continue the Gyro session.
    #[cfg(unix)]
    #[test]
    fn fresh_session_injects_local_history_for_model_handoff() {
        let (temp, program) = acp_fixture(
            r#"
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*) printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"authMethods":[{"id":"login"}],"agentCapabilities":{}}}' ;;
    *'"method":"authenticate"'*) printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{}}' ;;
    *'"method":"session/new"'*) printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"sessionId":"handoff-session"}}' ;;
    *'"method":"session/set_model"'*) printf '%s\n' '{"jsonrpc":"2.0","id":4,"result":{}}' ;;
    *'"method":"session/set_config_option"'*) printf '%s\n' '{"jsonrpc":"2.0","id":5,"result":{}}' ;;
    *'"method":"session/prompt"'*)
      case "$line" in
        *short\ resumed\ context*) exit 9 ;;
        *Prior\ conversation*)
          printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"handoff-aware reply"}}}}'
          ;;
        *)
          printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"missing history"}}}}'
          ;;
      esac
      printf '%s\n' '{"jsonrpc":"2.0","id":6,"result":{"stopReason":"end_turn"}}' ;;
  esac
done
"#,
        );
        let mut request = fixture_request(
            program,
            temp.path().to_path_buf(),
            CancellationToken::default(),
            None,
        );
        request.provider_label = "xAI".into();
        request.conversation_history_text =
            Some("User: fix the split close\n\nAssistant: looking into it".into());
        let output = run_kimi_acp(
            request,
            |_| {},
            |_| {},
            |_| Ok(KimiAcpApprovalDecision::RejectOnce),
            |_, _, _| Ok(()),
        )
        .unwrap();
        assert_eq!(output.session_id, "handoff-session");
        assert!(!output.resumed);
        assert_eq!(output.response, "handoff-aware reply");
    }

    /// Grok-shaped agents often reject session/resume with Method not found.
    /// The turn must still complete via session/new with injected history.
    #[cfg(unix)]
    #[test]
    fn reopen_falls_back_to_new_when_resume_is_unsupported() {
        let (temp, program) = acp_fixture(
            r#"
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*) printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"authMethods":[{"id":"login"}],"agentCapabilities":{}}}' ;;
    *'"method":"authenticate"'*) printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{}}' ;;
    *'"method":"session/resume"'*) printf '%s\n' '{"jsonrpc":"2.0","id":3,"error":{"code":-32601,"message":"RPC unavailable"}}' ;;
    *'"method":"session/load"'*) printf '%s\n' '{"jsonrpc":"2.0","id":4,"error":{"code":-32601,"message":"Method not found"}}' ;;
    *'"method":"session/new"'*) printf '%s\n' '{"jsonrpc":"2.0","id":5,"result":{"sessionId":"fresh-after-failed-reopen"}}' ;;
    *'"method":"session/set_model"'*) printf '%s\n' '{"jsonrpc":"2.0","id":6,"result":{}}' ;;
    *'"method":"session/set_config_option"'*) printf '%s\n' '{"jsonrpc":"2.0","id":7,"result":{}}' ;;
    *'"method":"session/prompt"'*)
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"stale-session","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"wrong session"}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","id":99,"method":"session/request_permission","params":{"sessionId":"stale-session","toolCall":{"kind":"read"}}}'
      case "$line" in
        *short\ resumed\ context*) exit 9 ;;
        *Prior\ conversation*)
          printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"history-aware reply"}}}}'
          ;;
        *)
          printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"missing history"}}}}'
          ;;
      esac
      printf '%s\n' '{"jsonrpc":"2.0","id":8,"result":{"stopReason":"end_turn"}}' ;;
  esac
done
"#,
        );
        let mut request = fixture_request(
            program,
            temp.path().to_path_buf(),
            CancellationToken::default(),
            Some("stale-session".into()),
        );
        request.provider_label = "xAI".into();
        request.prompt.clear();
        let mut history_loads = 0;
        let output = run_kimi_acp_with_context(
            request,
            Some(&mut |resumed| {
                assert!(!resumed, "fallback must use the fresh prompt");
                history_loads += 1;
                (
                    "full instructions".into(),
                    Some("User: hello\n\nAssistant: hi there".into()),
                )
            }),
            |_| {},
            |_| {},
            |_| panic!("a different session must not request approval"),
            |_, _, _| Ok(()),
        )
        .unwrap();
        assert_eq!(output.session_id, "fresh-after-failed-reopen");
        assert!(!output.resumed);
        assert_eq!(history_loads, 1);
        assert_eq!(output.response, "history-aware reply");
    }

    /// An unexpected protocol error is not a dead cursor. Replaying the local
    /// transcript into a second session would duplicate the conversation.
    #[cfg(unix)]
    #[test]
    fn unexpected_reopen_error_fails_the_turn() {
        let (temp, program) = acp_fixture(
            r#"
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*) printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"authMethods":[{"id":"login"}],"agentCapabilities":{}}}' ;;
    *'"method":"authenticate"'*) printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{}}' ;;
    *'"method":"session/resume"'*) printf '%s\n' '{"jsonrpc":"2.0","id":3,"error":{"code":-32603,"message":"internal error"}}' ;;
    *'"method":"session/load"'*) touch tried-load; printf '%s\n' '{"jsonrpc":"2.0","id":4,"result":{"sessionId":"loaded"}}' ;;
    *'"method":"session/new"'*) touch tried-new; printf '%s\n' '{"jsonrpc":"2.0","id":5,"result":{"sessionId":"fresh"}}' ;;
  esac
done
"#,
        );
        let request = fixture_request(
            program,
            temp.path().to_path_buf(),
            CancellationToken::default(),
            Some("stale-session".into()),
        );
        let error = run_kimi_acp(
            request,
            |_| {},
            |_| {},
            |_| Ok(KimiAcpApprovalDecision::RejectOnce),
            |_, _, _| Ok(()),
        )
        .unwrap_err()
        .to_string();
        assert!(error.to_ascii_lowercase().contains("internal error"));
        assert!(!temp.path().join("tried-load").exists());
        assert!(!temp.path().join("tried-new").exists());
    }

    /// Unlabeled ACP tool calls must inherit the running provider's name, so a
    /// Grok turn never surfaces the leftover "Kimi tool" fallback this adapter
    /// used when it only served Moonshot.
    #[cfg(unix)]
    #[test]
    fn unlabeled_tool_activity_uses_the_provider_label() {
        let (temp, program) = acp_fixture(
            r#"
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*) printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"authMethods":[{"id":"login"}]}}' ;;
    *'"method":"authenticate"'*) printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{}}' ;;
    *'"method":"session/new"'*) printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"sessionId":"xai-session"}}' ;;
    *'"method":"session/set_model"'*) printf '%s\n' '{"jsonrpc":"2.0","id":4,"result":{}}' ;;
    *'"method":"session/set_config_option"'*) printf '%s\n' '{"jsonrpc":"2.0","id":5,"result":{}}' ;;
    *'"method":"session/prompt"'*)
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"tool_call","toolCallId":"call-1","kind":"other","status":"in_progress"}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"done"}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","id":6,"result":{"stopReason":"end_turn"}}' ;;
  esac
done
"#,
        );
        let mut activities = Vec::new();
        let mut request = fixture_request(
            program,
            temp.path().to_path_buf(),
            CancellationToken::default(),
            None,
        );
        request.provider_label = "xAI".into();
        request.model = "grok-4.5".into();
        run_kimi_acp(
            request,
            |_| {},
            |activity| activities.push(activity.clone()),
            |_| Ok(KimiAcpApprovalDecision::RejectOnce),
            |_, _, _| Ok(()),
        )
        .unwrap();
        // A turn also publishes a live context-usage row, so the tool call is no longer
        // `activities[0]`; find it by the id it was called with.
        let tool = activities
            .iter()
            .find(|activity| activity.id == "call-1")
            .expect("the tool call is published");
        assert_eq!(tool.label, "xAI tool");
        assert!(!activities
            .iter()
            .any(|activity| activity.label.contains("Kimi")));
    }

    /// Grok takes the session's mode as `_meta` on `session/new`.
    #[cfg(unix)]
    #[test]
    fn session_meta_is_sent_on_session_new() {
        let (temp, program) = acp_fixture(
            r#"
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*) printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"authMethods":[{"id":"login"}]}}' ;;
    *'"method":"authenticate"'*) printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{}}' ;;
    *'"method":"session/new"'*)
      printf '%s\n' "$line" > session-new
      printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"sessionId":"xai-session"}}' ;;
    *'"method":"session/set_model"'*) printf '%s\n' '{"jsonrpc":"2.0","id":4,"result":{}}' ;;
    *'"method":"session/set_config_option"'*) printf '%s\n' '{"jsonrpc":"2.0","id":5,"result":{}}' ;;
    *'"method":"session/prompt"'*)
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"done"}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","id":6,"result":{"stopReason":"end_turn"}}' ;;
  esac
done
"#,
        );
        let mut request = fixture_request(
            program,
            temp.path().to_path_buf(),
            CancellationToken::default(),
            None,
        );
        request.provider_label = "xAI".into();
        request.model = "grok-4.5".into();
        request.session_meta = crate::grok_session_meta(crate::ApprovalPosture::ApproveForMe);
        run_kimi_acp(
            request,
            |_| {},
            |_| {},
            |_| Ok(KimiAcpApprovalDecision::RejectOnce),
            |_, _, _| Ok(()),
        )
        .unwrap();
        let sent: serde_json::Value = serde_json::from_str(
            &std::fs::read_to_string(temp.path().join("session-new")).unwrap(),
        )
        .unwrap();
        assert_eq!(sent["params"]["_meta"], json!({ "autoMode": true }));
    }

    #[cfg(unix)]
    #[test]
    fn session_meta_is_sent_on_session_reopen() {
        let (temp, program) = acp_fixture(
            r#"
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*) printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"authMethods":[{"id":"login"}],"agentCapabilities":{"loadSession":true}}}' ;;
    *'"method":"authenticate"'*) printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{}}' ;;
    *'"method":"session/load"'*|*'"method":"session/resume"'*)
      printf '%s\n' "$line" > session-reopen
      printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"sessionId":"xai-session"}}' ;;
    *'"method":"session/set_model"'*) printf '%s\n' '{"jsonrpc":"2.0","id":4,"result":{}}' ;;
    *'"method":"session/set_config_option"'*) printf '%s\n' '{"jsonrpc":"2.0","id":5,"result":{}}' ;;
    *'"method":"session/prompt"'*)
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"done"}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","id":6,"result":{"stopReason":"end_turn"}}' ;;
  esac
done
"#,
        );
        let mut request = fixture_request(
            program,
            temp.path().to_path_buf(),
            CancellationToken::default(),
            Some("xai-session".into()),
        );
        request.provider_label = "xAI".into();
        request.model = "grok-4.5".into();
        request.session_meta = crate::grok_session_meta(crate::ApprovalPosture::FullAccess);
        run_kimi_acp(
            request,
            |_| {},
            |_| {},
            |_| Ok(KimiAcpApprovalDecision::RejectOnce),
            |_, _, _| Ok(()),
        )
        .unwrap();
        let sent: serde_json::Value = serde_json::from_str(
            &std::fs::read_to_string(temp.path().join("session-reopen")).unwrap(),
        )
        .unwrap();
        assert_eq!(sent["params"]["_meta"], json!({ "yoloMode": true }));
    }

    #[cfg(unix)]
    #[test]
    fn kimi_and_antigravity_set_acp_session_mode_for_each_access_posture() {
        use std::os::unix::fs::PermissionsExt;
        for (binary, label, model, cases) in [
            (
                "kimi",
                "Kimi",
                "k3",
                [
                    (KimiAcpMode::Normal, crate::ApprovalPosture::Ask, "default"),
                    (
                        KimiAcpMode::Normal,
                        crate::ApprovalPosture::ApproveForMe,
                        "auto",
                    ),
                    (
                        KimiAcpMode::Normal,
                        crate::ApprovalPosture::FullAccess,
                        "yolo",
                    ),
                    (KimiAcpMode::Plan, crate::ApprovalPosture::Ask, "plan"),
                ],
            ),
            (
                "agy",
                "Google Antigravity",
                "gemini-3.8-flash",
                [
                    (KimiAcpMode::Normal, crate::ApprovalPosture::Ask, "default"),
                    (
                        KimiAcpMode::Normal,
                        crate::ApprovalPosture::ApproveForMe,
                        "auto",
                    ),
                    (
                        KimiAcpMode::Normal,
                        crate::ApprovalPosture::FullAccess,
                        "auto",
                    ),
                    (KimiAcpMode::Plan, crate::ApprovalPosture::Ask, "plan"),
                ],
            ),
        ] {
            for (mode, posture, expected_mode) in cases {
                let temp = tempfile::tempdir().unwrap();
                let program = temp.path().join(binary);
                std::fs::write(
                    &program,
                    format!(
                        r#"#!/bin/sh
while IFS= read -r line; do
  id=$(printf '%s\n' "$line" | sed -n 's/.*"id":\([0-9]*\).*/\1/p')
  case "$line" in
    *'"method":"initialize"'*) printf '{{"jsonrpc":"2.0","id":%s,"result":{{"authMethods":[]}}}}\n' "$id" ;;
    *'"method":"session/new"'*) printf '{{"jsonrpc":"2.0","id":%s,"result":{{"sessionId":"s1","models":{{"availableModels":[{{"modelId":"{model}"}}]}}}}}}\n' "$id" ;;
    *'"method":"session/set_model"'*|*'"method":"session/set_config_option"'*) printf '{{"jsonrpc":"2.0","id":%s,"result":{{}}}}\n' "$id" ;;
    *'"method":"session/set_mode"'*)
      printf '%s\n' "$line" > set-mode
      printf '{{"jsonrpc":"2.0","id":%s,"result":{{}}}}\n' "$id" ;;
    *'"method":"session/prompt"'*)
      printf '%s\n' '{{"jsonrpc":"2.0","method":"session/update","params":{{"update":{{"sessionUpdate":"agent_message_chunk","content":{{"type":"text","text":"ok"}}}}}}}}'
      printf '{{"jsonrpc":"2.0","id":%s,"result":{{"stopReason":"end_turn"}}}}\n' "$id" ;;
  esac
done
"#
                    ),
                )
                .unwrap();
                std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
                let mut request = fixture_request(
                    program,
                    temp.path().to_path_buf(),
                    CancellationToken::default(),
                    None,
                );
                request.provider_label = label.into();
                request.model = model.into();
                request.auth_method_ids.clear();
                request.mode = mode;
                request.approval_posture = posture;
                request.auto_allow_permissions =
                    mode != KimiAcpMode::Plan && posture == crate::ApprovalPosture::FullAccess;
                run_kimi_acp(
                    request,
                    |_| {},
                    |_| {},
                    |_| Ok(KimiAcpApprovalDecision::RejectOnce),
                    |_, _, _| Ok(()),
                )
                .unwrap();
                let sent: serde_json::Value = serde_json::from_str(
                    &std::fs::read_to_string(temp.path().join("set-mode")).unwrap(),
                )
                .unwrap();
                assert_eq!(
                    sent["params"]["modeId"], expected_mode,
                    "{binary} {mode:?} {posture:?}"
                );
            }
        }
    }

    #[test]
    fn execute_kind_classifies_as_command_approval() {
        assert_eq!(
            classify_approval(&json!({ "kind": "execute", "title": "npm test" })),
            KimiAcpApprovalKind::Command
        );
    }

    /// Kind + rawInput should beat the bare "{provider} tool" fallback so the
    /// rail can show "Read README.md" instead of four identical "xAI tool" rows.
    #[cfg(unix)]
    #[test]
    fn tool_activity_uses_kind_and_path_when_title_is_missing() {
        let (temp, program) = acp_fixture(
            r#"
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*) printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"authMethods":[{"id":"login"}]}}' ;;
    *'"method":"authenticate"'*) printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{}}' ;;
    *'"method":"session/new"'*) printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"sessionId":"xai-session"}}' ;;
    *'"method":"session/set_model"'*) printf '%s\n' '{"jsonrpc":"2.0","id":4,"result":{}}' ;;
    *'"method":"session/set_config_option"'*) printf '%s\n' '{"jsonrpc":"2.0","id":5,"result":{}}' ;;
    *'"method":"session/prompt"'*)
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"tool_call","toolCallId":"call-read","kind":"read","status":"completed","rawInput":{"path":"README.md"}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"done"}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","id":6,"result":{"stopReason":"end_turn"}}' ;;
  esac
done
"#,
        );
        let mut activities = Vec::new();
        let mut request = fixture_request(
            program,
            temp.path().to_path_buf(),
            CancellationToken::default(),
            None,
        );
        request.provider_label = "xAI".into();
        run_kimi_acp(
            request,
            |_| {},
            |activity| activities.push(activity.clone()),
            |_| Ok(KimiAcpApprovalDecision::RejectOnce),
            |_, _, _| Ok(()),
        )
        .unwrap();
        // The live context-usage row published while traffic is estimated is not the tool call;
        // assert on the activity that actually carries the tool kind.
        let tool = activities
            .iter()
            .find(|activity| activity.kind != "context-usage")
            .expect("the tool call is published");
        assert_eq!(tool.kind, "read");
        assert_eq!(tool.label, "Read README.md");
        assert_eq!(tool.detail.as_deref(), Some("README.md"));
    }

    #[test]
    fn create_activity_is_file_work() {
        let (kind, label, detail) = super::acp_tool_activity_parts(
            "Kimi",
            "create",
            None,
            Some("src/new.ts".into()),
            None,
            None,
        );
        assert_eq!(kind, "file");
        assert_eq!(label, "Create src/new.ts");
        assert_eq!(detail.as_deref(), Some("src/new.ts"));
    }

    #[cfg(unix)]
    #[test]
    fn unset_effort_uses_agent_default_without_config_call() {
        let (temp, program) = acp_fixture(
            r#"
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*) printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"authMethods":[{"id":"login"}]}}' ;;
    *'"method":"authenticate"'*) printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{}}' ;;
    *'"method":"session/new"'*) printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"sessionId":"default-effort"}}' ;;
    *'"method":"session/set_model"'*) printf '%s\n' '{"jsonrpc":"2.0","id":4,"result":{}}' ;;
    *'"method":"session/set_config_option"'*) exit 9 ;;
    *'"method":"session/prompt"'*)
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"ready"}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","id":5,"result":{"stopReason":"end_turn"}}' ;;
  esac
done
"#,
        );
        let mut request = fixture_request(
            program,
            temp.path().to_path_buf(),
            CancellationToken::default(),
            None,
        );
        request.reasoning_effort = None;
        let output = run_kimi_acp(
            request,
            |_| {},
            |_| {},
            |_| Ok(KimiAcpApprovalDecision::RejectOnce),
            |_, _, _| Ok(()),
        )
        .unwrap();
        assert_eq!(output.response, "ready");
    }

    #[cfg(unix)]
    #[test]
    fn resumed_history_replay_is_not_rendered_or_saved_as_the_new_response() {
        let (temp, program) = acp_fixture(
            r#"
    while IFS= read -r line; do
      case "$line" in
        *'"method":"initialize"'*) printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"agentCapabilities":{"loadSession":true}}}' ;;
        *'"method":"authenticate"'*) printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{}}' ;;
        *'"method":"session/load"'*)
          printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Old reply replayed from history."}}}}'
          printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"tool_call","toolCallId":"old-call","title":"Old read","kind":"read","status":"completed"}}}'
          printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{}}' ;;
        *'"method":"session/set_model"'*) printf '%s\n' '{"jsonrpc":"2.0","id":4,"result":{}}' ;;
        *'"method":"session/set_config_option"'*) printf '%s\n' '{"jsonrpc":"2.0","id":5,"result":{}}' ;;
        *'"method":"session/prompt"'*)
          case "$line" in *'Prior conversation'*|*'full opening context'*) exit 9 ;; esac
          case "$line" in *'short resumed context'*'explicit attachment'*) ;; *) exit 9 ;; esac
          printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"tool_call","toolCallId":"new-call","title":"New read","kind":"read","status":"completed"}}}'
          printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"New reply."}}}}'
          printf '%s\n' '{"jsonrpc":"2.0","id":6,"result":{"stopReason":"end_turn"}}' ;;
      esac
    done
    "#,
        );
        let mut request = fixture_request(
            program,
            temp.path().to_path_buf(),
            CancellationToken::default(),
            Some("saved-session".into()),
        );
        request.prompt[0]["text"] = "full opening context".into();
        request.prompt.push(json!({"type": "resource", "resource": {"uri": "file:///fixture", "text": "explicit attachment"}}));
        request.resumed_prompt = Some("short resumed context".into());
        request.conversation_history_text =
            Some("This local history must not be sent on resume".into());
        let mut deltas = String::new();
        let mut activities = Vec::new();
        let output = run_kimi_acp(
            request,
            |delta| deltas.push_str(delta),
            |activity| activities.push(activity.clone()),
            |_| Ok(KimiAcpApprovalDecision::RejectOnce),
            |_, _, _| Ok(()),
        )
        .unwrap();
        assert!(output.resumed);
        assert_eq!(output.response, "New reply.");
        assert_eq!(deltas, "New reply.");
        assert_eq!(activities.len(), 1);
        assert_eq!(activities[0].label, "New read");
    }

    #[cfg(unix)]
    #[test]
    fn resumes_session_and_returns_only_one_shot_permission() {
        let (temp, program) = acp_fixture(
            r#"
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*) printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{}}' ;;
    *'"method":"authenticate"'*) printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{}}' ;;
    *'"method":"session/resume"'*) printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{}}' ;;
    *'"method":"session/set_model"'*) printf '%s\n' '{"jsonrpc":"2.0","id":4,"result":{}}' ;;
    *'"method":"session/set_config_option"'*) printf '%s\n' '{"jsonrpc":"2.0","id":5,"result":{}}' ;;
    *'"method":"session/prompt"'*)
      case "$line" in *short\ resumed\ context*) ;; *) exit 9 ;; esac
      printf '%s\n' '{"jsonrpc":"2.0","id":99,"method":"session/request_permission","params":{"toolCall":{"title":"Run command","kind":"execute"},"options":[{"optionId":"always","kind":"allow_always"},{"optionId":"once","kind":"allow_once"},{"optionId":"reject","kind":"reject_once"}]}}' ;;
    *'"id":99'*)
      case "$line" in *'"optionId":"once"'*) ;; *) exit 9 ;; esac
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"text":"resumed"}}}}'
      printf '%s\n' '{"jsonrpc":"2.0","id":6,"result":{"stopReason":"end_turn"}}' ;;
  esac
done
"#,
        );
        let mut approvals = 0;
        let mut request = fixture_request(
            program,
            temp.path().to_path_buf(),
            CancellationToken::default(),
            Some("saved-session".into()),
        );
        request.resumed_prompt = Some("short resumed context".into());
        let output = run_kimi_acp(
            request,
            |_| {},
            |_| {},
            |_| {
                approvals += 1;
                Ok(KimiAcpApprovalDecision::AllowOnce)
            },
            |_, _, _| Ok(()),
        )
        .unwrap();
        assert!(output.resumed);
        assert_eq!(output.session_id, "saved-session");
        assert_eq!(approvals, 1);
    }

    #[cfg(unix)]
    #[test]
    fn malformed_frame_fails_closed_and_missing_binary_is_not_installed() {
        let (temp, program) = acp_fixture("read line\nprintf '%s\\n' '{bad json'");
        let error = run_kimi_acp(
            fixture_request(
                program,
                temp.path().to_path_buf(),
                CancellationToken::default(),
                None,
            ),
            |_| {},
            |_| {},
            |_| Ok(KimiAcpApprovalDecision::RejectOnce),
            |_, _, _| Ok(()),
        )
        .unwrap_err()
        .to_string();
        assert!(error.contains("invalid Kimi ACP JSON"), "{error}");

        let blocks = super::ACP_MAX_FRAME_BYTES / 65_536 + 1;
        // Zeros and no newline, same as the frame-limit test that does not
        // depend on tr. The reader stops at the cap while the writer is open.
        let script =
            format!("read line\ndd if=/dev/zero bs=65536 count={blocks} 2>/dev/null\nsleep 10");
        let (temp, program) = acp_fixture(&script);
        let mut request = fixture_request(
            program,
            temp.path().to_path_buf(),
            CancellationToken::default(),
            None,
        );
        request.timeout = Duration::from_secs(6);
        request.inactivity_timeout = Duration::from_secs(6);
        let oversized = run_kimi_acp(
            request,
            |_| {},
            |_| {},
            |_| Ok(KimiAcpApprovalDecision::RejectOnce),
            |_, _, _| Ok(()),
        )
        .unwrap_err()
        .to_string();
        assert!(oversized.contains("size limit"), "{oversized}");

        let health = check_kimi_acp_health(
            OsString::from("/definitely/missing/gyro-kimi"),
            Duration::from_millis(100),
        );
        assert_eq!(health.status, KimiAcpHealthStatus::NotInstalled);
    }

    #[test]
    fn acp_gui_path_includes_provider_cli_install_locations() {
        let path = crate::cli_path::augmented_gui_path();
        assert!(
            path.contains(".local/bin") || path.contains("/.local/bin"),
            "expected ~/.local/bin on ACP PATH, got {path}"
        );
        assert!(
            path.contains(".grok/bin"),
            "expected ~/.grok/bin on ACP PATH so Dock-launched health finds Grok, got {path}"
        );
        assert!(
            path.contains(".kimi-code/bin"),
            "expected ~/.kimi-code/bin on ACP PATH, got {path}"
        );
        assert!(
            path.contains(".npm-global/bin") || path.contains(".cursor/bin"),
            "expected npm/cursor install locations on ACP PATH, got {path}"
        );
    }

    #[cfg(unix)]
    #[test]
    fn cancellation_interrupts_an_unresponsive_acp_turn() {
        let (temp, program) = acp_fixture(
            r#"
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*) printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{}}' ;;
    *'"method":"authenticate"'*) printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{}}' ;;
    *'"method":"session/new"'*) printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"sessionId":"cancel-session"}}' ;;
    *'"method":"session/set_model"'*) printf '%s\n' '{"jsonrpc":"2.0","id":4,"result":{}}' ;;
    *'"method":"session/set_config_option"'*) printf '%s\n' '{"jsonrpc":"2.0","id":5,"result":{}}' ;;
    *'"method":"session/prompt"'*) sleep 10 ;;
  esac
done
"#,
        );
        let cancellation = CancellationToken::default();
        let cancel_from_thread = cancellation.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(100));
            cancel_from_thread.cancel();
        });
        let error = run_kimi_acp(
            fixture_request(program, temp.path().to_path_buf(), cancellation, None),
            |_| {},
            |_| {},
            |_| Ok(KimiAcpApprovalDecision::RejectOnce),
            |_, _, _| Ok(()),
        )
        .unwrap_err()
        .to_string();
        assert!(error.contains("cancelled"));
    }

    #[test]
    fn antigravity_acp_discovery_collapses_effort_variants_and_detects_thought_level_option() {
        let session = json!({
            "sessionId": "agy-session",
            "models": {
                "currentModelId": "gemini-4-neon-high",
                "availableModels": [
                    { "modelId": "gemini-4-neon-high", "name": "Gemini 4 Neon (High)" },
                    { "modelId": "gemini-4-neon-xhigh", "name": "Gemini 4 Neon (XHigh)" },
                    { "modelId": "gemini-4-neon-medium", "name": "Gemini 4 Neon (Medium)" },
                    { "modelId": "gemini-4-neon-low", "name": "Gemini 4 Neon (Low)" },
                    { "modelId": "gemini-4-carbon-medium", "name": "Gemini 4 Carbon (Medium)" },
                    { "modelId": "gemini-4-carbon-high", "name": "Gemini 4 Carbon (High)" },
                    { "modelId": "gemini-4-carbon-low", "name": "Gemini 4 Carbon (Low)" },
                    { "modelId": "gemini-pro-orchestrator-neon", "name": "Orchestrator (Neon)" }
                ]
            },
            "configOptions": [
                {
                    "id": "model",
                    "category": "model",
                    "currentValue": "gemini-4-neon",
                    "options": [
                        { "value": "gemini-4-neon", "name": "Gemini 4 Neon" },
                        { "value": "gemini-4-carbon", "name": "Gemini 4 Carbon" },
                        { "value": "gemini-pro-orchestrator-neon", "name": "Orchestrator (Neon)" }
                    ]
                },
                {
                    "id": "thought_level",
                    "category": "thought_level",
                    "currentValue": "high",
                    "options": [
                        { "value": "low", "name": "Low" },
                        { "value": "medium", "name": "Medium" },
                        { "value": "high", "name": "High" },
                        { "value": "xhigh", "name": "Extra" }
                    ]
                }
            ]
        });
        let discovery = super::acp_model_discovery(&session);
        assert_eq!(discovery.current_model_id.as_deref(), Some("gemini-4-neon"));
        assert_eq!(discovery.models.len(), 3);
        assert_eq!(discovery.models[0].id, "gemini-4-neon");
        assert_eq!(
            discovery.models[0].supported_reasoning_efforts,
            Some(vec![
                "low".into(),
                "medium".into(),
                "high".into(),
                "xhigh".into()
            ])
        );
        assert_eq!(
            discovery.models[0].default_reasoning_effort.as_deref(),
            Some("high")
        );
        assert_eq!(discovery.models[1].id, "gemini-4-carbon");
        assert_eq!(
            discovery.models[1].supported_reasoning_efforts,
            Some(vec!["low".into(), "medium".into(), "high".into()])
        );
        assert_eq!(
            discovery.models[1].default_reasoning_effort.as_deref(),
            Some("medium")
        );
        assert_eq!(discovery.models[2].id, "gemini-pro-orchestrator-neon");
        assert_eq!(
            discovery.models[2].supported_reasoning_efforts,
            Some(vec![])
        );
        assert_eq!(super::acp_effort_config_id(&session), "thought_level");
    }
}

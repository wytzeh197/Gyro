//! Bounded Codex stdio protocol transport and host-aware startup waits.
use super::{
    codex_startup,
    host::RunnerHost,
    limits::{CODEX_APP_SERVER_CHANNEL_CAPACITY, MAX_CODEX_APP_SERVER_MESSAGE_BYTES},
    types::ProviderChatRequest,
};
use std::{
    collections::VecDeque,
    io::{BufRead, BufReader, Read, Write},
    process::{ChildStderr, ChildStdin, ChildStdout},
    sync::mpsc,
    time::{Duration, Instant},
};
/// Bytes of Codex stderr kept so an early exit can say why it happened.
pub const CODEX_APP_SERVER_STDERR_TAIL_BYTES: usize = 4 * 1024;
/// Characters of that tail surfaced in the error shown to the user.
pub const CODEX_APP_SERVER_STDERR_DETAIL_CHARS: usize = 600;

/// Drains Codex stderr (so it can never block on a full pipe) and resolves to
/// its bounded tail once the stream closes.
pub fn spawn_codex_app_server_stderr_tail(stderr: ChildStderr) -> mpsc::Receiver<String> {
    spawn_stderr_tail(stderr, None)
}

fn spawn_stderr_tail(
    stderr: ChildStderr,
    capacity: Option<mpsc::SyncSender<(String, CodexCapacityRetry)>>,
) -> mpsc::Receiver<String> {
    let (sender, receiver) = mpsc::sync_channel(1);
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stderr);
        let mut tail = VecDeque::with_capacity(CODEX_APP_SERVER_STDERR_TAIL_BYTES);
        let mut line = Some(Vec::new());
        let mut chunk = [0_u8; 1024];
        loop {
            match reader.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(read) => {
                    if let Some(capacity) = &capacity {
                        for part in chunk[..read].split_inclusive(|byte| *byte == b'\n') {
                            if let Some(buffer) = &mut line {
                                if buffer.len() + part.len() <= 16 * 1024 {
                                    buffer.extend_from_slice(part);
                                } else {
                                    line = None;
                                }
                            }
                            if part.ends_with(b"\n") {
                                if let Some(buffer) = &mut line {
                                    if let Some(retry) = capacity_retry_from_stderr(buffer) {
                                        let _ = capacity.try_send(retry);
                                    }
                                    buffer.clear();
                                } else {
                                    line = Some(Vec::new());
                                }
                            }
                        }
                    }
                    tail.extend(&chunk[..read]);
                    let excess = tail
                        .len()
                        .saturating_sub(CODEX_APP_SERVER_STDERR_TAIL_BYTES);
                    tail.drain(..excess);
                }
            }
        }
        let bytes = tail.into_iter().collect::<Vec<_>>();
        let _ = sender.send(String::from_utf8_lossy(&bytes).into_owned());
    });
    receiver
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CodexCapacityRetry {
    pub deadline: Option<Instant>,
    pub attempt: u32,
    pub max_attempts: u32,
}

const RESPONSE_RETRY_LOG_TARGET: &str = "codex_core::responses_retry";

// Release Codex can omit the first WebSocket retry notification. Its scoped
// warning carries the actual backoff, including the provider's Retry-After.
fn capacity_retry_from_stderr(line: &[u8]) -> Option<(String, CodexCapacityRetry)> {
    let event: serde_json::Value = serde_json::from_slice(line).ok()?;
    let fields = &event["fields"];
    if event["target"].as_str()? != RESPONSE_RETRY_LOG_TARGET
        || !super::support::is_model_capacity_error(fields["sampling_error"].as_str()?)
    {
        return None;
    }
    let attempt = u32::try_from(fields["retries"].as_u64()?).ok()?;
    let max_attempts = u32::try_from(fields["max_retries"].as_u64()?).ok()?;
    if attempt == 0 || attempt > max_attempts {
        return None;
    }
    let deadline = fields["message"]
        .as_str()
        .and_then(|message| {
            message.strip_prefix("stream disconnected - retrying sampling request (")
        })
        .and_then(|message| message.strip_suffix(")..."))
        .and_then(|message| message.split_once(" in "))
        .and_then(|(_, delay)| parse_codex_log_delay(delay))
        .and_then(|delay| Instant::now().checked_add(delay));
    Some((
        fields["turn_id"].as_str()?.to_owned(),
        CodexCapacityRetry {
            deadline,
            attempt,
            max_attempts,
        },
    ))
}

fn parse_codex_log_delay(delay: &str) -> Option<Duration> {
    let (number, scale) = [("ms", 1e-3), ("µs", 1e-6), ("ns", 1e-9), ("s", 1.0)]
        .into_iter()
        .find_map(|(unit, scale)| delay.strip_suffix(unit).map(|number| (number, scale)))?;
    Duration::try_from_secs_f64(number.parse::<f64>().ok()? * scale).ok()
}

pub fn codex_app_server_closed_message(stderr_tail: &str) -> String {
    let detail = stderr_tail
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    if detail.is_empty() {
        return "Codex app server closed unexpectedly".into();
    }
    let total = detail.chars().count();
    let detail = if total > CODEX_APP_SERVER_STDERR_DETAIL_CHARS {
        let kept = detail
            .chars()
            .skip(total - CODEX_APP_SERVER_STDERR_DETAIL_CHARS)
            .collect::<String>();
        format!("…{kept}")
    } else {
        detail
    };
    format!("Codex app server closed unexpectedly: {detail}")
}

pub fn spawn_codex_app_server_reader(
    stdout: ChildStdout,
    stderr: Option<ChildStderr>,
) -> mpsc::Receiver<Result<serde_json::Value, String>> {
    spawn_message_reader(
        stdout,
        stderr.map(spawn_codex_app_server_stderr_tail),
        CodexClientOptions::desktop(),
    )
}

fn spawn_message_reader(
    stdout: ChildStdout,
    stderr_tail: Option<mpsc::Receiver<String>>,
    options: CodexClientOptions,
) -> mpsc::Receiver<Result<serde_json::Value, String>> {
    let (sender, receiver) = mpsc::sync_channel(options.channel_capacity);
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        loop {
            let message = match with_protocol_frame(
                &mut reader,
                options.max_frame_bytes,
                options.wire_format,
                |line| serde_json::from_slice(line),
            ) {
                Ok(Some(parsed)) => parsed.map_err(|error| match options.wire_format {
                    CodexWireFormat::Desktop => {
                        format!("Codex app server returned invalid JSON: {error}")
                    }
                    CodexWireFormat::Cli => {
                        format!("Codex app-server returned invalid JSON: {error}")
                    }
                }),
                Ok(None) => Err(match options.wire_format {
                    CodexWireFormat::Desktop => {
                        let tail = stderr_tail
                            .as_ref()
                            .and_then(|tail| tail.recv_timeout(Duration::from_millis(500)).ok())
                            .unwrap_or_default();
                        codex_app_server_closed_message(&tail)
                    }
                    CodexWireFormat::Cli => "Codex app-server closed its output stream".into(),
                }),
                Err(error) => Err(match options.wire_format {
                    CodexWireFormat::Desktop => {
                        format!("could not read the Codex app-server response: {error}")
                    }
                    CodexWireFormat::Cli => error,
                }),
            };
            let stop = message.is_err();
            if sender.send(message).is_err() || stop {
                break;
            }
        }
    });
    receiver
}

pub fn read_bounded_protocol_line<R: BufRead>(
    reader: &mut R,
    max_bytes: usize,
) -> Result<Option<Vec<u8>>, String> {
    read_protocol_frame(reader, max_bytes, CodexWireFormat::Desktop)
}

pub fn read_protocol_frame<R: BufRead>(
    reader: &mut R,
    max_bytes: usize,
    wire: CodexWireFormat,
) -> Result<Option<Vec<u8>>, String> {
    with_protocol_frame(reader, max_bytes, wire, |line| line.to_vec())
}

/// Most token frames fit in the pipe reader's existing buffer. Only a frame
/// that spans multiple reads needs a separate allocation before decoding.
fn with_protocol_frame<R: BufRead, T>(
    reader: &mut R,
    max_bytes: usize,
    wire: CodexWireFormat,
    decode: impl FnOnce(&[u8]) -> T,
) -> Result<Option<T>, String> {
    let mut line = Vec::new();
    loop {
        let available = reader.fill_buf().map_err(|error| match wire {
            CodexWireFormat::Desktop => format!("could not read protocol data: {error}"),
            CodexWireFormat::Cli => {
                format!("could not read Codex app-server protocol data: {error}")
            }
        })?;
        if available.is_empty() {
            return if line.is_empty() {
                Ok(None)
            } else {
                Err(match wire {
                    CodexWireFormat::Desktop => {
                        "protocol response ended before its newline terminator".into()
                    }
                    CodexWireFormat::Cli => {
                        "Codex app-server closed with an unterminated protocol frame".into()
                    }
                })
            };
        }
        let newline = memchr::memchr(b'\n', available);
        let consumed = newline.map_or(available.len(), |index| index + 1);
        let payload_len = newline.unwrap_or(consumed);
        if line
            .len()
            .checked_add(payload_len)
            .is_none_or(|length| length > max_bytes)
        {
            return Err(match wire {
                CodexWireFormat::Desktop => {
                    format!("protocol response exceeded the {max_bytes} byte size limit")
                }
                CodexWireFormat::Cli => {
                    format!("Codex app-server frame exceeded the {max_bytes}-byte limit")
                }
            });
        }
        if newline.is_some() {
            let frame = if line.is_empty() {
                &available[..payload_len]
            } else {
                line.extend_from_slice(&available[..payload_len]);
                &line[..]
            };
            let value = decode(frame.strip_suffix(b"\r").unwrap_or(frame));
            reader.consume(consumed);
            return Ok(Some(value));
        }
        line.extend_from_slice(&available[..payload_len]);
        reader.consume(consumed);
    }
}

pub fn write_codex_app_server_message(
    stdin: &mut ChildStdin,
    message: &serde_json::Value,
) -> Result<(), String> {
    write_message(stdin, message, CodexClientOptions::desktop())
}
pub fn write_message(
    stdin: &mut ChildStdin,
    message: &serde_json::Value,
    options: CodexClientOptions,
) -> Result<(), String> {
    let mut bytes = serde_json::to_vec(message).map_err(|error| error.to_string())?;
    if options
        .max_request_bytes
        .is_some_and(|limit| bytes.len() > limit)
    {
        return Err(format!(
            "Codex app-server request exceeded the {}-byte frame limit",
            options.max_request_bytes.unwrap()
        ));
    }
    bytes.push(b'\n');
    stdin
        .write_all(&bytes)
        .and_then(|_| stdin.flush())
        .map_err(|error| match options.wire_format {
            CodexWireFormat::Desktop => {
                format!("could not write to the Codex usage service: {error}")
            }
            CodexWireFormat::Cli => error.to_string(),
        })
}

pub fn receive_codex_app_server_response(
    messages: &mpsc::Receiver<Result<serde_json::Value, String>>,
    request_id: u64,
    deadline: Instant,
) -> Result<serde_json::Value, String> {
    receive_codex_app_server_response_until(messages, request_id, deadline, || false)
}

/// Wait for one app-server response in short slices so a Stop pressed while
/// Codex is still starting (MCP servers, a slow resume) ends the wait at once.
pub fn receive_codex_app_server_response_until(
    messages: &mpsc::Receiver<Result<serde_json::Value, String>>,
    request_id: u64,
    deadline: Instant,
    cancelled: impl Fn() -> bool,
) -> Result<serde_json::Value, String> {
    loop {
        if cancelled() {
            return Err("Codex request was stopped".into());
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err("Codex usage request timed out".into());
        }
        let message = match messages.recv_timeout(remaining.min(Duration::from_millis(250))) {
            Ok(message) => message?,
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                return Err("Codex usage service disconnected".to_string())
            }
        };
        if message.get("id").and_then(serde_json::Value::as_u64) == Some(request_id) {
            return Ok(message);
        }
    }
}

pub fn receive_codex_turn_response(
    host: &dyn RunnerHost,
    request: &ProviderChatRequest,
    messages: &mpsc::Receiver<Result<serde_json::Value, String>>,
    request_id: u64,
    deadline: Instant,
) -> anyhow::Result<serde_json::Value> {
    let cancelled = || host.is_cancelled(&request.session_id);
    codex_startup::receive(messages, request_id, deadline, cancelled).map_err(|error| {
        match host.is_cancelled(&request.session_id) {
            true => anyhow::anyhow!("{}", host.stop_message(&request.session_id)),
            false => anyhow::Error::msg(error),
        }
    })
}

pub fn codex_app_server_result(response: &serde_json::Value) -> Result<serde_json::Value, String> {
    if let Some(error) = response.get("error") {
        return Err(error
            .get("message")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("Codex could not load account usage")
            .to_string());
    }
    response
        .get("result")
        .cloned()
        .ok_or_else(|| "Codex usage response did not include a result".into())
}

/// Existing desktop and CLI wire budgets are explicit, rather than silently
/// increasing either host's queue or frame limits during client consolidation.
#[derive(Clone, Copy, Debug)]
pub enum CodexWireFormat {
    Desktop,
    Cli,
}
#[derive(Clone, Copy, Debug)]
pub struct CodexClientOptions {
    pub max_frame_bytes: usize,
    pub channel_capacity: usize,
    pub max_request_bytes: Option<usize>,
    pub wire_format: CodexWireFormat,
    pub service: bool,
}
impl CodexClientOptions {
    pub fn desktop() -> Self {
        Self {
            max_frame_bytes: MAX_CODEX_APP_SERVER_MESSAGE_BYTES,
            channel_capacity: CODEX_APP_SERVER_CHANNEL_CAPACITY,
            max_request_bytes: None,
            wire_format: CodexWireFormat::Desktop,
            service: false,
        }
    }
    pub fn cli() -> Self {
        Self {
            max_frame_bytes: 1024 * 1024,
            channel_capacity: 64,
            max_request_bytes: Some(1024 * 1024),
            wire_format: CodexWireFormat::Cli,
            service: false,
        }
    }
}

/// One process, bounded protocol reader, stderr collector and cleanup owner.
/// Callers retain their own request lifecycle and approval callbacks.
pub struct CodexClient {
    child: super::support::ProviderProcessGuard,
    stdin: Option<ChildStdin>,
    messages: Option<mpsc::Receiver<Result<serde_json::Value, String>>>,
    pub stderr_output: std::sync::Arc<std::sync::Mutex<String>>,
}
impl CodexClient {
    pub(super) fn process(&mut self) -> &mut crate::process_guard::GuardedChild {
        &mut self.child.child
    }

    pub fn spawn(
        command: std::process::Command,
        options: CodexClientOptions,
    ) -> std::io::Result<Self> {
        Self::spawn_inner(command, options, None)
    }

    pub(super) fn spawn_chat(
        mut command: std::process::Command,
        options: CodexClientOptions,
    ) -> std::io::Result<(Self, mpsc::Receiver<(String, CodexCapacityRetry)>)> {
        let (sender, receiver) = mpsc::sync_channel(8);
        if matches!(options.wire_format, CodexWireFormat::Desktop) {
            let filter = command
                .get_envs()
                .find(|(key, _)| *key == "RUST_LOG")
                .map(|(_, value)| value.map(|value| value.to_string_lossy().into_owned()))
                .unwrap_or_else(|| std::env::var("RUST_LOG").ok())
                .unwrap_or_else(|| "error".into());
            command.env("LOG_FORMAT", "json").env(
                "RUST_LOG",
                format!("{filter},{RESPONSE_RETRY_LOG_TARGET}=warn"),
            );
        }
        Ok((Self::spawn_inner(command, options, Some(sender))?, receiver))
    }

    fn spawn_inner(
        mut command: std::process::Command,
        options: CodexClientOptions,
        capacity: Option<mpsc::SyncSender<(String, CodexCapacityRetry)>>,
    ) -> std::io::Result<Self> {
        use std::process::Stdio;
        command
            .args(["app-server", "--stdio"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        super::support::configure_provider_process_group(&mut command);
        let child = if options.service {
            crate::process_guard::spawn_service(&mut command)?
        } else {
            crate::process_guard::spawn_guarded(&mut command)?
        };
        let mut child = super::support::ProviderProcessGuard::new(child);
        let pipe =
            |name: &str| std::io::Error::other(format!("Codex app server {name} is unavailable"));
        let stdin = child.stdin.take().ok_or_else(|| pipe("input"))?;
        let stdout = child.stdout.take().ok_or_else(|| pipe("output"))?;
        let stderr = child.stderr.take().ok_or_else(|| pipe("error output"))?;
        let stderr_output = std::sync::Arc::new(std::sync::Mutex::new(String::new()));
        let stderr_tail = match options.wire_format {
            CodexWireFormat::Desktop => Some(spawn_stderr_tail(stderr, capacity)),
            CodexWireFormat::Cli => {
                let output = stderr_output.clone();
                std::thread::spawn(move || {
                    // Retain the CLI's first 64 KiB, but drain the rest so a
                    // verbose child cannot stall on its stderr pipe.
                    let mut reader = BufReader::new(stderr);
                    let mut kept = Vec::new();
                    let mut buf = [0u8; 4096];
                    loop {
                        match reader.read(&mut buf) {
                            Ok(0) | Err(_) => break,
                            Ok(n) => {
                                let take = n.min((64 * 1024usize).saturating_sub(kept.len()));
                                kept.extend_from_slice(&buf[..take]);
                            }
                        }
                    }
                    if let Ok(mut output) = output.lock() {
                        *output = String::from_utf8_lossy(&kept).into_owned();
                    }
                });
                None
            }
        };
        let messages = spawn_message_reader(stdout, stderr_tail, options);
        Ok(Self {
            child,
            stdin: Some(stdin),
            messages: Some(messages),
            stderr_output,
        })
    }
    pub fn take_io(
        &mut self,
    ) -> Result<
        (
            ChildStdin,
            mpsc::Receiver<Result<serde_json::Value, String>>,
        ),
        String,
    > {
        let stdin = self
            .stdin
            .take()
            .ok_or("Codex client input was already taken")?;
        let messages = self
            .messages
            .take()
            .ok_or("Codex client output was already taken")?;
        Ok((stdin, messages))
    }
    pub fn child_mut(&mut self) -> &mut std::process::Child {
        &mut self.child
    }
}

#[cfg(all(test, unix))]
mod client_tests {
    use super::*;

    fn peer(script: &str) -> std::process::Command {
        let mut command = std::process::Command::new("/bin/sh");
        command.args(["-c", script]);
        command
    }

    #[test]
    fn desktop_chat_reads_first_capacity_retry_from_stderr_before_exit() {
        let log = serde_json::json!({
            "target": RESPONSE_RETRY_LOG_TARGET,
            "fields": {
                "message": "stream disconnected - retrying sampling request (1/5 in 315.946643333s)...",
                "turn_id": "provider-turn",
                "retries": 1,
                "max_retries": 5,
                "sampling_error": "Selected model is at capacity. Please try a different model."
            },
        });
        let mut command = peer("printf '%s\\n' \"$CAPACITY_FIXTURE\" >&2; IFS= read -r line");
        command.env("CAPACITY_FIXTURE", log.to_string());
        let (mut client, capacity) =
            CodexClient::spawn_chat(command, CodexClientOptions::desktop()).unwrap();
        let (turn_id, retry) = capacity.recv_timeout(Duration::from_secs(2)).unwrap();
        assert_eq!(turn_id, "provider-turn");
        assert_eq!((retry.attempt, retry.max_attempts), (1, 5));
        let remaining = retry
            .deadline
            .unwrap()
            .saturating_duration_since(Instant::now());
        assert!((Duration::from_secs(313)..=Duration::from_secs(316)).contains(&remaining));
        assert!(client.child_mut().try_wait().unwrap().is_none());

        let mut network = log.clone();
        network["fields"]["sampling_error"] = "stream closed by server".into();
        assert!(capacity_retry_from_stderr(&serde_json::to_vec(&network).unwrap()).is_none());
        let mut unknown_delay = log;
        unknown_delay["fields"]["message"] = "retrying".into();
        assert_eq!(
            capacity_retry_from_stderr(&serde_json::to_vec(&unknown_delay).unwrap())
                .unwrap()
                .1
                .deadline,
            None
        );
    }

    #[test]
    fn both_wire_formats_enforce_frames_before_decoding() {
        for wire in [CodexWireFormat::Desktop, CodexWireFormat::Cli] {
            let mut exact = std::io::Cursor::new(b"{}\r\n");
            assert_eq!(
                read_protocol_frame(&mut exact, 3, wire).unwrap(),
                Some(b"{}".to_vec())
            );
            let mut oversized = std::io::Cursor::new(b"12345\n");
            assert!(read_protocol_frame(&mut oversized, 4, wire)
                .unwrap_err()
                .contains("limit"));
            let mut partial = std::io::Cursor::new(b"{}");
            assert!(read_protocol_frame(&mut partial, 4, wire).is_err());
            // Exercise both the borrowed-buffer and multi-read paths, including
            // a CRLF split across reads and multiple frames in one buffer.
            for capacity in 1..=12 {
                let mut input = BufReader::with_capacity(capacity, &b"{}\r\n[12]\n\n"[..]);
                for expected in [&b"{}"[..], &b"[12]"[..], &b""[..]] {
                    assert_eq!(
                        read_protocol_frame(&mut input, 4, wire).unwrap().as_deref(),
                        Some(expected)
                    );
                }
                assert!(read_protocol_frame(&mut input, 4, wire).unwrap().is_none());
            }
        }
    }

    #[test]
    fn rejected_cli_request_does_not_write_a_partial_frame() {
        let mut options = CodexClientOptions::cli();
        options.max_request_bytes = Some(32);
        let mut client =
            CodexClient::spawn(peer("IFS= read -r line; printf '%s\n' \"$line\""), options)
                .unwrap();
        let (mut stdin, messages) = client.take_io().unwrap();
        let oversized = serde_json::json!({"text":"x".repeat(64)});
        assert!(write_message(&mut stdin, &oversized, options)
            .unwrap_err()
            .contains("frame limit"));
        let valid = serde_json::json!({"id":1});
        write_message(&mut stdin, &valid, options).unwrap();
        assert_eq!(
            messages
                .recv_timeout(Duration::from_secs(3))
                .unwrap()
                .unwrap(),
            valid
        );
        assert!(client.take_io().is_err());
    }

    #[test]
    fn cli_stderr_is_bounded_and_drained_without_blocking_protocol() {
        let mut client = CodexClient::spawn(
            peer("head -c 131072 /dev/zero >&2; printf '{\"ready\":true}\n'; sleep 30"),
            CodexClientOptions::cli(),
        )
        .unwrap();
        let (_stdin, messages) = client.take_io().unwrap();
        let captured = client.stderr_output.clone();
        assert_eq!(
            messages
                .recv_timeout(Duration::from_secs(3))
                .unwrap()
                .unwrap()["ready"],
            true
        );
        let started = Instant::now();
        drop(client);
        assert!(
            started.elapsed() < Duration::from_secs(3),
            "client drop must terminate its process group"
        );
        let deadline = Instant::now() + Duration::from_secs(1);
        while captured.lock().unwrap().is_empty() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(captured.lock().unwrap().len(), 64 * 1024);
    }
}

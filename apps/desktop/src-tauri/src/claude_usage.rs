//! Claude plan usage, asked of the official Claude Code CLI.
//!
//! Gyro starts the installed `claude` in its stream-json mode and sends one
//! `get_usage` control request, the structured form of its own `/usage`. No
//! user message is sent, so there is no model turn and nothing is spent from
//! the plan. The CLI does its own authentication: Gyro never reads its OAuth
//! token, keychain entry or credential file, and calls no account API itself.

use crate::{
    providers::{process::command_for_provider, stdout::provider_rate_limit_window_label},
    stores::to_string,
    usage::{
        fetch::{plan_window_status, record_streamed_provider_rate_limits},
        types::ProviderRateLimitWindow,
    },
    usage_poll::UsagePoll,
};
use serde_json::Value;
use std::{
    io::{BufRead, BufReader, Read, Write},
    process::Stdio,
    sync::{mpsc, Mutex, MutexGuard, OnceLock},
    time::{Duration, Instant},
};

/// Usually about a second; a hung keychain prompt must not wedge the poll lock.
const CLAUDE_USAGE_TIMEOUT: Duration = Duration::from_secs(20);
/// The CLI asks the account, which rate-limits frequent readers. Every window
/// and chat shares one reading, refreshed sooner right after a turn.
const CLAUDE_USAGE_HOLD: Duration = Duration::from_secs(120);
const CLAUDE_FRESH_USAGE_MAX_AGE: Duration = Duration::from_secs(30);
const CLAUDE_PARTIAL_USAGE_HOLD: Duration = Duration::from_secs(60);
const CLAUDE_USAGE_MAX_OUTPUT: u64 = 1024 * 1024;
const REQUEST_ID: &str = "gyro-usage";

type ClaudePoll = UsagePoll<Vec<ProviderRateLimitWindow>>;

fn poll() -> MutexGuard<'static, ClaudePoll> {
    static POLL: OnceLock<Mutex<ClaudePoll>> = OnceLock::new();
    POLL.get_or_init(|| {
        Mutex::new(
            UsagePoll::holding(CLAUDE_USAGE_HOLD)
                .holding_partial_for(CLAUDE_PARTIAL_USAGE_HOLD, |windows| {
                    windows.iter().any(|window| window.used_percent.is_none())
                }),
        )
    })
    .lock()
    .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Bring the stored Claude windows up to date, at most once per hold.
///
/// Only a real CLI answer is written, and it merges. Writing a cached answer
/// again could overwrite a `rate_limit_event` a turn recorded since.
pub(crate) fn refresh_claude_usage(fresh: bool) -> Result<(), String> {
    let max_age = fresh.then_some(CLAUDE_FRESH_USAGE_MAX_AGE);
    poll()
        .read_within(Instant::now(), max_age, |_| {
            let windows = read_claude_usage()?;
            record_streamed_provider_rate_limits("anthropic", &windows);
            Ok(windows)
        })
        .map(|_| ())
}

/// Drop the held answer: a sign-in may have fixed a failure or changed account.
pub(crate) fn forget_claude_usage() {
    poll().forget();
}

fn read_claude_usage() -> Result<Vec<ProviderRateLimitWindow>, String> {
    let mut process = command_for_provider("claude", "anthropic").map_err(to_string)?;
    process
        .args([
            "-p",
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--verbose",
            "--no-session-persistence",
            // No MCP servers, and no settings files: their hooks must not run
            // for a background reading.
            "--strict-mcp-config",
            "--setting-sources",
            "",
        ])
        .current_dir(std::env::temp_dir())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = gyro_core::process_guard::spawn_service(&mut process)
        .map_err(|error| format!("could not start Claude Code to read usage: {error}"))?;
    let result = (|| {
        // Held open until the reply: closing stdin ends the CLI's session.
        let mut stdin = child
            .stdin
            .take()
            .ok_or_else(|| "Claude Code usage input is unavailable".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Claude Code usage output is unavailable".to_string())?;
        writeln!(stdin, "{}", usage_request())
            .and_then(|()| stdin.flush())
            .map_err(|error| format!("could not ask Claude Code for usage: {error}"))?;
        let (sender, receiver) = mpsc::channel();
        std::thread::spawn(move || {
            let reply = BufReader::new(stdout.take(CLAUDE_USAGE_MAX_OUTPUT))
                .lines()
                .map_while(Result::ok)
                .filter_map(|line| serde_json::from_str::<Value>(&line).ok())
                .find_map(|frame| usage_reply(&frame));
            let _ = sender.send(reply);
        });
        match receiver.recv_timeout(CLAUDE_USAGE_TIMEOUT) {
            Ok(Some(reply)) => reply,
            Ok(None) => Err("Claude Code closed without reporting plan usage.".into()),
            Err(_) => Err("Claude Code took too long to report plan usage.".into()),
        }
    })();
    let _ = child.kill();
    let _ = child.wait();
    claude_usage_windows(&result?)
}

fn usage_request() -> Value {
    serde_json::json!({
        "type": "control_request",
        "request_id": REQUEST_ID,
        // skip_behaviors leaves out the local transcript scan /usage also does.
        "request": { "subtype": "get_usage", "detached": true, "skip_behaviors": true },
    })
}

/// The answer to Gyro's request, or `None` for any other frame.
fn usage_reply(frame: &Value) -> Option<Result<Value, String>> {
    let response = frame.get("response")?;
    if frame.get("type")?.as_str()? != "control_response"
        || response.get("request_id")?.as_str()? != REQUEST_ID
    {
        return None;
    }
    if response.get("subtype").and_then(Value::as_str) == Some("success") {
        return Some(Ok(response.get("response").cloned().unwrap_or_default()));
    }
    let detail = response
        .get("error")
        .and_then(Value::as_str)
        .unwrap_or("unknown error");
    Some(Err(format!(
        "Claude Code could not report plan usage: {detail}"
    )))
}

/// Map the reply onto the same window ids the chat stream uses.
///
/// An API-key account has no plan windows, which is an empty reading rather
/// than a failure.
fn claude_usage_windows(reply: &Value) -> Result<Vec<ProviderRateLimitWindow>, String> {
    if reply.get("rate_limits_available").and_then(Value::as_bool) == Some(false) {
        return Ok(Vec::new());
    }
    let limits = reply
        .get("rate_limits")
        .filter(|limits| limits.is_object())
        .ok_or_else(|| "Claude Code reported no plan usage.".to_string())?;
    Ok([
        "five_hour",
        "seven_day",
        "seven_day_opus",
        "seven_day_sonnet",
    ]
    .into_iter()
    .filter_map(|key| {
        let window = limits.get(key).filter(|window| window.is_object())?;
        // Always 0-100 here, unlike the stream's 0-1 fraction: 1 means 1%.
        let used_percent = window
            .get("utilization")
            .and_then(Value::as_f64)
            .map(|value| value.round().clamp(0.0, 100.0) as i32);
        let (id, label) = provider_rate_limit_window_label(key);
        Some(ProviderRateLimitWindow {
            id,
            label,
            status: used_percent.map_or("ok", plan_window_status).into(),
            used_percent,
            resets_at: window
                .get("resets_at")
                .and_then(Value::as_str)
                .map(str::to_string),
        })
    })
    .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_usage_request_carries_no_prompt() {
        let request = usage_request();
        assert_eq!(request["type"], "control_request");
        assert_eq!(request["request"]["subtype"], "get_usage");
        assert!(request.get("message").is_none());
    }

    #[test]
    fn plan_levels_are_percentages_under_the_stream_window_ids() {
        let windows = claude_usage_windows(&json!({
            "rate_limits_available": true,
            "rate_limits": {
                "five_hour": { "utilization": 1, "resets_at": "2026-12-02T20:50:00+00:00" },
                "seven_day": { "utilization": 84.6, "resets_at": "2026-12-06T17:00:00+00:00" },
                "seven_day_opus": null,
                "extra_usage": { "utilization": null }
            }
        }))
        .unwrap();
        assert_eq!(windows.len(), 2);
        assert_eq!(windows[0].id, "five-hour");
        assert_eq!(windows[0].used_percent, Some(1));
        assert_eq!(windows[1].id, "weekly");
        assert_eq!(windows[1].used_percent, Some(85));
        assert_eq!(windows[1].status, "warning");
    }

    #[test]
    fn an_api_key_account_has_no_windows_and_no_error() {
        let reply = json!({ "rate_limits_available": false, "rate_limits": null });
        assert_eq!(claude_usage_windows(&reply), Ok(vec![]));
        assert!(claude_usage_windows(&json!({})).is_err());
    }

    #[test]
    fn only_the_matching_control_response_is_a_reply() {
        assert!(usage_reply(&json!({ "type": "system", "subtype": "init" })).is_none());
        assert!(usage_reply(&json!({
            "type": "control_response",
            "response": { "subtype": "success", "request_id": "other", "response": {} }
        }))
        .is_none());
        let refused = usage_reply(&json!({
            "type": "control_response",
            "response": { "subtype": "error", "request_id": REQUEST_ID, "error": "unsupported" }
        }));
        assert!(refused.unwrap().unwrap_err().contains("unsupported"));
    }

    /// Reads the signed-in account. Run by hand: it needs a Claude login.
    #[test]
    #[ignore]
    fn live_claude_code_reports_plan_usage() {
        let windows = read_claude_usage().unwrap();
        assert!(windows.iter().any(|window| window.used_percent.is_some()));
    }
}

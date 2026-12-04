//! Google Antigravity plan usage via `agy -p /usage --output-format json`.
//!
//! `/usage` is a local slash command handled directly by the CLI: zero model
//! turns, zero tokens, no conversation created, and Gyro never reads provider
//! credentials. It returns structured quota groups with 5-hour and weekly
//! remaining fractions and RFC3339 reset timestamps.

use crate::{
    providers::process::command_for_provider,
    stores::to_string,
    usage::{
        fetch::plan_window_status,
        types::{ProviderRateLimitWindow, ProviderUsageSnapshot},
    },
    usage_poll,
};
use std::{
    collections::HashSet,
    io::Read,
    process::Stdio,
    sync::{Mutex, MutexGuard, OnceLock},
    time::{Duration, Instant},
};

/// Bounded wait for `agy -p /usage`: usually ~2-3s, but never wedge the poll lock.
const ANTIGRAVITY_USAGE_CLI_TIMEOUT: Duration = Duration::from_secs(20);
/// Idle polls share a 5-minute reading; post-turn `fresh` polls refresh after 60s.
const ANTIGRAVITY_USAGE_HOLD: Duration = Duration::from_secs(300);
const ANTIGRAVITY_FRESH_USAGE_MAX_AGE: Duration = Duration::from_secs(60);

fn poll() -> MutexGuard<'static, usage_poll::UsagePoll<ProviderUsageSnapshot>> {
    static POLL: OnceLock<Mutex<usage_poll::UsagePoll<ProviderUsageSnapshot>>> = OnceLock::new();
    POLL.get_or_init(|| Mutex::new(usage_poll::UsagePoll::holding(ANTIGRAVITY_USAGE_HOLD)))
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Drop the held answer: a sign-in may have fixed a failure or changed account.
pub(crate) fn forget_antigravity_usage() {
    poll().forget();
}

/// Read Antigravity's plan windows, coalescing repeat hovers and window polls.
pub(crate) fn fetch_antigravity_provider_usage(
    provider_id: &str,
    fresh: bool,
) -> Result<ProviderUsageSnapshot, String> {
    let max_age = fresh.then_some(ANTIGRAVITY_FRESH_USAGE_MAX_AGE);
    poll().read_within(Instant::now(), max_age, |_| {
        fetch_antigravity_provider_usage_once(provider_id)
    })
}

fn fetch_antigravity_provider_usage_once(
    provider_id: &str,
) -> Result<ProviderUsageSnapshot, String> {
    let mut process = command_for_provider(gyro_core::antigravity_cli::PROGRAM, "antigravity")
        .map_err(to_string)?;
    process
        .args(["-p", "/usage", "--output-format", "json"])
        // Outside any workspace so the CLI does not scan project files for a
        // zero-turn slash command.
        .current_dir(std::env::temp_dir())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = gyro_core::process_guard::spawn_service(&mut process).map_err(|error| {
        let detail = error.to_string();
        if detail.contains("No such file") || detail.contains("not found") {
            gyro_core::install_hint("antigravity")
                .unwrap_or_else(|| "The Antigravity CLI (`agy`) is not installed.".into())
        } else {
            format!("could not start Antigravity to read usage: {detail}")
        }
    })?;
    let mut stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Antigravity usage output is unavailable".to_string())?;
    let mut stderr = child.stderr.take();
    let (sender, receiver) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut out = String::new();
        let _ = stdout.read_to_string(&mut out);
        let mut err = String::new();
        if let Some(mut stderr) = stderr.take() {
            let _ = stderr.read_to_string(&mut err);
        }
        let _ = sender.send((out, err));
    });
    let (stdout_text, stderr_text) = match receiver.recv_timeout(ANTIGRAVITY_USAGE_CLI_TIMEOUT) {
        Ok(output) => output,
        Err(_) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err("Antigravity took too long to report plan usage.".into());
        }
    };
    let _ = child.wait();
    let combined = format!("{stdout_text}\n{stderr_text}");
    if gyro_core::antigravity_cli::needs_sign_in(&combined) {
        return Err(gyro_core::antigravity_cli::SIGN_IN_HINT.into());
    }
    let payload: serde_json::Value = serde_json::from_str(stdout_text.trim())
        .map_err(|_| "Antigravity usage output could not be read.".to_string())?;
    let windows = provider_usage_windows_from_antigravity_usage(&payload)?;
    Ok(ProviderUsageSnapshot {
        stale: false,
        error: None,
        provider_id: provider_id.into(),
        windows,
        fetched_at: chrono::Utc::now().to_rfc3339(),
    })
}

/// Parse `agy -p /usage --output-format json` into Gyro plan windows.
///
/// Prefers the structured `command.data.groups[].buckets[]` payload and falls
/// back to the tab-separated `response` text when `command.data` is absent.
pub(crate) fn provider_usage_windows_from_antigravity_usage(
    payload: &serde_json::Value,
) -> Result<Vec<ProviderRateLimitWindow>, String> {
    if let Some(status) = payload.get("status").and_then(serde_json::Value::as_str) {
        if !status.eq_ignore_ascii_case("SUCCESS") {
            let detail = payload
                .get("error")
                .and_then(|value| {
                    value
                        .as_str()
                        .or_else(|| value.get("message").and_then(serde_json::Value::as_str))
                })
                .map(str::trim)
                .filter(|text| !text.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| format!("Antigravity usage ended with status {status}."));
            return Err(detail);
        }
    }

    let mut windows = antigravity_windows_from_groups(payload);
    if windows.is_empty() {
        if let Some(response) = payload.get("response").and_then(serde_json::Value::as_str) {
            windows = antigravity_windows_from_tsv(response);
        }
    }
    if windows.is_empty() {
        return Err("Antigravity reported no plan usage window for this account.".into());
    }
    Ok(windows)
}

fn antigravity_windows_from_groups(payload: &serde_json::Value) -> Vec<ProviderRateLimitWindow> {
    let Some(groups) = payload
        .pointer("/command/data/groups")
        .and_then(serde_json::Value::as_array)
    else {
        return Vec::new();
    };
    let multiple_groups = groups.len() > 1;
    let mut windows = Vec::new();
    let mut seen = HashSet::new();

    for (group_index, group) in groups.iter().enumerate() {
        let group_name = group
            .get("name")
            .and_then(serde_json::Value::as_str)
            .unwrap_or_default()
            .trim();
        let Some(buckets) = group.get("buckets").and_then(serde_json::Value::as_array) else {
            continue;
        };
        let mut group_windows: Vec<(u8, ProviderRateLimitWindow)> = Vec::new();
        for bucket in buckets {
            let Some(remaining_fraction) = bucket
                .get("remaining_fraction")
                .and_then(serde_json::Value::as_f64)
            else {
                continue;
            };
            let window_kind = bucket
                .get("window")
                .and_then(serde_json::Value::as_str)
                .unwrap_or_default();
            let bucket_name = bucket
                .get("name")
                .and_then(serde_json::Value::as_str)
                .unwrap_or_default();
            let raw_id = bucket
                .get("id")
                .and_then(serde_json::Value::as_str)
                .map(str::trim)
                .filter(|id| !id.is_empty());
            let (rank, span_id, span_label) = antigravity_window_span(window_kind, bucket_name);
            let id = if !multiple_groups {
                span_id.to_string()
            } else if let Some(raw_id) = raw_id {
                raw_id.to_ascii_lowercase().replace([' ', '_'], "-")
            } else {
                format!("group-{group_index}-{span_id}")
            };
            if !seen.insert(id.clone()) {
                continue;
            }
            let label = antigravity_window_label(group_name, span_label, multiple_groups);
            let used_percent = used_percent_from_remaining_fraction(remaining_fraction);
            let resets_at = bucket
                .get("reset_time")
                .and_then(serde_json::Value::as_str)
                .and_then(parse_active_reset_time);
            group_windows.push((
                rank,
                ProviderRateLimitWindow {
                    id,
                    label,
                    status: plan_window_status(used_percent).into(),
                    used_percent: Some(used_percent),
                    resets_at,
                },
            ));
        }
        // Shorter window first (5-hour before weekly) inside each quota group.
        group_windows.sort_by_key(|(rank, _)| *rank);
        windows.extend(group_windows.into_iter().map(|(_, window)| window));
    }
    windows
}

fn antigravity_windows_from_tsv(text: &str) -> Vec<ProviderRateLimitWindow> {
    let mut parsed_rows: Vec<(String, String, i32, Option<String>)> = Vec::new();
    let mut group_names = Vec::new();
    for line in text.lines() {
        let cols: Vec<&str> = line.split('\t').map(str::trim).collect();
        if cols.len() < 3 {
            continue;
        }
        let group_name = cols[0];
        let bucket_name = cols[1];
        let Some(remaining_pct) = cols[2]
            .strip_suffix('%')
            .and_then(|value| value.trim().parse::<f64>().ok())
        else {
            continue;
        };
        let used_percent = (100.0 - remaining_pct.clamp(0.0, 100.0)).round() as i32;
        let resets_at = cols.get(3).and_then(|raw| parse_active_reset_time(raw));
        if !group_names.iter().any(|name| name == group_name) {
            group_names.push(group_name.to_string());
        }
        parsed_rows.push((
            group_name.to_string(),
            bucket_name.to_string(),
            used_percent,
            resets_at,
        ));
    }
    let multiple_groups = group_names.len() > 1;
    let mut windows = Vec::new();
    let mut seen = HashSet::new();
    for group_name in &group_names {
        let slug = short_group_slug(group_name);
        let mut group_windows: Vec<(u8, ProviderRateLimitWindow)> = Vec::new();
        for (row_group, bucket_name, used_percent, resets_at) in &parsed_rows {
            if row_group != group_name {
                continue;
            }
            let (rank, span_id, span_label) = antigravity_window_span("", bucket_name);
            let id = if multiple_groups {
                format!("{slug}-{span_id}")
            } else {
                span_id.to_string()
            };
            if !seen.insert(id.clone()) {
                continue;
            }
            group_windows.push((
                rank,
                ProviderRateLimitWindow {
                    id,
                    label: antigravity_window_label(group_name, span_label, multiple_groups),
                    status: plan_window_status(*used_percent).into(),
                    used_percent: Some(*used_percent),
                    resets_at: resets_at.clone(),
                },
            ));
        }
        group_windows.sort_by_key(|(rank, _)| *rank);
        windows.extend(group_windows.into_iter().map(|(_, window)| window));
    }
    windows
}

fn used_percent_from_remaining_fraction(remaining_fraction: f64) -> i32 {
    if !remaining_fraction.is_finite() {
        return 0;
    }
    let remaining = remaining_fraction.clamp(0.0, 1.0);
    ((1.0 - remaining) * 100.0).round().clamp(0.0, 100.0) as i32
}

/// Epoch-zero (`1970-01-01T00:00:00Z`) means the bucket has not started a
/// window yet, not that it expired in 1970. Drop it so callers do not treat an
/// unused 100%-remaining allowance as rolled over.
fn parse_active_reset_time(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let parsed = chrono::DateTime::parse_from_rfc3339(trimmed).ok()?;
    if parsed.timestamp() <= 0 {
        return None;
    }
    Some(parsed.with_timezone(&chrono::Utc).to_rfc3339())
}

fn antigravity_window_span(
    window_kind: &str,
    bucket_name: &str,
) -> (u8, &'static str, &'static str) {
    let kind = window_kind.trim().to_ascii_lowercase();
    let name = bucket_name.trim().to_ascii_lowercase();
    if kind == "5h"
        || kind == "five-hour"
        || kind == "five_hour"
        || name.contains("five hour")
        || name.contains("5-hour")
        || name.contains("5h")
    {
        (0, "five-hour", "5-hour")
    } else if kind == "weekly" || kind == "7d" || name.contains("weekly") {
        (1, "weekly", "Weekly")
    } else if kind == "daily" || kind == "24h" || name.contains("daily") {
        (1, "daily", "Daily")
    } else if kind == "monthly" || name.contains("monthly") {
        (2, "monthly", "Monthly")
    } else {
        (3, "limit", "Limit")
    }
}

fn short_group_label(group_name: &str) -> String {
    let lower = group_name.trim().to_ascii_lowercase();
    if lower.contains("gemini") {
        "Gemini".into()
    } else if lower.contains("claude") && lower.contains("gpt") {
        "Claude & GPT".into()
    } else {
        group_name
            .trim()
            .trim_end_matches(" Models")
            .trim_end_matches(" models")
            .trim()
            .to_string()
    }
}

fn short_group_slug(group_name: &str) -> String {
    let lower = group_name.trim().to_ascii_lowercase();
    if lower.contains("gemini") {
        "gemini".into()
    } else if lower.contains("claude") && lower.contains("gpt") {
        "3p".into()
    } else {
        lower
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
            .collect::<String>()
            .trim_matches('-')
            .to_string()
    }
}

fn antigravity_window_label(group_name: &str, span_label: &str, multiple_groups: bool) -> String {
    if !multiple_groups {
        return format!("{span_label} limit");
    }
    let short = short_group_label(group_name);
    if short.is_empty() {
        format!("{span_label} limit")
    } else {
        format!("{span_label} · {short}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_structured_antigravity_usage_groups_and_ignores_epoch_zero_resets() {
        let payload = json!({
            "conversation_id": "",
            "status": "SUCCESS",
            "response": "Gemini Models\tWeekly Limit Remaining\t92%\t2026-12-05T12:55:36Z\n",
            "duration_seconds": 0,
            "num_turns": 0,
            "command": {
                "name": "usage",
                "data": {
                    "groups": [
                        {
                            "name": "Gemini Models",
                            "buckets": [
                                {
                                    "id": "gemini-weekly",
                                    "name": "Weekly Limit Remaining",
                                    "window": "weekly",
                                    "remaining_fraction": 0.9158809781074524,
                                    "reset_time": "2026-12-05T12:55:36Z"
                                },
                                {
                                    "id": "gemini-5h",
                                    "name": "Five Hour Limit Remaining",
                                    "window": "5h",
                                    "remaining_fraction": 0.7171165347099304,
                                    "reset_time": "2026-11-28T17:55:36Z"
                                }
                            ]
                        },
                        {
                            "name": "Claude and GPT models",
                            "buckets": [
                                {
                                    "id": "3p-weekly",
                                    "name": "Weekly Limit Remaining",
                                    "window": "weekly",
                                    "remaining_fraction": 1.0,
                                    "reset_time": "1970-01-01T00:00:00Z"
                                },
                                {
                                    "id": "3p-5h",
                                    "name": "Five Hour Limit Remaining",
                                    "window": "5h",
                                    "remaining_fraction": 0.0,
                                    "reset_time": "2026-11-28T19:00:00Z"
                                }
                            ]
                        }
                    ]
                }
            }
        });

        let windows = provider_usage_windows_from_antigravity_usage(&payload).unwrap();
        assert_eq!(windows.len(), 4);
        assert_eq!(windows[0].id, "gemini-5h");
        assert_eq!(windows[0].label, "5-hour · Gemini");
        assert_eq!(windows[0].used_percent, Some(28));
        assert_eq!(windows[1].id, "gemini-weekly");
        assert_eq!(windows[1].label, "Weekly · Gemini");
        assert_eq!(windows[1].used_percent, Some(8));
        assert_eq!(windows[2].id, "3p-5h");
        assert_eq!(windows[2].used_percent, Some(100));
        assert_eq!(windows[2].status, "exhausted");
        assert_eq!(windows[3].id, "3p-weekly");
        assert_eq!(windows[3].used_percent, Some(0));
        assert_eq!(windows[3].resets_at, None);
    }

    #[test]
    fn falls_back_to_tsv_response_when_command_data_is_absent() {
        let payload = json!({
            "status": "SUCCESS",
            "response": "Gemini Models\tWeekly Limit Remaining\t93%\t2026-12-05T12:55:36Z\nGemini Models\tFive Hour Limit Remaining\t78%\t2026-11-28T17:55:36Z\n"
        });
        let windows = provider_usage_windows_from_antigravity_usage(&payload).unwrap();
        assert_eq!(windows.len(), 2);
        assert_eq!(windows[0].id, "five-hour");
        assert_eq!(windows[0].used_percent, Some(22));
        assert_eq!(windows[1].id, "weekly");
        assert_eq!(windows[1].used_percent, Some(7));
    }

    #[test]
    fn reports_error_status_and_empty_payloads() {
        let failed = json!({"status": "ERROR", "error": {"message": "Quota service unavailable"}});
        assert_eq!(
            provider_usage_windows_from_antigravity_usage(&failed).unwrap_err(),
            "Quota service unavailable"
        );
        assert!(
            provider_usage_windows_from_antigravity_usage(&json!({"status": "SUCCESS"})).is_err()
        );
    }
}

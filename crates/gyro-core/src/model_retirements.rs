//! Confirmed model retirements for Gyro's integrations, shared with the picker.
use chrono::{NaiveDate, Utc};
use serde::Deserialize;
use std::sync::OnceLock;

#[derive(Deserialize)]
struct Retirements {
    retirements: Vec<Retirement>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Retirement {
    provider_id: String,
    model_ids: Vec<String>,
    scope: String,
    #[serde(default)]
    retired_at: Option<String>,
    replacement: String,
}

/// Strict calendar date validation for `YYYY-MM-DD` retirement dates.
pub fn parse_iso_date(value: &str) -> Option<NaiveDate> {
    if value.len() != 10 {
        return None;
    }
    let parsed = NaiveDate::parse_from_str(value, "%Y-%m-%d").ok()?;
    (parsed.format("%Y-%m-%d").to_string() == value).then_some(parsed)
}

/// True when a retirement has no date (immediate) or its UTC date has arrived.
pub fn is_retirement_active_on(retired_at: Option<&str>, today: NaiveDate) -> bool {
    match retired_at {
        None => true,
        Some(raw) => parse_iso_date(raw).is_some_and(|date| today >= date),
    }
}

/// API-key Codex sessions retain models retired only from ChatGPT sign-in.
/// Unknown custom endpoints and independently hosted OpenRouter models remain usable.
pub fn retired_model_replacement(
    provider_id: &str,
    model_id: &str,
    uses_api_key: bool,
) -> Option<&'static str> {
    retired_model_replacement_on(provider_id, model_id, uses_api_key, Utc::now().date_naive())
}

pub fn retired_model_replacement_on(
    provider_id: &str,
    model_id: &str,
    uses_api_key: bool,
    today: NaiveDate,
) -> Option<&'static str> {
    static FACTS: OnceLock<Retirements> = OnceLock::new();
    let normalized = model_id.trim();
    FACTS
        .get_or_init(|| {
            serde_json::from_str(include_str!(
                "../../../packages/ui/src/model-retirements.json"
            ))
            .expect("bundled model retirements must parse")
        })
        .retirements
        .iter()
        .find(|entry| {
            entry.provider_id == provider_id
                && entry
                    .model_ids
                    .iter()
                    .any(|id| id.trim().eq_ignore_ascii_case(normalized))
                && (entry.scope != "codex-chatgpt" || !uses_api_key)
                && is_retirement_active_on(entry.retired_at.as_deref(), today)
        })
        .map(|entry| entry.replacement.as_str())
}

/// Stop known retired API requests before a provider or tool run is started.
/// Sign-in-only retirements are filtered by the picker; Codex validates its
/// actual authentication route and retains API-key access to those models.
pub fn validate_provider_model(provider_id: &str, model_id: Option<&str>) -> anyhow::Result<()> {
    if let Some(model) = model_id {
        if let Some(replacement) = retired_model_replacement(provider_id, model, true) {
            anyhow::bail!(
                "{provider_id} retired model {model}. Select {replacement} or another available model."
            );
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retired_models_are_scoped_to_the_provider_and_authentication_route() {
        for model in ["gpt-5.5", "gpt-5.4", "gpt-5.4-mini", "gpt-5.3-codex-spark"] {
            assert!(retired_model_replacement("openai", model, false).is_some());
            assert_eq!(retired_model_replacement("openai", model, true), None);
            assert!(validate_provider_model("openai", Some(model)).is_ok());
        }
        // Date-aware retirement: gpt-5.5 was still active on Oct 13, retired on Oct 14.
        let oct_13 = NaiveDate::from_ymd_opt(2026, 10, 13).unwrap();
        let oct_14 = NaiveDate::from_ymd_opt(2026, 10, 14).unwrap();
        assert_eq!(
            retired_model_replacement_on("openai", "gpt-5.5", false, oct_13),
            None
        );
        assert_eq!(
            retired_model_replacement_on("openai", "gpt-5.5", false, oct_14),
            Some("gpt-6.2-sol")
        );
        for model in [
            "deepseek-chat",
            "deepseek-reasoner",
            "deepseek-v4-flash",
            "deepseek-v4-flash-vision-exp",
        ] {
            assert_eq!(
                retired_model_replacement("deepseek", model, true),
                Some("deepseek-flash")
            );
            assert!(validate_provider_model("deepseek", Some(model)).is_err());
            assert!(validate_provider_model("custom:local", Some(model)).is_ok());
        }
        assert!(
            validate_provider_model("openrouter", Some("google/gemini-3-pro-preview")).is_err()
        );
        assert!(validate_provider_model("openrouter", Some("deepseek/deepseek-chat")).is_ok());
        assert!(validate_provider_model("anthropic", Some("claude-haiku-4-5")).is_ok());
        assert!(validate_provider_model("deepseek", Some("deepseek-v4-pro")).is_ok());
        // Antigravity removes Argon and 3.8 Flash on November 30, so they
        // stay selectable that day and retire the next UTC date.
        let nov_30 = NaiveDate::from_ymd_opt(2026, 11, 30).unwrap();
        let dec_1 = NaiveDate::from_ymd_opt(2026, 12, 1).unwrap();
        assert_eq!(
            retired_model_replacement_on("antigravity", "gemini-4-argon", true, nov_30),
            None
        );
        assert_eq!(
            retired_model_replacement_on("antigravity", "gemini-4-argon", true, dec_1),
            Some("gemini-4-carbon")
        );
        assert_eq!(
            retired_model_replacement_on("antigravity", "gemini-3.8-flash", true, nov_30),
            None
        );
        assert_eq!(
            retired_model_replacement_on("antigravity", "gemini-3.8-flash", true, dec_1),
            Some("gemini-4-hydrogen")
        );
        assert_eq!(
            retired_model_replacement_on("openrouter", "google/gemini-4-argon", true, dec_1),
            None
        );
        assert_eq!(
            retired_model_replacement_on("openrouter", "google/gemini-3.8-flash", true, dec_1),
            None
        );
    }
}

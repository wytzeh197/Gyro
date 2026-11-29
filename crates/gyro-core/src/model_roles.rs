//! App-wide model role routing configuration: Orchestrator, Advisor, Workers, and Review.
//!
//! Every slot is optional and defaults to unset so single-provider setups need
//! zero extra configuration. A [`ModelRoleTarget`] captures the provider, optional
//! model id, optional reasoning effort, and optional per-role fast-mode override.

use serde::{Deserialize, Serialize};
use std::collections::HashSet;

pub const MAX_REVIEWER_ROLES: usize = 4;
pub const MIN_ADVISOR_CALLS_PER_TURN: u8 = 1;
pub const MAX_ADVISOR_CALLS_PER_TURN: u8 = 5;
pub const DEFAULT_MAX_ADVISOR_CALLS_PER_TURN: u8 = 2;

#[derive(Clone, Debug, Default, Deserialize, Eq, Hash, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelRoleTarget {
    pub provider_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning_effort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fast_mode: Option<bool>,
}

impl ModelRoleTarget {
    pub fn normalized(self) -> Option<Self> {
        let provider_id = self.provider_id.trim().to_string();
        if provider_id.is_empty() {
            return None;
        }
        let model_id = self
            .model_id
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty());
        let reasoning_effort = self
            .reasoning_effort
            .map(|value| value.trim().to_ascii_lowercase())
            .filter(|value| !value.is_empty());
        Some(Self {
            provider_id,
            model_id,
            reasoning_effort,
            fast_mode: self.fast_mode,
        })
    }

    /// Deduplication identity for role lists and council seats.
    pub fn identity_key(&self) -> (String, String, String, Option<bool>) {
        (
            self.provider_id.trim().to_ascii_lowercase(),
            self.model_id
                .as_deref()
                .map(|value| value.trim().to_ascii_lowercase())
                .unwrap_or_default(),
            self.reasoning_effort
                .as_deref()
                .map(|value| value.trim().to_ascii_lowercase())
                .unwrap_or_default(),
            self.fast_mode,
        )
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ModelRolesConfig {
    /// Default model/effort/speed for new main chat sessions (the Orchestrator).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub orchestrator: Option<ModelRoleTarget>,
    /// Advisory model consulted by the Orchestrator (`gyro_ask_advisor`) or `/advisor`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub advisor: Option<ModelRoleTarget>,
    /// Whether the Orchestrator may call `gyro_ask_advisor` automatically when an Advisor is configured.
    #[serde(default = "default_true")]
    pub advisor_auto_consult: bool,
    /// Per-turn cap on automatic `gyro_ask_advisor` tool calls.
    #[serde(default = "default_max_advisor_calls")]
    pub max_advisor_calls_per_turn: u8,
    /// Model/effort/speed override for delegated subagents (`gyro_agent_spawn` and `gyro_research`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workers: Option<ModelRoleTarget>,
    /// Default parallel reviewers for the Review panel and `/second-opinion`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub reviewers: Vec<ModelRoleTarget>,
}

fn default_true() -> bool {
    true
}

fn default_max_advisor_calls() -> u8 {
    DEFAULT_MAX_ADVISOR_CALLS_PER_TURN
}

impl Default for ModelRolesConfig {
    fn default() -> Self {
        Self {
            orchestrator: None,
            advisor: None,
            advisor_auto_consult: true,
            max_advisor_calls_per_turn: DEFAULT_MAX_ADVISOR_CALLS_PER_TURN,
            workers: None,
            reviewers: Vec::new(),
        }
    }
}

impl ModelRolesConfig {
    pub fn normalized(self) -> Self {
        let mut seen = HashSet::new();
        let mut reviewers = Vec::new();
        for reviewer in self.reviewers {
            if let Some(clean) = reviewer.normalized() {
                if seen.insert(clean.identity_key()) {
                    reviewers.push(clean);
                    if reviewers.len() >= MAX_REVIEWER_ROLES {
                        break;
                    }
                }
            }
        }
        Self {
            orchestrator: self.orchestrator.and_then(ModelRoleTarget::normalized),
            advisor: self.advisor.and_then(ModelRoleTarget::normalized),
            advisor_auto_consult: self.advisor_auto_consult,
            max_advisor_calls_per_turn: self
                .max_advisor_calls_per_turn
                .clamp(MIN_ADVISOR_CALLS_PER_TURN, MAX_ADVISOR_CALLS_PER_TURN),
            workers: self.workers.and_then(ModelRoleTarget::normalized),
            reviewers,
        }
    }

    pub fn is_advisor_tool_enabled(&self) -> bool {
        self.advisor_auto_consult && self.advisor.is_some()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_are_empty_and_backwards_compatible() {
        let parsed: ModelRolesConfig = serde_json::from_str("{}").unwrap();
        assert_eq!(parsed, ModelRolesConfig::default());
        assert!(parsed.orchestrator.is_none());
        assert!(parsed.advisor.is_none());
        assert!(parsed.workers.is_none());
        assert!(parsed.reviewers.is_empty());
        assert!(parsed.advisor_auto_consult);
        assert_eq!(
            parsed.max_advisor_calls_per_turn,
            DEFAULT_MAX_ADVISOR_CALLS_PER_TURN
        );
        assert!(!parsed.is_advisor_tool_enabled());
    }

    #[test]
    fn normalization_trims_deduplicates_and_clamps_limits() {
        let raw = ModelRolesConfig {
            orchestrator: Some(ModelRoleTarget {
                provider_id: " google ".into(),
                model_id: Some(" neon ".into()),
                reasoning_effort: Some(" XHIGH ".into()),
                fast_mode: Some(true),
            }),
            advisor: Some(ModelRoleTarget {
                provider_id: "   ".into(),
                model_id: Some("claude-opus-5-5".into()),
                reasoning_effort: None,
                fast_mode: None,
            }),
            advisor_auto_consult: true,
            max_advisor_calls_per_turn: 99,
            workers: Some(ModelRoleTarget {
                provider_id: "deepseek".into(),
                model_id: Some("".into()),
                reasoning_effort: Some("  ".into()),
                fast_mode: Some(true),
            }),
            reviewers: vec![
                ModelRoleTarget {
                    provider_id: "openai".into(),
                    model_id: Some("gpt-6.2-sol".into()),
                    reasoning_effort: None,
                    fast_mode: None,
                },
                ModelRoleTarget {
                    provider_id: "OPENAI".into(),
                    model_id: Some("GPT-6.2-SOL".into()),
                    reasoning_effort: None,
                    fast_mode: None,
                },
                ModelRoleTarget {
                    provider_id: "google".into(),
                    model_id: Some("gemini-4-hydrogen".into()),
                    reasoning_effort: Some("high".into()),
                    fast_mode: None,
                },
                ModelRoleTarget {
                    provider_id: "anthropic".into(),
                    model_id: Some("claude-opus-5-5".into()),
                    reasoning_effort: None,
                    fast_mode: None,
                },
                ModelRoleTarget {
                    provider_id: "xai".into(),
                    model_id: Some("grok-4.7".into()),
                    reasoning_effort: None,
                    fast_mode: Some(true),
                },
                ModelRoleTarget {
                    provider_id: "deepseek".into(),
                    model_id: Some("deepseek-v4-pro".into()),
                    reasoning_effort: None,
                    fast_mode: None,
                },
            ],
        };

        let normalized = raw.normalized();
        assert_eq!(
            normalized.orchestrator,
            Some(ModelRoleTarget {
                provider_id: "google".into(),
                model_id: Some("neon".into()),
                reasoning_effort: Some("xhigh".into()),
                fast_mode: Some(true),
            })
        );
        assert!(normalized.advisor.is_none());
        assert_eq!(
            normalized.max_advisor_calls_per_turn,
            MAX_ADVISOR_CALLS_PER_TURN
        );
        assert_eq!(
            normalized.workers,
            Some(ModelRoleTarget {
                provider_id: "deepseek".into(),
                model_id: None,
                reasoning_effort: None,
                fast_mode: Some(true),
            })
        );
        assert_eq!(normalized.reviewers.len(), MAX_REVIEWER_ROLES);
        assert_eq!(normalized.reviewers[0].provider_id, "openai");
        assert_eq!(normalized.reviewers[1].provider_id, "google");
        assert_eq!(normalized.reviewers[2].provider_id, "anthropic");
        assert_eq!(normalized.reviewers[3].provider_id, "xai");
    }

    #[test]
    fn serde_round_trip_preserves_targets() {
        let config = ModelRolesConfig {
            orchestrator: Some(ModelRoleTarget {
                provider_id: "openai".into(),
                model_id: Some("gpt-6.1-sol".into()),
                reasoning_effort: Some("xhigh".into()),
                fast_mode: Some(true),
            }),
            advisor: Some(ModelRoleTarget {
                provider_id: "anthropic".into(),
                model_id: Some("claude-opus-5-5".into()),
                reasoning_effort: Some("high".into()),
                fast_mode: None,
            }),
            advisor_auto_consult: false,
            max_advisor_calls_per_turn: 1,
            workers: Some(ModelRoleTarget {
                provider_id: "deepseek".into(),
                model_id: Some("deepseek-flash".into()),
                reasoning_effort: None,
                fast_mode: Some(true),
            }),
            reviewers: vec![
                ModelRoleTarget {
                    provider_id: "openai".into(),
                    model_id: Some("gpt-6.1-sol".into()),
                    reasoning_effort: Some("high".into()),
                    fast_mode: None,
                },
                ModelRoleTarget {
                    provider_id: "google".into(),
                    model_id: Some("gemini-4-hydrogen".into()),
                    reasoning_effort: None,
                    fast_mode: None,
                },
            ],
        };
        let encoded = serde_json::to_string(&config).unwrap();
        let decoded: ModelRolesConfig = serde_json::from_str(&encoded).unwrap();
        assert_eq!(decoded.normalized(), config);
    }
}

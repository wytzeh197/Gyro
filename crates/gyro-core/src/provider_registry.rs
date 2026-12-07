use crate::config::ModelProviderConfig;
use serde::{Deserialize, Serialize};

/// Provider ids for endpoints the user defines themselves.
///
/// A custom provider cannot live in the static table below because its id is
/// chosen at runtime, so the prefix is what identifies it.
pub const CUSTOM_PROVIDER_PREFIX: &str = "custom:";

/// Config `kind` value that selects the direct HTTPS runner.
pub const OPENAI_COMPATIBLE_KIND: &str = "openai-compatible";

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ProviderExecutionKind {
    CodexCli,
    ClaudeCode,
    KimiAcp,
    AcpCli,
    /// Google Antigravity's official CLI (`agy acp`), Gemini models only.
    AntigravityCli,
    OllamaApi,
    OpenAiCompatibleApi,
    ReadinessOnly,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ProviderSupportTier {
    Supported,
    Experimental,
    ReadinessOnly,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ProviderHealthKind {
    CodexCli,
    ClaudeCli,
    KimiAcp,
    Environment,
    CursorCli,
    OpenCodeCli,
    /// Google Antigravity CLI: present on PATH and signed in with Google.
    AntigravityCli,
    OllamaApi,
    OpenAiCompatibleApi,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ProviderDescriptor {
    pub id: &'static str,
    pub execution_kind: ProviderExecutionKind,
    pub health_kind: ProviderHealthKind,
    pub runner: &'static str,
    pub auth_owner: &'static str,
    pub supports_approvals: bool,
    pub supports_images: bool,
    pub supports_resume: bool,
    pub supports_usage: bool,
    pub support_tier: ProviderSupportTier,
}

const PROVIDERS: &[ProviderDescriptor] = &[
    ProviderDescriptor {
        id: "openai",
        execution_kind: ProviderExecutionKind::CodexCli,
        health_kind: ProviderHealthKind::CodexCli,
        runner: "codex-cli",
        auth_owner: "chatgpt-local-codex-login",
        supports_approvals: true,
        supports_images: true,
        supports_resume: true,
        supports_usage: true,
        support_tier: ProviderSupportTier::Supported,
    },
    ProviderDescriptor {
        id: "anthropic",
        execution_kind: ProviderExecutionKind::ClaudeCode,
        health_kind: ProviderHealthKind::ClaudeCli,
        runner: "claude-code",
        auth_owner: "anthropic-local-claude-login",
        supports_approvals: true,
        supports_images: true,
        supports_resume: true,
        // Plan windows from the CLI's own `get_usage` request and its stream.
        supports_usage: true,
        support_tier: ProviderSupportTier::Supported,
    },
    ProviderDescriptor {
        id: "kimi",
        execution_kind: ProviderExecutionKind::KimiAcp,
        health_kind: ProviderHealthKind::KimiAcp,
        runner: "kimi-acp",
        auth_owner: "kimi-code-local-login",
        supports_approvals: true,
        supports_images: true,
        supports_resume: true,
        // Plan limits are not read from the Kimi CLI credential file or
        // `/coding/v1/usages`. The card stays off until a turn records windows.
        supports_usage: false,
        support_tier: ProviderSupportTier::Supported,
    },
    ProviderDescriptor {
        id: "xai",
        execution_kind: ProviderExecutionKind::AcpCli,
        health_kind: ProviderHealthKind::KimiAcp,
        runner: "grok-acp",
        auth_owner: "xai-local-grok-login",
        supports_approvals: true,
        supports_images: true,
        supports_resume: true,
        // Weekly credit window from Grok ACP `_x.ai/billing`.
        supports_usage: true,
        support_tier: ProviderSupportTier::Supported,
    },
    ProviderDescriptor {
        id: "gemini",
        execution_kind: ProviderExecutionKind::AcpCli,
        health_kind: ProviderHealthKind::KimiAcp,
        runner: "gemini-acp",
        auth_owner: "google-local-gemini-login",
        supports_approvals: true,
        supports_images: true,
        supports_resume: true,
        supports_usage: false,
        support_tier: ProviderSupportTier::Supported,
    },
    ProviderDescriptor {
        id: "antigravity",
        // Official `agy acp` (Gemini models only) with ACP posture modes and flags.
        // Gyro does not wrap `agy -p`.
        execution_kind: ProviderExecutionKind::AntigravityCli,
        health_kind: ProviderHealthKind::AntigravityCli,
        runner: "agy",
        auth_owner: "google-antigravity",
        supports_approvals: true,
        supports_images: false,
        supports_resume: true,
        // Plan usage windows come from `agy -p /usage --output-format json`.
        supports_usage: true,
        support_tier: ProviderSupportTier::Supported,
    },
    ProviderDescriptor {
        id: "ollama",
        execution_kind: ProviderExecutionKind::OllamaApi,
        health_kind: ProviderHealthKind::OllamaApi,
        runner: "ollama-api",
        auth_owner: "local-ollama-runtime",
        supports_approvals: true,
        supports_images: false,
        supports_resume: true,
        supports_usage: false,
        support_tier: ProviderSupportTier::Supported,
    },
    ProviderDescriptor {
        id: "cursor",
        execution_kind: ProviderExecutionKind::AcpCli,
        health_kind: ProviderHealthKind::CursorCli,
        runner: "cursor-acp",
        auth_owner: "provider-cli",
        supports_approvals: true,
        supports_images: true,
        supports_resume: true,
        supports_usage: false,
        support_tier: ProviderSupportTier::Supported,
    },
    ProviderDescriptor {
        id: "opencode",
        execution_kind: ProviderExecutionKind::AcpCli,
        health_kind: ProviderHealthKind::OpenCodeCli,
        runner: "opencode-acp",
        auth_owner: "provider-cli",
        supports_approvals: true,
        supports_images: true,
        supports_resume: true,
        supports_usage: false,
        support_tier: ProviderSupportTier::Supported,
    },
    // API-key providers that speak the OpenAI wire format directly. Nothing
    // here is bespoke: the descriptor is data the shared HTTPS runner reads, so
    // a fourth preset stays a table entry rather than a new code path.
    ProviderDescriptor {
        id: "deepseek",
        execution_kind: ProviderExecutionKind::OpenAiCompatibleApi,
        health_kind: ProviderHealthKind::OpenAiCompatibleApi,
        runner: "openai-compatible-api",
        auth_owner: "provider-sdk",
        supports_approvals: true,
        // Flash supports image input; the runner checks the selected model.
        supports_images: true,
        supports_resume: true,
        // Token spend lands in the local ledger; there is no plan-window API.
        supports_usage: false,
        support_tier: ProviderSupportTier::Experimental,
    },
    ProviderDescriptor {
        id: "mistral",
        execution_kind: ProviderExecutionKind::OpenAiCompatibleApi,
        health_kind: ProviderHealthKind::OpenAiCompatibleApi,
        runner: "openai-compatible-api",
        auth_owner: "provider-sdk",
        supports_approvals: true,
        supports_images: true,
        supports_resume: true,
        supports_usage: false,
        support_tier: ProviderSupportTier::Experimental,
    },
    ProviderDescriptor {
        id: "openrouter",
        execution_kind: ProviderExecutionKind::OpenAiCompatibleApi,
        health_kind: ProviderHealthKind::OpenAiCompatibleApi,
        runner: "openai-compatible-api",
        auth_owner: "provider-sdk",
        supports_approvals: true,
        supports_images: true,
        supports_resume: true,
        supports_usage: false,
        support_tier: ProviderSupportTier::Experimental,
    },
    ProviderDescriptor {
        id: "minimax",
        execution_kind: ProviderExecutionKind::OpenAiCompatibleApi,
        health_kind: ProviderHealthKind::OpenAiCompatibleApi,
        runner: "openai-compatible-api",
        auth_owner: "provider-sdk",
        supports_approvals: true,
        // The OpenAI-compatible endpoint takes `image_url` content parts.
        supports_images: true,
        supports_resume: true,
        // Token spend lands in the local ledger; there is no plan-window API.
        supports_usage: false,
        support_tier: ProviderSupportTier::Experimental,
    },
];

pub fn provider_registry() -> &'static [ProviderDescriptor] {
    PROVIDERS
}

pub fn provider_descriptor(provider_id: &str) -> Option<&'static ProviderDescriptor> {
    PROVIDERS.iter().find(|provider| provider.id == provider_id)
}

/// Whether this provider can be sent image input.
///
/// Ollama stays false here: vision is decided per installed model. DeepSeek's
/// descriptor stays true and the runner still limits that to Flash models.
/// A user-defined endpoint uses the same image content path as the other
/// OpenAI-compatible providers.
pub fn provider_accepts_images(provider_id: &str) -> bool {
    if is_custom_provider_id(provider_id) {
        return true;
    }
    provider_descriptor(provider_id).is_some_and(|provider| provider.supports_images)
}

pub fn provider_is_executable(provider_id: &str) -> bool {
    provider_descriptor(provider_id)
        .is_some_and(|provider| provider.execution_kind != ProviderExecutionKind::ReadinessOnly)
}

/// True for a provider the user defined rather than one Gyro ships.
pub fn is_custom_provider_id(provider_id: &str) -> bool {
    provider_id.starts_with(CUSTOM_PROVIDER_PREFIX)
}

/// True when this provider runs through the shared OpenAI-compatible client.
///
/// The `custom:` prefix answers for user-defined endpoints; `kind` covers an
/// entry that names an endpoint without using the prefix.
pub fn is_openai_compatible_provider(provider_id: &str, kind: Option<&str>) -> bool {
    is_custom_provider_id(provider_id) || kind == Some(OPENAI_COMPATIBLE_KIND)
}

/// The execution kind for a configured provider.
///
/// [`provider_descriptor`] can only answer for the ids Gyro ships, so anything
/// that decides how to *run* a provider has to resolve through the config entry
/// — a custom provider has no table row to look up.
pub fn execution_kind_for(config: &ModelProviderConfig) -> ProviderExecutionKind {
    if is_openai_compatible_provider(&config.id, config.kind.as_deref()) {
        return ProviderExecutionKind::OpenAiCompatibleApi;
    }
    provider_descriptor(&config.id)
        .map(|descriptor| descriptor.execution_kind)
        .unwrap_or(ProviderExecutionKind::ReadinessOnly)
}

/// Whether a configured provider can run a chat.
///
/// The id-only [`provider_is_executable`] cannot answer for a custom provider,
/// which has no table row; callers holding a config entry must use this.
pub fn provider_is_executable_for(config: &ModelProviderConfig) -> bool {
    execution_kind_for(config) != ProviderExecutionKind::ReadinessOnly
}

/// The health probe for a configured provider, by id and config `kind`.
pub fn health_kind_for(provider_id: &str, kind: Option<&str>) -> Option<ProviderHealthKind> {
    if is_openai_compatible_provider(provider_id, kind) {
        return Some(ProviderHealthKind::OpenAiCompatibleApi);
    }
    provider_descriptor(provider_id).map(|descriptor| descriptor.health_kind)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(id: &str, kind: Option<&str>) -> ModelProviderConfig {
        ModelProviderConfig {
            id: id.into(),
            display_name: id.into(),
            base_url: Some("https://gateway.example.com/v1".into()),
            api_key_ref: String::new(),
            enabled: true,
            default_model_id: None,
            kind: kind.map(str::to_string),
            model_ids: Vec::new(),
        }
    }

    #[test]
    fn executable_registry_includes_acp_providers_and_excludes_readiness_only_providers() {
        assert!(provider_is_executable("openai"));
        assert!(provider_is_executable("anthropic"));
        assert!(provider_is_executable("kimi"));
        assert!(provider_is_executable("xai"));
        assert!(provider_is_executable("gemini"));
        assert!(provider_is_executable("antigravity"));
        let antigravity = provider_descriptor("antigravity").unwrap();
        assert_eq!(
            antigravity.execution_kind,
            ProviderExecutionKind::AntigravityCli
        );
        assert_eq!(antigravity.runner, "agy");
        assert_eq!(antigravity.support_tier, ProviderSupportTier::Supported);
        assert!(!antigravity.supports_images && antigravity.supports_resume);
        // `agy acp` sends ACP permission requests and supports default/auto/plan modes.
        assert!(antigravity.supports_approvals);
        // Plan usage windows come from `agy -p /usage --output-format json`.
        assert!(antigravity.supports_usage);
        for id in ["cursor", "opencode"] {
            assert_eq!(
                provider_descriptor(id).unwrap().support_tier,
                ProviderSupportTier::Supported
            );
        }
        for id in [
            "openai",
            "anthropic",
            "kimi",
            "xai",
            "gemini",
            "deepseek",
            "cursor",
            "opencode",
            "mistral",
            "openrouter",
            "minimax",
            "custom:my-gateway",
        ] {
            assert!(provider_accepts_images(id), "{id}");
        }
        assert!(!provider_accepts_images("ollama"));
        assert!(!provider_accepts_images("antigravity"));
        assert!(!provider_accepts_images("unknown"));
        assert!(provider_is_executable("ollama"));
        assert!(provider_is_executable("cursor"));
        assert!(provider_is_executable("opencode"));
        assert!(provider_is_executable("deepseek"));
        assert!(provider_is_executable("mistral"));
        assert!(provider_is_executable("openrouter"));
        assert!(provider_is_executable("minimax"));
        assert_eq!(
            provider_descriptor("kimi").unwrap().execution_kind,
            ProviderExecutionKind::KimiAcp
        );
        assert_eq!(
            provider_descriptor("gemini").unwrap().execution_kind,
            ProviderExecutionKind::AcpCli
        );
        assert_eq!(
            provider_descriptor("deepseek").unwrap().execution_kind,
            ProviderExecutionKind::OpenAiCompatibleApi
        );
        assert_eq!(
            provider_descriptor("minimax").unwrap().execution_kind,
            ProviderExecutionKind::OpenAiCompatibleApi
        );
    }

    #[test]
    fn resolves_custom_and_declared_providers_to_the_https_runner() {
        // A user-defined endpoint has no table row, so the prefix is what
        // decides how it runs.
        assert_eq!(
            execution_kind_for(&config("custom:my-gateway", None)),
            ProviderExecutionKind::OpenAiCompatibleApi
        );
        // An entry may also declare the runner explicitly.
        assert_eq!(
            execution_kind_for(&config("my-gateway", Some(OPENAI_COMPATIBLE_KIND))),
            ProviderExecutionKind::OpenAiCompatibleApi
        );
        assert_eq!(
            execution_kind_for(&config("deepseek", None)),
            ProviderExecutionKind::OpenAiCompatibleApi
        );
        assert_eq!(
            execution_kind_for(&config("ollama", None)),
            ProviderExecutionKind::OllamaApi
        );
        // An unknown id that declares nothing is not a runner.
        assert_eq!(
            execution_kind_for(&config("mystery", None)),
            ProviderExecutionKind::ReadinessOnly
        );
    }

    #[test]
    fn health_probe_follows_the_same_resolution_as_execution() {
        assert_eq!(
            health_kind_for("custom:my-gateway", None),
            Some(ProviderHealthKind::OpenAiCompatibleApi)
        );
        assert_eq!(
            health_kind_for("my-gateway", Some(OPENAI_COMPATIBLE_KIND)),
            Some(ProviderHealthKind::OpenAiCompatibleApi)
        );
        assert_eq!(
            health_kind_for("deepseek", None),
            Some(ProviderHealthKind::OpenAiCompatibleApi)
        );
        assert_eq!(
            health_kind_for("ollama", None),
            Some(ProviderHealthKind::OllamaApi)
        );
        assert_eq!(health_kind_for("mystery", None), None);
    }
}

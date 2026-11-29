use crate::config::GyroConfig;

/// Keep this model-specific: a fast model name does not imply a Fast mode.
/// OpenAI entries are verified against Codex model metadata; Claude entries
/// follow https://code.claude.com/docs/en/fast-mode.
pub fn supports_fast_mode(provider_id: &str, model_id: Option<&str>) -> bool {
    let Some(model_id) = model_id else {
        return false;
    };
    let model_id = model_id.trim().to_ascii_lowercase();
    match provider_id {
        "openai" => matches!(
            model_id.as_str(),
            "gpt-6.1-sol"
                | "gpt-6-astra"
                | "gpt-6-sol"
                | "gpt-6-luna"
                | "gpt-5.6-sol"
                | "gpt-5.6-terra"
                | "gpt-5.6-luna"
                | "gpt-5.5"
        ),
        "anthropic" => matches!(
            model_id.as_str(),
            "claude-opus-5-5"
                | "claude-opus-5-5-1m"
                | "claude-opus-5"
                | "claude-opus-5-1m"
                | "claude-opus-4-8"
                | "claude-opus-4-8-1m"
        ),
        // Grok Build exposes the faster pool as its own model id. The toggle
        // applies to grok-4.7; selecting grok-4.7-build-fast is already fast.
        "xai" => model_id == "grok-4.7",
        _ => false,
    }
}

/// Model id to pass to the provider. xAI Fast rewrites `grok-4.7` to the
/// Grok Build fast id; every other selection is unchanged.
pub fn launch_model_id(
    config: &GyroConfig,
    provider_id: &str,
    model_id: Option<&str>,
) -> Option<String> {
    launch_model_id_with_override(config, provider_id, model_id, None)
}

pub fn launch_model_id_with_override(
    config: &GyroConfig,
    provider_id: &str,
    model_id: Option<&str>,
    override_fast: Option<bool>,
) -> Option<String> {
    let model = model_id.map(str::trim).filter(|id| !id.is_empty())?;
    if provider_id == "xai" {
        let selecting_fast_pool = model == crate::grok::BUILD_FAST_MODEL_ID;
        let canonical = if selecting_fast_pool {
            "grok-4.7"
        } else {
            model
        };
        // Explicit per-request override takes precedence over global config.
        let fast = match override_fast {
            Some(flag) => flag && supports_fast_mode("xai", Some(canonical)),
            None if selecting_fast_pool => {
                config.fast_mode_models.get("xai:grok-4.7") != Some(&false)
            }
            None => enabled(config, "xai", Some(canonical)),
        };
        return Some(if fast && canonical == "grok-4.7" {
            crate::grok::BUILD_FAST_MODEL_ID.to_string()
        } else {
            canonical.to_string()
        });
    }
    Some(model.to_string())
}

pub fn enabled(config: &GyroConfig, provider_id: &str, model_id: Option<&str>) -> bool {
    supports_fast_mode(provider_id, model_id)
        && model_id.is_some_and(|model| {
            let key = format!("{provider_id}:{}", model.trim().to_ascii_lowercase());
            config.fast_mode_models.get(&key) == Some(&true)
        })
}

pub fn enabled_with_override(
    config: &GyroConfig,
    provider_id: &str,
    model_id: Option<&str>,
    override_fast: Option<bool>,
) -> bool {
    match override_fast {
        Some(flag) => flag && supports_fast_mode(provider_id, model_id),
        None => enabled(config, provider_id, model_id),
    }
}

pub fn codex_service_tier(config: &GyroConfig, model_id: Option<&str>) -> &'static str {
    codex_service_tier_with_override(config, model_id, None)
}

pub fn codex_service_tier_with_override(
    config: &GyroConfig,
    model_id: Option<&str>,
    override_fast: Option<bool>,
) -> &'static str {
    if enabled_with_override(config, "openai", model_id, override_fast) {
        "priority"
    } else {
        "default"
    }
}

/// Explicit standard settings also override a provider CLI's saved Fast mode.
/// This prevents Claude from switching an unsupported selected model to Opus.
pub fn cli_args(config: &GyroConfig, provider_id: &str, model_id: Option<&str>) -> Vec<String> {
    cli_args_with_override(config, provider_id, model_id, None)
}

pub fn cli_args_with_override(
    config: &GyroConfig,
    provider_id: &str,
    model_id: Option<&str>,
    override_fast: Option<bool>,
) -> Vec<String> {
    match provider_id {
        "openai" => vec![
            "-c".into(),
            format!(
                "service_tier=\"{}\"",
                codex_service_tier_with_override(config, model_id, override_fast)
            ),
            "-c".into(),
            "features.fast_mode=true".into(),
        ],
        "anthropic" => vec![
            "--settings".into(),
            serde_json::json!({
                "fastMode": enabled_with_override(config, provider_id, model_id, override_fast)
            })
            .to_string(),
        ],
        // xAI has no fast flag. `launch_model_id` selects grok-4.7-build-fast.
        _ => Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fast_mode_is_model_and_provider_specific_and_defaults_off() {
        let mut config = GyroConfig::default();
        assert!(!enabled(&config, "anthropic", Some("claude-opus-5")));
        config
            .fast_mode_models
            .insert("anthropic:claude-opus-5".into(), true);
        config
            .fast_mode_models
            .insert("anthropic:claude-sonnet-5".into(), true);
        config
            .fast_mode_models
            .insert("openrouter:claude-opus-5".into(), true);
        assert!(enabled(&config, "anthropic", Some("claude-opus-5")));
        assert!(!enabled(&config, "anthropic", Some("claude-opus-4-8")));
        assert!(!enabled(&config, "anthropic", Some("claude-sonnet-5")));
        assert!(!enabled(&config, "openrouter", Some("claude-opus-5")));
        assert!(!supports_fast_mode("anthropic", Some("claude-opus-4-7")));
        assert!(!supports_fast_mode("openai", Some("gpt-unknown")));
        assert!(supports_fast_mode("xai", Some("grok-4.7")));
        assert!(!supports_fast_mode(
            "xai",
            Some(crate::grok::BUILD_FAST_MODEL_ID)
        ));
        assert!(!enabled(&config, "xai", Some("grok-4.7")));
        config.fast_mode_models.insert("xai:grok-4.7".into(), true);
        assert_eq!(
            launch_model_id(&config, "xai", Some("grok-4.7")).as_deref(),
            Some(crate::grok::BUILD_FAST_MODEL_ID)
        );
        assert_eq!(
            launch_model_id(&config, "xai", Some("grok-4.6")).as_deref(),
            Some("grok-4.6")
        );
        // A chat still bound to the fast-pool id stays fast until Fast is off.
        assert_eq!(
            launch_model_id(
                &GyroConfig::default(),
                "xai",
                Some(crate::grok::BUILD_FAST_MODEL_ID)
            )
            .as_deref(),
            Some(crate::grok::BUILD_FAST_MODEL_ID)
        );
        config.fast_mode_models.insert("xai:grok-4.7".into(), false);
        assert_eq!(
            launch_model_id(&config, "xai", Some(crate::grok::BUILD_FAST_MODEL_ID)).as_deref(),
            Some("grok-4.7")
        );
    }

    #[test]
    fn native_settings_round_trip_and_apply_to_real_cli_options() {
        let mut config = GyroConfig::default();
        config
            .fast_mode_models
            .insert("openai:gpt-6.1-sol".into(), true);
        config
            .fast_mode_models
            .insert("anthropic:claude-opus-5".into(), true);
        let raw = serde_json::to_value(&config).unwrap();
        assert_eq!(raw["fastModeModels"]["openai:gpt-6.1-sol"], true);
        let restored: GyroConfig = serde_json::from_value(raw.clone()).unwrap();
        assert_eq!(
            codex_service_tier(&restored, Some("gpt-6.1-sol")),
            "priority"
        );
        assert_eq!(
            codex_service_tier(&restored, Some("gpt-5.6-sol")),
            "default"
        );
        let args = cli_args(&restored, "anthropic", Some("claude-opus-5"));
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&args[1]).unwrap()["fastMode"],
            true
        );
        let args = cli_args(&restored, "anthropic", Some("claude-sonnet-5"));
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&args[1]).unwrap()["fastMode"],
            false
        );
        let mut old = raw;
        old.as_object_mut().unwrap().remove("fastModeModels");
        let old: GyroConfig = serde_json::from_value(old).unwrap();
        assert!(old.fast_mode_models.is_empty());
    }

    #[test]
    fn per_request_override_takes_precedence_without_mutating_global_config() {
        let mut config = GyroConfig::default();
        config
            .fast_mode_models
            .insert("openai:gpt-6.1-sol".into(), true);
        // Global is on, explicit override off -> default service tier.
        assert_eq!(
            codex_service_tier_with_override(&config, Some("gpt-6.1-sol"), Some(false)),
            "default"
        );
        // Global is off for anthropic, explicit override on -> fastMode: true.
        let args =
            cli_args_with_override(&config, "anthropic", Some("claude-opus-5-5"), Some(true));
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&args[1]).unwrap()["fastMode"],
            true
        );
        // Unsupported model stays false even if override is Some(true).
        assert!(!enabled_with_override(
            &config,
            "anthropic",
            Some("claude-sonnet-5"),
            Some(true)
        ));
        // xAI override on rewrites grok-4.7 to fast pool without global opt-in.
        assert_eq!(
            launch_model_id_with_override(&config, "xai", Some("grok-4.7"), Some(true)).as_deref(),
            Some(crate::grok::BUILD_FAST_MODEL_ID)
        );
    }
}

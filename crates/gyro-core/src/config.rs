use crate::council::CouncilConfig;
use crate::model_roles::ModelRolesConfig;
use crate::paths::GyroPaths;
use crate::usage::UsageGuardConfig;
use anyhow::{anyhow, Context, Result};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;
use uuid::Uuid;

const MAX_CONFIG_BYTES: usize = 1024 * 1024;

/// Cache the version of the file actually read. A late reader must never stamp
/// old approval settings with the metadata of a newer replacement.
#[derive(Clone)]
struct ConfigCacheEntry {
    path: PathBuf,
    version: ConfigFileVersion,
    config: GyroConfig,
}

#[derive(Clone, Debug, Eq, PartialEq)]
enum ConfigFileVersion {
    Missing,
    File {
        modified: Option<SystemTime>,
        len: u64,
        #[cfg(unix)]
        identity: (u64, u64, i64, i64),
    },
}

impl ConfigFileVersion {
    fn from_metadata(metadata: &std::fs::Metadata) -> Self {
        #[cfg(unix)]
        use std::os::unix::fs::MetadataExt;
        Self::File {
            modified: metadata.modified().ok(),
            len: metadata.len(),
            #[cfg(unix)]
            identity: (
                metadata.dev(),
                metadata.ino(),
                metadata.ctime(),
                metadata.ctime_nsec(),
            ),
        }
    }
}

static CONFIG_CACHE: Mutex<Option<ConfigCacheEntry>> = Mutex::new(None);

fn config_file_version(path: &Path) -> Result<ConfigFileVersion> {
    match std::fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_file() && metadata.len() <= MAX_CONFIG_BYTES as u64 => {
            Ok(ConfigFileVersion::from_metadata(&metadata))
        }
        Ok(_) => Err(anyhow!("config cache target is not a bounded regular file")),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            Ok(ConfigFileVersion::Missing)
        }
        Err(error) => Err(error.into()),
    }
}

fn read_config_cache(path: &Path) -> Option<GyroConfig> {
    // Inspect without following links and outside the cache lock. Cache hits
    // must enforce the same file/size restrictions as uncached reads.
    let version = config_file_version(path).ok()?;
    let guard = CONFIG_CACHE.lock().ok()?;
    let entry = guard.as_ref()?;
    if entry.path != path {
        return None;
    }
    if entry.version != version {
        return None;
    }
    Some(entry.config.clone())
}

fn write_config_cache(path: &Path, config: &GyroConfig, version: ConfigFileVersion) {
    let Ok(mut guard) = CONFIG_CACHE.lock() else {
        return;
    };
    *guard = Some(ConfigCacheEntry {
        path: path.to_path_buf(),
        version,
        config: config.clone(),
    });
}

fn clear_config_cache() {
    if let Ok(mut guard) = CONFIG_CACHE.lock() {
        *guard = None;
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelProviderConfig {
    pub id: String,
    pub display_name: String,
    pub base_url: Option<String>,
    pub api_key_ref: String,
    pub enabled: bool,
    /// Model new sessions on this provider start with.
    ///
    /// The renderer also sends `models` and `selectedModelId`; both are derived
    /// from the provider catalog on every load, so they stay out of the on-disk
    /// schema. A user-chosen default is not derivable, so it persists here.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_model_id: Option<String>,
    /// How to run this provider, when its id cannot say.
    ///
    /// Providers in the static registry are identified by id alone. A provider
    /// the user defined points at an arbitrary endpoint and carries
    /// [`crate::OPENAI_COMPATIBLE_KIND`] here.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    /// Model ids for a provider the shipped catalog does not describe.
    ///
    /// Catalog providers have their model list derived on every render, so it
    /// stays out of the on-disk schema; a custom provider has no catalog entry
    /// to derive from and must persist its own list.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub model_ids: Vec<String>,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum CommandProfileReadiness {
    Ready,
    #[default]
    Waiting,
    Blocked,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandProfile {
    pub id: String,
    pub display_name: String,
    pub command: String,
    pub args: Vec<String>,
    pub working_directory: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_model: Option<String>,
    #[serde(default)]
    pub readiness: CommandProfileReadiness,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountOidcConfig {
    pub issuer_url: String,
    pub client_id: String,
    pub redirect_loopback_base: String,
    pub scopes: Vec<String>,
}

impl Default for AccountOidcConfig {
    fn default() -> Self {
        Self {
            issuer_url: std::env::var("GYRO_OIDC_ISSUER_URL")
                .unwrap_or_else(|_| "local-device://gyro".into()),
            client_id: std::env::var("GYRO_OIDC_CLIENT_ID")
                .unwrap_or_else(|_| "gyro-local-device".into()),
            redirect_loopback_base: "http://127.0.0.1".into(),
            scopes: vec![
                "openid".into(),
                "profile".into(),
                "email".into(),
                "offline_access".into(),
            ],
        }
    }
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountSessionState {
    pub signed_in: bool,
    pub user_id: Option<String>,
    pub email: Option<String>,
    pub name: Option<String>,
    pub avatar_url: Option<String>,
    pub issuer: Option<String>,
    pub expires_at: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct GyroConfig {
    #[serde(default = "default_automatic_update_checks")]
    pub automatic_update_checks: bool,
    pub automatic_updates: bool,
    pub telemetry_enabled: bool,
    pub require_command_approval: bool,
    pub require_file_edit_approval: bool,
    #[serde(default)]
    pub full_access: bool,
    /// Whether to use an additional provider call to describe files changed in
    /// a completed turn.
    #[serde(default)]
    pub change_summaries_enabled: bool,
    #[serde(default)]
    pub account_oidc: AccountOidcConfig,
    #[serde(default)]
    pub account_session: AccountSessionState,
    /// The provider new chats should use when they do not have a session-bound
    /// model. This is renderer-owned selection state, but it must round-trip
    /// through the native config writer rather than disappearing after a
    /// settings save or relaunch.
    #[serde(default)]
    pub selected_provider_id: Option<String>,
    /// Explicit per-model Fast mode opt-ins; absent choices use standard speed.
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub fast_mode_models: HashMap<String, bool>,
    /// Shipped providers hidden from the picker and settings until restored.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub removed_provider_ids: Vec<String>,
    /// Saving mode: every chat turn gets the strictest lean-code and terse-reply rule.
    #[serde(default)]
    pub saving_mode: bool,
    pub model_providers: Vec<ModelProviderConfig>,
    pub command_profiles: Vec<CommandProfile>,
    #[serde(default)]
    pub council: CouncilConfig,
    #[serde(default)]
    pub model_roles: ModelRolesConfig,
    #[serde(default)]
    pub usage_guard: UsageGuardConfig,
    #[serde(default)]
    pub efficiency: crate::efficiency::Config,
}

impl Default for GyroConfig {
    fn default() -> Self {
        Self {
            automatic_update_checks: true,
            automatic_updates: false,
            telemetry_enabled: false,
            require_command_approval: true,
            require_file_edit_approval: true,
            full_access: false,
            change_summaries_enabled: false,
            account_oidc: AccountOidcConfig::default(),
            account_session: AccountSessionState::default(),
            selected_provider_id: None,
            fast_mode_models: HashMap::new(),
            removed_provider_ids: Vec::new(),
            saving_mode: false,
            council: CouncilConfig::default(),
            model_roles: ModelRolesConfig::default(),
            usage_guard: UsageGuardConfig::default(),
            efficiency: crate::efficiency::Config::default(),
            model_providers: vec![
                ModelProviderConfig {
                    id: "openai".into(),
                    display_name: "OpenAI".into(),
                    base_url: None,
                    api_key_ref: "provider:openai".into(),
                    enabled: false,
                    default_model_id: None,
                    kind: None,
                    model_ids: Vec::new(),
                },
                ModelProviderConfig {
                    id: "anthropic".into(),
                    display_name: "Anthropic".into(),
                    base_url: None,
                    api_key_ref: "provider:anthropic".into(),
                    enabled: false,
                    default_model_id: None,
                    kind: None,
                    model_ids: Vec::new(),
                },
                ModelProviderConfig {
                    id: "kimi".into(),
                    display_name: "Kimi".into(),
                    base_url: None,
                    api_key_ref: "provider-cli:kimi".into(),
                    enabled: false,
                    default_model_id: None,
                    kind: None,
                    model_ids: Vec::new(),
                },
                ModelProviderConfig {
                    id: "xai".into(),
                    display_name: "xAI".into(),
                    base_url: None,
                    api_key_ref: "provider-cli:grok".into(),
                    enabled: false,
                    default_model_id: None,
                    kind: None,
                    model_ids: Vec::new(),
                },
                ModelProviderConfig {
                    id: "antigravity".into(),
                    display_name: "Google Antigravity".into(),
                    base_url: None,
                    api_key_ref: "provider-cli:antigravity".into(),
                    enabled: false,
                    default_model_id: None,
                    kind: None,
                    model_ids: Vec::new(),
                },
                ModelProviderConfig {
                    id: "opencode".into(),
                    display_name: "OpenCode".into(),
                    base_url: None,
                    api_key_ref: "provider-cli:opencode".into(),
                    enabled: false,
                    default_model_id: None,
                    kind: None,
                    model_ids: Vec::new(),
                },
                ModelProviderConfig {
                    id: "ollama".into(),
                    display_name: "Ollama".into(),
                    base_url: Some("http://localhost:11434/api".into()),
                    api_key_ref: "local-runtime:ollama".into(),
                    enabled: false,
                    default_model_id: None,
                    kind: None,
                    model_ids: Vec::new(),
                },
                // API-key providers read over HTTPS rather than through a vendor
                // CLI. Their `models` list is the shipped default; pointing one
                // at a different endpoint is a custom provider, not an edit here.
                ModelProviderConfig {
                    id: "deepseek".into(),
                    display_name: "DeepSeek".into(),
                    base_url: Some("https://api.deepseek.com/v1".into()),
                    api_key_ref: "provider:deepseek".into(),
                    enabled: false,
                    default_model_id: Some("deepseek-flash".into()),
                    kind: None,
                    model_ids: vec!["deepseek-flash".into(), "deepseek-v4-pro".into()],
                },
                ModelProviderConfig {
                    id: "mistral".into(),
                    display_name: "Mistral".into(),
                    base_url: Some("https://api.mistral.ai/v1".into()),
                    api_key_ref: "provider:mistral".into(),
                    enabled: false,
                    default_model_id: Some("mistral-large-latest".into()),
                    kind: None,
                    model_ids: vec!["mistral-large-latest".into(), "codestral-latest".into()],
                },
                ModelProviderConfig {
                    id: "openrouter".into(),
                    display_name: "OpenRouter".into(),
                    base_url: Some("https://openrouter.ai/api/v1".into()),
                    api_key_ref: "provider:openrouter".into(),
                    enabled: false,
                    default_model_id: Some("anthropic/claude-sonnet-4.5".into()),
                    kind: None,
                    model_ids: vec![
                        "anthropic/claude-sonnet-4.5".into(),
                        "openai/gpt-5.1".into(),
                        "google/gemini-3.8-flash".into(),
                        "deepseek/deepseek-chat".into(),
                        "meta-llama/llama-3.3-70b-instruct".into(),
                    ],
                },
                ModelProviderConfig {
                    id: "minimax".into(),
                    display_name: "MiniMax".into(),
                    base_url: Some("https://api.minimax.io/v1".into()),
                    api_key_ref: "provider:minimax".into(),
                    enabled: false,
                    default_model_id: Some("MiniMax-M4".into()),
                    kind: None,
                    model_ids: vec![
                        "MiniMax-M4".into(),
                        "MiniMax-M3.1-Flash".into(),
                        "MiniMax-M3".into(),
                    ],
                },
            ],
            command_profiles: vec![
                CommandProfile {
                    id: "shell".into(),
                    display_name: "Shell".into(),
                    command: std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into()),
                    args: Vec::new(),
                    working_directory: None,
                    provider_id: None,
                    default_model: None,
                    readiness: CommandProfileReadiness::Ready,
                },
                CommandProfile {
                    id: "claude-code".into(),
                    display_name: "Claude Code".into(),
                    command: "claude".into(),
                    args: Vec::new(),
                    working_directory: None,
                    provider_id: Some("anthropic".into()),
                    default_model: None,
                    readiness: CommandProfileReadiness::Waiting,
                },
                CommandProfile {
                    id: "codex".into(),
                    display_name: "Codex CLI".into(),
                    command: "codex".into(),
                    args: Vec::new(),
                    working_directory: None,
                    provider_id: Some("openai".into()),
                    default_model: None,
                    readiness: CommandProfileReadiness::Waiting,
                },
                CommandProfile {
                    id: "kimi-code".into(),
                    display_name: "Kimi Code".into(),
                    command: "kimi".into(),
                    args: Vec::new(),
                    working_directory: None,
                    provider_id: Some("kimi".into()),
                    default_model: Some("k3".into()),
                    readiness: CommandProfileReadiness::Waiting,
                },
                CommandProfile {
                    id: "grok-build".into(),
                    display_name: "Grok Build".into(),
                    command: "grok".into(),
                    args: Vec::new(),
                    working_directory: None,
                    provider_id: Some("xai".into()),
                    default_model: Some("grok-4.7".into()),
                    readiness: CommandProfileReadiness::Waiting,
                },
                CommandProfile {
                    id: "opencode".into(),
                    display_name: "OpenCode".into(),
                    command: "opencode".into(),
                    args: Vec::new(),
                    working_directory: None,
                    provider_id: Some("opencode".into()),
                    default_model: Some("opencode-default".into()),
                    readiness: CommandProfileReadiness::Waiting,
                },
                // Ollama is an HTTP-backed profile: the command value is a
                // human-readable profile marker and is never spawned.
                CommandProfile {
                    id: "ollama".into(),
                    display_name: "Ollama (local)".into(),
                    command: "ollama-api".into(),
                    args: Vec::new(),
                    working_directory: None,
                    provider_id: Some("ollama".into()),
                    default_model: None,
                    readiness: CommandProfileReadiness::Waiting,
                },
            ],
        }
    }
}

fn default_automatic_update_checks() -> bool {
    true
}

/// What `remove_provider` changed, so the CLI can describe it without guessing.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RemovedProvider {
    pub display_name: String,
    /// Gyro had a Keychain entry it should delete. The caller clears it.
    pub clears_api_key: bool,
    /// The vendor CLI on this Mac stays signed in.
    pub keeps_cli_sign_in: bool,
}

impl GyroConfig {
    pub fn load(paths: &GyroPaths) -> Result<Self> {
        if let Some(cached) = read_config_cache(&paths.config_path) {
            return Ok(cached);
        }
        let (config, version) = Self::load_unlocked_with_version(paths)?;
        if let Some(version) = version {
            write_config_cache(&paths.config_path, &config, version);
        }
        Ok(config)
    }

    fn load_unlocked(paths: &GyroPaths) -> Result<Self> {
        Self::load_unlocked_with_version(paths).map(|(config, _)| config)
    }

    fn load_unlocked_with_version(paths: &GyroPaths) -> Result<(Self, Option<ConfigFileVersion>)> {
        let Some(file) = open_config_for_read(&paths.config_path)? else {
            return Ok((Self::default(), Some(ConfigFileVersion::Missing)));
        };
        let version = ConfigFileVersion::from_metadata(&file.metadata()?);
        let mut bytes = Vec::new();
        (&file)
            .take((MAX_CONFIG_BYTES + 1) as u64)
            .read_to_end(&mut bytes)
            .with_context(|| format!("read {}", paths.config_path.display()))?;
        if bytes.len() > MAX_CONFIG_BYTES {
            return Err(anyhow!(
                "config file {} exceeds the {} byte size limit",
                paths.config_path.display(),
                MAX_CONFIG_BYTES
            ));
        }
        let raw = String::from_utf8(bytes)
            .with_context(|| format!("read {} as UTF-8", paths.config_path.display()))?;
        let mut config: Self = serde_json::from_str(&raw)
            .with_context(|| format!("parse {}", paths.config_path.display()))?;
        config.normalize_legacy_state();
        // Older files were written before Gyro bundled any list prices; the
        // rows are additive, so an empty or partial table still ends up able to
        // price the next metered call.
        config.efficiency.adopt_bundled_prices();
        config.council = std::mem::take(&mut config.council).normalized();
        config.model_roles = std::mem::take(&mut config.model_roles).normalized();
        // Atomic saves keep an open reader on its old inode; that version is
        // safe to cache and will miss against the replacement. In-place edits
        // during the read are returned uncached.
        let after = ConfigFileVersion::from_metadata(&file.metadata()?);
        Ok((config, (version == after).then_some(version)))
    }

    /// Explicit user recovery only. Keep the exact invalid bytes under a unique
    /// private backup name before replacing them; never reset readable config.
    pub fn recover(paths: &GyroPaths) -> Result<Option<PathBuf>> {
        let _lock = acquire_config_lock(paths)?;
        if Self::load_unlocked(paths).is_ok() {
            return Ok(None);
        }
        reject_unsafe_config_target(&paths.config_path)?;
        let backup = paths
            .config_path
            .with_file_name(format!("config.recovery-{}.json", Uuid::new_v4()));
        crate::paths::secure_private_file(&paths.config_path)?;
        std::fs::rename(&paths.config_path, &backup).context("back up unreadable configuration")?;
        if let Err(error) = Self::default().save_unlocked(paths) {
            std::fs::rename(&backup, &paths.config_path)
                .context("restore original configuration after failed recovery")?;
            clear_config_cache();
            return Err(error);
        }
        Ok(Some(backup))
    }

    pub fn save(&self, paths: &GyroPaths) -> Result<()> {
        let _lock = acquire_config_lock(paths)?;
        self.save_unlocked(paths)
    }

    pub fn update<T>(paths: &GyroPaths, update: impl FnOnce(&mut Self) -> Result<T>) -> Result<T> {
        let _lock = acquire_config_lock(paths)?;
        let mut config = Self::load_unlocked(paths)?;
        let result = update(&mut config)?;
        config.save_unlocked(paths)?;
        Ok(result)
    }

    fn save_unlocked(&self, paths: &GyroPaths) -> Result<()> {
        paths.ensure()?;
        reject_unsafe_config_target(&paths.config_path)?;
        let mut bytes = serde_json::to_vec_pretty(self)?;
        bytes.push(b'\n');
        if bytes.len() > MAX_CONFIG_BYTES {
            return Err(anyhow!(
                "serialized config exceeds the {} byte size limit",
                MAX_CONFIG_BYTES
            ));
        }
        atomic_write_private_config(&paths.config_path, &bytes)?;
        // Do not label this value with a later writer's path metadata. The next
        // read populates the cache from the opened file itself.
        clear_config_cache();
        Ok(())
    }

    pub fn normalize_access_mode(&mut self) {
        if self.full_access && (self.require_command_approval || self.require_file_edit_approval) {
            self.full_access = false;
        }
    }

    fn normalize_legacy_state(&mut self) {
        self.normalize_access_mode();
        let legacy_hosted_placeholder = self.account_oidc.issuer_url.trim_end_matches('/')
            == "https://auth.gyro.dev"
            && self.account_oidc.client_id == "gyro-desktop";
        if legacy_hosted_placeholder {
            self.account_oidc = AccountOidcConfig::default();
        }

        let legacy_local_development = self.account_session.issuer.as_deref()
            == Some("local-development://gyro")
            || self.account_session.user_id.as_deref() == Some("local-development-user");
        if legacy_local_development {
            self.account_session.user_id = Some("local-device".into());
            self.account_session.email = None;
            self.account_session.name = Some("This Mac".into());
            self.account_session.issuer = Some("local-device://gyro".into());
        }

        // Gemini CLI and Cursor are retired from the provider picker. Only the
        // selection moves on: a Gemini or Cursor sign-in and its model ids are
        // not credentials or an inventory for Antigravity or Grok Build.
        self.model_providers
            .retain(|provider| !matches!(provider.id.as_str(), "gemini" | "cursor"));
        self.command_profiles.retain(|profile| {
            !matches!(profile.provider_id.as_deref(), Some("gemini" | "cursor"))
                && !matches!(
                    profile.id.as_str(),
                    "gemini" | "gemini-cli" | "cursor" | "cursor-agent"
                )
        });
        match self.selected_provider_id.as_deref() {
            Some("gemini") => self.selected_provider_id = Some("antigravity".into()),
            Some("cursor") => self.selected_provider_id = Some("xai".into()),
            _ => {}
        }

        for profile in &mut self.command_profiles {
            if profile.provider_id.is_none() {
                profile.provider_id = match profile.id.as_str() {
                    "codex" => Some("openai".into()),
                    "claude" | "claude-code" => Some("anthropic".into()),
                    "kimi" | "kimi-code" => Some("kimi".into()),
                    "grok" | "grok-build" => Some("xai".into()),
                    "ollama" => Some("ollama".into()),
                    "opencode" => Some("opencode".into()),
                    _ => None,
                };
            }
        }

        for provider in [
            ModelProviderConfig {
                id: "kimi".into(),
                display_name: "Kimi".into(),
                base_url: None,
                api_key_ref: "provider-cli:kimi".into(),
                enabled: false,
                default_model_id: None,
                kind: None,
                model_ids: Vec::new(),
            },
            ModelProviderConfig {
                id: "xai".into(),
                display_name: "xAI".into(),
                base_url: None,
                api_key_ref: "provider-cli:grok".into(),
                enabled: false,
                default_model_id: None,
                kind: None,
                model_ids: Vec::new(),
            },
            ModelProviderConfig {
                id: "antigravity".into(),
                display_name: "Google Antigravity".into(),
                base_url: None,
                api_key_ref: "provider-cli:antigravity".into(),
                enabled: false,
                default_model_id: None,
                kind: None,
                model_ids: Vec::new(),
            },
            ModelProviderConfig {
                id: "opencode".into(),
                display_name: "OpenCode".into(),
                base_url: None,
                api_key_ref: "provider-cli:opencode".into(),
                enabled: false,
                default_model_id: None,
                kind: None,
                model_ids: Vec::new(),
            },
            ModelProviderConfig {
                id: "ollama".into(),
                display_name: "Ollama".into(),
                base_url: Some("http://localhost:11434/api".into()),
                api_key_ref: "local-runtime:ollama".into(),
                enabled: false,
                default_model_id: None,
                kind: None,
                model_ids: Vec::new(),
            },
            // Presets added after this config format shipped. Existing files
            // are backfilled here so a new provider appears without the user
            // hand-editing config.json.
            ModelProviderConfig {
                id: "deepseek".into(),
                display_name: "DeepSeek".into(),
                base_url: Some("https://api.deepseek.com/v1".into()),
                api_key_ref: "provider:deepseek".into(),
                enabled: false,
                default_model_id: Some("deepseek-flash".into()),
                kind: None,
                model_ids: vec!["deepseek-flash".into(), "deepseek-v4-pro".into()],
            },
            ModelProviderConfig {
                id: "mistral".into(),
                display_name: "Mistral".into(),
                base_url: Some("https://api.mistral.ai/v1".into()),
                api_key_ref: "provider:mistral".into(),
                enabled: false,
                default_model_id: Some("mistral-large-latest".into()),
                kind: None,
                model_ids: vec!["mistral-large-latest".into(), "codestral-latest".into()],
            },
            ModelProviderConfig {
                id: "openrouter".into(),
                display_name: "OpenRouter".into(),
                base_url: Some("https://openrouter.ai/api/v1".into()),
                api_key_ref: "provider:openrouter".into(),
                enabled: false,
                default_model_id: Some("anthropic/claude-sonnet-4.5".into()),
                kind: None,
                model_ids: vec![
                    "anthropic/claude-sonnet-4.5".into(),
                    "openai/gpt-5.1".into(),
                    "google/gemini-3.8-flash".into(),
                    "deepseek/deepseek-chat".into(),
                    "meta-llama/llama-3.3-70b-instruct".into(),
                ],
            },
            ModelProviderConfig {
                id: "minimax".into(),
                display_name: "MiniMax".into(),
                base_url: Some("https://api.minimax.io/v1".into()),
                api_key_ref: "provider:minimax".into(),
                enabled: false,
                default_model_id: Some("MiniMax-M4".into()),
                kind: None,
                model_ids: vec![
                    "MiniMax-M4".into(),
                    "MiniMax-M3.1-Flash".into(),
                    "MiniMax-M3".into(),
                ],
            },
        ] {
            if !self
                .model_providers
                .iter()
                .any(|current| current.id == provider.id)
            {
                self.model_providers.push(provider);
            }
        }

        // Remove stopped API models from saved defaults and custom model lists.
        // Config does not know the live Codex authentication route, so API-key
        // exemptions are retained; the picker filters ChatGPT-only retirements.
        for provider in &mut self.model_providers {
            let replacement = provider.default_model_id.as_deref().and_then(|model| {
                crate::model_retirements::retired_model_replacement(&provider.id, model, true)
            });
            if let Some(replacement) = replacement {
                provider.default_model_id = Some(replacement.into());
            }
            provider.model_ids.retain(|model| {
                crate::model_retirements::retired_model_replacement(&provider.id, model, true)
                    .is_none()
            });
            if replacement.is_some() {
                if let Some(default) = provider.default_model_id.as_ref() {
                    if !provider.model_ids.contains(default) {
                        provider.model_ids.push(default.clone());
                    }
                }
            }
        }
        for profile in &mut self.command_profiles {
            if let Some(replacement) = profile
                .provider_id
                .as_deref()
                .zip(profile.default_model.as_deref())
                .and_then(|(provider, model)| {
                    crate::model_retirements::retired_model_replacement(provider, model, true)
                })
            {
                profile.default_model = Some(replacement.into());
            }
        }

        // Grok 4.7 Fast is the fast-pool launch id, not a picker model.
        if self.model_providers.iter().any(|provider| {
            provider.id == "xai"
                && provider.default_model_id.as_deref() == Some(crate::grok::BUILD_FAST_MODEL_ID)
        }) {
            self.fast_mode_models
                .entry("xai:grok-4.7".into())
                .or_insert(true);
            if let Some(provider) = self
                .model_providers
                .iter_mut()
                .find(|provider| provider.id == "xai")
            {
                provider.default_model_id = Some("grok-4.7".into());
            }
        }
        for profile in &mut self.command_profiles {
            if profile.provider_id.as_deref() == Some("xai")
                && profile.default_model.as_deref() == Some(crate::grok::BUILD_FAST_MODEL_ID)
            {
                profile.default_model = Some("grok-4.7".into());
            }
        }
        for provider in &mut self.model_providers {
            if self
                .removed_provider_ids
                .iter()
                .any(|id| id == &provider.id)
            {
                provider.enabled = false;
            }
        }
        if self
            .selected_provider_id
            .as_deref()
            .is_some_and(|selected| self.removed_provider_ids.iter().any(|id| id == selected))
        {
            self.selected_provider_id = None;
        }

        // Older config files predate the explicit provider selection. A
        // connected provider with no selection made the desktop composer say
        // that no provider was connected, even though provider settings had
        // already verified one. Keep a valid enabled selection; otherwise
        // choose the first enabled provider in the persisted order.
        let selected_provider_is_enabled =
            self.selected_provider_id
                .as_deref()
                .is_some_and(|selected| {
                    self.model_providers
                        .iter()
                        .any(|provider| provider.id == selected && provider.enabled)
                });
        if !selected_provider_is_enabled {
            self.selected_provider_id = self
                .model_providers
                .iter()
                .find(|provider| provider.enabled)
                .map(|provider| provider.id.clone());
        }

        for profile in [
            CommandProfile {
                id: "kimi-code".into(),
                display_name: "Kimi Code".into(),
                command: "kimi".into(),
                args: Vec::new(),
                working_directory: None,
                provider_id: Some("kimi".into()),
                default_model: Some("k3".into()),
                readiness: CommandProfileReadiness::Waiting,
            },
            CommandProfile {
                id: "grok-build".into(),
                display_name: "Grok Build".into(),
                command: "grok".into(),
                args: Vec::new(),
                working_directory: None,
                provider_id: Some("xai".into()),
                default_model: Some("grok-4.7".into()),
                readiness: CommandProfileReadiness::Waiting,
            },
            CommandProfile {
                id: "opencode".into(),
                display_name: "OpenCode".into(),
                command: "opencode".into(),
                args: Vec::new(),
                working_directory: None,
                provider_id: Some("opencode".into()),
                default_model: Some("opencode-default".into()),
                readiness: CommandProfileReadiness::Waiting,
            },
            CommandProfile {
                id: "ollama".into(),
                display_name: "Ollama (local)".into(),
                command: "ollama-api".into(),
                args: Vec::new(),
                working_directory: None,
                provider_id: Some("ollama".into()),
                default_model: None,
                readiness: CommandProfileReadiness::Waiting,
            },
        ] {
            if !self
                .command_profiles
                .iter()
                .any(|current| current.id == profile.id)
            {
                self.command_profiles.push(profile);
            }
        }
    }

    /// Hide a shipped provider, or delete a `custom:` provider.
    ///
    /// Shipped providers stay in config so a later restore can show them again.
    /// The caller deletes a stored API key when [`RemovedProvider::clears_api_key`]
    /// is set. This does not sign out of a vendor CLI.
    pub fn remove_provider(&mut self, provider_id: &str) -> Result<RemovedProvider, String> {
        let provider_id = provider_id.trim();
        if provider_id.is_empty() {
            return Err("provider id is empty".into());
        }
        if crate::provider_registry::is_custom_provider_id(provider_id) {
            let index = self
                .model_providers
                .iter()
                .position(|provider| provider.id == provider_id)
                .ok_or_else(|| format!("unknown provider `{provider_id}`"))?;
            let removed = self.model_providers.remove(index);
            if self.selected_provider_id.as_deref() == Some(provider_id) {
                self.selected_provider_id = None;
            }
            return Ok(RemovedProvider {
                display_name: removed.display_name,
                clears_api_key: true,
                keeps_cli_sign_in: false,
            });
        }
        let descriptor = crate::provider_registry::provider_descriptor(provider_id)
            .ok_or_else(|| format!("unknown provider `{provider_id}`"))?;
        if !self.removed_provider_ids.iter().any(|id| id == provider_id) {
            self.removed_provider_ids.push(provider_id.to_string());
        }
        let mut display_name = provider_id.to_string();
        if let Some(provider) = self
            .model_providers
            .iter_mut()
            .find(|provider| provider.id == provider_id)
        {
            provider.enabled = false;
            display_name = provider.display_name.clone();
        }
        if self.selected_provider_id.as_deref() == Some(provider_id) {
            self.selected_provider_id = None;
        }
        let keeps_cli_sign_in = matches!(
            descriptor.execution_kind,
            crate::provider_registry::ProviderExecutionKind::CodexCli
                | crate::provider_registry::ProviderExecutionKind::ClaudeCode
                | crate::provider_registry::ProviderExecutionKind::KimiAcp
                | crate::provider_registry::ProviderExecutionKind::AcpCli
        );
        Ok(RemovedProvider {
            display_name,
            clears_api_key: crate::credentials::provider_supports_api_key(provider_id),
            keeps_cli_sign_in,
        })
    }

    /// Show a shipped provider again. A deleted custom provider cannot return.
    pub fn restore_provider(&mut self, provider_id: &str) -> Result<String, String> {
        let provider_id = provider_id.trim();
        if crate::provider_registry::is_custom_provider_id(provider_id) {
            return Err(
                "a custom provider is deleted with its config entry and cannot be restored".into(),
            );
        }
        if crate::provider_registry::provider_descriptor(provider_id).is_none() {
            return Err(format!("unknown provider `{provider_id}`"));
        }
        if !self.removed_provider_ids.iter().any(|id| id == provider_id) {
            return Err(format!("`{provider_id}` is not removed"));
        }
        self.removed_provider_ids.retain(|id| id != provider_id);
        Ok(self
            .model_providers
            .iter()
            .find(|provider| provider.id == provider_id)
            .map(|provider| provider.display_name.clone())
            .unwrap_or_else(|| provider_id.to_string()))
    }
}

struct ConfigFileLock {
    file: File,
}

fn acquire_config_lock(paths: &GyroPaths) -> Result<ConfigFileLock> {
    paths.ensure()?;
    let lock_path = paths.base_dir.join("config.lock");
    let mut options = OpenOptions::new();
    options.create(true).truncate(false).read(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600).custom_flags(libc::O_NOFOLLOW);
    }
    let file = options
        .open(&lock_path)
        .with_context(|| format!("open {}", lock_path.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&lock_path, std::fs::Permissions::from_mode(0o600))
            .with_context(|| format!("secure {}", lock_path.display()))?;
        use std::os::fd::AsRawFd;
        loop {
            if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX) } == 0 {
                break;
            }
            let error = std::io::Error::last_os_error();
            if error.kind() != std::io::ErrorKind::Interrupted {
                return Err(error).with_context(|| format!("lock {}", lock_path.display()));
            }
        }
    }
    Ok(ConfigFileLock { file })
}

impl Drop for ConfigFileLock {
    fn drop(&mut self) {
        #[cfg(unix)]
        {
            use std::os::fd::AsRawFd;
            unsafe {
                libc::flock(self.file.as_raw_fd(), libc::LOCK_UN);
            }
        }
    }
}

fn open_config_for_read(path: &Path) -> Result<Option<File>> {
    match std::fs::symlink_metadata(path) {
        Ok(metadata) if metadata.file_type().is_symlink() => {
            return Err(anyhow!(
                "config file cannot be a symlink: {}",
                path.display()
            ))
        }
        Ok(metadata) if !metadata.file_type().is_file() => {
            return Err(anyhow!(
                "config path is not a regular file: {}",
                path.display()
            ))
        }
        Ok(metadata) if metadata.len() > MAX_CONFIG_BYTES as u64 => {
            return Err(anyhow!(
                "config file {} exceeds the {} byte size limit",
                path.display(),
                MAX_CONFIG_BYTES
            ))
        }
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error).with_context(|| format!("inspect {}", path.display())),
    }

    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let file = options
        .open(path)
        .with_context(|| format!("open {}", path.display()))?;
    let metadata = file
        .metadata()
        .with_context(|| format!("inspect opened config {}", path.display()))?;
    if !metadata.file_type().is_file() {
        return Err(anyhow!(
            "config path is not a regular file: {}",
            path.display()
        ));
    }
    if metadata.len() > MAX_CONFIG_BYTES as u64 {
        return Err(anyhow!(
            "config file {} exceeds the {} byte size limit",
            path.display(),
            MAX_CONFIG_BYTES
        ));
    }
    Ok(Some(file))
}

fn reject_unsafe_config_target(path: &Path) -> Result<()> {
    match std::fs::symlink_metadata(path) {
        Ok(metadata) if metadata.file_type().is_symlink() => Err(anyhow!(
            "config file cannot be a symlink: {}",
            path.display()
        )),
        Ok(metadata) if !metadata.file_type().is_file() => Err(anyhow!(
            "config path is not a regular file: {}",
            path.display()
        )),
        Ok(_) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error).with_context(|| format!("inspect {}", path.display())),
    }
}

fn atomic_write_private_config(path: &Path, bytes: &[u8]) -> Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| anyhow!("config path has no parent directory"))?;
    let temporary = parent.join(format!(".config-{}.tmp", Uuid::new_v4()));
    let result = (|| -> Result<()> {
        let mut options = OpenOptions::new();
        options.create_new(true).write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
            options.mode(0o600).custom_flags(libc::O_NOFOLLOW);
            let mut file = options
                .open(&temporary)
                .with_context(|| format!("create {}", temporary.display()))?;
            file.set_permissions(std::fs::Permissions::from_mode(0o600))?;
            file.write_all(bytes)?;
            file.flush()?;
            file.sync_all()?;
        }
        #[cfg(not(unix))]
        {
            let mut file = options
                .open(&temporary)
                .with_context(|| format!("create {}", temporary.display()))?;
            file.write_all(bytes)?;
            file.flush()?;
            file.sync_all()?;
        }
        std::fs::rename(&temporary, path).with_context(|| format!("replace {}", path.display()))?;
        File::open(parent)
            .with_context(|| format!("open config directory {}", parent.display()))?
            .sync_all()
            .with_context(|| format!("sync config directory {}", parent.display()))?;
        Ok(())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&temporary);
    }
    result.with_context(|| format!("write {}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_old_keys_migrate_safely_and_invalid_config_requires_backed_up_recovery() {
        let parsed: GyroConfig = serde_json::from_str(r#"{"telemetryEnabled":true}"#).unwrap();
        assert!(parsed.telemetry_enabled);
        assert!(parsed.require_command_approval && parsed.require_file_edit_approval);
        let dir = tempfile::tempdir().unwrap();
        let paths = GyroPaths::from_base_dir(dir.path().join("Gyro"));
        paths.ensure().unwrap();
        std::fs::write(&paths.config_path, b"{broken").unwrap();
        assert!(GyroConfig::load(&paths).is_err());
        assert!(GyroConfig::update(&paths, |_| Ok(())).is_err());
        let backup = GyroConfig::recover(&paths).unwrap().unwrap();
        assert_eq!(std::fs::read(&backup).unwrap(), b"{broken");
        assert!(GyroConfig::load(&paths).unwrap().require_command_approval);
        assert!(GyroConfig::recover(&paths).unwrap().is_none());
    }
    #[test]
    fn renderer_derived_model_lists_do_not_break_config_deserialization() {
        // The renderer sends `models` as objects (id, displayName, …) on every
        // save because it derives them from the catalog. That is not the id
        // list a custom provider stores, and reading it as one would reject the
        // whole payload — so the on-disk schema must not claim the name.
        let payload = serde_json::json!({
            "telemetryEnabled": false,
            "requireCommandApproval": true,
            "requireFileEditApproval": true,
            "modelProviders": [{
                "id": "custom:my-gateway",
                "displayName": "My Gateway",
                "baseUrl": "https://gateway.example.com/v1",
                "apiKeyRef": "provider:custom:my-gateway",
                "enabled": true,
                "models": [{ "id": "llama-3.3-70b", "displayName": "Llama 3.3 70B" }],
                "modelIds": ["llama-3.3-70b"]
            }],
            "commandProfiles": []
        });
        let config: GyroConfig = serde_json::from_value(payload).unwrap();
        assert_eq!(config.model_providers[0].model_ids, ["llama-3.3-70b"]);
    }

    #[test]
    fn a_custom_provider_round_trips_its_endpoint_and_models() {
        let config = GyroConfig {
            model_providers: vec![ModelProviderConfig {
                id: "custom:my-gateway".into(),
                display_name: "My Gateway".into(),
                base_url: Some("https://gateway.example.com/v1".into()),
                api_key_ref: "provider:custom:my-gateway".into(),
                enabled: true,
                default_model_id: Some("llama-3.3-70b".into()),
                kind: None,
                model_ids: vec!["llama-3.3-70b".into()],
            }],
            ..GyroConfig::default()
        };
        let json = serde_json::to_value(&config).unwrap();
        let provider = &json["modelProviders"][0];
        assert_eq!(provider["baseUrl"], "https://gateway.example.com/v1");
        assert_eq!(provider["modelIds"][0], "llama-3.3-70b");
        // The renderer's derived `models` array stays out of the file entirely.
        assert!(provider.get("models").is_none());
        let restored: GyroConfig = serde_json::from_value(json).unwrap();
        assert_eq!(restored.model_providers[0].model_ids, ["llama-3.3-70b"]);
    }

    #[test]
    fn fast_pool_defaults_rewrite_and_providers_can_be_removed_and_restored() {
        let mut config = GyroConfig::default();
        config
            .model_providers
            .iter_mut()
            .find(|provider| provider.id == "xai")
            .unwrap()
            .default_model_id = Some(crate::grok::BUILD_FAST_MODEL_ID.into());
        config.command_profiles.push(CommandProfile {
            id: "fast-profile".into(),
            display_name: "Fast".into(),
            command: "grok".into(),
            args: Vec::new(),
            working_directory: None,
            provider_id: Some("xai".into()),
            default_model: Some(crate::grok::BUILD_FAST_MODEL_ID.into()),
            readiness: CommandProfileReadiness::Waiting,
        });
        config.normalize_legacy_state();
        assert_eq!(
            config
                .model_providers
                .iter()
                .find(|provider| provider.id == "xai")
                .unwrap()
                .default_model_id
                .as_deref(),
            Some("grok-4.7")
        );
        assert_eq!(config.fast_mode_models.get("xai:grok-4.7"), Some(&true));
        assert_eq!(
            config
                .command_profiles
                .iter()
                .find(|profile| profile.id == "fast-profile")
                .unwrap()
                .default_model
                .as_deref(),
            Some("grok-4.7")
        );

        let mut explicit = GyroConfig::default();
        explicit
            .fast_mode_models
            .insert("xai:grok-4.7".into(), false);
        explicit
            .model_providers
            .iter_mut()
            .find(|provider| provider.id == "xai")
            .unwrap()
            .default_model_id = Some(crate::grok::BUILD_FAST_MODEL_ID.into());
        explicit.normalize_legacy_state();
        assert_eq!(explicit.fast_mode_models.get("xai:grok-4.7"), Some(&false));

        config
            .model_providers
            .iter_mut()
            .find(|provider| provider.id == "openai")
            .unwrap()
            .enabled = true;
        config.selected_provider_id = Some("openai".into());
        let openai = config.remove_provider("openai").unwrap();
        assert_eq!(openai.display_name, "OpenAI");
        assert!(openai.clears_api_key);
        assert!(openai.keeps_cli_sign_in);
        assert!(
            !config
                .model_providers
                .iter()
                .find(|provider| provider.id == "openai")
                .unwrap()
                .enabled
        );
        assert_ne!(config.selected_provider_id.as_deref(), Some("openai"));
        config.remove_provider("openai").unwrap();
        assert_eq!(
            config
                .removed_provider_ids
                .iter()
                .filter(|id| id.as_str() == "openai")
                .count(),
            1
        );

        let deepseek = config.remove_provider("deepseek").unwrap();
        assert!(deepseek.clears_api_key);
        assert!(!deepseek.keeps_cli_sign_in);
        let ollama = config.remove_provider("ollama").unwrap();
        assert!(!ollama.clears_api_key);
        assert!(!ollama.keeps_cli_sign_in);

        let json = serde_json::to_value(&config).unwrap();
        assert!(json["removedProviderIds"]
            .as_array()
            .unwrap()
            .iter()
            .any(|id| id == "deepseek"));
        let restored: GyroConfig = serde_json::from_value(json).unwrap();
        assert!(restored
            .removed_provider_ids
            .iter()
            .any(|id| id == "ollama"));

        assert_eq!(config.restore_provider("ollama").unwrap(), "Ollama");
        assert!(config.removed_provider_ids.iter().all(|id| id != "ollama"));
        assert!(config.restore_provider("ollama").is_err());
        assert!(config.remove_provider("not-a-provider").is_err());

        config.model_providers.push(ModelProviderConfig {
            id: "custom:lab".into(),
            display_name: "Lab".into(),
            base_url: Some("https://lab.example/v1".into()),
            api_key_ref: "provider:custom:lab".into(),
            enabled: true,
            default_model_id: None,
            kind: Some("openai-compatible".into()),
            model_ids: vec!["local".into()],
        });
        config.selected_provider_id = Some("custom:lab".into());
        let custom = config.remove_provider("custom:lab").unwrap();
        assert_eq!(custom.display_name, "Lab");
        assert!(custom.clears_api_key);
        assert!(!custom.keeps_cli_sign_in);
        assert!(config
            .model_providers
            .iter()
            .all(|provider| provider.id != "custom:lab"));
        assert_ne!(config.selected_provider_id.as_deref(), Some("custom:lab"));
        assert!(config.remove_provider("custom:missing").is_err());
        assert!(config.restore_provider("custom:lab").is_err());
    }

    #[test]
    fn retired_models_are_removed_from_defaults_and_saved_provider_state() {
        let mut config = GyroConfig::default();
        let deepseek = config
            .model_providers
            .iter_mut()
            .find(|p| p.id == "deepseek")
            .unwrap();
        assert_eq!(deepseek.default_model_id.as_deref(), Some("deepseek-flash"));
        assert_eq!(deepseek.model_ids, ["deepseek-flash", "deepseek-v4-pro"]);
        deepseek.default_model_id = Some("deepseek-reasoner".into());
        deepseek.model_ids = vec![
            "deepseek-chat".into(),
            "deepseek-reasoner".into(),
            "deepseek-v4-pro".into(),
        ];
        let router = config
            .model_providers
            .iter_mut()
            .find(|p| p.id == "openrouter")
            .unwrap();
        router.default_model_id = Some("google/gemini-3-pro-preview".into());
        router.model_ids.push("google/gemini-3-pro-preview".into());
        config.model_providers.push(ModelProviderConfig {
            id: "custom:local".into(),
            display_name: "Local".into(),
            base_url: Some("http://localhost:8080/v1".into()),
            api_key_ref: "local".into(),
            enabled: true,
            default_model_id: Some("deepseek-chat".into()),
            kind: None,
            model_ids: vec!["deepseek-chat".into()],
        });
        config.command_profiles[0].provider_id = Some("deepseek".into());
        config.command_profiles[0].default_model = Some("deepseek-chat".into());
        config.normalize_legacy_state();
        let deepseek = config
            .model_providers
            .iter()
            .find(|p| p.id == "deepseek")
            .unwrap();
        assert_eq!(deepseek.default_model_id.as_deref(), Some("deepseek-flash"));
        assert_eq!(deepseek.model_ids, ["deepseek-v4-pro", "deepseek-flash"]);
        let router = config
            .model_providers
            .iter()
            .find(|p| p.id == "openrouter")
            .unwrap();
        assert_eq!(
            router.default_model_id.as_deref(),
            Some("google/gemini-3.8-flash")
        );
        assert!(!router
            .model_ids
            .iter()
            .any(|id| id == "google/gemini-3-pro-preview"));
        assert!(router
            .model_ids
            .iter()
            .any(|id| id == "deepseek/deepseek-chat"));
        let local = config
            .model_providers
            .iter()
            .find(|p| p.id == "custom:local")
            .unwrap();
        assert_eq!(local.default_model_id.as_deref(), Some("deepseek-chat"));
        assert_eq!(
            config.command_profiles[0].default_model.as_deref(),
            Some("deepseek-flash")
        );
    }

    #[test]
    fn defaults_are_local_first() {
        let config = GyroConfig::default();
        assert!(!config.telemetry_enabled);
        assert!(config.require_command_approval);
        assert!(config.require_file_edit_approval);
        assert!(!config.full_access);
        assert!(config.automatic_update_checks);
        assert!(!config.automatic_updates);
        assert_eq!(
            config.account_oidc.scopes,
            vec![
                String::from("openid"),
                String::from("profile"),
                String::from("email"),
                String::from("offline_access")
            ]
        );
        assert!(!config.account_session.signed_in);
        assert_eq!(
            config
                .command_profiles
                .iter()
                .find(|profile| profile.id == "grok-build")
                .and_then(|profile| profile.default_model.as_deref()),
            Some("grok-4.7")
        );
    }

    #[test]
    fn saved_full_access_persists_when_normalized() {
        let temp = tempfile::tempdir().unwrap();
        let paths = GyroPaths::from_base_dir(temp.path().join("Gyro"));
        let config = GyroConfig {
            require_command_approval: false,
            require_file_edit_approval: false,
            full_access: true,
            ..GyroConfig::default()
        };

        config.save(&paths).unwrap();
        let restored = GyroConfig::load(&paths).unwrap();

        assert!(!restored.require_command_approval);
        assert!(!restored.require_file_edit_approval);
        assert!(restored.full_access);

        let inconsistent = GyroConfig {
            require_command_approval: true,
            require_file_edit_approval: false,
            full_access: true,
            ..GyroConfig::default()
        };
        inconsistent.save(&paths).unwrap();
        let normalized = GyroConfig::load(&paths).unwrap();
        assert!(normalized.require_command_approval);
        assert!(!normalized.require_file_edit_approval);
        assert!(!normalized.full_access);
    }

    #[test]
    fn old_configs_default_account_fields() {
        let config: GyroConfig = serde_json::from_str(
            r#"{
              "updateChannel": "stable",
              "telemetryEnabled": false,
              "requireCommandApproval": true,
              "requireFileEditApproval": true,
              "modelProviders": [],
              "commandProfiles": []
            }"#,
        )
        .unwrap();

        assert!(!config.account_oidc.client_id.is_empty());
        assert!(!config.account_session.signed_in);
        assert!(config.automatic_update_checks);
        assert!(!config.automatic_updates);
        assert!(serde_json::to_value(config)
            .unwrap()
            .get("updateChannel")
            .is_none());
    }

    #[test]
    fn automatic_updates_opt_in_survives_save_and_reload() {
        let temp = tempfile::tempdir().unwrap();
        let paths = GyroPaths::from_base_dir(temp.path().join("Gyro"));
        let config = GyroConfig {
            automatic_updates: true,
            ..GyroConfig::default()
        };

        config.save(&paths).unwrap();

        assert!(GyroConfig::load(&paths).unwrap().automatic_updates);
    }

    #[test]
    fn old_command_profiles_default_execution_metadata() {
        let profile: CommandProfile = serde_json::from_str(
            r#"{
              "id": "codex",
              "displayName": "Codex CLI",
              "command": "codex",
              "args": [],
              "workingDirectory": null
            }"#,
        )
        .unwrap();

        assert_eq!(profile.provider_id, None);
        assert_eq!(profile.default_model, None);
        assert_eq!(profile.readiness, CommandProfileReadiness::Waiting);
    }

    #[test]
    fn a_budget_survives_the_round_trip_through_config() {
        let temp = tempfile::tempdir().unwrap();
        let paths = GyroPaths::from_base_dir(temp.path().join("Gyro"));
        paths.ensure().unwrap();

        GyroConfig::update(&paths, |config| {
            crate::usage::set_provider_budget(
                &mut config.usage_guard.budgets,
                "anthropic",
                1_000_000,
                None,
            );
            Ok(())
        })
        .unwrap();

        let reloaded = GyroConfig::load(&paths).unwrap();
        let budget = reloaded
            .usage_guard
            .budgets
            .iter()
            .find(|budget| budget.provider_id == "anthropic")
            .expect("budget persisted");
        assert_eq!(budget.max_tokens, 1_000_000);
        assert_eq!(budget.window_hours, 24);
        assert_eq!(budget.throttle_percent, 90);
        // Guards a user never touched still carry their defaults.
        assert!(reloaded.usage_guard.enabled);
        assert!(!reloaded.usage_guard.pause.active);
        assert_eq!(reloaded.usage_guard.daily_reference_tokens, 2_000_000);

        // Clearing it removes the entry rather than storing a zero cap.
        GyroConfig::update(&paths, |config| {
            crate::usage::set_provider_budget(
                &mut config.usage_guard.budgets,
                "anthropic",
                0,
                None,
            );
            Ok(())
        })
        .unwrap();
        assert!(GyroConfig::load(&paths)
            .unwrap()
            .usage_guard
            .budgets
            .is_empty());
    }

    #[test]
    fn loading_legacy_profiles_restores_known_provider_identity() {
        let temp = tempfile::tempdir().unwrap();
        let paths = GyroPaths::from_base_dir(temp.path().join("Gyro"));
        paths.ensure().unwrap();
        std::fs::write(
            &paths.config_path,
            r#"{
              "telemetryEnabled": false,
              "requireCommandApproval": true,
              "requireFileEditApproval": true,
              "modelProviders": [],
              "commandProfiles": [
                {"id":"codex","displayName":"Codex CLI","command":"codex","args":[],"workingDirectory":null},
                {"id":"claude-code","displayName":"Claude Code","command":"claude","args":[],"workingDirectory":null}
              ]
            }"#,
        )
        .unwrap();

        let config = GyroConfig::load(&paths).unwrap();

        assert!(!config.change_summaries_enabled);

        assert_eq!(
            config.command_profiles[0].provider_id.as_deref(),
            Some("openai")
        );
        assert_eq!(
            config.command_profiles[1].provider_id.as_deref(),
            Some("anthropic")
        );
        for provider_id in ["kimi", "xai", "antigravity"] {
            assert!(
                config
                    .model_providers
                    .iter()
                    .any(|provider| provider.id == provider_id),
                "missing migrated provider {provider_id}"
            );
        }
        for (profile_id, provider_id) in [("kimi-code", "kimi"), ("grok-build", "xai")] {
            assert!(config.command_profiles.iter().any(|profile| {
                profile.id == profile_id && profile.provider_id.as_deref() == Some(provider_id)
            }));
        }
    }

    #[test]
    fn retires_gemini_without_transferring_its_authentication() {
        let mut config = GyroConfig::default();
        assert!(!config
            .model_providers
            .iter()
            .any(|provider| provider.id == "gemini"));
        config.model_providers.push(ModelProviderConfig {
            id: "gemini".into(),
            display_name: "Gemini".into(),
            base_url: None,
            api_key_ref: "provider-cli:gemini".into(),
            enabled: true,
            default_model_id: Some("gemini-default".into()),
            kind: None,
            model_ids: Vec::new(),
        });
        config.command_profiles.push(CommandProfile {
            id: "gemini-cli".into(),
            display_name: "Gemini CLI".into(),
            command: "gemini".into(),
            args: Vec::new(),
            working_directory: None,
            provider_id: Some("gemini".into()),
            default_model: None,
            readiness: CommandProfileReadiness::Waiting,
        });
        config.selected_provider_id = Some("gemini".into());
        config.normalize_legacy_state();
        assert!(!config
            .model_providers
            .iter()
            .any(|provider| provider.id == "gemini"));
        assert!(!config
            .command_profiles
            .iter()
            .any(|profile| profile.command == "gemini"));
        assert_eq!(config.selected_provider_id, None);
        let antigravity = config
            .model_providers
            .iter_mut()
            .find(|provider| provider.id == "antigravity")
            .unwrap();
        assert!(!antigravity.enabled);
        assert_eq!(antigravity.default_model_id, None);
        antigravity.enabled = true;
        config.selected_provider_id = Some("gemini".into());
        config.normalize_legacy_state();
        assert_eq!(config.selected_provider_id.as_deref(), Some("antigravity"));
    }

    #[test]
    fn retires_cursor_and_moves_its_selection_to_grok_build() {
        let mut config = GyroConfig::default();
        assert!(!config.model_providers.iter().any(|p| p.id == "cursor"));
        assert!(!config.command_profiles.iter().any(|p| p.id == "cursor"));
        config.model_providers.push(ModelProviderConfig {
            id: "cursor".into(),
            display_name: "Cursor".into(),
            base_url: None,
            api_key_ref: "provider-cli:cursor-agent".into(),
            enabled: true,
            default_model_id: Some("cursor-default".into()),
            kind: None,
            model_ids: Vec::new(),
        });
        config.command_profiles.push(CommandProfile {
            id: "cursor".into(),
            display_name: "Cursor".into(),
            command: "cursor-agent".into(),
            args: Vec::new(),
            working_directory: None,
            provider_id: Some("cursor".into()),
            default_model: None,
            readiness: CommandProfileReadiness::Waiting,
        });
        let xai = |config: &mut GyroConfig, enabled| {
            let provider = config.model_providers.iter_mut().find(|p| p.id == "xai");
            provider.unwrap().enabled = enabled;
        };
        xai(&mut config, true);
        config.selected_provider_id = Some("cursor".into());
        config.normalize_legacy_state();
        assert!(!config.model_providers.iter().any(|p| p.id == "cursor"));
        assert!(!config.command_profiles.iter().any(|p| p.id == "cursor"));
        assert_eq!(config.selected_provider_id.as_deref(), Some("xai"));

        // Cursor's sign-in never enables Grok Build.
        xai(&mut config, false);
        config.selected_provider_id = Some("cursor".into());
        config.normalize_legacy_state();
        assert_eq!(config.selected_provider_id, None);
    }

    #[test]
    fn saves_private_config_atomically_and_round_trips() {
        let temp = tempfile::tempdir().unwrap();
        let paths = GyroPaths::from_base_dir(temp.path().join("Gyro"));
        let mut config = GyroConfig {
            telemetry_enabled: true,
            selected_provider_id: Some("anthropic".into()),
            change_summaries_enabled: true,
            ..GyroConfig::default()
        };
        config
            .model_providers
            .iter_mut()
            .find(|provider| provider.id == "anthropic")
            .unwrap()
            .enabled = true;

        config.save(&paths).unwrap();

        assert_eq!(GyroConfig::load(&paths).unwrap(), config);
        assert!(std::fs::read_dir(paths.config_path.parent().unwrap())
            .unwrap()
            .filter_map(|entry| entry.ok())
            .all(|entry| !entry.file_name().to_string_lossy().starts_with(".config-")));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(&paths.config_path)
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o600
            );
        }
    }

    #[test]
    fn config_cache_does_not_publish_a_late_reader_as_the_new_file() {
        let temp = tempfile::tempdir().unwrap();
        let paths = GyroPaths::from_base_dir(temp.path().join("Gyro"));
        let original = GyroConfig::default();
        original.save(&paths).unwrap();
        let (old, old_version) = GyroConfig::load_unlocked_with_version(&paths).unwrap();
        let updated = GyroConfig {
            require_command_approval: false,
            ..original
        };
        updated.save(&paths).unwrap();
        // An earlier reader finishes after the writer and publishes its cache.
        write_config_cache(&paths.config_path, &old, old_version.unwrap());
        assert_eq!(GyroConfig::load(&paths).unwrap(), updated);
    }

    #[test]
    fn config_cache_detects_replacement_with_preserved_modification_time() {
        let temp = tempfile::tempdir().unwrap();
        let paths = GyroPaths::from_base_dir(temp.path().join("Gyro"));
        GyroConfig::default().save(&paths).unwrap();
        let original = GyroConfig::load(&paths).unwrap();
        let modified = std::fs::metadata(&paths.config_path)
            .unwrap()
            .modified()
            .unwrap();
        let replacement = paths.config_path.with_extension("replacement");
        let updated = GyroConfig {
            require_file_edit_approval: false,
            ..original
        };
        std::fs::write(&replacement, serde_json::to_vec(&updated).unwrap()).unwrap();
        File::options()
            .write(true)
            .open(&replacement)
            .unwrap()
            .set_modified(modified)
            .unwrap();
        std::fs::rename(&replacement, &paths.config_path).unwrap();
        assert_eq!(GyroConfig::load(&paths).unwrap(), updated);
    }

    #[cfg(unix)]
    #[test]
    fn config_cache_rejects_a_symlink_to_the_previously_cached_file() {
        let temp = tempfile::tempdir().unwrap();
        let paths = GyroPaths::from_base_dir(temp.path().join("Gyro"));
        GyroConfig::default().save(&paths).unwrap();
        GyroConfig::load(&paths).unwrap();
        let original = paths.config_path.with_extension("original");
        std::fs::rename(&paths.config_path, &original).unwrap();
        std::os::unix::fs::symlink(&original, &paths.config_path).unwrap();
        assert!(GyroConfig::load(&paths)
            .unwrap_err()
            .to_string()
            .contains("symlink"));
    }

    #[test]
    fn loading_connected_legacy_provider_selects_it_for_new_chats() {
        let temp = tempfile::tempdir().unwrap();
        let paths = GyroPaths::from_base_dir(temp.path().join("Gyro"));
        paths.ensure().unwrap();
        std::fs::write(
            &paths.config_path,
            r#"{
              "telemetryEnabled": false,
              "requireCommandApproval": true,
              "requireFileEditApproval": true,
              "modelProviders": [
                {
                  "id":"openai",
                  "displayName":"OpenAI",
                  "apiKeyRef":"provider:openai",
                  "enabled":true
                }
              ],
              "commandProfiles": []
            }"#,
        )
        .unwrap();

        let config = GyroConfig::load(&paths).unwrap();

        assert_eq!(config.selected_provider_id.as_deref(), Some("openai"));
    }

    #[test]
    fn concurrent_config_replacements_always_leave_valid_json() {
        const WRITERS: usize = 6;
        const SAVES_PER_WRITER: usize = 8;

        let temp = tempfile::tempdir().unwrap();
        let paths = GyroPaths::from_base_dir(temp.path().join("Gyro"));
        GyroConfig::default().save(&paths).unwrap();
        let barrier = std::sync::Arc::new(std::sync::Barrier::new(WRITERS));
        let threads = (0..WRITERS)
            .map(|writer| {
                let paths = paths.clone();
                let barrier = std::sync::Arc::clone(&barrier);
                std::thread::spawn(move || {
                    barrier.wait();
                    for sequence in 0..SAVES_PER_WRITER {
                        let mut config = GyroConfig::default();
                        config.command_profiles[0].display_name =
                            format!("writer-{writer}-save-{sequence}");
                        config.save(&paths).unwrap();
                        GyroConfig::load(&paths).unwrap();
                    }
                })
            })
            .collect::<Vec<_>>();
        for thread in threads {
            thread.join().unwrap();
        }

        GyroConfig::load(&paths).unwrap();
    }

    #[test]
    fn concurrent_config_updates_preserve_every_change() {
        const WRITERS: usize = 8;

        let temp = tempfile::tempdir().unwrap();
        let paths = GyroPaths::from_base_dir(temp.path().join("Gyro"));
        GyroConfig::default().save(&paths).unwrap();
        let barrier = std::sync::Arc::new(std::sync::Barrier::new(WRITERS));
        let threads = (0..WRITERS)
            .map(|writer| {
                let paths = paths.clone();
                let barrier = std::sync::Arc::clone(&barrier);
                std::thread::spawn(move || {
                    barrier.wait();
                    GyroConfig::update(&paths, |config| {
                        config.command_profiles.push(CommandProfile {
                            id: format!("concurrent-{writer}"),
                            display_name: format!("Concurrent writer {writer}"),
                            command: "true".into(),
                            args: Vec::new(),
                            working_directory: None,
                            provider_id: None,
                            default_model: None,
                            readiness: CommandProfileReadiness::Ready,
                        });
                        Ok(())
                    })
                    .unwrap();
                })
            })
            .collect::<Vec<_>>();
        for thread in threads {
            thread.join().unwrap();
        }

        let config = GyroConfig::load(&paths).unwrap();
        for writer in 0..WRITERS {
            assert!(config
                .command_profiles
                .iter()
                .any(|profile| profile.id == format!("concurrent-{writer}")));
        }
    }

    #[test]
    fn rejects_oversized_config_without_replacing_existing_state() {
        let temp = tempfile::tempdir().unwrap();
        let paths = GyroPaths::from_base_dir(temp.path().join("Gyro"));
        let config = GyroConfig::default();
        config.save(&paths).unwrap();
        let original = std::fs::read(&paths.config_path).unwrap();

        std::fs::write(&paths.config_path, vec![b'x'; MAX_CONFIG_BYTES + 1]).unwrap();
        let error = GyroConfig::load(&paths).unwrap_err().to_string();
        assert!(error.contains("size limit"), "unexpected error: {error}");

        std::fs::write(&paths.config_path, &original).unwrap();
        let mut oversized = config;
        oversized.command_profiles[0].args = vec!["x".repeat(MAX_CONFIG_BYTES)];
        let error = oversized.save(&paths).unwrap_err().to_string();
        assert!(error.contains("size limit"), "unexpected error: {error}");
        assert_eq!(std::fs::read(&paths.config_path).unwrap(), original);
    }

    #[cfg(unix)]
    #[test]
    fn rejects_config_symlinks_for_load_and_save() {
        use std::os::unix::fs::symlink;

        let temp = tempfile::tempdir().unwrap();
        let paths = GyroPaths::from_base_dir(temp.path().join("Gyro"));
        paths.ensure().unwrap();
        let target = temp.path().join("outside-config.json");
        let original = serde_json::to_vec_pretty(&GyroConfig::default()).unwrap();
        std::fs::write(&target, &original).unwrap();
        symlink(&target, &paths.config_path).unwrap();

        let load_error = GyroConfig::load(&paths).unwrap_err().to_string();
        assert!(load_error.contains("cannot be a symlink"));
        let save_error = GyroConfig::default().save(&paths).unwrap_err().to_string();
        assert!(save_error.contains("cannot be a symlink"));
        assert_eq!(std::fs::read(&target).unwrap(), original);
    }
}

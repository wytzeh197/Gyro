//! Credential scrubbing for agent-driven processes.
//!
//! Layer 0 of docs/internal/workspace-safety.md. A spawned child inherits the
//! full parent environment by default, so an agent can read a credential out of
//! its own environment — or `cat` a credential file — without ever leaving the
//! workspace directory. That needs no sandbox to fix, and this module is the
//! part that ships before one exists.
//!
//! The rule is per-provider, not blanket: provider CLIs authenticate through
//! inherited environment variables (see `provider_health`), so stripping every
//! key would break the very run being protected. A scrubbed run keeps the keys
//! the launched provider needs for its own auth and drops every other one.

use crate::provider_registry::is_custom_provider_id;
use anyhow::Result;
use std::collections::BTreeSet;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Command;

/// Environment variables a provider needs to authenticate as itself.
///
/// Anything not listed here is stripped from that provider's runs, including
/// the other providers' keys — a Claude run has no reason to hold an xAI key.
pub fn provider_credential_env_vars(provider_id: &str) -> &'static [&'static str] {
    match provider_id {
        "anthropic" => &["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"],
        "openai" => &["OPENAI_API_KEY"],
        "xai" => &["XAI_API_KEY"],
        "gemini" => &[
            "GEMINI_API_KEY",
            "GOOGLE_API_KEY",
            "GOOGLE_APPLICATION_CREDENTIALS",
        ],
        "antigravity" => &["GOOGLE_APPLICATION_CREDENTIALS"],
        "kimi" => &["MOONSHOT_API_KEY", "KIMI_API_KEY"],
        "cursor" => &["CURSOR_API_KEY", "CURSOR_AUTH_TOKEN"],
        "deepseek" => &["DEEPSEEK_API_KEY"],
        "mistral" => &["MISTRAL_API_KEY"],
        "openrouter" => &["OPENROUTER_API_KEY"],
        "minimax" => &["MINIMAX_API_KEY"],
        _ => &[],
    }
}

/// Stable account name for a provider API key saved in Gyro Settings.
pub fn provider_api_key_account(provider_id: &str) -> String {
    format!("provider:{provider_id}")
}

/// The env var a provider CLI reads when Gyro injects a stored API key.
pub fn provider_api_key_env_name(provider_id: &str) -> Option<&'static str> {
    // agy uses Google sign-in or an ADC credential file, not a Gemini API key.
    if provider_id == "antigravity" {
        return None;
    }
    provider_credential_env_vars(provider_id).first().copied()
}

#[cfg(test)]
mod antigravity_auth_tests {
    #[test]
    fn google_sign_in_and_adc_do_not_use_the_retired_gemini_key() {
        assert!(!super::provider_supports_api_key("antigravity"));
        assert_eq!(super::provider_api_key_env_name("antigravity"), None);
        assert_eq!(
            super::provider_credential_env_vars("antigravity"),
            ["GOOGLE_APPLICATION_CREDENTIALS"]
        );
    }
}

/// Whether Gyro can hold an API key for this provider.
///
/// A provider with a known environment variable accepts one, and so does any
/// user-defined `custom:` provider: there is no vendor env var to name, so its
/// key lives in the private store on this Mac and only the HTTPS runner reads it.
pub fn provider_supports_api_key(provider_id: &str) -> bool {
    provider_api_key_env_name(provider_id).is_some() || is_custom_provider_id(provider_id)
}

/// Map a provider program name (`grok`, `codex`, …) to its Gyro provider id.
pub fn provider_id_from_program(program: &str) -> Option<&'static str> {
    let name = std::path::Path::new(program)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(program)
        .to_ascii_lowercase();
    match name.as_str() {
        "codex" => Some("openai"),
        "claude" => Some("anthropic"),
        "grok" => Some("xai"),
        "gemini" => Some("gemini"),
        "agy" | "agy_acp_server.par" | "agy_acp_server.exe" => Some("antigravity"),
        "kimi" => Some("kimi"),
        "cursor-agent" => Some("cursor"),
        _ => None,
    }
}

pub fn stored_provider_api_key(provider_id: &str) -> Result<Option<String>> {
    if !provider_supports_api_key(provider_id) {
        return Ok(None);
    }
    let value = crate::keychain::get_api_key(&provider_api_key_account(provider_id))?;
    Ok(value.filter(|item| !item.trim().is_empty()))
}

/// The API key to use in-process, rather than to hand to a child process.
///
/// The process environment wins over the saved key, matching what
/// [`stored_provider_api_key_env`] does for CLI injection, so a run uses the
/// same key the user would expect Gyro to be using.
pub fn provider_api_key_value(provider_id: &str) -> Option<String> {
    try_provider_api_key_value(provider_id).ok().flatten()
}

/// Sending a request must preserve a credential-store failure rather than
/// reporting a saved but inaccessible credential as absent.
pub fn try_provider_api_key_value(provider_id: &str) -> Result<Option<String>> {
    if let Some(env_name) = provider_api_key_env_name(provider_id) {
        if let Ok(value) = std::env::var(env_name) {
            let trimmed = value.trim();
            if !trimmed.is_empty() {
                return Ok(Some(trimmed.to_string()));
            }
        }
    }
    stored_provider_api_key(provider_id)
}

pub fn set_stored_provider_api_key(provider_id: &str, value: &str) -> Result<()> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        anyhow::bail!("API key is empty");
    }
    if !provider_supports_api_key(provider_id) {
        anyhow::bail!("this provider does not accept an API key in Gyro");
    }
    crate::keychain::set_api_key(&provider_api_key_account(provider_id), trimmed)
}

pub fn clear_stored_provider_api_key(provider_id: &str) -> Result<()> {
    if !provider_supports_api_key(provider_id) {
        anyhow::bail!("this provider does not accept an API key in Gyro");
    }
    crate::keychain::delete_api_key(&provider_api_key_account(provider_id))
}

/// True when the process environment or Gyro's private store already holds a key.
pub fn provider_has_api_key(provider_id: &str) -> bool {
    if let Some(env_name) = provider_api_key_env_name(provider_id) {
        if std::env::var_os(env_name).is_some() {
            return true;
        }
    }
    stored_provider_api_key(provider_id)
        .ok()
        .flatten()
        .is_some()
}

/// Copy a saved provider key into a child command when the process
/// environment does not already provide one. Process env always wins.
pub fn apply_stored_provider_api_key(command: &mut Command, provider_id: &str) {
    let _ = try_apply_stored_provider_api_key(command, provider_id);
}

/// Actual provider launches must retain credential-access failures rather than
/// silently falling through to a different CLI account or authentication method.
pub fn try_apply_stored_provider_api_key(command: &mut Command, provider_id: &str) -> Result<()> {
    // The built-in OpenAI runner is the Codex CLI connection. Merely having a
    // saved API key must never switch that connection to separately billed API
    // access. Do not even read the key store on this path.
    if provider_id == "openai" {
        return apply_selected_provider_api_key(command, provider_id, Ok(None));
    }
    apply_selected_provider_api_key(
        command,
        provider_id,
        try_stored_provider_api_key_env(provider_id),
    )
}

fn apply_selected_provider_api_key(
    command: &mut Command,
    provider_id: &str,
    stored: Result<Option<(OsString, OsString)>>,
) -> Result<()> {
    if provider_id == "openai" {
        command.env_remove("OPENAI_API_KEY");
        command.env_remove("OPENAI_BASE_URL");
        command.args(["-c", "model_provider=\"openai\""]);
        return Ok(());
    }
    let stored = stored?;
    if let Some((name, value)) = stored {
        command.env(name, value);
    }
    Ok(())
}

pub fn stored_provider_api_key_env(provider_id: &str) -> Option<(OsString, OsString)> {
    try_stored_provider_api_key_env(provider_id).ok().flatten()
}

pub fn try_stored_provider_api_key_env(provider_id: &str) -> Result<Option<(OsString, OsString)>> {
    let Some(env_name) = provider_api_key_env_name(provider_id) else {
        return Ok(None);
    };
    if std::env::var_os(env_name).is_some() {
        return Ok(None);
    }
    Ok(stored_provider_api_key(provider_id)?
        .map(|value| (OsString::from(env_name), OsString::from(value))))
}

/// Environment variable names that carry a secret regardless of who set them.
///
/// Matched in addition to the structural rules in [`env_name_is_credential`],
/// for names those rules would miss.
const ALWAYS_DENIED_ENV_VARS: &[&str] = &[
    "AWS_ACCESS_KEY_ID",
    "AWS_SECURITY_TOKEN",
    "GH_ENTERPRISE_TOKEN",
    "GITHUB_PAT",
    "GH_PAT",
    "TWINE_PASSWORD",
    "DOCKER_AUTH_CONFIG",
    "GOOGLE_APPLICATION_CREDENTIALS",
    "NETRC",
    "CI_JOB_JWT",
];

/// Name segments that mark a variable as a secret on their own.
const DENIED_SEGMENTS: &[&str] = &[
    "TOKEN",
    "TOKENS",
    "SECRET",
    "SECRETS",
    "PASSWORD",
    "PASSWD",
    "CREDENTIAL",
    "CREDENTIALS",
    "APIKEY",
    "PRIVATEKEY",
];

/// Adjacent segment pairs that mark a variable as a secret.
///
/// Kept separate from [`DENIED_SEGMENTS`] because neither half is conclusive on
/// its own — `KEY` alone would catch `KEYBOARD_LAYOUT`, `ACCESS` alone would
/// catch `ACCESS_LOG_PATH`.
const DENIED_SEGMENT_PAIRS: &[(&str, &str)] = &[
    ("API", "KEY"),
    ("ACCESS", "KEY"),
    ("PRIVATE", "KEY"),
    ("SECRET", "KEY"),
    ("SIGNING", "KEY"),
    ("AUTH", "TOKEN"),
    ("ACCESS", "TOKEN"),
    ("SESSION", "TOKEN"),
    ("REFRESH", "TOKEN"),
];

/// Whether an environment variable name looks like it carries a secret.
///
/// Deliberately structural rather than a fixed list: the list of services a
/// developer holds keys for is open-ended, and a name-shaped rule covers the
/// ones nobody thought to enumerate. Segments are matched whole so
/// `TOKENIZERS_PARALLELISM` and `KEYBOARD_LAYOUT` stay untouched.
pub fn env_name_is_credential(name: &str) -> bool {
    let normalized = name.trim().to_ascii_uppercase();
    if normalized.is_empty() {
        return false;
    }
    if ALWAYS_DENIED_ENV_VARS.contains(&normalized.as_str()) {
        return true;
    }

    let segments: Vec<&str> = normalized.split('_').collect();
    if segments
        .iter()
        .any(|segment| DENIED_SEGMENTS.contains(segment))
    {
        return true;
    }
    segments.windows(2).any(|pair| {
        DENIED_SEGMENT_PAIRS
            .iter()
            .any(|(first, second)| pair[0] == *first && pair[1] == *second)
    })
}

/// Which credentials a spawned process is allowed to inherit.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub enum CredentialPolicy {
    /// Gyro's own tooling — `git`, `gh`, provider health checks, CLI updates.
    /// Inherits the full parent environment, because these calls are Gyro's,
    /// not an agent's, and some of them genuinely need the user's tokens.
    #[default]
    Inherit,
    /// An agent-driven run. Every credential-shaped variable is removed from
    /// the child environment except `allowed`.
    Scrubbed { allowed: BTreeSet<String> },
}

impl CredentialPolicy {
    /// The policy for a run of `provider_id`: scrubbed, keeping only the keys
    /// that provider authenticates with.
    pub fn for_provider(provider_id: &str) -> Self {
        Self::Scrubbed {
            allowed: provider_credential_env_vars(provider_id)
                .iter()
                .map(|name| (*name).to_string())
                .collect(),
        }
    }

    /// A scrubbed policy that keeps nothing — for agent-driven commands that
    /// need no provider auth of their own.
    pub fn scrubbed() -> Self {
        Self::Scrubbed {
            allowed: BTreeSet::new(),
        }
    }

    pub fn is_scrubbed(&self) -> bool {
        matches!(self, Self::Scrubbed { .. })
    }

    fn allows(&self, name: &str) -> bool {
        match self {
            Self::Inherit => true,
            Self::Scrubbed { allowed } => allowed.contains(&name.to_ascii_uppercase()),
        }
    }

    /// Environment overrides that strip the denied credentials, as
    /// `(name, None)` removal entries.
    ///
    /// Computed against the environment the child would actually inherit,
    /// rather than a fixed list, so a key Gyro has never heard of is still
    /// removed as long as its name is credential-shaped.
    pub fn env_overrides(&self) -> Vec<(OsString, Option<OsString>)> {
        self.env_overrides_from(std::env::vars_os().map(|(key, _)| key))
    }

    /// [`Self::env_overrides`] against an explicit set of names, for tests and
    /// for callers that have already captured a parent environment.
    pub fn env_overrides_from<I>(&self, names: I) -> Vec<(OsString, Option<OsString>)>
    where
        I: IntoIterator<Item = OsString>,
    {
        if matches!(self, Self::Inherit) {
            return Vec::new();
        }
        names
            .into_iter()
            .filter(|name| {
                let Some(name) = name.to_str() else {
                    // A non-UTF-8 name cannot be matched against the rules, so
                    // it is kept: dropping it would break unrelated tooling
                    // without being a credential we identified.
                    return false;
                };
                env_name_is_credential(name) && !self.allows(name)
            })
            .map(|name| (name, None))
            .collect()
    }
}

/// Credential stores that agent-driven reads should not reach.
///
/// Enforcing this on arbitrary shell commands needs the OS-level sandbox of
/// Layer 2. Until then it is enforced where Gyro mediates the read itself —
/// the capability layer — and it is the list the Seatbelt profile will deny.
pub fn credential_store_paths(home: &Path) -> Vec<PathBuf> {
    [
        ".ssh",
        ".aws",
        ".gnupg",
        ".kube",
        ".netrc",
        ".npmrc",
        ".pypirc",
        ".pgpass",
        ".docker/config.json",
        ".config/gh",
        ".config/gcloud",
        ".config/op",
        "Library/Keychains",
    ]
    .iter()
    .map(|relative| home.join(relative))
    .collect()
}

/// Whether `path` is inside a known credential store.
///
/// Compares lexically after normalizing separators: the caller may be checking
/// a path that does not exist yet, so this cannot rely on `canonicalize`.
pub fn path_is_credential_store(home: &Path, path: &Path) -> bool {
    let candidate = normalize_for_compare(path);
    credential_store_paths(home).iter().any(|denied| {
        let denied = normalize_for_compare(denied);
        candidate == denied || candidate.starts_with(&format!("{denied}/"))
    })
}

/// Directory names that hold credentials wherever they appear.
///
/// Matched on any leading segment of a path so the contents are covered even
/// when the file name itself looks harmless (`.config/gh/hosts.yml`).
const CREDENTIAL_STORE_DIRS: &[&str] = &[
    ".ssh",
    ".aws",
    ".gnupg",
    ".kube",
    ".docker",
    "gh",
    "gcloud",
    "keychains",
];

/// Whether a workspace-relative path reaches into a credential store.
///
/// Relevant when the workspace itself is the home directory: `.config/gh` is
/// then an ordinary relative path, and nothing about its file names marks it.
pub fn relative_path_is_in_credential_store(path: &str) -> bool {
    const CREDENTIAL_STORE_FILES: &[&str] = &[
        ".git-credentials",
        ".netrc",
        ".npmrc",
        ".pypirc",
        ".pgpass",
        ".claude.json",
        "credentials",
        "credentials.json",
        "credentials.toml",
    ];
    // Plaintext token files that live under a non-secret directory name. The
    // segment list above cannot see them: `.cargo` and `.config/git` are
    // ordinary names, while the token is in the file.
    const CREDENTIAL_STORE_PATHS: &[&str] = &[
        ".cargo/credentials",
        ".cargo/credentials.toml",
        ".config/git/credentials",
        ".config/op",
        ".codex/auth.json",
        ".gemini/oauth_creds.json",
        ".local/share/opencode/auth.json",
    ];

    let normalized = path.trim().replace('\\', "/").to_ascii_lowercase();
    let mut segments: Vec<&str> = Vec::new();
    for segment in normalized.split('/') {
        match segment {
            "" | "." => {}
            ".." => {
                segments.pop();
            }
            _ => segments.push(segment),
        }
    }
    if segments
        .iter()
        .any(|segment| CREDENTIAL_STORE_DIRS.contains(segment))
    {
        return true;
    }
    if segments
        .last()
        .is_some_and(|file_name| CREDENTIAL_STORE_FILES.contains(file_name))
    {
        return true;
    }
    let collapsed = segments.join("/");
    CREDENTIAL_STORE_PATHS.iter().any(|store| {
        collapsed == *store
            || collapsed
                .strip_prefix(store)
                .is_some_and(|rest| rest.starts_with('/'))
    })
}

fn normalize_for_compare(path: &Path) -> String {
    let raw = path.to_string_lossy().replace('\\', "/");
    let absolute = raw.starts_with('/');
    let mut segments: Vec<&str> = Vec::new();
    for segment in raw.split('/') {
        match segment {
            "" | "." => {}
            ".." => {
                if !segments.is_empty() {
                    segments.pop();
                }
            }
            _ => segments.push(segment),
        }
    }
    let joined = if absolute {
        format!("/{}", segments.join("/"))
    } else {
        segments.join("/")
    };
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        joined.to_ascii_lowercase()
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        joined
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn relative_credential_stores_cover_plaintext_token_files() {
        for path in [
            ".git-credentials",
            ".config/git/credentials",
            ".cargo/credentials",
            ".cargo/credentials.toml",
            ".codex/auth.json",
            ".gemini/oauth_creds.json",
            ".local/share/opencode/auth.json",
            ".config/op",
            ".claude.json",
            "nested/.pgpass",
            "./.netrc",
        ] {
            assert!(
                relative_path_is_in_credential_store(path),
                "{path} should be denied"
            );
        }
        for path in [
            "src/main.rs",
            ".github/workflows/ci.yml",
            "docs/cargo/credentials.md",
            ".config/blender/config.json",
            "notes/.claude.json.md",
        ] {
            assert!(
                !relative_path_is_in_credential_store(path),
                "{path} should be allowed"
            );
        }
    }

    #[test]
    fn codex_cli_auth_never_switches_to_saved_or_inherited_api_keys() {
        for stored in [
            Ok(None),
            Ok(Some(("OPENAI_API_KEY".into(), "fixture-key".into()))),
            Err(anyhow::anyhow!("API key store is unavailable")),
        ] {
            let mut command = Command::new("codex");
            command.env("OPENAI_API_KEY", "previously-injected-key");
            command.env("OPENAI_BASE_URL", "https://api.example.test/v1");
            apply_selected_provider_api_key(&mut command, "openai", stored).unwrap();
            assert_eq!(
                command.get_args().collect::<Vec<_>>(),
                ["-c", "model_provider=\"openai\""]
            );
            for name in ["OPENAI_API_KEY", "OPENAI_BASE_URL"] {
                assert!(command
                    .get_envs()
                    .any(|(key, value)| key == name && value.is_none()));
            }
        }
        // The production entry point also bypasses the saved-key reader.
        let mut command = Command::new("codex");
        try_apply_stored_provider_api_key(&mut command, "openai").unwrap();
        assert!(command
            .get_args()
            .any(|arg| arg == "model_provider=\"openai\""));
    }

    #[test]
    fn other_cli_provider_keys_still_inject_and_propagate_store_errors() {
        let mut command = Command::new("claude");
        apply_selected_provider_api_key(
            &mut command,
            "anthropic",
            Ok(Some(("ANTHROPIC_API_KEY".into(), "fixture-key".into()))),
        )
        .unwrap();
        assert!(command
            .get_envs()
            .any(|(name, value)| name == "ANTHROPIC_API_KEY"
                && value == Some(std::ffi::OsStr::new("fixture-key"))));
        assert!(apply_selected_provider_api_key(
            &mut Command::new("claude"),
            "anthropic",
            Err(anyhow::anyhow!("fixture store unavailable")),
        )
        .is_err());
    }
    #[test]
    fn api_key_support_covers_new_presets_and_custom_providers() {
        for provider_id in [
            "openai",
            "anthropic",
            "xai",
            "gemini",
            "kimi",
            "cursor",
            "deepseek",
            "mistral",
            "openrouter",
            "minimax",
            "custom:my-gateway",
        ] {
            assert!(provider_supports_api_key(provider_id), "{provider_id}");
        }
        // Ollama is contacted without credentials, and an unknown id is not a
        // provider Gyro can store a key for.
        assert!(!provider_supports_api_key("ollama"));
        assert!(!provider_supports_api_key("mystery"));
    }

    #[test]
    fn presets_name_the_env_var_their_vendor_reads() {
        assert_eq!(
            provider_credential_env_vars("deepseek"),
            ["DEEPSEEK_API_KEY"]
        );
        assert_eq!(provider_credential_env_vars("mistral"), ["MISTRAL_API_KEY"]);
        assert_eq!(
            provider_credential_env_vars("openrouter"),
            ["OPENROUTER_API_KEY"]
        );
        assert_eq!(
            provider_api_key_env_name("openrouter"),
            Some("OPENROUTER_API_KEY")
        );
        assert_eq!(provider_credential_env_vars("minimax"), ["MINIMAX_API_KEY"]);
        assert_eq!(
            provider_api_key_env_name("minimax"),
            Some("MINIMAX_API_KEY")
        );
    }

    #[test]
    fn a_custom_provider_stores_a_key_with_no_env_var_to_name() {
        // The Keychain account scheme is per-id and needs no table entry, which
        // is what lets an arbitrary endpoint hold a key at all.
        assert_eq!(provider_api_key_env_name("custom:my-gateway"), None);
        assert_eq!(
            provider_api_key_account("custom:my-gateway"),
            "provider:custom:my-gateway"
        );
        // Nothing to inject into a child process, and nothing to scrub for.
        assert!(provider_credential_env_vars("custom:my-gateway").is_empty());
    }

    fn names(values: &[&str]) -> Vec<OsString> {
        values.iter().map(OsString::from).collect()
    }

    fn removed(policy: &CredentialPolicy, values: &[&str]) -> Vec<String> {
        policy
            .env_overrides_from(names(values))
            .into_iter()
            .map(|(key, _)| key.to_string_lossy().into_owned())
            .collect()
    }

    #[test]
    fn credential_shaped_names_are_recognized() {
        for name in [
            "AWS_SECRET_ACCESS_KEY",
            "AWS_SESSION_TOKEN",
            "AWS_ACCESS_KEY_ID",
            "GITHUB_TOKEN",
            "GH_TOKEN",
            "NPM_TOKEN",
            "NODE_AUTH_TOKEN",
            "STRIPE_SECRET_KEY",
            "CLOUDFLARE_API_TOKEN",
            "SOME_VENDOR_NOBODY_LISTED_API_KEY",
            "DB_PASSWORD",
        ] {
            assert!(env_name_is_credential(name), "{name} should be denied");
        }
    }

    #[test]
    fn ordinary_names_are_left_alone() {
        for name in [
            "PATH",
            "HOME",
            "TERM",
            "TOKENIZERS_PARALLELISM",
            "KEYBOARD_LAYOUT",
            "ACCESS_LOG_PATH",
            "RUST_LOG",
            "CARGO_TARGET_DIR",
        ] {
            assert!(!env_name_is_credential(name), "{name} should be kept");
        }
    }

    #[test]
    fn provider_program_names_map_to_ids() {
        assert_eq!(provider_id_from_program("grok"), Some("xai"));
        assert_eq!(
            provider_id_from_program("/usr/local/bin/codex"),
            Some("openai")
        );
        assert_eq!(provider_id_from_program("claude"), Some("anthropic"));
        assert_eq!(provider_id_from_program("git"), None);
    }

    #[test]
    fn api_key_option_is_named_per_provider() {
        assert_eq!(provider_api_key_env_name("xai"), Some("XAI_API_KEY"));
        assert_eq!(provider_api_key_account("xai"), "provider:xai");
        assert!(provider_supports_api_key("openai"));
        assert!(!provider_supports_api_key("ollama"));
    }

    #[test]
    fn unsupported_providers_and_blank_keys_never_access_keychain() {
        assert!(stored_provider_api_key("ollama").unwrap().is_none());
        assert!(stored_provider_api_key_env("opencode").is_none());
        assert!(set_stored_provider_api_key("openai", "  \n").is_err());
        assert!(set_stored_provider_api_key("unknown", "test-value").is_err());
        assert!(clear_stored_provider_api_key("unknown").is_err());
        let mut command = Command::new("unused");
        apply_stored_provider_api_key(&mut command, "unknown");
        assert_eq!(command.get_envs().count(), 0);
        assert_eq!(command.get_args().count(), 0);
    }

    #[test]
    fn inherit_removes_nothing() {
        let policy = CredentialPolicy::Inherit;
        assert!(removed(&policy, &["GITHUB_TOKEN", "AWS_SESSION_TOKEN"]).is_empty());
    }

    #[test]
    fn provider_keeps_only_its_own_keys() {
        let policy = CredentialPolicy::for_provider("anthropic");
        let removed = removed(
            &policy,
            &[
                "PATH",
                "ANTHROPIC_API_KEY",
                "XAI_API_KEY",
                "OPENAI_API_KEY",
                "GITHUB_TOKEN",
                "AWS_SECRET_ACCESS_KEY",
            ],
        );
        assert_eq!(
            removed,
            vec![
                "XAI_API_KEY",
                "OPENAI_API_KEY",
                "GITHUB_TOKEN",
                "AWS_SECRET_ACCESS_KEY"
            ]
        );
    }

    #[test]
    fn unknown_provider_keeps_nothing() {
        let policy = CredentialPolicy::for_provider("not-a-provider");
        assert_eq!(
            removed(&policy, &["ANTHROPIC_API_KEY", "PATH"]),
            vec!["ANTHROPIC_API_KEY"]
        );
    }

    #[test]
    fn credential_store_directories_are_recognized_in_relative_paths() {
        for path in [
            ".ssh/config",
            ".aws/credentials",
            ".config/gh/hosts.yml",
            ".config/gcloud/application_default_credentials.json",
            "nested/.docker/config.json",
            "./.codex/auth.json",
            ".codex//auth.json",
            "./.gemini/oauth_creds.json",
            "./.local/share/opencode/auth.json",
            "foo/../.config/op/config",
        ] {
            assert!(
                relative_path_is_in_credential_store(path),
                "{path} should be denied"
            );
        }
        for path in ["src/main.rs", "docs/gharial.md", "packages/ui/src/index.ts"] {
            assert!(
                !relative_path_is_in_credential_store(path),
                "{path} should be allowed"
            );
        }
    }

    #[test]
    fn credential_stores_are_recognized_under_home() {
        let home = Path::new("/Users/example");
        for path in [
            "/Users/example/.ssh",
            "/Users/example/.ssh/id_ed25519",
            "/Users/example/./.ssh/id_ed25519",
            "/Users/example/.ssh//id_ed25519",
            "/Users/example/.aws/credentials",
            "/Users/example/.config/gh/hosts.yml",
            "/Users/example/Library/Keychains/login.keychain-db",
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            "/Users/example/.SSH/id_ed25519",
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            "/Users/example/library/keychains/login.keychain-db",
        ] {
            assert!(
                path_is_credential_store(home, Path::new(path)),
                "{path} should be denied"
            );
        }
        for path in [
            "/Users/example/Gyro/src/main.rs",
            "/Users/example/.sshfs-config",
            "/Users/example/.config/ghostty/config",
        ] {
            assert!(
                !path_is_credential_store(home, Path::new(path)),
                "{path} should be allowed"
            );
        }
    }
}

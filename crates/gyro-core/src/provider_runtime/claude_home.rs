//! Keep Gyro's Claude Code chats out of the user's own Claude history.
//!
//! Claude Code stores transcripts under `$CLAUDE_CONFIG_DIR/projects`, where
//! `claude --resume`, the Claude app and Remote Control list them. Gyro runs
//! Claude in a private config dir that shares only settings, instructions and
//! extensions. On macOS the sign-in lives in a keychain item scoped to the
//! config dir, so health checks and sign-in must use the same private dir.
use super::codex_home::{link_if_absent, valid_id};
use crate::{paths::ensure_private_directory, GyroPaths};
use anyhow::{Context, Result};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};

const SESSIONS: &str = "gyro-sessions";

pub fn source_home(command: &Command) -> Result<PathBuf> {
    let explicit = command
        .get_envs()
        .find(|(key, _)| *key == "CLAUDE_CONFIG_DIR");
    let home = match explicit {
        Some((_, value)) => value.map(PathBuf::from),
        None => std::env::var_os("CLAUDE_CONFIG_DIR")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from),
    }
    .or_else(|| dirs::home_dir().map(|home| home.join(".claude")))
    .context("could not resolve Claude config dir")?;
    anyhow::ensure!(home.is_absolute(), "Claude config dir must be absolute");
    Ok(home)
}

pub fn prepare(paths: &GyroPaths, source: &Path) -> Result<PathBuf> {
    // Never link projects, sessions, history or .claude.json (which carries
    // Remote Control and per-project state). File-backed credentials (Linux)
    // are shared by link, never copied, so refreshes see one document.
    private_home(
        paths,
        "claude",
        source,
        &[
            "settings.json",
            "CLAUDE.md",
            "agents",
            "commands",
            "skills",
            "plugins",
            "output-styles",
            ".credentials.json",
        ],
    )
}

/// `<Gyro base>/providers/<provider>/<sha of source>`, sharing only `links`
/// from the user's own home. A source already inside the provider root is
/// returned as-is, so preparing twice is harmless.
pub(super) fn private_home(
    paths: &GyroPaths,
    provider: &str,
    source: &Path,
    links: &[&str],
) -> Result<PathBuf> {
    anyhow::ensure!(source.is_absolute(), "provider home must be absolute");
    paths.ensure()?;
    let providers = paths.base_dir.join("providers");
    ensure_private_directory(&providers)?;
    let root = providers.join(provider);
    ensure_private_directory(&root)?;
    // A provider command may already have been prepared by the desktop host.
    if source.parent() == Some(root.as_path()) {
        ensure_private_directory(source)?;
        ensure_private_directory(&source.join(SESSIONS))?;
        return Ok(source.to_owned());
    }
    let source = source.canonicalize().unwrap_or_else(|_| source.to_owned());
    let digest = Sha256::digest(source.as_os_str().as_encoded_bytes());
    let home = root.join(format!("{digest:x}"));
    ensure_private_directory(&home)?;
    ensure_private_directory(&home.join(SESSIONS))?;
    for name in links {
        if source.join(name).exists() {
            link_if_absent(&source.join(name), &home.join(name))?;
        }
    }
    Ok(home)
}

pub fn configure(command: &mut Command, paths: &GyroPaths) -> Result<PathBuf> {
    let home = prepare(paths, &source_home(command)?)?;
    command.env("CLAUDE_CONFIG_DIR", &home);
    Ok(home)
}

/// Sessions started before isolation live in the shared home. Rebuild their
/// context from Gyro's transcript once, rather than resuming a shared session.
pub fn owns_session(home: &Path, id: &str) -> bool {
    valid_id(id) && home.join(SESSIONS).join(id).is_file()
}

pub fn remember_session(home: &Path, id: &str) -> Result<()> {
    anyhow::ensure!(valid_id(id), "invalid provider session id");
    let path = home.join(SESSIONS).join(id);
    crate::paths::reject_unsafe_private_file(&path)?;
    fs::write(&path, b"Gyro session\n")?;
    crate::paths::secure_private_file(&path)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn keeps_transcripts_private_and_shares_only_settings() {
        let temp = tempfile::tempdir().unwrap();
        let paths = GyroPaths::from_base_dir(temp.path().join("Gyro"));
        let source = temp.path().join("claude");
        fs::create_dir_all(source.join("projects")).unwrap();
        fs::write(source.join("settings.json"), "{}").unwrap();
        fs::write(source.join(".claude.json"), "{}").unwrap();
        let mut command = Command::new("claude");
        command.env("CLAUDE_CONFIG_DIR", &source);
        let home = configure(&mut command, &paths).unwrap();
        assert_ne!(home, source);
        assert_eq!(
            fs::read_link(home.join("settings.json")).unwrap(),
            source.canonicalize().unwrap().join("settings.json")
        );
        assert!(!home.join("projects").exists());
        assert!(!home.join(".claude.json").exists());
        let env: Vec<_> = command.get_envs().collect();
        assert!(env.contains(&("CLAUDE_CONFIG_DIR".as_ref(), Some(home.as_os_str()))));
        // Idempotent when the host already pointed the command at the home.
        assert_eq!(configure(&mut command, &paths).unwrap(), home);
        let id = uuid::Uuid::new_v4().to_string();
        assert!(!owns_session(&home, &id));
        remember_session(&home, &id).unwrap();
        assert!(owns_session(&home, &id));
        assert!(!owns_session(&home, "../settings.json"));
        assert!(remember_session(&home, "../settings.json").is_err());
    }
}

//! Keep Gyro's Grok chats out of the user's own Grok history.
//!
//! Grok stores sessions under `$GROK_HOME` (default `~/.grok`), where
//! `grok --resume` lists them. Gyro runs Grok in a private home that shares
//! only config, skills and extensions. The sign-in stays in the user's own
//! `auth.json` through `GROK_AUTH_PATH`, so no separate sign-in is needed.
use super::claude_home::private_home;
use crate::GyroPaths;
use anyhow::{Context, Result};
use std::{ffi::OsStr, path::PathBuf, process::Command};

pub use super::claude_home::{owns_session, remember_session};

fn command_env<'a>(command: &'a Command, key: &str) -> Option<Option<&'a OsStr>> {
    command
        .get_envs()
        .find(|(name, _)| *name == key)
        .map(|(_, value)| value)
}

pub fn source_home(command: &Command) -> Result<PathBuf> {
    let home = match command_env(command, "GROK_HOME") {
        Some(value) => value.map(PathBuf::from),
        None => std::env::var_os("GROK_HOME")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from),
    }
    .or_else(|| dirs::home_dir().map(|home| home.join(".grok")))
    .context("could not resolve Grok home")?;
    anyhow::ensure!(home.is_absolute(), "Grok home must be absolute");
    Ok(home)
}

pub fn configure(command: &mut Command, paths: &GyroPaths) -> Result<PathBuf> {
    let source = source_home(command)?;
    // Never link sessions, worktrees.db, logs or active_sessions.json.
    let home = private_home(
        paths,
        "grok",
        &source,
        &[
            "config.toml",
            "sandbox.toml",
            "trusted_folders.toml",
            "agents",
            "skills",
            "hooks",
            "hooks-paths",
            "installed-plugins",
            "prompts",
            "memory-v2",
        ],
    )?;
    let auth_set = command_env(command, "GROK_AUTH_PATH").is_some()
        || std::env::var_os("GROK_AUTH_PATH").is_some_and(|v| !v.is_empty());
    if !auth_set && home != source {
        command.env("GROK_AUTH_PATH", source.join("auth.json"));
    }
    command.env("GROK_HOME", &home);
    Ok(home)
}

/// The private home and its env, for launchers that build no `Command` here.
pub fn env_for(
    paths: &GyroPaths,
) -> Result<(PathBuf, Vec<(std::ffi::OsString, std::ffi::OsString)>)> {
    let mut command = Command::new("grok");
    let home = configure(&mut command, paths)?;
    let env = command
        .get_envs()
        .filter_map(|(key, value)| Some((key.to_owned(), value?.to_owned())))
        .collect();
    Ok((home, env))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn keeps_sessions_private_and_shares_config_and_sign_in() {
        let temp = tempfile::tempdir().unwrap();
        let paths = GyroPaths::from_base_dir(temp.path().join("Gyro"));
        let source = temp.path().join("grok");
        fs::create_dir_all(source.join("sessions")).unwrap();
        fs::write(source.join("config.toml"), "").unwrap();
        fs::write(source.join("auth.json"), "{}").unwrap();
        let mut command = Command::new("grok");
        command.env("GROK_HOME", &source);
        let home = configure(&mut command, &paths).unwrap();
        assert!(home.starts_with(temp.path().join("Gyro/providers/grok")));
        assert_eq!(
            fs::read_link(home.join("config.toml")).unwrap(),
            source.canonicalize().unwrap().join("config.toml")
        );
        assert!(!home.join("sessions").exists());
        assert!(!home.join("auth.json").exists());
        assert_eq!(
            command_env(&command, "GROK_AUTH_PATH").flatten(),
            Some(source.join("auth.json").as_os_str())
        );
        assert_eq!(configure(&mut command, &paths).unwrap(), home);
    }
}

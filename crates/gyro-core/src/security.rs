use anyhow::{bail, Context, Result};
use regex::Regex;
use std::{
    borrow::Cow,
    ffi::OsString,
    fs,
    io::ErrorKind,
    path::{Component, Path, PathBuf},
    sync::OnceLock,
};

fn pattern_sources() -> &'static [&'static str] {
    &[
        r"sk-[A-Za-z0-9_-]{20,}",
        r#"(?i)(\"(?:api[_-]?key|token|secret|password)\"\s*:\s*\")[^\"]+"#,
        r#"(?i)(api[_-]?key|token|secret|password)\s*[:=]\s*['"]?[^'"\s]+"#,
        r"(?i)(authorization:\s*bearer\s+)[A-Za-z0-9._~+/=-]+",
        // Token families that carry no `key=value` or JSON shape, so the
        // generic patterns above never see them. They reach the model
        // through tool output, previews, and error text.
        r"\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b",
        r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b",
        r"\bAIza[0-9A-Za-z_-]{35}\b",
        r"\bxox[abprs]-[A-Za-z0-9-]{10,}\b",
        r"\bxai-[A-Za-z0-9]{20,}\b",
        r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b",
        r"\b(?:(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9]{16,}|sb_secret_[A-Za-z0-9_-]{16,})\b",
        r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----",
        r#"(?i)((?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp)://[^:\s/'"]+:)[^@\s/'"]+(@)"#,
    ]
}

static REDACTION_PATTERNS: OnceLock<Vec<Regex>> = OnceLock::new();

fn redaction_patterns() -> &'static [Regex] {
    REDACTION_PATTERNS.get_or_init(|| {
        pattern_sources()
            .iter()
            .map(|pattern| Regex::new(pattern).expect("valid redaction regex"))
            .collect()
    })
}

pub fn assert_path_inside_workspace(workspace: &Path, candidate: &Path) -> Result<PathBuf> {
    let workspace = workspace
        .canonicalize()
        .with_context(|| format!("resolve workspace {}", workspace.display()))?;
    reject_parent_components(candidate)?;

    let candidate = if candidate.is_absolute() {
        candidate.to_path_buf()
    } else {
        workspace.join(candidate)
    };
    let candidate = resolve_from_nearest_existing_ancestor(&candidate)?;

    if !candidate.starts_with(&workspace) {
        bail!(
            "path {} is outside workspace {}",
            candidate.display(),
            workspace.display()
        );
    }

    Ok(candidate)
}

/// Resolve a workspace entry for lifecycle operations (delete, rename, stage,
/// discard) without following the entry itself. Only the parent is
/// canonicalized, so a symlink named `CLAUDE.md -> AGENTS.md` resolves to the
/// link and never to its target. The workspace root itself is never an entry.
pub fn assert_entry_inside_workspace(workspace: &Path, candidate: &Path) -> Result<PathBuf> {
    let workspace = workspace
        .canonicalize()
        .with_context(|| format!("resolve workspace {}", workspace.display()))?;
    reject_parent_components(candidate)?;

    let candidate = if candidate.is_absolute() {
        candidate.to_path_buf()
    } else {
        workspace.join(candidate)
    };
    let file_name = candidate
        .components()
        .next_back()
        .and_then(|component| match component {
            Component::Normal(name) => Some(name.to_os_string()),
            _ => None,
        })
        .ok_or_else(|| anyhow::anyhow!("path {} has no entry name", candidate.display()))?;
    let parent = candidate
        .parent()
        .ok_or_else(|| anyhow::anyhow!("path {} has no parent", candidate.display()))?;
    let entry = resolve_from_nearest_existing_ancestor(parent)?.join(file_name);

    if !entry.starts_with(&workspace) || entry == workspace {
        bail!(
            "path {} is outside workspace {}",
            entry.display(),
            workspace.display()
        );
    }

    Ok(entry)
}

fn reject_parent_components(path: &Path) -> Result<()> {
    if path
        .components()
        .any(|component| component == Component::ParentDir)
    {
        bail!("path {} contains a parent-directory escape", path.display());
    }
    Ok(())
}

fn resolve_from_nearest_existing_ancestor(path: &Path) -> Result<PathBuf> {
    let mut ancestor = path;
    let mut missing = Vec::<OsString>::new();

    loop {
        match fs::symlink_metadata(ancestor) {
            Ok(_) => {
                let mut resolved = ancestor
                    .canonicalize()
                    .with_context(|| format!("resolve path {}", ancestor.display()))?;
                for component in missing.iter().rev() {
                    resolved.push(component);
                }
                return Ok(resolved);
            }
            Err(error) if error.kind() == ErrorKind::NotFound => {
                let file_name = ancestor.file_name().ok_or_else(|| {
                    anyhow::anyhow!("path {} has no existing ancestor", path.display())
                })?;
                missing.push(file_name.to_os_string());
                ancestor = ancestor.parent().ok_or_else(|| {
                    anyhow::anyhow!("path {} has no existing ancestor", path.display())
                })?;
            }
            Err(error) => {
                return Err(error).with_context(|| format!("inspect path {}", ancestor.display()))
            }
        }
    }
}

pub fn redact_secrets(input: &str) -> String {
    redact_secrets_cow(input).into_owned()
}

pub fn redact_secrets_cow(input: &str) -> Cow<'_, str> {
    replace_secrets(input, false)
}

/// Mask secrets without moving the editor positions of the surrounding text.
/// Workspace read continuations use UTF-16 columns, so a replacement must keep
/// both line breaks and UTF-16 width even when the secret contains Unicode.
pub fn redact_secrets_preserving_positions(input: &str) -> String {
    redact_secrets_preserving_positions_cow(input).into_owned()
}

pub fn redact_secrets_preserving_positions_cow(input: &str) -> Cow<'_, str> {
    replace_secrets(input, true)
}

fn replace_secrets(input: &str, preserve_positions: bool) -> Cow<'_, str> {
    let mut current = Cow::Borrowed(input);
    for regex in redaction_patterns() {
        if !regex.is_match(current.as_ref()) {
            continue;
        }
        current = Cow::Owned(
            regex
                .replace_all(current.as_ref(), |caps: &regex::Captures<'_>| {
                    if preserve_positions {
                        mask_preserving_positions(caps)
                    } else {
                        mask_secret(caps)
                    }
                })
                .into_owned(),
        );
    }
    current
}

fn mask_secret(caps: &regex::Captures<'_>) -> String {
    if caps.len() > 1 {
        let mut out = caps.get(1).map(|m| m.as_str()).unwrap_or("").to_string();
        out.push_str("[REDACTED]");
        if let Some(suffix) = caps.get(2) {
            out.push_str(suffix.as_str());
        }
        out
    } else {
        "[REDACTED]".to_string()
    }
}

fn mask_preserving_positions(caps: &regex::Captures<'_>) -> String {
    let matched = caps.get(0).expect("redaction match").as_str();
    let prefix = caps.get(1).map(|m| m.as_str()).unwrap_or("");
    let suffix = caps.get(2).map(|m| m.as_str()).unwrap_or("");
    let end = matched.len().saturating_sub(suffix.len());
    let secret = if prefix.len() <= end
        && matched.is_char_boundary(prefix.len())
        && matched.is_char_boundary(end)
    {
        &matched[prefix.len()..end]
    } else {
        matched
    };
    let mut masked = if secret.len() == matched.len() {
        String::new()
    } else {
        prefix.to_owned()
    };
    for character in secret.chars() {
        if matches!(character, '\n' | '\r') {
            masked.push(character);
        } else if character.len_utf16() == 2 {
            // Keep surrogate pairs atomic: two ASCII masks would permit a
            // chunk to split within the source character's two-column width.
            masked.push('🔒');
        } else {
            masked.push('*');
        }
    }
    if secret.len() != matched.len() {
        masked.push_str(suffix);
    }
    masked
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_workspace() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let temp = tempfile::tempdir().unwrap();
        let workspace = temp.path().join("workspace");
        let outside = temp.path().join("outside");
        fs::create_dir_all(&workspace).unwrap();
        fs::create_dir_all(&outside).unwrap();
        (temp, workspace, outside)
    }

    #[test]
    fn redacts_common_secret_shapes() {
        let redacted = redact_secrets("OPENAI_API_KEY=sk-abcdefghijklmnopqrstuvwxyz123456");
        assert!(redacted.contains("[REDACTED]"));
        assert!(!redacted.contains("abcdefghijklmnopqrstuvwxyz"));

        let redacted = redact_secrets(
            r#"{"loggedIn":false,"token":"secret-provider-token","password":"hidden"}"#,
        );
        assert_eq!(
            redacted,
            r#"{"loggedIn":false,"token":"[REDACTED]","password":"[REDACTED]"}"#
        );
    }

    #[test]
    fn redacts_provider_and_cloud_token_shapes() {
        // Built at runtime so no literal credential-shaped string lives in the
        // source tree.
        let tokens = [
            format!("ghp_{}", "a".repeat(36)),
            format!("github_pat_{}", "b".repeat(22)),
            format!("AKIA{}", "C".repeat(16)),
            format!("AIza{}", "d".repeat(35)),
            format!("xoxb-{}-{}", "1234567890", "abcdefghij"),
            format!("xai-{}", "e".repeat(32)),
            format!(
                "eyJ{}.{}.{}",
                "f".repeat(20),
                "g".repeat(20),
                "h".repeat(20)
            ),
        ];
        for token in tokens {
            let source = format!("value={token} end");
            let redacted = redact_secrets(&source);
            assert!(redacted.contains("[REDACTED]"), "{redacted}");
            assert!(!redacted.contains(&token[..12]), "{redacted}");
            assert!(redacted.ends_with(" end"), "{redacted}");
            // The position-preserving mask keeps lines and UTF-16 length.
            let masked = redact_secrets_preserving_positions(&source);
            assert!(!masked.contains(&token[..12]), "{masked}");
            assert_eq!(source.encode_utf16().count(), masked.encode_utf16().count());
        }
    }

    #[test]
    fn redacts_payment_keys_private_keys_and_database_urls() {
        let stripe = format!("sk_live_{}", "a".repeat(24));
        let webhook = format!("whsec_{}", "b".repeat(24));
        let supabase = format!("sb_secret_{}", "c".repeat(24));
        let pem = "-----BEGIN PRIVATE KEY-----\nMIIEsecret\n-----END PRIVATE KEY-----";
        let database = "postgres://app:super-secret-value@db.internal:5432/gyro";
        for secret in [&stripe, &webhook, &supabase] {
            let redacted = redact_secrets(&format!("value={secret} end"));
            assert!(redacted.contains("[REDACTED]"), "{redacted}");
            assert!(!redacted.contains(&secret[..12]), "{redacted}");
        }
        let redacted = redact_secrets(pem);
        assert!(!redacted.contains("MIIEsecret"), "{redacted}");
        let redacted = redact_secrets(database);
        assert_eq!(redacted, "postgres://app:[REDACTED]@db.internal:5432/gyro");
        let masked = redact_secrets_preserving_positions(database);
        assert!(!masked.contains("super-secret-value"), "{masked}");
        assert_eq!(
            database.encode_utf16().count(),
            masked.encode_utf16().count()
        );
        assert!(masked.contains("postgres://app:"));
        assert!(masked.contains("@db.internal"));
    }

    #[test]
    fn redaction_leaves_ordinary_identifiers_alone() {
        for text in [
            "AKIAsomething short",
            "he said eyJ hi",
            "xoxo hugs",
            "prefix ghpx_1234567890",
            "AIza short",
        ] {
            assert_eq!(redact_secrets(text), text, "{text}");
        }
    }

    #[test]
    fn workspace_redaction_preserves_utf16_columns_and_lines() {
        let source = "before\n{\"token\":\"🦀hidden\nvalue\"} after\nOPENAI_API_KEY=sk-abcdefghijklmnopqrstuvwxyz123456";
        let masked = redact_secrets_preserving_positions(source);
        assert!(!masked.contains("hidden"));
        assert!(!masked.contains("abcdefghijklmnopqrstuvwxyz"));
        assert_eq!(source.encode_utf16().count(), masked.encode_utf16().count());
        for (source, masked) in source.split('\n').zip(masked.split('\n')) {
            assert_eq!(source.encode_utf16().count(), masked.encode_utf16().count());
        }
        assert_eq!(source.lines().count(), masked.lines().count());
    }

    #[test]
    fn rejects_paths_outside_workspace() {
        let (_temp, workspace, outside) = test_workspace();
        let error =
            assert_path_inside_workspace(&workspace, &outside.join("outside.txt")).unwrap_err();
        assert!(error.to_string().contains("outside workspace"));
    }

    #[test]
    fn resolves_nonexistent_paths_inside_workspace() {
        let (_temp, workspace, _outside) = test_workspace();
        let resolved =
            assert_path_inside_workspace(&workspace, Path::new("new/nested/file.txt")).unwrap();
        assert_eq!(
            resolved,
            workspace
                .canonicalize()
                .unwrap()
                .join("new/nested/file.txt")
        );
    }

    #[test]
    fn rejects_parent_directory_escapes_for_nonexistent_paths() {
        let (_temp, workspace, _outside) = test_workspace();
        for candidate in ["../outside.txt", "nested/../../outside.txt"] {
            let error = assert_path_inside_workspace(&workspace, Path::new(candidate)).unwrap_err();
            assert!(error.to_string().contains("parent-directory escape"));
        }

        let absolute_escape = workspace.join("..").join("outside").join("file.txt");
        let error = assert_path_inside_workspace(&workspace, &absolute_escape).unwrap_err();
        assert!(error.to_string().contains("parent-directory escape"));
    }

    #[cfg(unix)]
    #[test]
    fn rejects_nonexistent_paths_beneath_symlinks_that_escape_workspace() {
        use std::os::unix::fs::symlink;

        let (_temp, workspace, outside) = test_workspace();
        symlink(&outside, workspace.join("escape")).unwrap();

        let error =
            assert_path_inside_workspace(&workspace, Path::new("escape/new.txt")).unwrap_err();
        assert!(error.to_string().contains("outside workspace"));
    }

    #[cfg(unix)]
    #[test]
    fn rejects_nonexistent_paths_beneath_dangling_symlinks() {
        use std::os::unix::fs::symlink;

        let (_temp, workspace, outside) = test_workspace();
        symlink(outside.join("missing"), workspace.join("dangling")).unwrap();

        let error =
            assert_path_inside_workspace(&workspace, Path::new("dangling/new.txt")).unwrap_err();
        assert!(error.to_string().contains("resolve path"));
    }

    #[cfg(unix)]
    #[test]
    fn entry_resolution_keeps_symlinks_as_links() {
        use std::os::unix::fs::symlink;

        let (_temp, workspace, outside) = test_workspace();
        fs::write(workspace.join("AGENTS.md"), "keep").unwrap();
        symlink("AGENTS.md", workspace.join("CLAUDE.md")).unwrap();
        symlink(&outside, workspace.join("escape")).unwrap();
        let root = workspace.canonicalize().unwrap();

        let link = assert_entry_inside_workspace(&workspace, Path::new("CLAUDE.md")).unwrap();
        assert_eq!(link, root.join("CLAUDE.md"));
        // A link to a directory outside the workspace is itself an entry of it.
        let escape = assert_entry_inside_workspace(&workspace, Path::new("escape")).unwrap();
        assert_eq!(escape, root.join("escape"));
        // Entries beneath that link still resolve outside and are refused.
        let error =
            assert_entry_inside_workspace(&workspace, Path::new("escape/file.txt")).unwrap_err();
        assert!(error.to_string().contains("outside workspace"));
    }

    #[test]
    fn entry_resolution_refuses_the_workspace_root() {
        let (_temp, workspace, _outside) = test_workspace();
        assert!(assert_entry_inside_workspace(&workspace, Path::new("")).is_err());
        assert!(assert_entry_inside_workspace(&workspace, Path::new(".")).is_err());
        assert!(assert_entry_inside_workspace(&workspace, &workspace).is_err());
    }
}

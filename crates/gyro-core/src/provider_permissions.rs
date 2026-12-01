//! The composer's three approval choices, translated into each CLI's own flags.
//!
//! Ask for Approval, Approve for Me, and Full Access are one saved choice.
//! A CLI that has a native mode is started in that mode. A CLI that does not
//! is left on its default, and Gyro's approval callback still asks or allows
//! from the same flags.

use serde_json::Value;
use std::path::Path;

/// Which of the three composer choices is in force.
///
/// A split setting (ask for commands, allow edits, or the reverse) stays on
/// the ask side for native flags. The approval callback still honors each
/// flag on its own.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ApprovalPosture {
    Ask,
    ApproveForMe,
    FullAccess,
}

pub fn approval_posture(
    full_access: bool,
    require_command_approval: bool,
    require_file_edit_approval: bool,
) -> ApprovalPosture {
    if full_access && !require_command_approval && !require_file_edit_approval {
        ApprovalPosture::FullAccess
    } else if !require_command_approval && !require_file_edit_approval {
        ApprovalPosture::ApproveForMe
    } else {
        ApprovalPosture::Ask
    }
}

/// Codex app-server approval policy and sandbox for one turn.
///
/// Plan and Council are read-only even when the saved choice is Full Access.
/// Ask for Approval (either approval flag) is read-only too, so any write or
/// network use has to come back as an `on-request` escalation. Approve for Me
/// keeps the workspace sandbox with network access enabled so package installs
/// and git fetches work without prompts. Full Access is `danger-full-access`.
///
/// The policy is always `on-request`. Codex has retired `untrusted`: its CLI
/// no longer accepts it, and the read-only sandbox is what gates commands now.
pub fn codex_execution_policy(
    advisory: bool,
    require_command_approval: bool,
    require_file_edit_approval: bool,
    full_access: bool,
    cwd: &Path,
) -> (&'static str, &'static str, Value) {
    let full_access =
        !advisory && full_access && !require_command_approval && !require_file_edit_approval;
    let approval_policy = "on-request";
    if advisory || require_command_approval || require_file_edit_approval {
        return (
            approval_policy,
            "read-only",
            serde_json::json!({ "type": "readOnly", "networkAccess": false }),
        );
    }
    if full_access {
        return (
            approval_policy,
            "danger-full-access",
            serde_json::json!({ "type": "dangerFullAccess" }),
        );
    }
    (
        approval_policy,
        "workspace-write",
        serde_json::json!({
            "type": "workspaceWrite",
            "writableRoots": [cwd],
            "networkAccess": true,
            "excludeTmpdirEnvVar": false,
            "excludeSlashTmp": false
        }),
    )
}

/// Claude Code's `--permission-mode` for a normal turn.
///
/// Full Access is launched with `--dangerously-skip-permissions` instead of
/// this value. `manual` is the current ask mode; `default` is still accepted
/// by Claude Code 2.1 but is no longer one of the listed choices.
pub fn claude_permission_mode(posture: ApprovalPosture) -> &'static str {
    match posture {
        ApprovalPosture::Ask => "manual",
        ApprovalPosture::ApproveForMe => "auto",
        ApprovalPosture::FullAccess => "bypassPermissions",
    }
}

/// Whether Approve for Me should still show a card when this CLI asks.
///
/// Approve for Me auto-approves routine, in-workspace, and non-sensitive read
/// work across every provider. Escalations are inspected by the shared risk
/// classifier (`approve_for_me_acp_request_requires_prompt`,
/// `approve_for_me_claude_request_requires_prompt`,
/// `approve_for_me_command_requires_prompt`, and
/// `approve_for_me_path_write_requires_prompt`) so only genuinely risky actions
/// still prompt:
/// - Sensitive files and secrets (`.env*`, SSH/AWS/cloud credentials, `.git/`)
/// - Writing or deleting files outside the workspace (outside temp dirs)
/// - External / public side effects (`git push`, `gh pr/issue/release`, package publish)
/// - System / destructive commands (`sudo`, `rm -rf` outside workspace, etc.)
pub fn approve_for_me_keeps_escalations(_provider_id: &str) -> bool {
    false
}

/// Whether `path` points to a sensitive file or credential store.
///
/// Extends [`crate::capability_path_is_sensitive`] to catch absolute and
/// `~`-prefixed paths into user credential directories (e.g. `~/.ssh/config`,
/// `/Users/alice/.aws/credentials`).
pub fn approve_for_me_path_is_sensitive(path: &str) -> bool {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return false;
    }
    if crate::capability_path_is_sensitive(trimmed) {
        return true;
    }
    let normalized = trimmed.replace('\\', "/").to_ascii_lowercase();
    let segments: Vec<&str> = normalized
        .split('/')
        .filter(|segment| !segment.is_empty() && *segment != ".")
        .collect();
    if segments.iter().any(|segment| {
        matches!(
            *segment,
            ".ssh" | ".aws" | ".gnupg" | ".kube" | ".netrc" | "keychains"
        )
    }) {
        return true;
    }
    // Check `.config/gh` and `.config/gcloud` anywhere in the path.
    segments
        .windows(2)
        .any(|pair| pair[0] == ".config" && matches!(pair[1], "gh" | "gcloud" | "op" | "1password"))
}

/// Reading a file under Approve for Me only prompts when the target (or its
/// canonical symlink target) is sensitive. Non-sensitive reads outside the
/// workspace are allowed.
pub fn approve_for_me_path_read_requires_prompt(path: &str) -> bool {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return true;
    }
    if approve_for_me_path_is_sensitive(trimmed) {
        return true;
    }
    if let Some(resolved) = resolve_absolute_or_home_path(trimmed) {
        if let Some(canonical) = canonicalize_with_existing_ancestor(&resolved) {
            if approve_for_me_path_is_sensitive(&canonical.to_string_lossy()) {
                return true;
            }
        }
    }
    false
}

/// Workspace-aware read check: resolves relative paths against `workspace` and
/// inspects symlink targets so a workspace symlink pointing to a sensitive file
/// still prompts.
pub fn approve_for_me_path_read_requires_prompt_in_workspace(path: &str, workspace: &Path) -> bool {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return true;
    }
    if approve_for_me_path_is_sensitive(trimmed) {
        return true;
    }
    let Some(resolved) = resolve_candidate_path(trimmed, workspace) else {
        return true;
    };
    if let Some(canonical) = canonicalize_with_existing_ancestor(&resolved) {
        if approve_for_me_path_is_sensitive(&canonical.to_string_lossy()) {
            return true;
        }
    }
    false
}

fn normalize_lexical(path: &Path) -> std::path::PathBuf {
    use std::path::Component;
    let mut out = std::path::PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    out
}

/// Canonicalize `path` by resolving symlinks on its nearest existing ancestor
/// and re-attaching any not-yet-created tail components.
fn canonicalize_with_existing_ancestor(path: &Path) -> Option<std::path::PathBuf> {
    if let Ok(canon) = std::fs::canonicalize(path) {
        return Some(canon);
    }
    let mut current = path.to_path_buf();
    let mut tail = Vec::new();
    while let Some(name) = current.file_name() {
        tail.push(name.to_os_string());
        if !current.pop() {
            return None;
        }
        if let Ok(mut canon) = std::fs::canonicalize(&current) {
            for part in tail.into_iter().rev() {
                canon.push(part);
            }
            return Some(canon);
        }
    }
    None
}

fn path_is_inside_temp_dir(resolved: &Path) -> bool {
    let temp_dir = std::env::temp_dir();
    let canon_temp =
        std::fs::canonicalize(&temp_dir).unwrap_or_else(|_| normalize_lexical(&temp_dir));
    if resolved.starts_with(&canon_temp) || resolved.starts_with(normalize_lexical(&temp_dir)) {
        return true;
    }
    for prefix in [
        "/tmp",
        "/private/tmp",
        "/var/folders",
        "/private/var/folders",
    ] {
        if resolved.starts_with(Path::new(prefix)) {
            return true;
        }
    }
    false
}

fn contains_unexpanded_shell_var(path: &str) -> bool {
    path.contains('$') || path.contains('`')
}

fn resolve_absolute_or_home_path(trimmed: &str) -> Option<std::path::PathBuf> {
    if trimmed == "~" || trimmed == "$HOME" || trimmed == "${HOME}" {
        return std::env::var_os("HOME").map(|home| normalize_lexical(Path::new(&home)));
    }
    for prefix in ["~/", "$HOME/", "${HOME}/"] {
        if let Some(rest) = trimmed.strip_prefix(prefix) {
            if contains_unexpanded_shell_var(rest) {
                return None;
            }
            return std::env::var_os("HOME")
                .map(|home| normalize_lexical(&Path::new(&home).join(rest)));
        }
    }
    if contains_unexpanded_shell_var(trimmed) {
        return None;
    }
    let candidate = Path::new(trimmed);
    candidate
        .is_absolute()
        .then(|| normalize_lexical(candidate))
}

fn resolve_candidate_path(path: &str, workspace: &Path) -> Option<std::path::PathBuf> {
    let trimmed = path.trim();
    if let Some(abs) = resolve_absolute_or_home_path(trimmed) {
        return Some(abs);
    }
    if trimmed == "~"
        || trimmed.starts_with("~/")
        || trimmed == "$HOME"
        || trimmed.starts_with("$HOME/")
        || trimmed == "${HOME}"
        || trimmed.starts_with("${HOME}/")
        || contains_unexpanded_shell_var(trimmed)
    {
        return None;
    }
    Some(normalize_lexical(&workspace.join(trimmed)))
}

fn path_is_within_workspace_or_temp(path: &str, workspace: &Path) -> bool {
    let Some(resolved) = resolve_candidate_path(path, workspace) else {
        return false;
    };
    let normalized_workspace = normalize_lexical(workspace);
    let canon_ws = std::fs::canonicalize(workspace).ok();
    // Resolve symlinks via nearest existing ancestor BEFORE trusting lexical
    // prefixes, so a symlink inside the workspace pointing outside cannot bypass.
    if let Some(canon_resolved) = canonicalize_with_existing_ancestor(&resolved) {
        if approve_for_me_path_is_sensitive(&canon_resolved.to_string_lossy()) {
            return false;
        }
        if let Some(ref ws) = canon_ws {
            if canon_resolved.starts_with(ws) {
                return true;
            }
        }
        if canon_resolved.starts_with(&normalized_workspace)
            || path_is_inside_temp_dir(&canon_resolved)
        {
            return true;
        }
        return false;
    }
    // Workspace / path does not exist on disk (e.g. unit tests with synthetic paths).
    resolved.starts_with(&normalized_workspace) || path_is_inside_temp_dir(&resolved)
}

/// Writing or deleting a file under Approve for Me prompts when the target is
/// empty/unresolvable, sensitive (including symlink targets), OR outside the
/// workspace (and outside temp/scratch directories).
pub fn approve_for_me_path_write_requires_prompt(path: &str, workspace: &Path) -> bool {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return true;
    }
    if approve_for_me_path_is_sensitive(trimmed) {
        return true;
    }
    !path_is_within_workspace_or_temp(trimmed, workspace)
}

fn split_shell_segments(command: &str) -> Vec<String> {
    let mut segments = Vec::new();
    let mut current = String::new();
    let mut in_single = false;
    let mut in_double = false;
    let mut escaped = false;
    let chars: Vec<char> = command.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        if escaped {
            current.push(ch);
            escaped = false;
            i += 1;
            continue;
        }
        if ch == '\\' && !in_single {
            escaped = true;
            current.push(ch);
            i += 1;
            continue;
        }
        if ch == '\'' && !in_double {
            in_single = !in_single;
            current.push(ch);
            i += 1;
            continue;
        }
        if ch == '"' && !in_single {
            in_double = !in_double;
            current.push(ch);
            i += 1;
            continue;
        }
        if !in_single && !in_double {
            if ch == ';' || ch == '\n' {
                if !current.trim().is_empty() {
                    segments.push(std::mem::take(&mut current));
                }
                i += 1;
                continue;
            }
            if (ch == '&' && chars.get(i + 1) == Some(&'&'))
                || (ch == '|' && chars.get(i + 1) == Some(&'|'))
            {
                if !current.trim().is_empty() {
                    segments.push(std::mem::take(&mut current));
                }
                i += 2;
                continue;
            }
            if ch == '|' {
                if !current.trim().is_empty() {
                    segments.push(std::mem::take(&mut current));
                }
                i += 1;
                continue;
            }
        }
        current.push(ch);
        i += 1;
    }
    if !current.trim().is_empty() {
        segments.push(current);
    }
    segments
}

fn tokenize_shell_segment(segment: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut in_single = false;
    let mut in_double = false;
    let mut escaped = false;
    for ch in segment.chars() {
        if escaped {
            current.push(ch);
            escaped = false;
            continue;
        }
        if ch == '\\' && !in_single {
            escaped = true;
            continue;
        }
        if ch == '\'' && !in_double {
            in_single = !in_single;
            continue;
        }
        if ch == '"' && !in_single {
            in_double = !in_double;
            continue;
        }
        if ch.is_whitespace() && !in_single && !in_double {
            if !current.is_empty() {
                tokens.push(std::mem::take(&mut current));
            }
            continue;
        }
        current.push(ch);
    }
    if !current.is_empty() {
        tokens.push(current);
    }
    tokens
}

fn is_env_assignment(token: &str) -> bool {
    let Some((name, _)) = token.split_once('=') else {
        return false;
    };
    !name.is_empty()
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
}

const MAX_SHELL_INSPECTION_DEPTH: u8 = 4;

fn token_is_sensitive_arg(token: &str) -> bool {
    // Also inspect the value side of `--env-file=.env` or `if=~/.ssh/id_rsa`.
    if let Some((key, value)) = token.split_once('=') {
        if !value.is_empty() && (key.starts_with('-') || matches!(key, "if" | "of" | "file")) {
            return token_is_sensitive_arg(value);
        }
    }
    if token.starts_with('-') {
        return false;
    }
    // Strip leading redirection operators if attached (e.g. `>.env`, `<.env`, `2>>.env`).
    let candidate = token
        .trim_start_matches(|c: char| c.is_ascii_digit() || c == '&')
        .trim_start_matches(['>', '<', '|']);
    if candidate.is_empty() {
        return false;
    }
    // Avoid false-positives on bare `.git` references unless targeting a path inside `.git/`
    // or a known secret file.
    if candidate == ".git" {
        return false;
    }
    approve_for_me_path_is_sensitive(candidate)
}

/// Extract command substitution bodies (`$(...)` and backticks) outside single quotes.
fn extract_command_substitutions(command: &str) -> Vec<String> {
    let mut out = Vec::new();
    let chars: Vec<char> = command.chars().collect();
    let mut i = 0;
    let mut in_single = false;
    let mut escaped = false;
    while i < chars.len() {
        let ch = chars[i];
        if escaped {
            escaped = false;
            i += 1;
            continue;
        }
        if ch == '\\' && !in_single {
            escaped = true;
            i += 1;
            continue;
        }
        if ch == '\'' {
            in_single = !in_single;
            i += 1;
            continue;
        }
        if !in_single {
            if ch == '$' && chars.get(i + 1) == Some(&'(') {
                let mut depth = 1usize;
                let mut j = i + 2;
                let mut inner_single = false;
                let mut inner_escaped = false;
                while j < chars.len() && depth > 0 {
                    let c = chars[j];
                    if inner_escaped {
                        inner_escaped = false;
                    } else if c == '\\' && !inner_single {
                        inner_escaped = true;
                    } else if c == '\'' {
                        inner_single = !inner_single;
                    } else if !inner_single {
                        if c == '(' {
                            depth += 1;
                        } else if c == ')' {
                            depth -= 1;
                        }
                    }
                    j += 1;
                }
                if depth == 0 && j > i + 2 {
                    let body: String = chars[i + 2..j - 1].iter().collect();
                    if !body.trim().is_empty() {
                        out.push(body);
                    }
                    i = j;
                    continue;
                }
            } else if ch == '`' {
                let mut j = i + 1;
                let mut inner_escaped = false;
                while j < chars.len() {
                    let c = chars[j];
                    if inner_escaped {
                        inner_escaped = false;
                    } else if c == '\\' {
                        inner_escaped = true;
                    } else if c == '`' {
                        break;
                    }
                    j += 1;
                }
                if j < chars.len() && j > i + 1 {
                    let body: String = chars[i + 1..j].iter().collect();
                    if !body.trim().is_empty() {
                        out.push(body);
                    }
                    i = j + 1;
                    continue;
                }
            }
        }
        i += 1;
    }
    out
}

/// Extract output redirection targets (`> file`, `>> file`, `2>file`, `&>file`)
/// from a tokenized shell segment, returning `(command_tokens, redir_targets)`.
fn split_output_redirections(tokens: &[String]) -> (Vec<String>, Vec<String>) {
    let mut cmd_tokens = Vec::with_capacity(tokens.len());
    let mut targets = Vec::new();
    let mut i = 0;
    while i < tokens.len() {
        let tok = &tokens[i];
        let stripped_fd = tok.trim_start_matches(|c: char| c.is_ascii_digit() || c == '&');
        if matches!(stripped_fd, ">" | ">>" | ">|") {
            if let Some(next) = tokens.get(i + 1) {
                targets.push(next.clone());
                i += 2;
                continue;
            }
        } else if let Some(rest) = stripped_fd
            .strip_prefix(">>")
            .or_else(|| stripped_fd.strip_prefix(">|"))
            .or_else(|| stripped_fd.strip_prefix('>'))
        {
            if !rest.is_empty() && !rest.starts_with('&') {
                targets.push(rest.to_string());
                i += 1;
                continue;
            }
        }
        cmd_tokens.push(tok.clone());
        i += 1;
    }
    (cmd_tokens, targets)
}

fn is_benign_redirection_target(target: &str) -> bool {
    matches!(
        target,
        "/dev/null" | "/dev/stdout" | "/dev/stderr" | "&1" | "&2" | "-"
    )
}

fn command_segment_requires_prompt(tokens: &[String], workspace: &Path, depth: u8) -> bool {
    if depth > MAX_SHELL_INSPECTION_DEPTH {
        return true;
    }
    let (tokens, redir_targets) = split_output_redirections(tokens);
    // Any output redirection targeting a sensitive file or outside the workspace prompts.
    for target in &redir_targets {
        if !is_benign_redirection_target(target)
            && approve_for_me_path_write_requires_prompt(target, workspace)
        {
            return true;
        }
    }

    // Skip leading env assignments (`FOO=1 BAR=2 cmd ...`) and benign wrappers.
    let mut idx = 0;
    while idx < tokens.len() && is_env_assignment(&tokens[idx]) {
        idx += 1;
    }
    while idx < tokens.len()
        && matches!(
            tokens[idx].as_str(),
            "env" | "command" | "nohup" | "time" | "exec" | "builtin"
        )
    {
        idx += 1;
        while idx < tokens.len() && is_env_assignment(&tokens[idx]) {
            idx += 1;
        }
    }
    let Some(raw_prog) = tokens.get(idx) else {
        return false;
    };
    let prog = Path::new(raw_prog)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(raw_prog.as_str())
        .to_ascii_lowercase();
    let args = &tokens[idx + 1..];

    // 0. Nested shell wrappers (`sh -c`, `bash -lc`, `eval`, `xargs`).
    if matches!(
        prog.as_str(),
        "sh" | "bash" | "zsh" | "fish" | "dash" | "ksh"
    ) {
        if let Some(pos) = args
            .iter()
            .position(|arg| matches!(arg.as_str(), "-c" | "-lc" | "-ic" | "-ec" | "-xc"))
        {
            let Some(script) = args.get(pos + 1) else {
                return true;
            };
            if approve_for_me_command_requires_prompt_depth(script, workspace, depth + 1) {
                return true;
            }
        }
    }
    if prog == "eval" {
        let joined = args.join(" ");
        if joined.trim().is_empty()
            || joined.contains('$')
            || approve_for_me_command_requires_prompt_depth(&joined, workspace, depth + 1)
        {
            return true;
        }
    }
    if prog == "xargs" {
        let mut sub_idx = 0;
        while sub_idx < args.len() {
            let arg = args[sub_idx].as_str();
            if matches!(arg, "-I" | "-n" | "-P" | "-L" | "-d" | "-E" | "-s") {
                sub_idx += 2;
            } else if arg.starts_with('-') {
                sub_idx += 1;
            } else {
                break;
            }
        }
        if sub_idx < args.len()
            && command_segment_requires_prompt(&args[sub_idx..], workspace, depth + 1)
        {
            return true;
        }
    }

    // 1. System / privilege escalation commands.
    if matches!(
        prog.as_str(),
        "sudo"
            | "doas"
            | "su"
            | "mkfs"
            | "fdisk"
            | "shutdown"
            | "reboot"
            | "halt"
            | "poweroff"
            | "launchctl"
            | "systemctl"
            | "csrutil"
            | "nvram"
            | "pmset"
    ) || prog.starts_with("mkfs.")
    {
        return true;
    }
    if prog == "diskutil"
        && args.first().is_some_and(|sub| {
            let sub = sub.to_ascii_lowercase();
            sub.starts_with("erase") || sub == "partitiondisk" || sub == "apfs"
        })
    {
        return true;
    }
    if prog == "dd"
        && args
            .iter()
            .any(|arg| arg.to_ascii_lowercase().starts_with("of=/dev/"))
    {
        return true;
    }
    if prog == "defaults"
        && args
            .first()
            .is_some_and(|sub| matches!(sub.to_ascii_lowercase().as_str(), "write" | "delete"))
    {
        return true;
    }

    // 2. External / public side effects (git push, global git config, GitHub writes, package publishing).
    if prog == "git" {
        // Skip global git flags like `-C <dir>`, `-c k=v`, `--no-pager`.
        let mut sub_idx = 0;
        while sub_idx < args.len() {
            let arg = args[sub_idx].as_str();
            if matches!(arg, "-C" | "-c" | "--git-dir" | "--work-tree") {
                sub_idx += 2;
            } else if arg.starts_with('-') {
                sub_idx += 1;
            } else {
                break;
            }
        }
        if let Some(sub) = args.get(sub_idx).map(|s| s.to_ascii_lowercase()) {
            if matches!(sub.as_str(), "push" | "send-email") {
                return true;
            }
            if sub == "config"
                && args[sub_idx + 1..]
                    .iter()
                    .any(|a| matches!(a.as_str(), "--global" | "--system"))
            {
                return true;
            }
        }
    }
    if prog == "gh" {
        let sub = args.first().map(|s| s.to_ascii_lowercase());
        let action = args.get(1).map(|s| s.to_ascii_lowercase());
        match (sub.as_deref(), action.as_deref()) {
            (
                Some("pr"),
                Some(
                    "create" | "merge" | "edit" | "comment" | "close" | "reopen" | "review"
                    | "ready",
                ),
            )
            | (
                Some("issue"),
                Some("create" | "edit" | "comment" | "close" | "reopen" | "delete"),
            )
            | (Some("release"), Some("create" | "delete" | "edit" | "upload"))
            | (Some("workflow"), Some("run" | "enable" | "disable"))
            | (Some("run"), Some("rerun" | "cancel" | "delete"))
            | (Some("repo"), Some("create" | "delete" | "edit" | "archive" | "rename")) => {
                return true;
            }
            (Some("api"), _) => {
                let mutating = args.windows(2).any(|pair| {
                    matches!(pair[0].as_str(), "-X" | "--method")
                        && matches!(
                            pair[1].to_ascii_uppercase().as_str(),
                            "POST" | "PUT" | "PATCH" | "DELETE"
                        )
                });
                if mutating {
                    return true;
                }
            }
            _ => {}
        }
    }
    if matches!(
        (
            prog.as_str(),
            args.first().map(|s| s.to_ascii_lowercase()).as_deref()
        ),
        ("npm" | "pnpm" | "yarn", Some("publish" | "unpublish"))
            | ("cargo", Some("publish" | "yank"))
            | ("twine", Some("upload"))
            | ("poetry" | "uv", Some("publish"))
            | ("gem", Some("push" | "yank"))
            | ("docker" | "podman", Some("push"))
            | ("goreleaser", Some("release"))
    ) {
        return true;
    }

    // 3. Deletions and file writes targeting outside the workspace (or sensitive paths).
    if prog == "rm" {
        for arg in args.iter().filter(|arg| !arg.starts_with('-')) {
            if arg == "/" || approve_for_me_path_write_requires_prompt(arg, workspace) {
                return true;
            }
        }
    }
    if prog == "tee" {
        for arg in args.iter().filter(|arg| !arg.starts_with('-')) {
            if !is_benign_redirection_target(arg)
                && approve_for_me_path_write_requires_prompt(arg, workspace)
            {
                return true;
            }
        }
    }
    if matches!(prog.as_str(), "cp" | "mv" | "ln" | "install") {
        let non_flags: Vec<&str> = args
            .iter()
            .filter(|arg| !arg.starts_with('-'))
            .map(String::as_str)
            .collect();
        if let Some(dest) = non_flags.last() {
            if approve_for_me_path_write_requires_prompt(dest, workspace) {
                return true;
            }
        }
        // Moving a file *from* outside the workspace deletes it there too.
        if prog == "mv" && non_flags.len() >= 2 {
            for src in &non_flags[..non_flags.len() - 1] {
                if approve_for_me_path_write_requires_prompt(src, workspace) {
                    return true;
                }
            }
        }
    }

    // 4. `chmod` / `chown` targeting system paths or outside workspace.
    if matches!(prog.as_str(), "chmod" | "chown") {
        for arg in args.iter().filter(|arg| !arg.starts_with('-')) {
            if [
                "/etc", "/usr", "/System", "/Library", "/bin", "/sbin", "/opt", "/var",
            ]
            .iter()
            .any(|prefix| arg == prefix || arg.starts_with(&format!("{prefix}/")))
            {
                return true;
            }
        }
    }

    // 5. Sensitive file arguments in any command.
    if args.iter().any(|arg| token_is_sensitive_arg(arg)) {
        return true;
    }

    false
}

fn approve_for_me_command_requires_prompt_depth(
    command: &str,
    workspace: &Path,
    depth: u8,
) -> bool {
    if depth > MAX_SHELL_INSPECTION_DEPTH {
        return true;
    }
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return true;
    }
    for subst in extract_command_substitutions(trimmed) {
        if approve_for_me_command_requires_prompt_depth(&subst, workspace, depth + 1) {
            return true;
        }
    }
    split_shell_segments(trimmed).into_iter().any(|segment| {
        let tokens = tokenize_shell_segment(&segment);
        command_segment_requires_prompt(&tokens, workspace, depth)
    })
}

/// Whether a shell command requires an approval card under Approve for Me.
/// Fails closed on empty commands or deeply nested shell indirection.
pub fn approve_for_me_command_requires_prompt(command: &str, workspace: &Path) -> bool {
    approve_for_me_command_requires_prompt_depth(command, workspace, 0)
}

/// Whether a `program` + `args` invocation requires an approval card under
/// Approve for Me.
pub fn approve_for_me_argv_requires_prompt(
    program: &str,
    args: &[String],
    workspace: &Path,
) -> bool {
    if program.trim().is_empty() {
        return true;
    }
    let mut tokens = Vec::with_capacity(args.len() + 1);
    tokens.push(program.to_string());
    tokens.extend(args.iter().cloned());
    command_segment_requires_prompt(&tokens, workspace, 0)
}

fn collect_paths_from_value(value: &Value, out: &mut Vec<String>) {
    match value {
        Value::Object(map) => {
            for key in [
                "path",
                "Path",
                "file_path",
                "filePath",
                "FilePath",
                "target",
                "Target",
                "target_file",
                "TargetFile",
                "target_path",
                "targetPath",
                "TargetPath",
                "absolute_path",
                "absolutePath",
                "AbsolutePath",
                "destination",
                "Destination",
                "notebook_path",
                "notebookPath",
                "NotebookPath",
                "directory",
                "Directory",
                "directory_path",
                "directoryPath",
                "DirectoryPath",
                "search_directory",
                "SearchDirectory",
                "search_path",
                "SearchPath",
            ] {
                if let Some(path) = map.get(key).and_then(Value::as_str) {
                    if !path.trim().is_empty() {
                        out.push(path.trim().to_string());
                    }
                }
            }
            if let Some(locations) = map.get("locations").and_then(Value::as_array) {
                for loc in locations {
                    collect_paths_from_value(loc, out);
                }
            }
            if let Some(content) = map.get("content").and_then(Value::as_array) {
                for item in content {
                    collect_paths_from_value(item, out);
                }
            }
            if let Some(raw_input) = map.get("rawInput") {
                collect_paths_from_value(raw_input, out);
            }
        }
        Value::Array(items) => {
            for item in items {
                collect_paths_from_value(item, out);
            }
        }
        _ => {}
    }
}

fn is_gyro_capabilities_acp_tool_call(tool_call: &Value) -> bool {
    let matches_prefix = |raw: &str| {
        let lower = raw.trim().to_ascii_lowercase();
        let normalized = lower
            .strip_prefix("run ")
            .or_else(|| lower.strip_prefix("call "))
            .or_else(|| lower.strip_prefix("use "))
            .unwrap_or(&lower)
            .trim();
        normalized.starts_with("gyro_capabilities_")
            || normalized.starts_with("gyro_capabilities/")
            || normalized.starts_with("gyro_capabilities:")
            || normalized.starts_with("mcp_gyro_capabilities_")
            || normalized.starts_with("mcp__gyro_capabilities__")
    };
    tool_call
        .get("name")
        .and_then(Value::as_str)
        .is_some_and(matches_prefix)
        || tool_call
            .get("title")
            .and_then(Value::as_str)
            .is_some_and(matches_prefix)
}

fn extract_command_from_acp_tool_call(tool_call: &Value) -> Option<String> {
    let raw_input = tool_call.get("rawInput");
    for candidate in [
        raw_input.and_then(|v| v.get("command")),
        raw_input.and_then(|v| v.get("Command")),
        raw_input.and_then(|v| v.get("CommandLine")),
        raw_input.and_then(|v| v.get("commandLine")),
        raw_input.and_then(|v| v.get("command_line")),
        raw_input.and_then(|v| v.get("cmd")),
        raw_input.and_then(|v| v.get("Cmd")),
        raw_input.and_then(|v| v.get("script")),
        raw_input.and_then(|v| v.get("Script")),
        raw_input.and_then(|v| v.get("argv")),
        raw_input.and_then(|v| v.get("Argv")),
        tool_call.get("command"),
        tool_call.get("Command"),
        tool_call.get("CommandLine"),
        tool_call.get("cmd"),
        tool_call.get("argv"),
    ] {
        if let Some(cmd) = candidate.and_then(Value::as_str) {
            if !cmd.trim().is_empty() {
                return Some(cmd.trim().to_string());
            }
        }
        if let Some(argv) = candidate.and_then(Value::as_array) {
            let parts: Vec<&str> = argv.iter().filter_map(Value::as_str).collect();
            if !parts.is_empty() {
                return Some(parts.join(" "));
            }
        }
    }
    tool_call
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
}

/// Whether an ACP permission request requires an approval card under Approve
/// for Me. Fails closed when a command or file-change payload cannot be
/// inspected.
///
/// `kind` is `"command"`, `"file-change"`, or `"permissions"` (other).
pub fn approve_for_me_acp_request_requires_prompt(
    kind: &str,
    tool_call: &Value,
    workspace: &Path,
) -> bool {
    // Gyro's own capability MCP server already enforces Approve for Me rules
    // (including prompting on high-risk commands or sensitive/out-of-workspace
    // mutations), so do not double-prompt at the ACP transport layer.
    if is_gyro_capabilities_acp_tool_call(tool_call) {
        return false;
    }
    match kind {
        "command" => extract_command_from_acp_tool_call(tool_call).map_or(true, |cmd| {
            approve_for_me_command_requires_prompt(&cmd, workspace)
        }),
        "file-change" => {
            let mut paths = Vec::new();
            collect_paths_from_value(tool_call, &mut paths);
            paths.is_empty()
                || paths
                    .iter()
                    .any(|path| approve_for_me_path_write_requires_prompt(path, workspace))
        }
        _ => {
            let has_raw_cmd = tool_call.get("rawInput").is_some_and(|v| {
                [
                    "command",
                    "Command",
                    "CommandLine",
                    "commandLine",
                    "command_line",
                    "cmd",
                    "Cmd",
                    "script",
                    "Script",
                ]
                .iter()
                .any(|key| v.get(*key).is_some())
            });
            if has_raw_cmd {
                return extract_command_from_acp_tool_call(tool_call).map_or(true, |cmd| {
                    approve_for_me_command_requires_prompt(&cmd, workspace)
                });
            }
            let title = tool_call
                .get("title")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_ascii_lowercase();
            let raw_kind = tool_call
                .get("kind")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_ascii_lowercase();
            let mut paths = Vec::new();
            collect_paths_from_value(tool_call, &mut paths);
            let is_write = matches!(raw_kind.as_str(), "edit" | "write" | "delete" | "move")
                || title.contains("write")
                || title.contains("edit")
                || title.contains("delete")
                || title.contains("remove");
            if is_write {
                return paths.is_empty()
                    || paths
                        .iter()
                        .any(|path| approve_for_me_path_write_requires_prompt(path, workspace));
            }
            let is_read = matches!(raw_kind.as_str(), "read" | "search" | "fetch" | "think")
                || title.starts_with("read")
                || title.starts_with("view")
                || title.starts_with("list")
                || title.starts_with("search")
                || title.starts_with("grep")
                || title.starts_with("glob")
                || title.starts_with("webfetch")
                || title.starts_with("websearch")
                || title.starts_with("fetch");
            if is_read {
                return paths.iter().any(|path| {
                    approve_for_me_path_read_requires_prompt_in_workspace(path, workspace)
                });
            }
            // For ambiguous requests (e.g. OpenCode `external_directory` without
            // an explicit read kind), fail closed if targeting outside workspace
            // or a sensitive path.
            if title.contains("external_directory") || !paths.is_empty() {
                return paths.is_empty()
                    || paths
                        .iter()
                        .any(|path| approve_for_me_path_write_requires_prompt(path, workspace));
            }
            // Unknown, unstructured permission escalations fail closed.
            true
        }
    }
}

/// Whether a Claude `mcp__gyro_approval__approve` request requires an approval
/// card under Approve for Me. Fails closed when required fields are missing.
pub fn approve_for_me_claude_request_requires_prompt(
    tool_name: &str,
    input: &Value,
    workspace: &Path,
) -> bool {
    match tool_name {
        "Bash" => input
            .get("command")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|cmd| !cmd.is_empty())
            .map_or(true, |cmd| {
                approve_for_me_command_requires_prompt(cmd, workspace)
            }),
        "KillShell" => false,
        "Edit" | "Write" | "MultiEdit" | "NotebookEdit" => {
            let mut paths = Vec::new();
            collect_paths_from_value(input, &mut paths);
            paths.is_empty()
                || paths
                    .iter()
                    .any(|path| approve_for_me_path_write_requires_prompt(path, workspace))
        }
        "Read" => {
            let mut paths = Vec::new();
            collect_paths_from_value(input, &mut paths);
            paths.is_empty()
                || paths.iter().any(|path| {
                    approve_for_me_path_read_requires_prompt_in_workspace(path, workspace)
                })
        }
        "Glob" | "Grep" | "LS" => {
            let mut paths = Vec::new();
            collect_paths_from_value(input, &mut paths);
            paths
                .iter()
                .any(|path| approve_for_me_path_read_requires_prompt_in_workspace(path, workspace))
        }
        "WebFetch" | "WebSearch" => false,
        name if name.starts_with("mcp__gyro_capabilities__") => false,
        _ => {
            if let Some(cmd) = input.get("command").and_then(Value::as_str) {
                if approve_for_me_command_requires_prompt(cmd, workspace) {
                    return true;
                }
            }
            let mut paths = Vec::new();
            collect_paths_from_value(input, &mut paths);
            paths
                .iter()
                .any(|path| approve_for_me_path_write_requires_prompt(path, workspace))
        }
    }
}

/// Grok's per-session mode, sent as `_meta` on `session/new` and reopen calls.
///
/// Grok's agent docs set the session's mode here (`autoMode`, `yoloMode`).
/// The global `--permission-mode` flag says the same thing; this keeps a new
/// or reopened session from starting in Grok's default when the flag is not
/// applied.
pub fn grok_session_meta(posture: ApprovalPosture) -> Option<Value> {
    match posture {
        ApprovalPosture::Ask => None,
        ApprovalPosture::ApproveForMe => Some(serde_json::json!({ "autoMode": true })),
        ApprovalPosture::FullAccess => Some(serde_json::json!({ "yoloMode": true })),
    }
}

/// Argv for an ACP CLI, including its subcommand, for the saved choice.
///
/// `None` means this id is not an ACP CLI Gyro knows how to switch.
/// OpenCode uses a per-process Gyro agent whose rules follow the posture; it
/// has no native bypass flag.
pub fn acp_permission_args(
    provider_id: &str,
    posture: ApprovalPosture,
) -> Option<&'static [&'static str]> {
    Some(match provider_id {
        "kimi" => match posture {
            // `--yolo` approves ordinary tool calls and can still ask.
            // `--auto` does not ask. Both are global flags and must precede `acp`.
            // Kimi ACP also exposes `default` / `auto` / `yolo` session modes
            // applied via `session/set_mode`.
            ApprovalPosture::Ask => &["acp"],
            ApprovalPosture::ApproveForMe => &["--yolo", "acp"],
            ApprovalPosture::FullAccess => &["--auto", "acp"],
        },
        "gemini" => match posture {
            // Halfway mode auto-approves edits and still prompts for other
            // tools. `--sandbox` is Gemini's project boundary. Full Access is
            // `--approval-mode yolo` with the sandbox left off.
            ApprovalPosture::Ask => &["--approval-mode", "default", "--acp"],
            ApprovalPosture::ApproveForMe => {
                &["--approval-mode", "auto_edit", "--sandbox", "--acp"]
            }
            ApprovalPosture::FullAccess => &["--approval-mode", "yolo", "--acp"],
        },
        "cursor" => match posture {
            // The ACP subcommand reads `--force`, not `--yolo`. The sandbox
            // flag is `enabled` or `disabled`.
            ApprovalPosture::Ask => &["acp"],
            ApprovalPosture::ApproveForMe => &["--sandbox", "enabled", "acp"],
            ApprovalPosture::FullAccess => &["--force", "--sandbox", "disabled", "acp"],
        },
        "antigravity" => match posture {
            // `agy acp` takes `--sandbox` for terminal restrictions in Ask and
            // Approve for Me, and `--dangerously-skip-permissions` for Full
            // Access. The session mode (`default` / `auto` / `plan`) is set
            // over ACP `session/set_mode`.
            ApprovalPosture::Ask => &["acp", "--sandbox"],
            ApprovalPosture::ApproveForMe => &["acp", "--sandbox"],
            ApprovalPosture::FullAccess => &["acp", "--dangerously-skip-permissions"],
        },
        // OpenCode has no posture flag. The posture is in the managed agent's
        // rules (`opencode_policy`), and --auto would bypass plan/edit limits.
        "opencode" => &["acp"],
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn posture_follows_the_three_composer_choices() {
        assert_eq!(approval_posture(false, true, true), ApprovalPosture::Ask);
        assert_eq!(
            approval_posture(false, false, false),
            ApprovalPosture::ApproveForMe
        );
        assert_eq!(
            approval_posture(true, false, false),
            ApprovalPosture::FullAccess
        );
        // A leftover approval flag keeps the native CLI on the ask side.
        assert_eq!(approval_posture(true, true, false), ApprovalPosture::Ask);
        assert_eq!(approval_posture(false, true, false), ApprovalPosture::Ask);
    }

    #[test]
    fn codex_full_access_drops_the_sandbox_and_plan_keeps_it() {
        let cwd = Path::new("/tmp/gyro-workspace");
        let (approval, sandbox, policy) = codex_execution_policy(false, false, false, true, cwd);
        assert_eq!((approval, sandbox), ("on-request", "danger-full-access"));
        assert_eq!(policy["type"], "dangerFullAccess");

        let (approval, sandbox, policy) = codex_execution_policy(false, false, false, false, cwd);
        assert_eq!((approval, sandbox), ("on-request", "workspace-write"));
        assert_eq!(policy["networkAccess"], true);

        let (_, sandbox, _) = codex_execution_policy(true, false, false, true, cwd);
        assert_eq!(sandbox, "read-only");

        // Ask for Approval, whole or split, stays read-only so writes escalate.
        for (commands, edits) in [(true, true), (true, false), (false, true)] {
            let (approval, sandbox, _) = codex_execution_policy(false, commands, edits, false, cwd);
            assert_eq!((approval, sandbox), ("on-request", "read-only"));
        }
    }

    #[test]
    fn each_acp_cli_gets_the_native_mode_it_actually_has() {
        assert_eq!(
            acp_permission_args("kimi", ApprovalPosture::FullAccess),
            Some(&["--auto", "acp"][..])
        );
        assert_eq!(
            acp_permission_args("kimi", ApprovalPosture::ApproveForMe),
            Some(&["--yolo", "acp"][..])
        );
        assert_eq!(
            acp_permission_args("gemini", ApprovalPosture::FullAccess),
            Some(&["--approval-mode", "yolo", "--acp"][..])
        );
        assert_eq!(
            acp_permission_args("cursor", ApprovalPosture::FullAccess),
            Some(&["--force", "--sandbox", "disabled", "acp"][..])
        );
        assert_eq!(
            acp_permission_args("opencode", ApprovalPosture::ApproveForMe),
            acp_permission_args("opencode", ApprovalPosture::FullAccess)
        );
        assert_eq!(
            acp_permission_args("antigravity", ApprovalPosture::Ask),
            Some(&["acp", "--sandbox"][..])
        );
        assert_eq!(
            acp_permission_args("antigravity", ApprovalPosture::ApproveForMe),
            Some(&["acp", "--sandbox"][..])
        );
        assert_eq!(
            acp_permission_args("antigravity", ApprovalPosture::FullAccess),
            Some(&["acp", "--dangerously-skip-permissions"][..])
        );
        assert!(grok_session_meta(ApprovalPosture::Ask).is_none());
        assert_eq!(
            grok_session_meta(ApprovalPosture::ApproveForMe),
            Some(serde_json::json!({ "autoMode": true }))
        );
        assert_eq!(
            grok_session_meta(ApprovalPosture::FullAccess),
            Some(serde_json::json!({ "yoloMode": true }))
        );
        for provider in [
            "xai",
            "kimi",
            "anthropic",
            "cursor",
            "opencode",
            "antigravity",
            "gemini",
        ] {
            assert!(!approve_for_me_keeps_escalations(provider), "{provider}");
        }
        assert!(acp_permission_args("ollama", ApprovalPosture::FullAccess).is_none());
    }

    #[test]
    fn approve_for_me_classifier_allows_routine_work_and_gates_high_risk_actions() {
        let ws = Path::new("/Users/alice/projects/gyro");

        // Routine commands run without prompting.
        for cmd in [
            "cargo test",
            "npm install",
            "pnpm test && git status",
            "git fetch origin",
            "git pull --ff-only",
            "git commit -m 'fix'",
            "rm -rf dist",
            "rm -rf /tmp/scratch-build",
            "gh pr list",
            "gh run list",
            "cat /usr/local/include/foo.h",
        ] {
            assert!(
                !approve_for_me_command_requires_prompt(cmd, ws),
                "should auto-allow: {cmd}"
            );
        }

        // High-risk commands still prompt.
        for cmd in [
            "git push origin main",
            "git push --force",
            "FOO=1 git -C sub push",
            "gh pr create --title test",
            "gh release create v1.0.0",
            "gh api -X POST repos/a/b/issues",
            "npm publish",
            "cargo publish",
            "docker push my/img:latest",
            "sudo rm -rf /var/log/foo",
            "rm -rf /Users/someone/other-project",
            "rm -rf ~",
            "cat .env",
            "cat ~/.ssh/id_rsa",
            "chmod 777 /etc/hosts",
            "cargo test && git push origin main",
        ] {
            assert!(
                approve_for_me_command_requires_prompt(cmd, ws),
                "should prompt: {cmd}"
            );
        }

        // Reads outside workspace are allowed unless sensitive.
        assert!(!approve_for_me_path_read_requires_prompt(
            "/Users/alice/other-repo/src/lib.rs"
        ));
        assert!(approve_for_me_path_read_requires_prompt(".env"));
        assert!(approve_for_me_path_read_requires_prompt(".env.local"));
        assert!(approve_for_me_path_read_requires_prompt(
            "/Users/alice/.ssh/id_ed25519"
        ));
        assert!(approve_for_me_path_read_requires_prompt(
            "~/.aws/credentials"
        ));

        // Writes inside workspace or temp are allowed unless sensitive; writes outside prompt.
        assert!(!approve_for_me_path_write_requires_prompt(
            "src/main.rs",
            ws
        ));
        assert!(!approve_for_me_path_write_requires_prompt(
            "/Users/alice/projects/gyro/src/main.rs",
            ws
        ));
        assert!(!approve_for_me_path_write_requires_prompt(
            "/tmp/other-temp-file.txt",
            ws
        ));
        assert!(approve_for_me_path_write_requires_prompt(".env", ws));
        assert!(approve_for_me_path_write_requires_prompt(
            "/Users/alice/other-repo/src/lib.rs",
            ws
        ));
        assert!(approve_for_me_path_write_requires_prompt(
            "../outside.txt",
            ws
        ));

        // Claude requests.
        assert!(!approve_for_me_claude_request_requires_prompt(
            "Bash",
            &serde_json::json!({ "command": "pnpm build" }),
            ws
        ));
        assert!(approve_for_me_claude_request_requires_prompt(
            "Bash",
            &serde_json::json!({ "command": "git push origin main" }),
            ws
        ));
        assert!(!approve_for_me_claude_request_requires_prompt(
            "Edit",
            &serde_json::json!({ "file_path": "/Users/alice/projects/gyro/src/a.ts" }),
            ws
        ));
        assert!(approve_for_me_claude_request_requires_prompt(
            "Edit",
            &serde_json::json!({ "file_path": "/Users/alice/elsewhere/a.ts" }),
            ws
        ));
        assert!(!approve_for_me_claude_request_requires_prompt(
            "Read",
            &serde_json::json!({ "file_path": "/Users/alice/elsewhere/a.ts" }),
            ws
        ));
        assert!(approve_for_me_claude_request_requires_prompt(
            "Read",
            &serde_json::json!({ "file_path": "/Users/alice/.ssh/config" }),
            ws
        ));
        assert!(!approve_for_me_claude_request_requires_prompt(
            "WebFetch",
            &serde_json::json!({ "url": "https://example.com" }),
            ws
        ));

        // ACP requests.
        assert!(!approve_for_me_acp_request_requires_prompt(
            "command",
            &serde_json::json!({ "rawInput": { "command": "cargo test" } }),
            ws
        ));
        assert!(approve_for_me_acp_request_requires_prompt(
            "command",
            &serde_json::json!({ "rawInput": { "command": "git push" } }),
            ws
        ));
        assert!(!approve_for_me_acp_request_requires_prompt(
            "file-change",
            &serde_json::json!({ "locations": [{ "path": "src/app.rs" }] }),
            ws
        ));
        assert!(approve_for_me_acp_request_requires_prompt(
            "file-change",
            &serde_json::json!({ "locations": [{ "path": "/Users/alice/other/app.rs" }] }),
            ws
        ));
    }

    #[test]
    fn approve_for_me_hardened_against_shell_bypasses_and_fail_closed_payloads() {
        let ws = Path::new("/Users/alice/projects/gyro");

        // Benign redirections and in-workspace file ops stay auto-allowed.
        for cmd in [
            "cargo test > /dev/null 2>&1",
            "echo ok > dist/out.txt",
            "cp src/a.rs src/b.rs",
            "mv src/a.rs src/b.rs",
            "rm dist/old.js",
            "tee dist/log.txt",
            "git config user.email dev@example.com",
            "sh -c 'cargo test && git status'",
        ] {
            assert!(
                !approve_for_me_command_requires_prompt(cmd, ws),
                "should auto-allow: {cmd}"
            );
        }

        // Shell indirection, redirections outside workspace, and bypass attempts must prompt.
        for cmd in [
            "",
            "   ",
            "echo $(git push origin main)",
            "echo `sudo whoami`",
            "bash -c 'git push origin main'",
            "sh -lc 'rm -rf /etc/hosts'",
            "eval 'git push'",
            "eval $DYNAMIC_CMD",
            "xargs -I{} git push {}",
            "exec sudo ls",
            "echo evil > ~/.zshrc",
            "echo SECRET=1 >> .env",
            "echo x > /etc/hosts",
            "echo x > $OUT_FILE",
            "tee ~/.bashrc",
            "cp src/a.rs /Users/alice/other/a.rs",
            "mv /Users/alice/other/a.rs src/a.rs",
            "rm /Users/alice/other/important.txt",
            "rm -rf $TARGET_DIR",
            "git config --global core.sshCommand evil",
            "docker run --env-file=.env myimage",
        ] {
            assert!(
                approve_for_me_command_requires_prompt(cmd, ws),
                "should prompt: {cmd}"
            );
        }

        // Fail closed on missing/unparseable payloads.
        assert!(approve_for_me_acp_request_requires_prompt(
            "command",
            &serde_json::json!({}),
            ws
        ));
        assert!(approve_for_me_acp_request_requires_prompt(
            "file-change",
            &serde_json::json!({}),
            ws
        ));
        assert!(approve_for_me_acp_request_requires_prompt(
            "permissions",
            &serde_json::json!({
                "title": "external_directory",
                "rawInput": { "directory": "/Users/alice/other" }
            }),
            ws
        ));
        assert!(approve_for_me_acp_request_requires_prompt(
            "permissions",
            &serde_json::json!({}),
            ws
        ));
        assert!(!approve_for_me_acp_request_requires_prompt(
            "permissions",
            &serde_json::json!({
                "kind": "read",
                "locations": [{ "path": "/Users/alice/other/README.md" }]
            }),
            ws
        ));
        // Antigravity ACP wraps Gyro capability MCP tools with a `Run mcp_`
        // title prefix and `name` field; Approve for Me delegates their policy
        // checks to the capability server instead of prompting at ACP level.
        assert!(!approve_for_me_acp_request_requires_prompt(
            "permissions",
            &serde_json::json!({
                "kind": "other",
                "name": "mcp_gyro_capabilities_gyro_workspace_get_context",
                "title": "Run mcp_gyro_capabilities_gyro_workspace_get_context",
                "rawInput": { "toolSummary": "Get workspace context" }
            }),
            ws
        ));
        assert!(!approve_for_me_acp_request_requires_prompt(
            "file-change",
            &serde_json::json!({
                "kind": "other",
                "name": "mcp_gyro_capabilities_gyro_workspace_list",
                "title": "Run mcp_gyro_capabilities_gyro_workspace_list",
                "rawInput": { "depth": 2, "toolSummary": "List workspace files" }
            }),
            ws
        ));
        // Antigravity native tools use PascalCase input keys (`Path`,
        // `TargetFile`, `CommandLine`). In-workspace edits and routine commands
        // auto-approve; out-of-workspace writes and high-risk commands still prompt.
        assert!(!approve_for_me_acp_request_requires_prompt(
            "file-change",
            &serde_json::json!({
                "kind": "edit",
                "title": "File src/app.tsx",
                "rawInput": { "Path": "/Users/alice/projects/gyro/src/app.tsx" }
            }),
            ws
        ));
        assert!(approve_for_me_acp_request_requires_prompt(
            "file-change",
            &serde_json::json!({
                "kind": "edit",
                "title": "File outside",
                "rawInput": { "TargetFile": "/Users/alice/other/app.tsx" }
            }),
            ws
        ));
        assert!(!approve_for_me_acp_request_requires_prompt(
            "command",
            &serde_json::json!({
                "kind": "execute",
                "rawInput": { "CommandLine": "pnpm typecheck" }
            }),
            ws
        ));
        assert!(approve_for_me_acp_request_requires_prompt(
            "command",
            &serde_json::json!({
                "kind": "execute",
                "rawInput": { "CommandLine": "git push origin main" }
            }),
            ws
        ));
        assert!(approve_for_me_claude_request_requires_prompt(
            "Bash",
            &serde_json::json!({}),
            ws
        ));
        assert!(approve_for_me_claude_request_requires_prompt(
            "Edit",
            &serde_json::json!({}),
            ws
        ));
        assert!(approve_for_me_claude_request_requires_prompt(
            "Read",
            &serde_json::json!({}),
            ws
        ));
        assert!(!approve_for_me_claude_request_requires_prompt(
            "KillShell",
            &serde_json::json!({ "shell_id": "bg-1" }),
            ws
        ));
    }

    #[cfg(unix)]
    #[test]
    fn approve_for_me_blocks_symlink_escapes_and_sensitive_symlink_reads() {
        use std::os::unix::fs::symlink;

        let base = tempfile::tempdir().unwrap();
        // Put the test dirs outside /tmp? Note: tempdir() is inside /var/folders
        // (temp), so test sensitive-target symlink and verify ancestor resolution.
        let ws = base.path().join("workspace");
        let outside = base.path().join("outside");
        std::fs::create_dir_all(&ws).unwrap();
        std::fs::create_dir_all(&outside).unwrap();

        let secret_env = outside.join(".env");
        std::fs::write(&secret_env, "API_KEY=secret\n").unwrap();
        let link_to_env = ws.join("innocent.txt");
        symlink(&secret_env, &link_to_env).unwrap();

        // Reading or writing through a symlink to `.env` MUST prompt.
        assert!(approve_for_me_path_read_requires_prompt_in_workspace(
            "innocent.txt",
            &ws
        ));
        assert!(approve_for_me_path_write_requires_prompt(
            "innocent.txt",
            &ws
        ));

        // Writing through a symlink pointing to a non-temp outside path (e.g. /etc)
        // MUST prompt even when the target file does not yet exist.
        let link_to_etc = ws.join("etc_link");
        symlink("/etc", &link_to_etc).unwrap();
        assert!(approve_for_me_path_write_requires_prompt(
            "etc_link/new_file",
            &ws
        ));

        // Normal file inside the workspace does not prompt.
        let normal = ws.join("main.rs");
        std::fs::write(&normal, "fn main() {}\n").unwrap();
        assert!(!approve_for_me_path_read_requires_prompt_in_workspace(
            "main.rs", &ws
        ));
        assert!(!approve_for_me_path_write_requires_prompt("main.rs", &ws));
    }
}

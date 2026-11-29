//! The Git status read layer: porcelain v2 parsing, the per-repository
//! snapshot cache, and the diff line stats that decorate Source Control.

use crate::{
    app::limits::{GIT_STATUS_PREPARATION_TIMEOUT, GIT_STATUS_TIMEOUT, MAX_GIT_STATUS_CACHES},
    command_execution::bounded_command_error,
    git::{
        commands::git_command,
        line_counts as git_line_counts, main_comparison as git_main_comparison,
        main_comparison::git_main_comparison_base,
        read as git_read, review as source_control_review,
        types::{SourceControlFile, SourceControlStatus},
    },
    ide::task_discovery::content_hash,
    workspace::files::workspace_root,
};
use gyro_core::{
    workspace_check::{git_command_error_state, GitReadState},
    ExecutionTermination,
};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::{Instant, SystemTime},
};
type StatusCache = HashMap<PathBuf, (String, SourceControlStatus, Instant)>;

fn git_status_cache() -> &'static Mutex<StatusCache> {
    static CACHE: OnceLock<Mutex<StatusCache>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn trim_cache(
    cache: &mut StatusCache,
    protected: &std::collections::HashSet<PathBuf>,
    critical: bool,
) -> usize {
    let mut inactive: Vec<_> = cache
        .iter()
        .filter(|(root, _)| !protected.contains(*root))
        .map(|(root, entry)| (entry.2, root.clone()))
        .collect();
    inactive.sort_unstable();
    let count = if critical {
        inactive.len()
    } else {
        inactive.len().div_ceil(2)
    };
    for (_, root) in inactive.into_iter().take(count) {
        cache.remove(&root);
    }
    count
}

pub(crate) fn trim_inactive(
    protected: &std::collections::HashSet<PathBuf>,
    critical: bool,
) -> usize {
    git_status_cache()
        .lock()
        .map(|mut cache| trim_cache(&mut cache, protected, critical))
        .unwrap_or(0)
}

/// `files` are relative to `workspace`, which is the cache key; `repo_root`
/// locates the refs the main comparison is measured against.
pub(crate) fn git_status_stamp(
    repo_root: &Path,
    workspace: &Path,
    porcelain: &str,
    files: &[SourceControlFile],
    deadline: Instant,
) -> String {
    let mut material = format!(
        "{}\n{}\n{}",
        repo_root.display(),
        workspace.display(),
        porcelain
    );
    // The main comparison base is stamped by its ref files instead of a
    // `rev-parse` per read, so a cache hit costs the status read alone. Linked
    // worktrees keep refs in the common directory, packing rewrites
    // `packed-refs`, and a reftable repository rewrites `tables.list`.
    let mut stamped: Vec<(&str, PathBuf)> = Vec::new();
    match git_dirs(repo_root) {
        Some((git_dir, common_dir)) => {
            stamped.push(("HEAD", git_dir.join("HEAD")));
            for name in [
                "packed-refs",
                "refs/remotes/origin/main",
                "refs/heads/main",
                "refs/heads/master",
                "reftable/tables.list",
            ] {
                stamped.push((name, common_dir.join(name)));
            }
        }
        None => {
            material.push_str(&git_main_comparison_base(repo_root, deadline).unwrap_or_default())
        }
    }
    stamped.extend(
        files
            .iter()
            .flat_map(|file| [Some(file.path.as_str()), file.original_path.as_deref()])
            .flatten()
            .map(|path| (path, workspace.join(path))),
    );
    for (label, path) in stamped {
        material.push('\n');
        material.push_str(label);
        match fs::symlink_metadata(path) {
            Ok(metadata) => {
                material.push('\t');
                material.push_str(&metadata.len().to_string());
                // Editors and sync tools can preserve mtime on an in-place
                // rewrite or atomic replacement. Match the line-count cache's
                // identity/change-time checks before reusing the whole status.
                #[cfg(unix)]
                {
                    use std::fmt::Write;
                    use std::os::unix::fs::MetadataExt;
                    let _ = write!(
                        material,
                        "\t{}\t{}\t{}\t{}\t{}",
                        metadata.dev(),
                        metadata.ino(),
                        metadata.ctime(),
                        metadata.ctime_nsec(),
                        metadata.mode()
                    );
                }
                if let Ok(modified) = metadata.modified() {
                    if let Ok(elapsed) = modified.duration_since(SystemTime::UNIX_EPOCH) {
                        material.push('\t');
                        material.push_str(&elapsed.as_nanos().to_string());
                    }
                }
            }
            Err(_) => material.push_str("\tmissing"),
        }
    }
    content_hash(material.as_bytes())
}

pub(crate) fn cached_git_status(repo_root: &Path, stamp: &str) -> Option<SourceControlStatus> {
    let mut cache = git_status_cache().lock().ok()?;
    let (cached_stamp, status, used) = cache.get_mut(repo_root)?;
    if cached_stamp != stamp
        || status.stats_partial
        || status.history_error.is_some()
        || status
            .compared_to_main
            .as_ref()
            .is_some_and(|comparison| comparison.partial)
    {
        // Keep incomplete snapshots for timeout fallback, but retry failed
        // detail reads even when the working tree has not changed.
        return None;
    }
    *used = Instant::now();
    let mut status = status.clone();
    status.last_checked_at = Some(chrono::Utc::now().to_rfc3339());
    Some(status)
}

pub(crate) fn store_git_status(repo_root: PathBuf, stamp: String, status: SourceControlStatus) {
    let Ok(mut cache) = git_status_cache().lock() else {
        return;
    };
    // A preparation snapshot carries no line stats, so it only ever fills a gap:
    // it must not displace the detailed snapshot whose stamp gates the reuse.
    if !stamp.is_empty() || !cache.contains_key(&repo_root) {
        cache.insert(repo_root.clone(), (stamp, status, Instant::now()));
    }
    while cache.len() > MAX_GIT_STATUS_CACHES {
        let oldest = cache
            .iter()
            .filter(|(path, _)| *path != &repo_root)
            .min_by_key(|(_, (_, _, used))| *used)
            .map(|(path, _)| path.clone())
            .or_else(|| cache.keys().next().cloned());
        let Some(path) = oldest else {
            break;
        };
        cache.remove(&path);
    }
}

/// The last snapshot any read stored for this repository.
pub(crate) fn last_git_status(repo_root: &Path) -> Option<SourceControlStatus> {
    let mut cache = git_status_cache().lock().ok()?;
    cache.get_mut(repo_root).map(|(_, status, used)| {
        *used = Instant::now();
        status.clone()
    })
}

/// A read that failed says nothing about what changed, so it must never be
/// published as "nothing changed": that emptied Source Control and dropped every
/// file decoration until a later read happened to land. When the read ran out of
/// budget — what a large or iCloud-evicted checkout does — the last snapshot for
/// the repository is returned with the reason attached instead.
pub(crate) fn git_status_read_failure(
    repo_root: Option<&Path>,
    error: String,
    transient: bool,
) -> SourceControlStatus {
    let unavailable = |error: String| SourceControlStatus {
        read_state: GitReadState::Failed,
        stale: false,
        provider: "git".into(),
        workspace_path: None,
        available: false,
        branch: None,
        upstream: None,
        upstream_gone: false,
        ahead: 0,
        behind: 0,
        detached: false,
        operation: None,
        stash_count: 0,
        repo_root: None,
        additions: 0,
        deletions: 0,
        stats_partial: false,
        details_loaded: false,
        compared_to_main: None,
        files: Vec::new(),
        history: Vec::new(),
        history_error: None,
        last_checked_at: None,
        error: Some(error),
    };
    if transient {
        if let Some(last) = repo_root.and_then(last_git_status) {
            return SourceControlStatus {
                read_state: GitReadState::Failed,
                stale: true,
                error: Some(format!("{error} — showing the last known changes")),
                ..last
            };
        }
    }
    unavailable(error)
}

pub(crate) fn git_status_optional(state: GitReadState) -> SourceControlStatus {
    debug_assert!(state.is_optional());
    let mut status = parse_git_status_v2("");
    status.read_state = state;
    status.available = false;
    status
}

fn git_status_failure(root: &Path, error: String, state: GitReadState) -> SourceControlStatus {
    if state.is_optional() {
        return git_status_optional(state);
    }
    let mut status = git_status_read_failure(Some(root), error, true);
    status.read_state = state;
    status
}

pub(crate) fn git_status_impl(workspace_path: &str) -> anyhow::Result<SourceControlStatus> {
    inspect_git_status(workspace_path, true)
}

/// Models need fresh paths and branch state, not history or line statistics
/// for every changed file. Enumerate all untracked files without those passes.
pub(crate) fn git_status_for_model(workspace_path: &str) -> anyhow::Result<SourceControlStatus> {
    let deadline = Instant::now() + GIT_STATUS_PREPARATION_TIMEOUT;
    let mut status = inspect_git_status_before_inner(workspace_path, false, true, deadline)?;
    status.workspace_path = Some(workspace_path.to_string());
    Ok(status)
}

pub(crate) fn git_status_for_preparation(
    workspace_path: &str,
) -> anyhow::Result<SourceControlStatus> {
    inspect_git_status(workspace_path, false)
}

pub(crate) fn inspect_git_status(
    workspace_path: &str,
    detailed: bool,
) -> anyhow::Result<SourceControlStatus> {
    let deadline = Instant::now()
        + if detailed {
            GIT_STATUS_TIMEOUT
        } else {
            GIT_STATUS_PREPARATION_TIMEOUT
        };
    inspect_git_status_before(workspace_path, detailed, deadline)
}

pub(crate) fn inspect_git_status_before(
    workspace_path: &str,
    detailed: bool,
    deadline: Instant,
) -> anyhow::Result<SourceControlStatus> {
    let mut status = inspect_git_status_before_inner(workspace_path, detailed, detailed, deadline)?;
    // Rebind cached/fallback snapshots to this request, including path aliases.
    status.workspace_path = Some(workspace_path.to_string());
    Ok(status)
}

fn inspect_git_status_before_inner(
    workspace_path: &str,
    detailed: bool,
    untracked_all: bool,
    deadline: Instant,
) -> anyhow::Result<SourceControlStatus> {
    let root = workspace_root(workspace_path)?;
    // The repository is resolved before the read so that a read which cannot
    // finish can still be answered with what the last one saw.
    let (repo_root, prefix) = match git_read::repo_root_and_prefix(&root, deadline) {
        Ok(Some(found)) => found,
        Ok(None) => return Ok(git_status_optional(GitReadState::NotRepository)),
        Err(error) => {
            return Ok(git_status_read_failure(
                Some(&root),
                error.to_string(),
                true,
            ))
        }
    };
    // `-z` keeps paths verbatim: no C-quoting, and a rename's two paths stay
    // separate fields even when they contain spaces or tabs.
    let mut command = git_command();
    command
        .arg("-C")
        .arg(&root)
        .arg("status")
        .arg("--porcelain=v2")
        .arg("-z")
        .arg("--branch")
        .arg(if untracked_all {
            "--untracked-files=all"
        } else {
            "--untracked-files=normal"
        });
    // Porcelain paths are repository-relative from any directory, but stage,
    // discard, review and the Explorer resolve them against the workspace
    // folder, so a subfolder workspace reads its own subtree only.
    if !prefix.is_empty() {
        command.args(["--", "."]);
    }
    let output = match git_read::run(&command, deadline, 4 * 1024 * 1024) {
        Ok(output) => output,
        Err(error) => {
            let state = if Instant::now() >= deadline {
                GitReadState::TimedOut
            } else {
                git_command_error_state(&error)
            };
            return Ok(git_status_failure(&root, error.to_string(), state));
        }
    };
    if !output.succeeded() || output.stdout_truncated {
        let error = bounded_command_error("could not inspect Git status", &output).to_string();
        let state = if matches!(
            output.termination,
            ExecutionTermination::TimedOut | ExecutionTermination::Inactive
        ) {
            GitReadState::TimedOut
        } else {
            GitReadState::Failed
        };
        return Ok(git_status_failure(&root, error, state));
    }
    let mut status = parse_git_status_v2(&output.stdout);
    relativize_git_status_paths(&mut status.files, &prefix);
    // Read on every pass rather than cached: the stamp does not cover the
    // files these come from, and they are a handful of metadata reads.
    let repository_state = git_repository_state(&repo_root);
    repository_state.apply(&mut status);
    if detailed {
        let stamp = git_status_stamp(&repo_root, &root, &output.stdout, &status.files, deadline);
        if let Some(mut cached) = cached_git_status(&root, &stamp) {
            repository_state.apply(&mut cached);
            return Ok(cached);
        }
        let _details = match super::detail_admission::acquire(&root, deadline) {
            Ok(permit) => permit,
            Err(error) => {
                // The porcelain read succeeded. Retain those fresh paths even
                // when statistics had no budget left behind another reader.
                status.repo_root = Some(repo_root.display().to_string());
                status.last_checked_at = Some(chrono::Utc::now().to_rfc3339());
                status.stats_partial = true;
                status.history_error = Some(error.to_string());
                return Ok(status);
            }
        };
        // A competing reader can have filled the same snapshot while this
        // request read porcelain or waited. No statistics/history pass is then
        // needed; fresh porcelain still determines whether it is reusable.
        if let Some(mut cached) = cached_git_status(&root, &stamp) {
            repository_state.apply(&mut cached);
            return Ok(cached);
        }
        apply_git_diff_stats(&root, &mut status, deadline);
        status.details_loaded = true;
        match source_control_review::history(&repo_root, deadline) {
            Ok(history) => status.history = history,
            Err(error) if !output.stdout.contains("# branch.oid (initial)") => {
                status.history_error = Some(error.to_string());
            }
            Err(_) => {}
        }
        status.repo_root = Some(repo_root.display().to_string());
        status.last_checked_at = Some(chrono::Utc::now().to_rfc3339());
        // A step that ran out of the shared budget left partial decorations:
        // kept as a last known answer, never served as a cache hit.
        let stamp = if Instant::now() < deadline {
            stamp
        } else {
            String::new()
        };
        store_git_status(root, stamp, status.clone());
        return Ok(status);
    }
    status.repo_root = Some(repo_root.display().to_string());
    status.last_checked_at = Some(chrono::Utc::now().to_rfc3339());
    status.stats_partial = true;
    // Kept as the answer for a detailed read that cannot finish, but stored
    // without a stamp so it is never served as a cached detailed snapshot.
    store_git_status(root, String::new(), status.clone());
    Ok(status)
}

/// Rewrites repository-relative porcelain paths relative to a subfolder
/// workspace. A rename whose source lies outside it keeps no original path.
fn relativize_git_status_paths(files: &mut Vec<SourceControlFile>, prefix: &str) {
    if prefix.is_empty() {
        return;
    }
    files.retain_mut(|file| {
        let Some(path) = file.path.strip_prefix(prefix) else {
            return false;
        };
        file.path = path.to_string();
        file.original_path = file
            .original_path
            .as_deref()
            .and_then(|original| original.strip_prefix(prefix))
            .map(str::to_string);
        !file.path.is_empty()
    });
}

pub(crate) fn parse_git_status_v2(output: &str) -> SourceControlStatus {
    let mut status = SourceControlStatus {
        read_state: GitReadState::Ready,
        stale: false,
        provider: "git".into(),
        workspace_path: None,
        available: true,
        branch: None,
        upstream: None,
        upstream_gone: false,
        ahead: 0,
        behind: 0,
        detached: false,
        operation: None,
        stash_count: 0,
        repo_root: None,
        additions: 0,
        deletions: 0,
        stats_partial: false,
        details_loaded: false,
        compared_to_main: None,
        files: Vec::new(),
        history: Vec::new(),
        history_error: None,
        last_checked_at: None,
        error: None,
    };

    // Reads `status --porcelain=v2 -z`: every record ends in NUL and a rename's
    // original path is the next field. Paths are the last field of a record
    // and may contain spaces, so records split on a fixed field count. Text
    // without NULs is read as newline records whose rename paths are split by
    // a tab, as `status` prints without `-z`.
    let nul_separated = output.contains('\0');
    let records: Vec<&str> = if nul_separated {
        output.split('\0').collect()
    } else {
        output.lines().collect()
    };
    let mut records = records.into_iter();
    let mut saw_ahead_behind = false;
    while let Some(line) = records.next() {
        if let Some(branch) = line.strip_prefix("# branch.head ") {
            status.detached = branch == "(detached)";
            status.branch = Some(branch.to_string());
        } else if let Some(upstream) = line.strip_prefix("# branch.upstream ") {
            status.upstream = Some(upstream.to_string());
        } else if let Some(ab) = line.strip_prefix("# branch.ab ") {
            saw_ahead_behind = true;
            for part in ab.split_whitespace() {
                if let Some(value) = part.strip_prefix('+') {
                    status.ahead = value.parse().unwrap_or(0);
                } else if let Some(value) = part.strip_prefix('-') {
                    status.behind = value.parse().unwrap_or(0);
                }
            }
        } else if let Some(path) = line.strip_prefix("? ") {
            status.files.push(SourceControlFile {
                path: path.to_string(),
                original_path: None,
                state: "untracked".into(),
                staged: false,
                additions: 0,
                deletions: 0,
            });
        } else if line.starts_with("1 ") {
            // 1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>
            let fields: Vec<&str> = line.splitn(9, ' ').collect();
            if let [_, xy, _, _, _, _, _, _, path] = fields[..] {
                push_git_status_sides(&mut status.files, xy, path.to_string(), None);
            }
        } else if line.starts_with("2 ") {
            // 2 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <X><score> <path>
            // followed by the <origPath> field.
            let original_field = if nul_separated { records.next() } else { None };
            let fields: Vec<&str> = line.splitn(10, ' ').collect();
            if let [_, xy, _, _, _, _, _, _, _, path] = fields[..] {
                let (path, original_path) = match original_field {
                    Some(original) => (path, Some(original)),
                    None => path
                        .split_once('\t')
                        .map_or((path, None), |(path, original)| (path, Some(original))),
                };
                push_git_status_sides(
                    &mut status.files,
                    xy,
                    path.to_string(),
                    original_path.map(ToOwned::to_owned),
                );
            }
        } else if line.starts_with("u ") {
            // u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>
            let fields: Vec<&str> = line.splitn(11, ' ').collect();
            if let [_, _, _, _, _, _, _, _, _, _, path] = fields[..] {
                status.files.push(SourceControlFile {
                    path: path.to_string(),
                    original_path: None,
                    state: "conflicted".into(),
                    staged: false,
                    additions: 0,
                    deletions: 0,
                });
            }
        }
        // `!` (ignored) records are never requested and carry nothing to show.
    }
    // Porcelain v2 omits `branch.ab` exactly when the upstream is configured but
    // its ref is missing — the remote branch was deleted, usually by a merge.
    status.upstream_gone = status.upstream.is_some() && !saw_ahead_behind;
    status
}

/// Repository state that `git status --porcelain` does not report: an
/// operation left in progress and the stash depth.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct GitRepositoryState {
    pub(crate) operation: Option<&'static str>,
    pub(crate) stash_count: usize,
}

impl GitRepositoryState {
    fn apply(&self, status: &mut SourceControlStatus) {
        status.operation = self.operation.map(str::to_string);
        status.stash_count = self.stash_count;
    }
}

/// The per-worktree git directory and the shared common directory. A linked
/// worktree's `.git` is a file pointing at `.git/worktrees/<name>`, whose
/// `commondir` points back at the main repository's `.git`.
pub(crate) fn git_dirs(repo_root: &Path) -> Option<(PathBuf, PathBuf)> {
    let dot_git = repo_root.join(".git");
    let git_dir = if dot_git.is_dir() {
        dot_git
    } else {
        let pointer = fs::read_to_string(&dot_git).ok()?;
        let target = PathBuf::from(pointer.trim().strip_prefix("gitdir:")?.trim());
        if target.is_absolute() {
            target
        } else {
            repo_root.join(target)
        }
    };
    let common_dir = match fs::read_to_string(git_dir.join("commondir")) {
        Ok(pointer) => {
            let target = PathBuf::from(pointer.trim());
            if target.is_absolute() {
                target
            } else {
                git_dir.join(target)
            }
        }
        Err(_) => git_dir.clone(),
    };
    Some((git_dir, common_dir))
}

pub(crate) fn git_repository_state(repo_root: &Path) -> GitRepositoryState {
    let Some((git_dir, common_dir)) = git_dirs(repo_root) else {
        return GitRepositoryState::default();
    };
    // Checked in the order git itself reports them: a rebase that stopped on a
    // conflicting pick also leaves CHERRY_PICK_HEAD behind.
    let operation = [
        ("rebase-merge", "rebase"),
        ("rebase-apply", "rebase"),
        ("MERGE_HEAD", "merge"),
        ("CHERRY_PICK_HEAD", "cherry-pick"),
        ("REVERT_HEAD", "revert"),
        ("BISECT_LOG", "bisect"),
    ]
    .into_iter()
    .find(|(marker, _)| git_dir.join(marker).exists())
    .map(|(_, operation)| operation);
    // Each stash entry is one line of the stash reflog, shared by all worktrees.
    let stash_count = fs::read_to_string(common_dir.join("logs/refs/stash"))
        .map(|log| log.lines().filter(|line| !line.trim().is_empty()).count())
        .unwrap_or(0);
    GitRepositoryState {
        operation,
        stash_count,
    }
}

pub(crate) fn git_repo_root(workspace: &Path) -> Option<PathBuf> {
    // Same filesystem walk as status reads. `rev-parse --show-toplevel` waits
    // on fsmonitor and used to spend its own 10s budget before any Git action.
    git_read::discover_repository(workspace).map(|(root, _)| root)
}

/// Decorates workspace-relative `status.files` with line counts. Every Git
/// read here shares the caller's `deadline` instead of starting a fresh
/// timeout per step.
pub(crate) fn apply_git_diff_stats(
    workspace: &Path,
    status: &mut SourceControlStatus,
    deadline: Instant,
) {
    let (tracked, tracked_partial) = git_numstat(workspace, deadline);
    status.stats_partial = tracked_partial;

    for (additions, deletions) in tracked.values() {
        status.additions = status.additions.saturating_add(*additions);
        status.deletions = status.deletions.saturating_add(*deletions);
    }

    // Resolve the tracked comparison before counting untracked files, which can
    // exhaust the shared deadline in large working trees.
    status.compared_to_main = git_main_comparison::git_main_comparison(workspace, deadline);
    for file in &mut status.files {
        if let Some((additions, deletions)) = tracked.get(&file.path).or_else(|| {
            file.original_path
                .as_ref()
                .and_then(|path| tracked.get(path))
        }) {
            file.additions = *additions;
            file.deletions = *deletions;
        }
        if file.state != "untracked" {
            continue;
        }
        let path = workspace.join(&file.path);
        let Ok(metadata) = fs::symlink_metadata(&path) else {
            status.stats_partial = true;
            continue;
        };
        if metadata.is_dir() {
            continue;
        }
        match git_line_counts::is_sync_duplicate_before(&path, deadline) {
            Ok(true) => continue,
            Ok(false) => {}
            Err(_) => {
                status.stats_partial = true;
                continue;
            }
        }
        let additions = match git_line_counts::untracked_lines_before(&path, deadline) {
            Ok(lines) => lines,
            Err(_) => {
                status.stats_partial = true;
                continue;
            }
        };
        file.additions = additions;
        status.additions = status.additions.saturating_add(additions);
    }
}

/// Background `diff --numstat` flags: verbatim NUL-terminated paths relative
/// to the workspace (`-C`), and no user diff drivers on a background read.
pub(crate) const GIT_NUMSTAT_ARGS: [&str; 7] = [
    "diff",
    "--numstat",
    "-z",
    "--no-renames",
    "--no-ext-diff",
    "--no-textconv",
    "--relative",
];

pub(crate) fn git_numstat(
    workspace: &Path,
    deadline: Instant,
) -> (HashMap<String, (usize, usize)>, bool) {
    let mut command = git_command();
    command
        .arg("-C")
        .arg(workspace)
        .args(GIT_NUMSTAT_ARGS)
        .args(["HEAD", "--"]);
    let output = match git_read::run(&command, deadline, 4 * 1024 * 1024) {
        Ok(output) if output.succeeded() => output,
        _ => return git_numstat_without_head(workspace, deadline),
    };
    let (stats, partial) = parse_git_numstat(&output.stdout);
    (stats, partial || output.stdout_truncated)
}

pub(crate) fn git_numstat_without_head(
    workspace: &Path,
    deadline: Instant,
) -> (HashMap<String, (usize, usize)>, bool) {
    let mut totals = HashMap::new();
    let mut partial = false;
    for args in [&["--cached", "--"][..], &["--"][..]] {
        let mut command = git_command();
        command
            .arg("-C")
            .arg(workspace)
            .args(GIT_NUMSTAT_ARGS)
            .args(args);
        let Ok(output) = git_read::run(&command, deadline, 4 * 1024 * 1024) else {
            partial = true;
            continue;
        };
        if !output.succeeded() {
            partial = true;
            continue;
        }
        let (stats, output_partial) = parse_git_numstat(&output.stdout);
        partial |= output_partial || output.stdout_truncated;
        for (path, (additions, deletions)) in stats {
            let entry = totals.entry(path).or_insert((0usize, 0usize));
            entry.0 = entry.0.saturating_add(additions);
            entry.1 = entry.1.saturating_add(deletions);
        }
    }
    (totals, partial)
}

/// Reads `--numstat -z` records (`added<TAB>deleted<TAB>path<NUL>`), or
/// newline records when the text carries no NUL.
pub(crate) fn parse_git_numstat(output: &str) -> (HashMap<String, (usize, usize)>, bool) {
    let mut totals = HashMap::new();
    let mut partial = false;
    let records: Vec<&str> = if output.contains('\0') {
        output.split('\0').collect()
    } else {
        output.lines().collect()
    };
    for line in records {
        let mut parts = line.splitn(3, '\t');
        let additions = parts.next().unwrap_or_default();
        let deletions = parts.next().unwrap_or_default();
        let path = parts.next().unwrap_or_default();
        if path.is_empty() {
            continue;
        }
        // Git's binary marker means no text line counts, not missing data.
        if additions == "-" && deletions == "-" {
            totals.insert(path.to_string(), (0, 0));
            continue;
        }
        let (Ok(additions), Ok(deletions)) = (additions.parse(), deletions.parse()) else {
            partial = true;
            continue;
        };
        totals.insert(path.to_string(), (additions, deletions));
    }
    (totals, partial)
}

/// Porcelain v2 reports two statuses per file: X for the index and Y for the
/// working tree. A file can carry both — staged edits plus newer unstaged ones
/// — so each side becomes its own row, which is how VS Code lists the file
/// under both "Staged Changes" and "Changes".
pub(crate) fn push_git_status_sides(
    files: &mut Vec<SourceControlFile>,
    xy: &str,
    path: String,
    original_path: Option<String>,
) {
    let mut codes = xy.chars();
    let index = codes.next().unwrap_or('.');
    let worktree = codes.next().unwrap_or('.');
    if index != '.' {
        files.push(SourceControlFile {
            path: path.clone(),
            original_path: original_path.clone(),
            state: git_state_from_code(index),
            staged: true,
            additions: 0,
            deletions: 0,
        });
    }
    if worktree != '.' || index == '.' {
        files.push(SourceControlFile {
            path,
            original_path,
            state: git_state_from_code(worktree),
            staged: false,
            additions: 0,
            deletions: 0,
        });
    }
}

pub(crate) fn git_state_from_code(code: char) -> String {
    match code {
        'D' => "deleted",
        'A' => "added",
        'R' | 'C' => "renamed",
        'U' => "conflicted",
        _ => "modified",
    }
    .into()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::{commands::git_stage_blocking, types::GitStageRequest};
    use std::{process::Command, time::Duration};

    #[test]
    fn pressure_trims_oldest_inactive_status_snapshots() {
        let mut cache = StatusCache::new();
        let start = Instant::now();
        for i in 0..5 {
            cache.insert(
                PathBuf::from(i.to_string()),
                (
                    String::new(),
                    git_status_read_failure(None, String::new(), false),
                    start + Duration::from_secs(i),
                ),
            );
        }
        let protected = std::collections::HashSet::from([PathBuf::from("0")]);
        assert_eq!(trim_cache(&mut cache, &protected, false), 2);
        assert!(!cache.contains_key(Path::new("1")));
        assert!(!cache.contains_key(Path::new("2")));
        assert_eq!(trim_cache(&mut cache, &protected, true), 2);
        assert!(cache.contains_key(Path::new("0")));
    }

    fn git(repo: &Path, args: &[&str]) -> std::process::Output {
        Command::new("git")
            .arg("-C")
            .arg(repo)
            .args(args)
            .output()
            .unwrap()
    }

    fn run_git(repo: &Path, args: &[&str]) {
        let output = git(repo, args);
        assert!(
            output.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&output.stderr)
        );
    }

    fn init_git_repo(repo: &Path) {
        run_git(repo, &["init", "-b", "main"]);
        run_git(repo, &["config", "user.name", "Gyro Test"]);
        run_git(repo, &["config", "user.email", "gyro@example.test"]);
    }

    fn file<'a>(status: &'a SourceControlStatus, path: &str) -> &'a SourceControlFile {
        status
            .files
            .iter()
            .find(|file| file.path == path)
            .unwrap_or_else(|| panic!("{path} missing from {:?}", status.files))
    }

    #[test]
    #[ignore = "disposable concurrent status benchmark; run alone with --exact"]
    fn benchmark_concurrent_status_reads() {
        use std::sync::{Arc, Barrier};
        let repo = tempfile::tempdir().unwrap();
        let root = repo.path().canonicalize().unwrap();
        init_git_repo(&root);
        fs::write(root.join("tracked.txt"), "base\n").unwrap();
        run_git(&root, &["add", "."]);
        run_git(&root, &["commit", "-m", "base"]);
        fs::write(root.join("tracked.txt"), "base\nchanged\n").unwrap();
        for index in 0..100 {
            fs::write(root.join(format!("pending-{index}.txt")), "one\ntwo\n").unwrap();
        }
        let traces = tempfile::tempdir().unwrap();
        let previous = std::env::var_os("GIT_TRACE2_EVENT");
        struct RestoreTrace(Option<std::ffi::OsString>);
        impl Drop for RestoreTrace {
            fn drop(&mut self) {
                match &self.0 {
                    Some(value) => std::env::set_var("GIT_TRACE2_EVENT", value),
                    None => std::env::remove_var("GIT_TRACE2_EVENT"),
                }
            }
        }
        let _restore = RestoreTrace(previous);
        for workers in [1, 8] {
            for trial in 0..5 {
                git_status_cache().lock().unwrap().remove(&root);
                let trace = traces.path().join(format!("{workers}-{trial}.jsonl"));
                std::env::set_var("GIT_TRACE2_EVENT", &trace);
                let barrier = Arc::new(Barrier::new(workers));
                let started = Instant::now();
                std::thread::scope(|scope| {
                    let threads: Vec<_> = (0..workers)
                        .map(|_| {
                            let barrier = barrier.clone();
                            let root = &root;
                            scope.spawn(move || {
                                barrier.wait();
                                let status = git_status_impl(root.to_str().unwrap()).unwrap();
                                assert!(status.details_loaded && !status.stats_partial);
                                assert_eq!(status.files.len(), 101);
                                assert_eq!(status.additions, 201);
                            })
                        })
                        .collect();
                    for thread in threads {
                        thread.join().unwrap();
                    }
                });
                let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;
                let commands = fs::read_to_string(&trace)
                    .unwrap()
                    .lines()
                    .filter(|line| {
                        serde_json::from_str::<serde_json::Value>(line)
                            .ok()
                            .is_some_and(|event| event["event"] == "start")
                    })
                    .count();
                eprintln!(
                    "status benchmark {}",
                    serde_json::json!({"workers":workers,"trial":trial,"elapsedMs":elapsed_ms,"gitCommands":commands})
                );
            }
        }
    }

    #[test]
    fn git_status_refreshes_same_size_edits_and_replacements_with_restored_mtime() {
        let repo = tempfile::tempdir().unwrap();
        let root = repo.path();
        init_git_repo(root);
        let pending = root.join("pending.txt");
        fs::write(&pending, "abc\n").unwrap();
        let modified = fs::metadata(&pending).unwrap().modified().unwrap();
        let path = root.to_str().unwrap();
        assert_eq!(
            file(&git_status_impl(path).unwrap(), "pending.txt").additions,
            1
        );

        for replacement in [false, true] {
            if replacement {
                let next = root.join("replacement");
                fs::write(&next, "abc\n").unwrap();
                fs::rename(next, &pending).unwrap();
            } else {
                fs::write(&pending, "a\nb\n").unwrap();
            }
            fs::File::options()
                .write(true)
                .open(&pending)
                .unwrap()
                .set_times(fs::FileTimes::new().set_modified(modified))
                .unwrap();
            let refreshed = git_status_impl(path).unwrap();
            assert_eq!(
                file(&refreshed, "pending.txt").additions,
                if replacement { 1 } else { 2 }
            );
        }
    }

    #[test]
    fn git_status_cache_retains_partial_snapshots_but_retries_their_details() {
        let repo = tempfile::tempdir().unwrap();
        let root = repo.path().to_path_buf();
        for failure in ["statistics", "history", "comparison"] {
            let mut status = parse_git_status_v2("? pending.txt\0");
            status.details_loaded = true;
            match failure {
                "statistics" => status.stats_partial = true,
                "history" => status.history_error = Some("temporary read failure".into()),
                _ => {
                    status.compared_to_main = Some(crate::git::types::MainComparisonStats {
                        additions: 0,
                        deletions: 0,
                        partial: true,
                        files: Vec::new(),
                    })
                }
            }
            store_git_status(root.clone(), "unchanged".into(), status);
            assert!(
                last_git_status(&root).is_some(),
                "retain {failure} fallback"
            );
            assert!(
                cached_git_status(&root, "unchanged").is_none(),
                "retry {failure}"
            );
        }
        let mut complete = parse_git_status_v2("? pending.txt\0");
        complete.details_loaded = true;
        store_git_status(root.clone(), "unchanged".into(), complete);
        assert!(cached_git_status(&root, "unchanged").is_some());
    }

    #[test]
    fn detail_admission_timeout_keeps_fresh_paths_without_claiming_line_counts() {
        use std::time::Duration;
        let repo = tempfile::tempdir().unwrap();
        let root = repo.path().canonicalize().unwrap();
        init_git_repo(&root);
        fs::write(root.join("new.txt"), "one\ntwo\n").unwrap();
        let deadline = Instant::now() + Duration::from_millis(400);
        let _other_reader = super::super::detail_admission::acquire(&root, deadline).unwrap();
        let status = inspect_git_status_before(root.to_str().unwrap(), true, deadline).unwrap();
        assert!(status.available && status.stats_partial);
        assert!(!status.details_loaded);
        assert_eq!(file(&status, "new.txt").state, "untracked");
        assert!(status
            .history_error
            .as_deref()
            .unwrap()
            .contains("timed out"));
        assert!(Instant::now().duration_since(deadline) < Duration::from_secs(2));
    }

    #[test]
    fn git_readiness_distinguishes_optional_setup_from_corrupt_metadata() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().to_str().unwrap();
        let absent = git_status_for_preparation(path).unwrap();
        assert_eq!(absent.read_state, GitReadState::NotRepository);
        assert!(!absent.available);
        assert!(absent.error.is_none());
        assert!(!absent.stale);
        assert_eq!(absent.workspace_path.as_deref(), Some(path));
        let branches = crate::git::branches::git_branch_catalog_impl(path).unwrap();
        assert_eq!(branches.read_state, GitReadState::NotRepository);
        assert!(branches.error.is_none());

        fs::write(folder.path().join(".git"), "broken metadata").unwrap();
        let broken = git_status_for_preparation(path).unwrap();
        assert_eq!(broken.read_state, GitReadState::Failed);
        assert!(broken.error.is_some());
        assert!(crate::git::branches::git_branch_catalog_impl(path).is_err());

        let unavailable = git_status_failure(
            folder.path(),
            "missing executable".into(),
            GitReadState::Unavailable,
        );
        assert_eq!(unavailable.read_state, GitReadState::Unavailable);
        assert!(!unavailable.available);
        assert!(unavailable.error.is_none());
    }

    #[test]
    fn git_readiness_timeout_retains_changes_then_recovers_without_github() {
        let repo = tempfile::tempdir().unwrap();
        let root = repo.path();
        init_git_repo(root);
        fs::write(root.join("pending.txt"), "local only").unwrap();
        let path = root.to_str().unwrap();
        let first = git_status_for_preparation(path).unwrap();
        assert_eq!(first.read_state, GitReadState::Ready);
        assert_eq!(first.files[0].path, "pending.txt");
        let timed_out = inspect_git_status_before(path, false, Instant::now()).unwrap();
        assert_eq!(timed_out.read_state, GitReadState::TimedOut);
        assert!(timed_out.stale);
        assert_eq!(timed_out.files[0].path, "pending.txt");
        assert_eq!(timed_out.last_checked_at, first.last_checked_at);
        let recovered = git_status_for_preparation(path).unwrap();
        assert_eq!(recovered.read_state, GitReadState::Ready);
        assert!(!recovered.stale);
        assert!(recovered.error.is_none());
        assert!(git(root, &["remote"]).stdout.is_empty());
    }

    #[test]
    fn model_status_enumerates_paths_without_decorating_or_replacing_ui_details() {
        let repo = tempfile::tempdir().unwrap();
        let root = repo.path();
        init_git_repo(root);
        fs::write(root.join("tracked.txt"), "one\n").unwrap();
        run_git(root, &["add", "."]);
        run_git(root, &["commit", "-m", "base"]);
        fs::write(root.join("tracked.txt"), "one\ntwo\n").unwrap();
        fs::create_dir(root.join("new")).unwrap();
        for index in 0..150 {
            fs::write(root.join(format!("new/file-{index}.txt")), "text\n").unwrap();
        }
        let detailed = git_status_impl(root.to_str().unwrap()).unwrap();
        assert!(detailed.details_loaded);
        let started = Instant::now();
        let model = git_status_for_model(root.to_str().unwrap()).unwrap();
        assert_eq!(model.files.len(), 151);
        assert_eq!(file(&model, "new/file-149.txt").state, "untracked");
        assert!(model.history.is_empty());
        assert!(model.compared_to_main.is_none());
        assert!(model.stats_partial && !model.details_loaded);
        assert!(
            last_git_status(&root.canonicalize().unwrap())
                .unwrap()
                .details_loaded
        );
        eprintln!(
            "model Git fixture: {} files, {} ms, no statistics/history passes",
            model.files.len(),
            started.elapsed().as_millis()
        );
    }

    #[test]
    fn git_preparation_preserves_files_without_claiming_unmeasured_details() {
        let repo = tempfile::tempdir().unwrap();
        let root = repo.path();
        init_git_repo(root);
        fs::write(root.join("tracked.txt"), "one\n").unwrap();
        run_git(root, &["add", "."]);
        run_git(root, &["commit", "-m", "base"]);
        fs::write(root.join("tracked.txt"), "one\ntwo\n").unwrap();
        let path = root.to_str().unwrap();

        let preparation = git_status_for_preparation(path).unwrap();
        assert!(preparation.available);
        assert_eq!(file(&preparation, "tracked.txt").state, "modified");
        assert!(!preparation.details_loaded);
        assert!(preparation.stats_partial);
        assert_eq!(
            serde_json::to_value(&preparation).unwrap()["detailsLoaded"],
            false
        );

        let detailed = git_status_impl(path).unwrap();
        assert!(detailed.details_loaded);
        assert!(!detailed.stats_partial);
        assert_eq!(detailed.additions, 1);
        assert_eq!(detailed.history.len(), 1);
        let cached = git_status_impl(path).unwrap();
        assert!(cached.details_loaded);
        assert_eq!(cached.history.len(), 1);

        let preparation = git_status_for_preparation(path).unwrap();
        assert!(!preparation.details_loaded);
        let retained = last_git_status(&root.canonicalize().unwrap()).unwrap();
        assert!(
            retained.details_loaded,
            "cheap reads cannot replace detailed cache"
        );
        assert_eq!(retained.history.len(), 1);
    }

    #[test]
    fn git_status_keeps_spaced_renamed_unicode_and_conflicted_paths_whole() {
        let repo = tempfile::tempdir().unwrap();
        let root = repo.path();
        init_git_repo(root);
        fs::write(root.join("my file.txt"), "one\n").unwrap();
        fs::write(root.join("old name.txt"), "rename me\n").unwrap();
        fs::write(root.join("both edited.txt"), "base\n").unwrap();
        run_git(root, &["add", "."]);
        run_git(root, &["commit", "-m", "base"]);
        run_git(root, &["checkout", "-b", "other"]);
        fs::write(root.join("both edited.txt"), "other\n").unwrap();
        run_git(root, &["commit", "-am", "other"]);
        run_git(root, &["checkout", "main"]);
        fs::write(root.join("both edited.txt"), "main\n").unwrap();
        run_git(root, &["commit", "-am", "main"]);
        assert!(!git(root, &["merge", "other"]).status.success());

        fs::write(root.join("my file.txt"), "one\ntwo\nthree\n").unwrap();
        run_git(root, &["mv", "old name.txt", "new name.txt"]);
        fs::write(root.join("ünï code.txt"), "a\nb\n").unwrap();

        let status = git_status_impl(root.to_str().unwrap()).unwrap();
        let spaced = file(&status, "my file.txt");
        assert_eq!((spaced.state.as_str(), spaced.additions), ("modified", 2));
        let renamed = file(&status, "new name.txt");
        assert_eq!(renamed.state, "renamed");
        assert_eq!(renamed.original_path.as_deref(), Some("old name.txt"));
        let unicode = file(&status, "ünï code.txt");
        assert_eq!(
            (unicode.state.as_str(), unicode.additions),
            ("untracked", 2)
        );
        assert_eq!(file(&status, "both edited.txt").state, "conflicted");
        assert_eq!(status.files.len(), 4, "{:?}", status.files);
    }

    #[test]
    fn git_status_in_a_subfolder_reports_workspace_relative_paths_and_live_stats() {
        let repo = tempfile::tempdir().unwrap();
        let root = repo.path();
        init_git_repo(root);
        fs::create_dir(root.join("app")).unwrap();
        fs::write(root.join("app/lib.rs"), "one\n").unwrap();
        fs::write(root.join("top.txt"), "top\n").unwrap();
        run_git(root, &["add", "."]);
        run_git(root, &["commit", "-m", "base"]);
        run_git(root, &["checkout", "-b", "feature"]);
        fs::write(root.join("app/lib.rs"), "one\ntwo\n").unwrap();
        fs::write(root.join("app/new file.rs"), "new\n").unwrap();
        fs::write(root.join("top.txt"), "top\nchanged\n").unwrap();
        let workspace = root.join("app");
        let workspace_path = workspace.to_str().unwrap().to_string();

        let status = git_status_impl(&workspace_path).unwrap();
        assert_eq!(
            status.workspace_path.as_deref(),
            Some(workspace_path.as_str())
        );
        assert_eq!(
            serde_json::to_value(&status).unwrap()["workspacePath"],
            workspace_path
        );
        assert_eq!(
            status.repo_root.as_deref(),
            root.canonicalize().unwrap().to_str()
        );
        assert_eq!(file(&status, "lib.rs").additions, 1);
        assert_eq!(file(&status, "new file.rs").additions, 1);
        // Outside the workspace: nothing here could stage or review it.
        assert_eq!(status.files.len(), 2, "{:?}", status.files);
        assert_eq!((status.additions, status.deletions), (2, 0));
        let mut compared: Vec<_> = status
            .compared_to_main
            .as_ref()
            .unwrap()
            .files
            .iter()
            .map(|file| file.path.as_str())
            .collect();
        compared.sort();
        assert_eq!(compared, ["lib.rs"]);

        // Same porcelain, new content: the stamp must see the workspace file.
        fs::write(root.join("app/lib.rs"), "one\ntwo\nthree\n").unwrap();
        let refreshed = git_status_impl(&workspace_path).unwrap();
        assert_eq!(file(&refreshed, "lib.rs").additions, 2);

        // The reported path is what stage resolves against the workspace.
        let staged = git_stage_blocking(GitStageRequest {
            workspace_path: workspace_path.clone(),
            path: "lib.rs".into(),
        })
        .unwrap();
        assert!(staged
            .files
            .iter()
            .any(|file| file.path == "lib.rs" && file.staged));
    }

    #[test]
    fn git_status_ignores_a_stuck_fsmonitor_and_keeps_line_stats() {
        use std::os::unix::fs::PermissionsExt;
        let repo = tempfile::tempdir().unwrap();
        let root = repo.path();
        init_git_repo(root);
        fs::write(root.join("tracked.txt"), "alpha\n").unwrap();
        run_git(root, &["add", "."]);
        run_git(root, &["commit", "-m", "base"]);
        fs::write(root.join("tracked.txt"), "alpha\nbeta\n").unwrap();
        // Sleeps after two calls, which is enough to stall the line-stat diffs
        // once status itself has queried the hook. Background reads disable it.
        let monitor = root.join(".git/slow-diff-monitor");
        fs::write(
            &monitor,
            "#!/bin/sh\ncount=\"$(dirname \"$0\")/monitor-calls\"\n\
             echo x >> \"$count\"\n\
             [ \"$(wc -l < \"$count\")\" -gt 2 ] && sleep 5\nexit 1\n",
        )
        .unwrap();
        fs::set_permissions(&monitor, fs::Permissions::from_mode(0o700)).unwrap();
        run_git(
            root,
            &["config", "core.fsmonitor", monitor.to_str().unwrap()],
        );
        let path = root.to_str().unwrap();

        let started = Instant::now();
        let read =
            inspect_git_status_before(path, true, started + Duration::from_millis(1500)).unwrap();
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "took {:?}",
            started.elapsed()
        );
        assert!(read.available);
        assert!(!read.stats_partial, "{:?}", read.error);
        assert_eq!(file(&read, "tracked.txt").additions, 1);
        assert!(!root.join(".git/monitor-calls").exists());

        run_git(root, &["config", "--unset", "core.fsmonitor"]);
        let again = git_status_impl(path).unwrap();
        assert!(!again.stats_partial);
        assert_eq!(file(&again, "tracked.txt").additions, 1);
    }

    #[test]
    fn git_status_cache_sees_main_move_in_a_linked_worktree() {
        let repo = tempfile::tempdir().unwrap();
        let root = repo.path();
        init_git_repo(root);
        fs::write(root.join("file.txt"), "base\n").unwrap();
        run_git(root, &["add", "."]);
        run_git(root, &["commit", "-m", "base"]);
        let parent = tempfile::tempdir().unwrap();
        let linked = parent.path().join("linked");
        run_git(
            root,
            &["worktree", "add", "-b", "feature", linked.to_str().unwrap()],
        );
        fs::write(linked.join("file.txt"), "base\nfeature\n").unwrap();
        run_git(&linked, &["commit", "-am", "feature"]);
        let path = linked.to_str().unwrap();

        let before = git_status_impl(path).unwrap();
        let comparison = before.compared_to_main.unwrap();
        assert_eq!((comparison.additions, comparison.deletions), (1, 0));
        run_git(root, &["update-ref", "refs/heads/main", "feature"]);
        let after = git_status_impl(path).unwrap();
        let comparison = after.compared_to_main.unwrap();
        assert_eq!((comparison.additions, comparison.deletions), (0, 0));
    }

    #[test]
    fn git_status_parser_reads_nul_records_verbatim() {
        let status = parse_git_status_v2(
            "# branch.head main\0\
             1 .M N... 100644 100644 100644 aaaa bbbb my  file.txt\0\
             2 R. N... 100644 100644 100644 aaaa bbbb R100 new\tname.txt\0old name.txt\0\
             u UU N... 100644 100644 100644 100644 a b c both edited.txt\0\
             ? caf\u{e9} note.txt\0\
             ! ignored dir/\0",
        );
        let files: Vec<_> = status
            .files
            .iter()
            .map(|file| {
                (
                    file.path.as_str(),
                    file.original_path.as_deref(),
                    file.state.as_str(),
                )
            })
            .collect();
        assert_eq!(
            files,
            vec![
                ("my  file.txt", None, "modified"),
                ("new\tname.txt", Some("old name.txt"), "renamed"),
                ("both edited.txt", None, "conflicted"),
                ("caf\u{e9} note.txt", None, "untracked"),
            ]
        );
    }
}

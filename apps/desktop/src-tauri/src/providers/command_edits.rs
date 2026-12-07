//! Files a turn's commands changed, for the changed-files card under its reply.
//!
//! File tools report the path they wrote. A shell command (`python3 fix.py`,
//! `sed -i`, `git apply`) reports only its text, so its edits used to be missing
//! from the card. The working tree is shared by every chat, so a file changing
//! while a command runs does not by itself show that this command wrote it.
//! A path is attributed only when its content differs from the start of the
//! turn, nobody else reported writing it, and either
//!
//! * a command of this turn that can write names the path, or
//! * this was the only chat running in the workspace, and the file was written
//!   while such a command ran.
//!
//! Anything weaker is left out. Only paths and line counts are persisted.
use crate::git::{commands::git_command, read as git_read};
use gyro_core::{SessionEvent, SessionEventKind, SessionStore};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    fs,
    io::Read,
    path::{Component, Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard, OnceLock},
    thread::JoinHandle,
    time::{Duration, Instant, SystemTime},
};
use uuid::Uuid;

pub(crate) const COMMAND_EDITS_SCHEMA: &str = "gyro.command-edits.v1";
const GIT_BUDGET: Duration = Duration::from_secs(5);
/// Activity frames and file timestamps are recorded by different clocks.
const CLOCK_SLACK: Duration = Duration::from_secs(1);
const MAX_CHANGED_FILES: usize = 200;
const MAX_MEASURED_FILE_BYTES: u64 = 4 * 1024 * 1024;
/// Above this, Git counts the lines: its diff can be stopped at the deadline.
const MAX_IN_PROCESS_DIFF_BYTES: usize = 512 * 1024;
const MAX_SNAPSHOT_BYTES: u64 = 16 * 1024 * 1024;
const MAX_HASHED_FILE_BYTES: u64 = 64 * 1024 * 1024;
const MAX_OBSERVED_COMMANDS: usize = 2_000;

/// What a path held at one moment.
#[derive(Clone, Debug)]
enum Content {
    Missing,
    /// `bytes` is kept only for text small enough to measure lines from.
    Present {
        hash: [u8; 32],
        bytes: Option<Vec<u8>>,
    },
    Unknown,
}

#[derive(Clone, Debug, Default)]
struct Baseline {
    head: Option<String>,
    branch: Option<String>,
    /// Paths that already differed from HEAD, relative to the workspace.
    dirty: BTreeMap<String, Content>,
}

#[derive(Clone, Debug)]
struct ObservedCommand {
    id: String,
    text: String,
    started: SystemTime,
    finished: Option<SystemTime>,
}

#[derive(Default)]
struct Observed {
    commands: Vec<ObservedCommand>,
    /// Paths this turn's own file tools already put on the card.
    reported: BTreeSet<String>,
    /// Paths another chat or the editor wrote during this turn.
    foreign: BTreeSet<String>,
    /// Another chat ran in this workspace during this turn.
    shared: bool,
}

struct Tracker {
    root: PathBuf,
    session: String,
    started: SystemTime,
    observed: Mutex<Observed>,
}

impl Tracker {
    fn observed(&self) -> MutexGuard<'_, Observed> {
        self.observed
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

fn trackers() -> MutexGuard<'static, HashMap<String, Arc<Tracker>>> {
    static TRACKERS: OnceLock<Mutex<HashMap<String, Arc<Tracker>>>> = OnceLock::new();
    TRACKERS
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn tracker_for(session: &str) -> Option<Arc<Tracker>> {
    trackers().get(session).cloned()
}

/// One turn's observation. Dropping it on any exit path stops the tracking.
pub(crate) struct TurnScope {
    tracker: Arc<Tracker>,
    baseline: Option<JoinHandle<Option<Baseline>>>,
}

impl TurnScope {
    /// The baseline is read off-thread so it never delays the first token.
    pub(crate) fn start(session: &str, workspace: &Path) -> Option<Self> {
        let root = workspace.canonicalize().ok()?;
        git_read::discover_repository(&root)?;
        let tracker = Arc::new(Tracker {
            root: root.clone(),
            session: session.to_string(),
            started: SystemTime::now(),
            observed: Mutex::default(),
        });
        {
            let mut active = trackers();
            for other in active.values().filter(|other| other.session != session) {
                if other.root.starts_with(&root) || root.starts_with(&other.root) {
                    other.observed().shared = true;
                    tracker.observed().shared = true;
                }
            }
            active.insert(session.to_string(), tracker.clone());
        }
        let baseline = std::thread::Builder::new()
            .name("gyro-command-edits".into())
            .spawn(move || read_baseline(&root))
            .ok();
        Some(Self { tracker, baseline })
    }

    /// Whether another chat ran here, or another chat or the editor wrote
    /// `path` (workspace-relative), while this turn ran.
    pub(crate) fn others_may_have_written(&self, path: &str) -> bool {
        let observed = self.tracker.observed();
        observed.shared || observed.foreign.contains(path)
    }

    /// Save the turn's command edits. Call once, when the provider has stopped.
    pub(crate) fn record(
        mut self,
        store: &SessionStore,
        session: Uuid,
        turn: Uuid,
    ) -> Option<SessionEvent> {
        let baseline = self.baseline.take()?.join().ok()??;
        let files = changed_files(&self.tracker, &baseline);
        if files.is_empty() {
            return None;
        }
        let message = match files.len() {
            1 => "Commands changed 1 file".to_string(),
            count => format!("Commands changed {count} files"),
        };
        store
            .append_event_with_turn_id(
                session,
                SessionEventKind::SystemEvent,
                message,
                serde_json::json!({
                    "schema": COMMAND_EDITS_SCHEMA,
                    "kind": "command-edits",
                    "status": "applied",
                    "turnId": turn,
                    "fileChanges": files,
                }),
                Some(turn),
            )
            .map_err(|error| {
                eprintln!(
                    "Could not save the files changed by commands: {}",
                    gyro_core::security::redact_secrets(&error.to_string())
                )
            })
            .ok()
    }
}

impl Drop for TurnScope {
    fn drop(&mut self) {
        let mut active = trackers();
        if active
            .get(&self.tracker.session)
            .is_some_and(|current| Arc::ptr_eq(current, &self.tracker))
        {
            active.remove(&self.tracker.session);
        }
    }
}

/// Feed one provider activity frame into the turn's record.
pub(crate) fn observe_activity(
    session: &str,
    provider: &str,
    activity: &gyro_core::provider_runtime::types::ProviderActivity,
) {
    let Some(detail) = activity.detail.as_deref() else {
        return;
    };
    match activity.kind.as_str() {
        "command" | "execute" => {
            // Claude marks a call "done" when its arguments are complete, which
            // is before it runs. Its tool result closes the command instead.
            let finished = provider != "anthropic" && activity.status != "running";
            command_seen(session, &activity.id, detail, finished);
        }
        "file" | "create" | "edit" | "delete" | "move" if activity.status != "failed" => {
            path_written(session, detail)
        }
        _ => {}
    }
}

/// Close the commands whose results this Claude frame carries.
pub(crate) fn observe_tool_results(session: &str, frame: &serde_json::Value) {
    let blocks = frame
        .pointer("/message/content")
        .and_then(serde_json::Value::as_array);
    for id in blocks
        .into_iter()
        .flatten()
        .filter(|block| block["type"] == "tool_result")
        .filter_map(|block| block["tool_use_id"].as_str())
    {
        command_finished(session, id);
    }
}

pub(crate) fn command_seen(session: &str, id: &str, text: &str, finished: bool) {
    let Some(tracker) = tracker_for(session) else {
        return;
    };
    let now = SystemTime::now();
    let mut observed = tracker.observed();
    if let Some(command) = observed.commands.iter_mut().find(|item| item.id == id) {
        command.text = text.to_string();
        if finished && command.finished.is_none() {
            command.finished = Some(now);
        }
        return;
    }
    if observed.commands.len() < MAX_OBSERVED_COMMANDS && command_can_write(text) {
        observed.commands.push(ObservedCommand {
            id: id.to_string(),
            text: text.to_string(),
            // A command first seen finished ran at some earlier point.
            started: if finished { tracker.started } else { now },
            finished: finished.then_some(now),
        });
    }
}

pub(crate) fn command_finished(session: &str, id: &str) {
    if let Some(tracker) = tracker_for(session) {
        let mut observed = tracker.observed();
        if let Some(command) = observed.commands.iter_mut().find(|item| item.id == id) {
            command.finished.get_or_insert_with(SystemTime::now);
        }
    }
}

/// A file tool of `session` wrote `path`: its own card has it, others must not.
pub(crate) fn path_written(session: &str, path: &str) {
    let Some(own) = tracker_for(session) else {
        return;
    };
    let absolute = own.root.join(path);
    if let Some(relative) = relative_path(&own.root, &absolute) {
        own.observed().reported.insert(relative);
    }
    note_foreign(Some(session), &absolute);
}

/// The user saved `path` in Gyro's editor, so no chat's command wrote it.
pub(crate) fn editor_saved(path: &Path) {
    note_foreign(None, path);
}

fn note_foreign(writer: Option<&str>, absolute: &Path) {
    let active: Vec<_> = trackers().values().cloned().collect();
    for tracker in active {
        if Some(tracker.session.as_str()) == writer {
            continue;
        }
        if let Some(relative) = relative_path(&tracker.root, absolute) {
            tracker.observed().foreign.insert(relative);
        }
    }
}

fn relative_path(root: &Path, absolute: &Path) -> Option<String> {
    let mut clean = PathBuf::new();
    for component in absolute.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                clean.pop();
            }
            other => clean.push(other),
        }
    }
    let relative = match clean.strip_prefix(root) {
        Ok(relative) => relative.to_path_buf(),
        // `/tmp` against `/private/tmp`: resolve the parent, never the file.
        Err(_) => {
            let parent = clean.parent()?.canonicalize().ok()?;
            parent
                .join(clean.file_name()?)
                .strip_prefix(root)
                .ok()?
                .to_path_buf()
        }
    };
    let text = relative.to_str()?;
    (!text.is_empty()).then(|| text.replace('\\', "/"))
}

/// Whether a command could write a file. Unknown programs can; only a line made
/// entirely of well-known readers, without a redirection, cannot.
fn command_can_write(command: &str) -> bool {
    const READERS: &[&str] = &[
        "cat", "cd", "cut", "diff", "du", "echo", "file", "grep", "head", "ls", "nl", "printf",
        "pwd", "rg", "sleep", "stat", "tail", "test", "tr", "true", "wc", "which",
    ];
    const GIT_READERS: &[&str] = &[
        "blame",
        "diff",
        "grep",
        "log",
        "ls-files",
        "rev-parse",
        "show",
        "status",
    ];
    // Redirections to another descriptor or to /dev/null write no file.
    let quiet = command
        .replace("2>&1", "")
        .replace("2>/dev/null", "")
        .replace(">/dev/null", "");
    if quiet.contains(['>', '`']) || quiet.contains("$(") {
        return true;
    }
    !quiet
        .split(['\n', ';', '|', '&'])
        .map(str::trim)
        .filter(|segment| !segment.is_empty())
        .all(|segment| {
            let mut words = segment.split_whitespace();
            let program = words.next().unwrap_or_default();
            let rest: Vec<&str> = words.collect();
            let program = program.rsplit('/').next().unwrap_or(program);
            match program {
                "sed" => {
                    // `sed -n 1,20p` reads. Any other form may carry `-i` or `w`.
                    rest.first() == Some(&"-n")
                        && !rest
                            .iter()
                            .any(|word| word.starts_with("-i") || word.starts_with("--in"))
                }
                "git" => {
                    rest.first().is_some_and(|verb| GIT_READERS.contains(verb))
                        && !rest.iter().any(|word| word.starts_with("--output"))
                }
                // `rg --pre` runs a program, but only to read its output.
                program => READERS.contains(&program),
            }
        })
}

/// Whether the command text names `path`, as a path or as a bare file name.
fn command_names(command: &str, root: &Path, path: &str) -> bool {
    let absolute = root.join(path);
    let name = path.rsplit('/').next().unwrap_or(path);
    [absolute.to_str().unwrap_or(path), path, name]
        .iter()
        .any(|needle| {
            command.match_indices(needle).any(|(index, _)| {
                let boundary = |character: Option<char>| {
                    character.is_none_or(|character| {
                        !character.is_alphanumeric() && !matches!(character, '_' | '-')
                    })
                };
                let after = &command[index + needle.len()..];
                boundary(command[..index].chars().next_back())
                    && boundary(after.chars().next())
                    // `app.ts` is not `app.ts.snap`, but may end a sentence.
                    && !(after.starts_with('.')
                        && after[1..].starts_with(|next: char| next.is_alphanumeric()))
            })
        })
}

/// The last time the entry was written or moved into place.
fn written_at(path: &Path) -> Option<SystemTime> {
    let metadata = fs::symlink_metadata(path).ok()?;
    let modified = metadata.modified().ok()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        // `mv` and `cp -p` keep an old modification time.
        let changed = SystemTime::UNIX_EPOCH
            + Duration::new(
                u64::try_from(metadata.ctime()).ok()?,
                u32::try_from(metadata.ctime_nsec()).ok()?,
            );
        Some(modified.max(changed))
    }
    #[cfg(not(unix))]
    Some(modified)
}

fn attributed(tracker: &Tracker, observed: &Observed, path: &str) -> bool {
    if observed.foreign.contains(path) {
        return false;
    }
    let written = written_at(&tracker.root.join(path));
    observed.commands.iter().any(|command| {
        let after_start = written.is_none_or(|at| at + CLOCK_SLACK >= command.started);
        if !after_start {
            return false;
        }
        if command_names(&command.text, &tracker.root, path) {
            return true;
        }
        // A deleted file has no time left to check against the command.
        !observed.shared
            && written.is_none_or(|at| {
                command
                    .finished
                    .is_none_or(|finished| at <= finished + CLOCK_SLACK)
            })
    })
}

fn changed_files(tracker: &Tracker, baseline: &Baseline) -> Vec<serde_json::Value> {
    // Taken, not borrowed: a save in the editor must not wait for Git below.
    let observed = std::mem::take(&mut *tracker.observed());
    if observed.commands.is_empty() {
        return Vec::new();
    }
    let root = &tracker.root;
    let deadline = Instant::now() + GIT_BUDGET;
    let Some((head, branch, dirty)) = read_status(root, deadline) else {
        return Vec::new();
    };
    let mut candidates: BTreeSet<String> = baseline.dirty.keys().cloned().collect();
    candidates.extend(dirty);
    // Work the turn committed is clean again. A branch switch is not an edit.
    if baseline.head != head && baseline.branch == branch {
        if let (Some(before), Some(after)) = (&baseline.head, &head) {
            candidates.extend(committed_paths(root, before, after, deadline));
        }
    }
    let mut files = Vec::new();
    for path in candidates {
        if files.len() == MAX_CHANGED_FILES {
            break;
        }
        if observed.reported.contains(&path) || !attributed(tracker, &observed, &path) {
            continue;
        }
        let after = read_content(&root.join(&path), MAX_MEASURED_FILE_BYTES);
        let before = match baseline.dirty.get(&path) {
            Some(content) => content.clone(),
            None => committed_content(root, baseline.head.as_deref(), &path, deadline),
        };
        let counts = match (&before, &after) {
            (Content::Missing, Content::Missing) => continue,
            (Content::Present { hash: old, .. }, Content::Present { hash: new, .. })
                if old == new =>
            {
                continue
            }
            // Not a regular file, such as a submodule.
            (_, Content::Unknown) => continue,
            // It was dirty before and its content then is not known.
            (Content::Unknown, _) if baseline.dirty.contains_key(&path) => continue,
            _ => line_counts(&before, &after, deadline),
        };
        files.push(serde_json::json!({
            "path": path,
            "additions": counts.map(|counts| counts.0),
            "deletions": counts.map(|counts| counts.1),
        }));
    }
    files
}

/// Missing measurements stay unknown; they are never reported as zero.
fn line_counts(before: &Content, after: &Content, deadline: Instant) -> Option<(usize, usize)> {
    fn text(content: &Content) -> Option<&[u8]> {
        match content {
            Content::Missing => Some(&[]),
            Content::Present { bytes, .. } => bytes.as_deref(),
            Content::Unknown => None,
        }
    }
    let (before, after) = (text(before)?, text(after)?);
    if before.len().max(after.len()) > MAX_IN_PROCESS_DIFF_BYTES {
        return git_line_counts(before, after, deadline);
    }
    Some(gyro_core::diff::changed_line_counts(before, after))
}

/// Compare two large texts with Git, outside the repository so that its
/// attributes and line-ending settings cannot change either side.
fn git_line_counts(before: &[u8], after: &[u8], deadline: Instant) -> Option<(usize, usize)> {
    let folder = tempfile::tempdir().ok()?;
    fs::write(folder.path().join("before"), before).ok()?;
    fs::write(folder.path().join("after"), after).ok()?;
    let mut command = git_command();
    command.current_dir(folder.path()).args([
        "-c",
        "core.autocrlf=false",
        "diff",
        "--no-index",
        "--no-ext-diff",
        "--no-textconv",
        "--numstat",
        "--",
        "before",
        "after",
    ]);
    // Git exits with 1 when the files differ, so the output decides. A stopped
    // diff prints nothing and stays unknown.
    let output = git_read::run(&command, deadline, 4 * 1024).ok()?;
    let mut fields = output.stdout.split('\t');
    Some((
        fields.next()?.trim().parse().ok()?,
        fields.next()?.trim().parse().ok()?,
    ))
}

fn read_baseline(root: &Path) -> Option<Baseline> {
    let (head, branch, paths) = read_status(root, Instant::now() + GIT_BUDGET)?;
    let mut remaining = MAX_SNAPSHOT_BYTES;
    let dirty = paths
        .into_iter()
        .map(|path| {
            let content = read_content(&root.join(&path), MAX_MEASURED_FILE_BYTES.min(remaining));
            if let Content::Present {
                bytes: Some(bytes), ..
            } = &content
            {
                remaining = remaining.saturating_sub(bytes.len() as u64);
            }
            (path, content)
        })
        .collect();
    Some(Baseline {
        head,
        branch,
        dirty,
    })
}

fn present(bytes: Vec<u8>) -> Content {
    Content::Present {
        hash: Sha256::digest(&bytes).into(),
        // Binary content has no lines, so keeping it would only use up memory.
        bytes: (!bytes.contains(&0)).then_some(bytes),
    }
}

/// Read one entry without following a link out of the workspace.
fn read_content(path: &Path, keep: u64) -> Content {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Content::Missing,
        Err(_) => return Content::Unknown,
    };
    if metadata.file_type().is_symlink() {
        return fs::read_link(path).map_or(Content::Unknown, |target| {
            present(target.as_os_str().as_encoded_bytes().to_vec())
        });
    }
    if !metadata.is_file() || metadata.len() > MAX_HASHED_FILE_BYTES {
        return Content::Unknown;
    }
    if metadata.len() <= keep {
        return fs::read(path).map_or(Content::Unknown, present);
    }
    let Ok(mut file) = fs::File::open(path) else {
        return Content::Unknown;
    };
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 64 * 1024];
    loop {
        match file.read(&mut buffer) {
            Ok(0) => break,
            Ok(count) => hasher.update(&buffer[..count]),
            Err(_) => return Content::Unknown,
        }
    }
    Content::Present {
        hash: hasher.finalize().into(),
        bytes: None,
    }
}

fn git(root: &Path, args: &[&str], deadline: Instant, limit: usize) -> Option<String> {
    let mut command = git_command();
    command.arg("-C").arg(root).args(args);
    let output = git_read::run(&command, deadline, limit).ok()?;
    (output.succeeded() && !output.stdout_truncated).then_some(output.stdout)
}

type Status = (Option<String>, Option<String>, Vec<String>);

fn read_status(root: &Path, deadline: Instant) -> Option<Status> {
    let (_, prefix) = git_read::discover_repository(root)?;
    let output = git(
        root,
        &[
            "status",
            "--porcelain=v2",
            "-z",
            "--branch",
            "--untracked-files=all",
            "--no-renames",
            "--",
            ".",
        ],
        deadline,
        4 * 1024 * 1024,
    )?;
    let (mut head, mut branch, mut paths) = (None, None, Vec::new());
    for record in output.split('\0') {
        if let Some(oid) = record.strip_prefix("# branch.oid ") {
            head = (oid != "(initial)").then(|| oid.to_string());
        } else if let Some(name) = record.strip_prefix("# branch.head ") {
            branch = Some(name.to_string());
        } else {
            // Fields before the path: 1 ordinary, u unmerged, ? untracked.
            let path = match record.as_bytes().first() {
                Some(b'1') => record.splitn(9, ' ').nth(8),
                Some(b'u') => record.splitn(11, ' ').nth(10),
                Some(b'?') => record.get(2..),
                _ => None,
            };
            paths.extend(path.and_then(|path| path.strip_prefix(&prefix).map(str::to_string)));
        }
    }
    Some((head, branch, paths))
}

fn committed_paths(root: &Path, before: &str, after: &str, deadline: Instant) -> Vec<String> {
    git(
        root,
        &[
            "diff",
            "--name-only",
            "--no-renames",
            "--relative",
            "-z",
            before,
            after,
            "--",
            ".",
        ],
        deadline,
        1024 * 1024,
    )
    .map(|output| {
        output
            .split('\0')
            .filter(|path| !path.is_empty())
            .map(str::to_string)
            .collect()
    })
    .unwrap_or_default()
}

/// The path at the turn's first commit. It was clean, so that was its content.
fn committed_content(root: &Path, head: Option<&str>, path: &str, deadline: Instant) -> Content {
    let Some(head) = head else {
        return Content::Missing;
    };
    let Some(listed) = git(
        root,
        &["--literal-pathspecs", "ls-tree", "-z", head, "--", path],
        deadline,
        64 * 1024,
    ) else {
        return Content::Unknown;
    };
    let Some(oid) = listed.split_whitespace().nth(2) else {
        return Content::Missing;
    };
    // `--filters` gives working-tree line endings, which is what is compared.
    let object = format!("--path={path}");
    match git(
        root,
        &["cat-file", "--filters", &object, oid],
        deadline,
        MAX_MEASURED_FILE_BYTES as usize,
    ) {
        // Output is decoded as text, so a binary blob cannot be compared here.
        Some(text) if !text.contains(['\0', char::REPLACEMENT_CHARACTER]) => {
            present(text.into_bytes())
        }
        _ => Content::Unknown,
    }
}

#[cfg(test)]
mod tests;

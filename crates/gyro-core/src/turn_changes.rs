//! The lines a turn changed, counted once per file.
//!
//! Every applied edit is measured against the content it replaced, so several
//! edits of one file add up to more than the file actually changed: write a
//! 300-line file, then rewrite two of those lines, and the receipts claim 302
//! added and 2 removed while the turn moved one line. The turn's real count is
//! the path as the turn found it against the path as it stands after its last
//! edit, and that is what this ledger keeps.
//!
//! The base is the content read before the turn's *first* edit of that path —
//! the same read the edit used to check its own hash — so nothing is written to
//! disk and nothing is guessed from the shared working tree.
//!
//! The promise is one-sided: a net this ledger returns is never larger than the
//! turn's change. A base it cannot vouch for is never replaced by the content a
//! later edit happens to find, because that content is where some edit started,
//! not where the turn did.
//!
//! This is a cache, so it is bounded. Bases for a turn that has gone quiet
//! expire, and a full ledger drops the least recently edited turn. Either way
//! the key is remembered as forgotten, so a base is not re-adopted while the
//! turn may still be edited.
//!
//! Bounded is not the same as lost. The store keeps what every applied edit
//! replaced, so the turn's own first write of a path is still on disk when this
//! ledger no longer holds its base: the app restarted mid-turn, the base
//! outlived its life, the ceilings made room. `turn_net_counts_with_recovery` asks
//! for that record — once per path and turn, and only while the path has no
//! base — and adopts it, because what the first write replaced is where the turn
//! started. A path the turn created began empty, and the proposal it came from
//! says so. Only when the record cannot say where the turn began — no write was
//! kept, or a restore point nobody wrote down — does the path keep its per-edit
//! counts and its receipt carry no net. Understating a file is honest; passing
//! one edit's share off as the turn's net is not.

use crate::sessions::MutationProposal;
use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};
use uuid::Uuid;

/// One turn can touch hundreds of files. Past this many the ledger forgets the
/// turn that has gone longest without an edit, so a long session cannot grow it
/// without bound.
const MAX_TRACKED_PATHS: usize = 512;

/// Bases are whole files. Thirty-two megabytes is more than one turn's counts
/// are worth, and this second ceiling keeps them there even when every file is
/// small enough to be tracked on its own.
const MAX_TRACKED_BYTES: usize = 32 * 1024 * 1024;

/// A base is only useful while its turn can still be edited. A turn that ends
/// without a stop — a finished run, a closed chat, a crash — leaves its bases
/// behind, and this is how long they are kept after their last use.
const BASE_TTL: Duration = Duration::from_secs(30 * 60);

/// Paths whose base this process dropped and must not measure again. A note
/// costs a key and no bytes, and no more are kept than the ledger can track at
/// once: past that the oldest goes, so a very long run can still shrink.
const MAX_FORGOTTEN: usize = MAX_TRACKED_PATHS;

/// A file this size or larger keeps its per-edit counts: pinning megabytes per
/// path for a number nobody reads at that size is not worth it.
pub(crate) const MAX_BASE_BYTES: usize = 2 * 1024 * 1024;

#[derive(Clone, PartialEq, Eq, Hash)]
struct TurnPath {
    session: Uuid,
    turn: Uuid,
    path: String,
}

struct Entry {
    /// What the path held before the turn's first edit. `None` means the first
    /// edit could not be measured from here, so no net is claimed for the path.
    base: Option<Arc<[u8]>>,
    /// When this path was last written or read, for both ceilings.
    at: Instant,
    /// The store was asked where this path started and could not say. Asking
    /// again for the same path in the same turn would repeat the same read.
    settled: bool,
}

/// What a path held before this turn touched it.
enum Baseline<'a> {
    /// The content the write replaced. A file the turn created is an empty
    /// slice: it began as nothing.
    Content(&'a [u8]),
    /// The write recorded no restore content, so the path cannot be measured.
    Unmeasured,
}

#[derive(Default)]
struct Ledger {
    entries: HashMap<TurnPath, Entry>,
    /// Keys this process measured and then dropped. A key here still belongs to
    /// a turn that may be edited, so a new base is refused for it.
    forgotten: VecDeque<TurnPath>,
    bytes: usize,
}

impl Ledger {
    /// The turn's starting content for a path, if it is still known. Reading
    /// counts as use: a turn that keeps editing keeps its bases.
    fn base_for(&mut self, key: &TurnPath) -> Option<Arc<[u8]>> {
        let entry = self.entries.get_mut(key)?;
        entry.at = Instant::now();
        entry.base.clone()
    }

    fn remember(&mut self, key: TurnPath, before: Baseline<'_>, now: Instant) {
        if self.entries.contains_key(&key) {
            return;
        }
        // Measured once and dropped since: the edit in hand replaces content
        // this turn already changed, so it is not where the turn started.
        if self.forgotten.contains(&key) {
            self.forgotten.retain(|forgotten| *forgotten != key);
            self.prune(now);
            self.make_room(&key, 0);
            self.entries.insert(
                key,
                Entry {
                    base: None,
                    at: now,
                    settled: false,
                },
            );
            return;
        }
        let base: Option<Arc<[u8]>> = match before {
            Baseline::Content(bytes) if bytes.len() >= MAX_BASE_BYTES => None,
            Baseline::Content(bytes) => Some(Arc::from(bytes)),
            Baseline::Unmeasured => None,
        };
        let incoming = base.as_ref().map_or(0, |bytes| bytes.len());
        self.prune(now);
        self.make_room(&key, incoming);
        self.bytes = self.bytes.saturating_add(incoming);
        self.entries.insert(
            key,
            Entry {
                base,
                at: now,
                settled: false,
            },
        );
    }

    /// Adopt a base rebuilt from the turn's own record of where it started.
    ///
    /// `remember` refuses a new base once this process dropped one, because what
    /// a later edit replaces is not where the turn began. A recovered base is
    /// the exception that proves the rule: it is that beginning, read back from
    /// the edit this turn wrote first. It takes the place of the marker a
    /// dropped base left behind, and of an entry that never had anything to
    /// measure from. Content too large to track keeps the per-edit counts and
    /// answers `None`.
    fn adopt(&mut self, key: &TurnPath, base: Vec<u8>, now: Instant) -> Option<Arc<[u8]>> {
        if base.len() >= MAX_BASE_BYTES {
            return None;
        }
        self.forgotten.retain(|forgotten| forgotten != key);
        self.remove(key);
        self.prune(now);
        self.make_room(key, base.len());
        let base: Arc<[u8]> = Arc::from(base);
        self.bytes = self.bytes.saturating_add(base.len());
        self.entries.insert(
            key.clone(),
            Entry {
                base: Some(base.clone()),
                at: now,
                settled: false,
            },
        );
        Some(base)
    }

    /// Note that the store was asked where this path started and could not say,
    /// so later edits of it in this turn abstain without paying for the read
    /// again. A path whose base is already known is left alone.
    fn settle(&mut self, key: &TurnPath, now: Instant) {
        if let Some(entry) = self.entries.get_mut(key) {
            // A base may have been adopted while the store was being asked, and
            // a measured base wins over a missing one.
            if entry.base.is_none() {
                entry.at = now;
                entry.settled = true;
            }
            return;
        }
        self.prune(now);
        self.make_room(key, 0);
        self.entries.insert(
            key.clone(),
            Entry {
                base: None,
                at: now,
                settled: true,
            },
        );
    }

    /// Whether this turn already gave up on measuring this path.
    fn settled(&self, key: &TurnPath) -> bool {
        self.entries
            .get(key)
            .is_some_and(|entry| entry.settled && entry.base.is_none())
    }

    /// Drop a turn for good: its edits can no longer arrive, so no marker is
    /// owed. Any marker it left from an earlier eviction goes too.
    fn forget(&mut self, session: Uuid, turn: Uuid) {
        for key in self.keys_for(session, turn) {
            self.remove(&key);
        }
        self.forgotten
            .retain(|key| key.session != session || key.turn != turn);
    }

    /// Drop a turn the ceiling needs room from. Its edits may still be coming,
    /// so every path keeps a marker instead of a fresh start.
    fn evict_turn(&mut self, session: Uuid, turn: Uuid) {
        for key in self.keys_for(session, turn) {
            self.forget_path(&key);
        }
    }

    fn keys_for(&self, session: Uuid, turn: Uuid) -> Vec<TurnPath> {
        self.entries
            .keys()
            .filter(|key| key.session == session && key.turn == turn)
            .cloned()
            .collect()
    }

    /// Drop a base and leave a marker behind. The path was measured once, and
    /// nothing may adopt a new base for it in this turn afterwards.
    fn forget_path(&mut self, key: &TurnPath) {
        if self.entries.contains_key(key)
            && !self.forgotten.iter().any(|forgotten| forgotten == key)
        {
            if self.forgotten.len() >= MAX_FORGOTTEN {
                self.forgotten.pop_front();
            }
            self.forgotten.push_back(key.clone());
        }
        self.remove(key);
    }

    fn prune(&mut self, now: Instant) {
        let stale: Vec<TurnPath> = self
            .entries
            .iter()
            .filter(|(_, entry)| now.saturating_duration_since(entry.at) >= BASE_TTL)
            .map(|(key, _)| key.clone())
            .collect();
        for key in stale {
            self.forget_path(&key);
        }
    }

    /// Keep both ceilings by dropping the least recently edited turn, never
    /// the one being written. Only when that turn is all that is left does it
    /// give up its own oldest paths.
    fn make_room(&mut self, keep: &TurnPath, incoming: usize) {
        while self.entries.len() >= MAX_TRACKED_PATHS
            || self.bytes.saturating_add(incoming) > MAX_TRACKED_BYTES
        {
            if self.forget_oldest_turn(keep) {
                continue;
            }
            let Some(oldest) = self
                .entries
                .iter()
                .filter(|(key, _)| **key != *keep)
                .min_by_key(|(_, entry)| entry.at)
                .map(|(key, _)| key.clone())
            else {
                return;
            };
            self.forget_path(&oldest);
        }
    }

    fn forget_oldest_turn(&mut self, keep: &TurnPath) -> bool {
        let Some((session, turn)) = self
            .entries
            .iter()
            .filter(|(key, _)| key.session != keep.session || key.turn != keep.turn)
            .min_by_key(|(_, entry)| entry.at)
            .map(|(key, _)| (key.session, key.turn))
        else {
            return false;
        };
        self.evict_turn(session, turn);
        true
    }

    fn remove(&mut self, key: &TurnPath) {
        if let Some(entry) = self.entries.remove(key) {
            self.bytes = self
                .bytes
                .saturating_sub(entry.base.map_or(0, |bytes| bytes.len()));
        }
    }
}

fn ledger() -> &'static Mutex<Ledger> {
    static LEDGER: OnceLock<Mutex<Ledger>> = OnceLock::new();
    LEDGER.get_or_init(|| Mutex::new(Ledger::default()))
}

/// A panic elsewhere must not cost the process its counts: a poisoned ledger is
/// recovered, not abandoned.
fn lock_ledger() -> MutexGuard<'static, Ledger> {
    ledger()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// The turn a proposal belongs to, with the path written the way the diff tools
/// expect to compare it.
fn turn_path(session: Uuid, turn: Uuid, path: &str) -> TurnPath {
    TurnPath {
        session,
        turn,
        path: normalized_path(path),
    }
}

/// A path written the way the ledger and the diff tools compare it. The store
/// keeps paths exactly as written, so a recovered base is matched with this.
pub(crate) fn normalized_path(path: &str) -> String {
    let trimmed = path.trim();
    trimmed
        .strip_prefix("./")
        .unwrap_or(trimmed)
        .replace('\\', "/")
}

/// Remember what the path held before this edit — the first time this turn
/// touches it only. Later edits leave the baseline alone.
///
/// `before` is `None` when the write recorded no restore content, and the inner
/// `None` is a file this turn created: it began as nothing.
pub fn remember_base(proposal: &MutationProposal, before: Option<Option<&[u8]>>) {
    let Some(turn) = proposal.turn_id else {
        return;
    };
    let baseline = match before {
        Some(Some(bytes)) => Baseline::Content(bytes),
        Some(None) => Baseline::Content(&[]),
        None => Baseline::Unmeasured,
    };
    lock_ledger().remember(
        turn_path(proposal.session_id, turn, &proposal.path),
        baseline,
        Instant::now(),
    );
}

/// Remember a path's starting content for a turn that carries both ids. A
/// provider approval measures its files the same way an edit does, from the
/// content the write replaced; `None` means the backup could not be read, and
/// the path keeps its per-edit counts from then on.
pub(crate) fn remember_base_for(session: Uuid, turn: Uuid, path: &str, before: Option<&[u8]>) {
    lock_ledger().remember(
        turn_path(session, turn, path),
        before.map_or(Baseline::Unmeasured, Baseline::Content),
        Instant::now(),
    );
}

/// Lines this path changed across the whole turn: the turn's first content
/// against the content the turn left. `None` when either side is unknown, so a
/// caller never presents a per-edit number as the turn's net.
pub fn turn_net_counts(proposal: &MutationProposal) -> Option<(usize, usize)> {
    let turn = proposal.turn_id?;
    turn_net_counts_for(
        proposal.session_id,
        turn,
        &proposal.path,
        proposal.content.as_bytes(),
    )
}

/// The same net for a writer that is not a mutation proposal.
pub(crate) fn turn_net_counts_for(
    session: Uuid,
    turn: Uuid,
    path: &str,
    content: &[u8],
) -> Option<(usize, usize)> {
    let base = lock_ledger().base_for(&turn_path(session, turn, path))?;
    Some(crate::diff::changed_line_counts(&base, content))
}

/// The turn's net for a proposal, asking `recover` for a base this process lost.
pub(crate) fn turn_net_counts_with_recovery(
    proposal: &MutationProposal,
    recover: impl FnOnce() -> Option<Vec<u8>>,
) -> Option<(usize, usize)> {
    let turn = proposal.turn_id?;
    turn_net_counts_for_with_recovery(
        proposal.session_id,
        turn,
        &proposal.path,
        proposal.content.as_bytes(),
        recover,
    )
}

/// The same net, with a base this process no longer holds rebuilt on demand.
///
/// `recover` is asked only when the ledger has nothing to measure from, and only
/// once per path per turn: it answers with the content the turn's *first* write
/// of the path replaced, or `None` when the turn's own records cannot say. That
/// content is exactly what the ledger keeps when it sees the first write, so
/// adopting it cannot make a net larger than the turn's change. The answer is
/// kept, so this turn's later edits of the path do not pay for the read again.
pub(crate) fn turn_net_counts_for_with_recovery(
    session: Uuid,
    turn: Uuid,
    path: &str,
    content: &[u8],
    recover: impl FnOnce() -> Option<Vec<u8>>,
) -> Option<(usize, usize)> {
    let key = turn_path(session, turn, path);
    {
        let mut ledger = lock_ledger();
        if let Some(base) = ledger.base_for(&key) {
            return Some(crate::diff::changed_line_counts(&base, content));
        }
        if ledger.settled(&key) {
            return None;
        }
    }
    // The lookup runs outside the lock: it may read the store, and no edit of
    // another path should wait on the ledger for it.
    match recover() {
        Some(base) => match lock_ledger().adopt(&key, base, Instant::now()) {
            Some(base) => Some(crate::diff::changed_line_counts(&base, content)),
            None => {
                lock_ledger().settle(&key, Instant::now());
                None
            }
        },
        None => {
            lock_ledger().settle(&key, Instant::now());
            None
        }
    }
}

/// Forget a turn's bases once its edit cards can no longer be applied.
pub fn forget_turn(session: Uuid, turn: Uuid) {
    lock_ledger().forget(session, turn);
}

/// The ledger is process state shared by every test in this crate, so the ones
/// that assert on counts take turns: a ceiling test would otherwise evict a
/// test's entry between its write and its read.
#[cfg(test)]
pub(crate) fn test_guard() -> MutexGuard<'static, ()> {
    static LOCK: Mutex<()> = Mutex::new(());
    LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sessions::{MutationProposalOperation, MutationProposalStatus};
    use chrono::Utc;
    use std::cell::Cell;
    use std::path::PathBuf;

    /// The ledger is process-wide state, so the tests that measure its ceilings
    /// take turns instead of evicting each other's entries.
    fn serial() -> MutexGuard<'static, ()> {
        test_guard()
    }

    fn proposal(turn: Option<Uuid>, path: &str, content: &str) -> MutationProposal {
        MutationProposal {
            id: Uuid::new_v4(),
            session_id: Uuid::new_v4(),
            turn_id: turn,
            workspace_path: PathBuf::from("/tmp"),
            path: path.to_string(),
            operation: MutationProposalOperation::Update,
            content: content.to_string(),
            expected_hash: None,
            base_exists: true,
            status: MutationProposalStatus::Applied,
            error: None,
            created_at: Utc::now(),
            updated_at: Utc::now(),
        }
    }

    #[test]
    fn a_second_edit_is_measured_against_the_turns_start() {
        let _serial = serial();
        let turn = Uuid::new_v4();
        let first = proposal(Some(turn), "src/app.ts", "a\nb\n");
        remember_base(&first, Some(Some(b"")));
        assert_eq!(turn_net_counts(&first), Some((2, 0)));

        let mut second = first.clone();
        second.content = "a\nb\nc\n".to_string();
        // The baseline stays the turn's start, so the turn reads +3 rather than
        // the +1 this edit added on its own.
        remember_base(&second, Some(Some(b"a\nb\n")));
        assert_eq!(turn_net_counts(&second), Some((3, 0)));
    }

    #[test]
    fn a_replaced_line_is_one_added_and_one_removed() {
        let _serial = serial();
        let turn = Uuid::new_v4();
        let edit = proposal(Some(turn), "src/app.ts", "a\nB\nc\n");
        remember_base(&edit, Some(Some(b"a\nb\nc\n")));
        assert_eq!(turn_net_counts(&edit), Some((1, 1)));
    }

    #[test]
    fn a_created_file_counts_all_of_its_lines_once() {
        let _serial = serial();
        let turn = Uuid::new_v4();
        let created = proposal(Some(turn), "src/new.ts", "one\ntwo\n");
        remember_base(&created, Some(None));
        assert_eq!(turn_net_counts(&created), Some((2, 0)));

        let mut rewritten = created.clone();
        rewritten.content = "one\ntwo\nthree\n".to_string();
        remember_base(&rewritten, Some(Some(b"one\ntwo\n")));
        assert_eq!(turn_net_counts(&rewritten), Some((3, 0)));
    }

    #[test]
    fn an_unrecorded_or_turnless_edit_claims_no_net() {
        let _serial = serial();
        let turn = Uuid::new_v4();
        let edit = proposal(Some(turn), "src/app.ts", "a\n");
        assert_eq!(turn_net_counts(&edit), None, "nothing was remembered");

        let outside = proposal(None, "src/app.ts", "a\n");
        remember_base(&outside, Some(Some(b"")));
        assert_eq!(turn_net_counts(&outside), None);
    }

    #[test]
    fn paths_are_compared_without_a_leading_dot() {
        let _serial = serial();
        let turn = Uuid::new_v4();
        let first = proposal(Some(turn), "./src/app.ts", "a\nb\n");
        remember_base(&first, Some(Some(b"")));
        let mut second = first.clone();
        second.path = "src/app.ts".to_string();
        assert_eq!(turn_net_counts(&second), Some((2, 0)));

        forget_turn(first.session_id, turn);
        assert_eq!(turn_net_counts(&second), None);
    }

    #[test]
    fn a_restarted_turn_is_measured_from_what_it_recorded() {
        let _serial = serial();
        let session = Uuid::new_v4();
        let turn = Uuid::new_v4();
        remember_base_for(session, turn, "src/app.ts", Some(b"a\nb\n"));
        // The restart: this process keeps nothing of the turn it was editing.
        forget_turn(session, turn);

        let lookups = Cell::new(0);
        let recover = || {
            lookups.set(lookups.get() + 1);
            Some(b"a\nb\n".to_vec())
        };
        assert_eq!(
            turn_net_counts_for_with_recovery(session, turn, "src/app.ts", b"a\nb\nc\n", recover),
            Some((1, 0)),
            "the turn's own first write says where it started"
        );

        // The recovered base is kept, so the next edit reads from the turn's
        // start without paying for the lookup again.
        assert_eq!(
            turn_net_counts_for_with_recovery(session, turn, "src/app.ts", b"a\nb\nc\nd\n", || {
                panic!("a recovered base is not looked for twice")
            }),
            Some((2, 0))
        );
        assert_eq!(lookups.get(), 1);

        forget_turn(session, turn);
    }

    #[test]
    fn an_evicted_base_is_rebuilt_from_the_record_not_from_a_later_edit() {
        let _serial = serial();
        let session = Uuid::new_v4();
        let turn = Uuid::new_v4();
        remember_base_for(session, turn, "src/app.ts", Some(b"a\n"));

        // Another turn fills the ledger past its ceiling, so the oldest turn —
        // this one — is dropped and its path keeps a marker.
        let later = Uuid::new_v4();
        for index in 0..MAX_TRACKED_PATHS {
            let path = format!("src/file{index}.ts");
            remember_base_for(session, later, &path, Some(b"x\n"));
        }
        remember_base_for(session, turn, "src/app.ts", Some(b"a\nb\n"));
        assert_eq!(
            turn_net_counts_for(session, turn, "src/app.ts", b"a\nb\nc\n"),
            None,
            "a dropped base is not re-adopted from a later edit"
        );

        assert_eq!(
            turn_net_counts_for_with_recovery(session, turn, "src/app.ts", b"a\nb\nc\n", || {
                Some(b"a\n".to_vec())
            }),
            Some((2, 0)),
            "what the turn recorded of its first write is where it started"
        );

        forget_turn(session, later);
        forget_turn(session, turn);
    }

    #[test]
    fn a_lookup_that_cannot_find_the_start_is_not_repeated() {
        let _serial = serial();
        let session = Uuid::new_v4();
        let turn = Uuid::new_v4();

        let lookups = Cell::new(0);
        let mut ask = || {
            lookups.set(lookups.get() + 1);
            None
        };
        assert_eq!(
            turn_net_counts_for_with_recovery(session, turn, "src/app.ts", b"a\n", &mut ask),
            None
        );
        // A path the store cannot place keeps its per-edit counts for the rest
        // of the turn instead of asking again on every edit.
        assert_eq!(
            turn_net_counts_for_with_recovery(session, turn, "src/app.ts", b"a\nb\n", || {
                panic!("an answered path is not asked again")
            }),
            None
        );
        assert_eq!(lookups.get(), 1);

        forget_turn(session, turn);
    }

    #[test]
    fn a_provider_approval_measures_the_same_net_as_an_edit() {
        let _serial = serial();
        let session = Uuid::new_v4();
        let turn = Uuid::new_v4();
        remember_base_for(session, turn, "src/app.ts", Some(b"a\nb\n"));
        assert_eq!(
            turn_net_counts_for(session, turn, "src/app.ts", b"a\nb\nc\n"),
            Some((1, 0))
        );
        // A second approval of the same file in the same turn keeps the turn's
        // first content, so the net never adds the first approval back in: this
        // approval changed one line, the turn has changed two.
        remember_base_for(session, turn, "src/app.ts", Some(b"a\nb\nc\n"));
        assert_eq!(
            turn_net_counts_for(session, turn, "src/app.ts", b"a\nb\nc\nd\n"),
            Some((2, 0))
        );
    }

    #[test]
    fn a_base_that_was_dropped_is_not_re_adopted() {
        let mut ledger = Ledger::default();
        let key = turn_path(Uuid::nil(), Uuid::nil(), "src/app.ts");
        let now = Instant::now();
        ledger.remember(key.clone(), Baseline::Content(b"one\n"), now);

        // The turn goes quiet past the base's life. The next edit must not
        // treat the content it replaces as the turn's start, or it would pass
        // one edit's share off as the whole turn's change.
        ledger.prune(now + BASE_TTL * 2);
        assert!(
            ledger.forgotten.iter().any(|forgotten| *forgotten == key),
            "the key is remembered as forgotten, which is what refuses a new base"
        );
        assert_eq!(ledger.base_for(&key), None);

        ledger.remember(key.clone(), Baseline::Content(b"one\ntwo\n"), now);
        assert_eq!(ledger.base_for(&key), None, "a dropped base stays dropped");
    }

    #[test]
    fn an_evicted_turn_leaves_a_marker_on_every_path() {
        let mut ledger = Ledger::default();
        let session = Uuid::new_v4();
        let turn = Uuid::new_v4();
        let key = turn_path(session, turn, "src/app.ts");
        ledger.remember(key.clone(), Baseline::Content(b"one\n"), Instant::now());

        ledger.evict_turn(session, turn);
        assert!(ledger.forgotten.iter().any(|forgotten| *forgotten == key));

        ledger.remember(
            key.clone(),
            Baseline::Content(b"one\ntwo\n"),
            Instant::now(),
        );
        assert_eq!(
            ledger.base_for(&key),
            None,
            "an evicted base is not replaced by the next edit"
        );
    }

    #[test]
    fn a_finished_turn_keeps_no_marker() {
        let mut ledger = Ledger::default();
        let session = Uuid::new_v4();
        let turn = Uuid::new_v4();
        let key = turn_path(session, turn, "src/app.ts");
        ledger.remember(key.clone(), Baseline::Content(b"one\n"), Instant::now());
        ledger.evict_turn(session, turn);
        ledger.forget(session, turn);
        assert!(
            ledger.forgotten.is_empty(),
            "a stopped turn cannot edit again"
        );
    }

    #[test]
    fn an_unmeasured_base_keeps_the_path_unmeasured() {
        let _serial = serial();
        let session = Uuid::new_v4();
        let turn = Uuid::new_v4();
        // The backup could not be read, so this write proves the turn touched
        // the path but not where it started. A later approval must not fill
        // that in with the content it replaces.
        remember_base_for(session, turn, "src/app.ts", None);
        remember_base_for(session, turn, "src/app.ts", Some(b"a\n"));
        assert_eq!(
            turn_net_counts_for(session, turn, "src/app.ts", b"a\nb\n"),
            None
        );
        forget_turn(session, turn);
    }

    #[test]
    fn an_idle_turn_expires_instead_of_growing_forever() {
        let _serial = serial();
        let session = Uuid::new_v4();
        let turn = Uuid::new_v4();
        remember_base_for(session, turn, "src/app.ts", Some(b"a\n"));
        lock_ledger().prune(Instant::now() + BASE_TTL + Duration::from_secs(1));
        assert_eq!(
            turn_net_counts_for(session, turn, "src/app.ts", b"a\nb\n"),
            None
        );
    }

    #[test]
    fn a_full_ledger_keeps_the_turn_being_written() {
        let _serial = serial();
        let session = Uuid::new_v4();
        let turn = Uuid::new_v4();
        for index in 0..(MAX_TRACKED_PATHS + 8) {
            let path = format!("src/file-{index}.ts");
            remember_base_for(session, turn, &path, Some(b"a\n"));
        }
        let last = format!("src/file-{}.ts", MAX_TRACKED_PATHS + 7);
        assert_eq!(
            turn_net_counts_for(session, turn, &last, b"a\nb\n"),
            Some((1, 0)),
            "the newest path still measures"
        );
        {
            let ledger = lock_ledger();
            assert!(ledger.entries.len() <= MAX_TRACKED_PATHS);
        }
        forget_turn(session, turn);
    }

    #[test]
    fn a_large_turn_stays_under_the_byte_ceiling() {
        let _serial = serial();
        let session = Uuid::new_v4();
        let turn = Uuid::new_v4();
        let chunk = vec![b'a'; MAX_BASE_BYTES / 2];
        for index in 0..(MAX_TRACKED_BYTES / chunk.len() + 4) {
            let path = format!("src/big-{index}.ts");
            remember_base_for(session, turn, &path, Some(&chunk));
        }
        let ledger = lock_ledger();
        assert!(
            ledger.bytes <= MAX_TRACKED_BYTES,
            "kept {} bytes of bases",
            ledger.bytes
        );
        drop(ledger);
        forget_turn(session, turn);
    }

    #[test]
    fn a_panic_while_held_does_not_take_the_ledger_with_it() {
        let _serial = serial();
        let previous = std::panic::take_hook();
        std::panic::set_hook(Box::new(|_| {}));
        let panicked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _held = lock_ledger();
            panic!("holder panicked");
        }));
        std::panic::set_hook(previous);
        assert!(panicked.is_err(), "the holder really panicked");

        // The lock is poisoned now; counting still works.
        let turn = Uuid::new_v4();
        let edit = proposal(Some(turn), "src/app.ts", "a\n");
        remember_base(&edit, Some(Some(b"")));
        assert_eq!(turn_net_counts(&edit), Some((1, 0)));
    }
}

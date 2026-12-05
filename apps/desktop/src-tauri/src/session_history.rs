//! Bounded display-history pages and refresh reads, including approval recovery.
use crate::{
    app::limits::MAX_DESKTOP_SESSION_EVENTS_READ,
    stores::{open_store, parse_uuid, to_string},
};
use gyro_core::mutation_approval_payload;
use gyro_core::{measure_proposal_line_counts, SessionEvent, SessionEventKind, SessionStore};
use serde::Serialize;
use std::collections::HashSet;
use uuid::Uuid;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SessionEventsReadResult {
    pub(super) events: Vec<SessionEvent>,
    /// Durable goal, plan, and submitted-mode events outside the recent window.
    pub(super) context_events: Vec<SessionEvent>,
    /// True when older events exist before the returned window.
    pub(super) has_more_before: bool,
    pub(super) revision: Option<String>,
    pub(super) unchanged: bool,
    /// Incomplete answer text still held for a reload. Not part of the log.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(super) live_partials: Vec<SessionEvent>,
}

pub(super) fn read_session_events_blocking(
    session_id: String,
    before_event_id: Option<String>,
    limit: Option<usize>,
    full_history: bool,
    known_revision: Option<String>,
) -> Result<SessionEventsReadResult, String> {
    let store = open_store()?;
    let session_id = parse_uuid(&session_id)?;
    let page_limit = limit
        .unwrap_or(MAX_DESKTOP_SESSION_EVENTS_READ)
        .clamp(1, MAX_DESKTOP_SESSION_EVENTS_READ);
    if let Some(before_event_id) = before_event_id {
        let before = parse_uuid(&before_event_id)?;
        let mut page = store
            .read_events_before(session_id, before, page_limit)
            .map_err(to_string)?;
        // Older pages can still hold a pending edit. Measure it the same way
        // the recent page does, and only in memory.
        annotate_pending_line_counts(&store, &mut page.events);
        return Ok(SessionEventsReadResult {
            events: page.events,
            context_events: Vec::new(),
            has_more_before: page.has_more_before,
            revision: None,
            unchanged: false,
            live_partials: Vec::new(),
        });
    }
    read_session_events_with_revision(
        &store,
        session_id,
        page_limit,
        full_history,
        known_revision.as_deref(),
    )
    .map_err(to_string)
}

fn read_session_events_with_revision(
    store: &SessionStore,
    session_id: Uuid,
    page_limit: usize,
    full_history: bool,
    known_revision: Option<&str>,
) -> anyhow::Result<SessionEventsReadResult> {
    // A run that died leaves its turn `running` and its text only in the
    // checkpoint, so this chat keeps showing an answer that stops mid-way with
    // nothing saying so. Recovery used to wait for the next launch; a read is
    // the moment that stale state becomes visible, so settle it before the page
    // is built — the repaired events belong to the answer being returned.
    // Cheap on a healthy chat: one indexed lookup that finds no running turn.
    if let Err(error) =
        crate::providers::session_lifecycle::reconcile_chat_interrupted_turns(store, session_id)
    {
        eprintln!("could not settle an interrupted provider turn: {error}");
    }
    let before = store.transcript_revision(session_id)?;
    if !full_history
        && known_revision == Some(before.as_str())
        && store
            .list_unsurfaced_pending_mutation_proposals(session_id)?
            .is_empty()
    {
        return Ok(SessionEventsReadResult {
            events: Vec::new(),
            context_events: Vec::new(),
            has_more_before: false,
            revision: Some(before),
            unchanged: true,
            live_partials: Vec::new(),
        });
    }
    // Legacy full_history callers force a fresh page, never an unbounded
    // transcript allocation. Older events remain accessible by cursor.
    let mut result = read_session_events_from_store(store, session_id, page_limit)?;
    // Never certify an append that arrived after our transcript snapshot.
    if store.transcript_revision(session_id)? == before {
        result.revision = Some(before);
    }
    Ok(result)
}

fn read_session_events_from_store(
    store: &SessionStore,
    session_id: Uuid,
    max_recent_events: usize,
) -> anyhow::Result<SessionEventsReadResult> {
    // Read context first so a concurrent append can only land in the newer
    // transcript snapshot; context events then always precede its tail.
    let context_events = store.read_context_events(session_id)?;
    let mut events = store.read_recent_events(session_id, max_recent_events)?;
    // The tail path re-inserts session-created, so a full page of "content"
    // events still means older history may exist even when the returned length
    // equals the limit after that insert.
    let content_events = events
        .iter()
        .filter(|event| event.kind != SessionEventKind::SessionCreated)
        .count();
    let has_more_before = content_events >= max_recent_events;
    recover_pending_approvals(store, session_id, &mut events)?;
    annotate_pending_line_counts(store, &mut events);
    let live_partials = store.live_partial_events(session_id)?;
    Ok(SessionEventsReadResult {
        events,
        context_events,
        has_more_before,
        revision: None,
        unchanged: false,
        live_partials,
    })
}

fn recover_pending_approvals(
    store: &SessionStore,
    session_id: Uuid,
    events: &mut Vec<SessionEvent>,
) -> anyhow::Result<()> {
    let pending = store.list_unsurfaced_pending_mutation_proposals(session_id)?;
    if pending.is_empty() {
        return Ok(());
    }
    let represented_proposals = events
        .iter()
        .filter_map(event_mutation_proposal_id)
        .collect::<HashSet<_>>();
    // Only surface proposals that have never been written into the event log.
    // Long sessions can age approval events out of the recent window; without
    // this gate every reopen would re-append the same pending approvals.
    for proposal in pending {
        if represented_proposals.contains(&proposal.id) {
            let _ = store.mark_mutation_proposal_surfaced(proposal.id);
            continue;
        }
        let recovered = store.append_event_with_turn_id(
            session_id,
            SessionEventKind::ApprovalRequested,
            format!("Review changes to {}", proposal.path),
            mutation_approval_payload(&proposal, None),
            proposal.turn_id,
        )?;
        let _ = store.mark_mutation_proposal_surfaced(proposal.id);
        events.push(recovered);
    }
    Ok(())
}

/// Fill line counts onto pending approvals that were stored before measurement.
///
/// The numbers stay on the in-memory page. A proposal whose base has moved is
/// left unmeasured rather than labeled with another chat's working tree.
fn annotate_pending_line_counts(store: &SessionStore, events: &mut [SessionEvent]) {
    for event in events {
        if event.kind != SessionEventKind::ApprovalRequested {
            continue;
        }
        let Some(proposal_id) = pending_unmeasured_proposal_id(&event.payload) else {
            continue;
        };
        let Ok(Some(proposal)) = store.get_mutation_proposal(proposal_id) else {
            continue;
        };
        let Some((additions, deletions)) = measure_proposal_line_counts(&proposal) else {
            continue;
        };
        let Some(object) = event.payload.as_object_mut() else {
            continue;
        };
        object.insert(
            "fileChanges".into(),
            serde_json::json!([{
                "path": proposal.path,
                "additions": additions,
                "deletions": deletions,
            }]),
        );
    }
}

fn pending_unmeasured_proposal_id(payload: &serde_json::Value) -> Option<Uuid> {
    let object = payload.as_object()?;
    if object.get("kind")?.as_str()? != "mutation-approval" {
        return None;
    }
    if object.get("status").and_then(serde_json::Value::as_str) != Some("pending") {
        return None;
    }
    if object.get("fileChanges").is_some() {
        return None;
    }
    Uuid::parse_str(object.get("proposalId")?.as_str()?).ok()
}

fn event_mutation_proposal_id(event: &SessionEvent) -> Option<Uuid> {
    let payload = event.payload.as_object()?;
    if payload.get("kind")?.as_str()? != "mutation-approval" {
        return None;
    }
    Uuid::parse_str(payload.get("proposalId")?.as_str()?).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use gyro_core::{GyroPaths, SessionOrigin};

    #[test]
    fn bounded_history_pages_preserve_every_event_beyond_provider_windows() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "complete history")
            .unwrap();
        let entries = (0..3_100)
            .map(|index| {
                (
                    format!("history message {index}"),
                    serde_json::json!({"index":index}),
                    None,
                )
            })
            .collect::<Vec<_>>();
        store
            .append_system_events_with_turn_id(session.id, entries)
            .unwrap();
        let recent =
            read_session_events_from_store(&store, session.id, MAX_DESKTOP_SESSION_EVENTS_READ)
                .unwrap();
        assert!(recent.has_more_before);
        assert!(recent.events.len() <= MAX_DESKTOP_SESSION_EVENTS_READ + 1);
        // Even a legacy full-history request is bounded. Walk older pages
        // to prove that the bound does not discard any durable history.
        let first = read_session_events_with_revision(
            &store,
            session.id,
            MAX_DESKTOP_SESSION_EVENTS_READ,
            true,
            None,
        )
        .unwrap();
        assert!(first.has_more_before);
        assert!(first.events.len() <= MAX_DESKTOP_SESSION_EVENTS_READ + 1);
        let mut ids = first
            .events
            .iter()
            .map(|event| event.id)
            .collect::<HashSet<_>>();
        let mut cursor = first
            .events
            .iter()
            .find(|event| event.kind != SessionEventKind::SessionCreated)
            .unwrap()
            .id;
        let mut more = true;
        while more {
            let page = store
                .read_events_before(session.id, cursor, MAX_DESKTOP_SESSION_EVENTS_READ)
                .unwrap();
            assert!(page.events.len() <= MAX_DESKTOP_SESSION_EVENTS_READ);
            more = page.has_more_before;
            if let Some(first) = page.events.first() {
                assert_ne!(first.id, cursor);
                cursor = first.id;
            } else {
                assert!(!more);
            }
            ids.extend(page.events.iter().map(|event| event.id));
        }
        assert_eq!(ids.len(), 3_101);
        // UI history must not change the separately bounded provider read.
        assert!(store.read_events(session.id).unwrap().len() <= 1_001);
    }

    #[test]
    fn unchanged_history_omits_payload_but_observes_appends_and_approvals() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "efficient history")
            .unwrap();
        store
            .append_system_events_with_turn_id(
                session.id,
                (0..450)
                    .map(|i| {
                        (
                            format!("message {i}: {}", "x".repeat(1000)),
                            serde_json::json!({}),
                            None,
                        )
                    })
                    .collect(),
            )
            .unwrap();
        let first = read_session_events_with_revision(&store, session.id, 400, true, None).unwrap();
        let revision = first.revision.clone().unwrap();
        let unchanged =
            read_session_events_with_revision(&store, session.id, 400, false, Some(&revision))
                .unwrap();
        assert!(unchanged.unchanged);
        assert!(unchanged.events.is_empty() && unchanged.context_events.is_empty());
        let full_bytes = serde_json::to_vec(&first).unwrap().len();
        let unchanged_bytes = serde_json::to_vec(&unchanged).unwrap().len();
        assert!(unchanged_bytes * 100 < full_bytes);
        println!("History transport fixture: {full_bytes} -> {unchanged_bytes} bytes on an unchanged refresh");
        let forced =
            read_session_events_with_revision(&store, session.id, 400, true, Some(&revision))
                .unwrap();
        assert!(!forced.unchanged);
        assert_eq!(forced.events.len(), first.events.len());
        store
            .append_event(
                session.id,
                SessionEventKind::UserMessage,
                "new reply",
                serde_json::json!({}),
            )
            .unwrap();
        let changed =
            read_session_events_with_revision(&store, session.id, 400, false, Some(&revision))
                .unwrap();
        assert!(!changed.unchanged);
        assert_eq!(changed.events.last().unwrap().message, "new reply");
        let latest = changed.revision.unwrap();
        let proposal = store
            .create_mutation_proposal(session.id, None, "pending.txt", "pending", None, false)
            .unwrap();
        let approval =
            read_session_events_with_revision(&store, session.id, 400, false, Some(&latest))
                .unwrap();
        assert!(!approval.unchanged);
        assert!(approval
            .events
            .iter()
            .any(|event| event_mutation_proposal_id(event) == Some(proposal.id)));
        // Approval recovery writes after the revision snapshot. Never return a
        // revision that would incorrectly certify those newly appended bytes.
        assert!(approval.revision.is_none());
    }

    #[test]
    fn revision_detects_same_size_log_replacement() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "replacement")
            .unwrap();
        let original = store.transcript_revision(session.id).unwrap();
        let replacement = session.events_path.with_extension("replacement");
        std::fs::copy(&session.events_path, &replacement).unwrap();
        std::fs::rename(replacement, &session.events_path).unwrap();
        assert_ne!(store.transcript_revision(session.id).unwrap(), original);
    }

    #[test]
    fn pending_approval_is_restored_into_the_timeline_once() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "approval restore")
            .unwrap();
        let proposal = store
            .create_mutation_proposal(
                session.id,
                Some(Uuid::new_v4()),
                "restored.txt",
                "pending\n",
                None,
                false,
            )
            .unwrap();

        let first =
            read_session_events_from_store(&store, session.id, MAX_DESKTOP_SESSION_EVENTS_READ)
                .unwrap();
        let second =
            read_session_events_from_store(&store, session.id, MAX_DESKTOP_SESSION_EVENTS_READ)
                .unwrap();
        let matching = |events: &[SessionEvent]| {
            events
                .iter()
                .filter(|event| event_mutation_proposal_id(event) == Some(proposal.id))
                .count()
        };
        assert_eq!(matching(&first.events), 1);
        assert_eq!(matching(&second.events), 1);
        assert_eq!(
            second
                .events
                .iter()
                .find(|event| event_mutation_proposal_id(event) == Some(proposal.id))
                .unwrap()
                .kind,
            SessionEventKind::ApprovalRequested
        );
    }
}

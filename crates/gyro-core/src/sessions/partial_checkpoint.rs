//! Coalesced copy of an answer that has been shown but not finished.
//!
//! The JSONL log stays the durable record of a completed or interrupted turn.
//! This row is only the latest incomplete text, overwritten in place, so a
//! crash can promote one commentary event instead of losing the whole reply.
//! It is not model history and it is not a final assistant message.

use super::{SessionEvent, SessionEventKind, SessionStore, MAX_SESSION_EVENTS_READ};
use anyhow::{Context, Result};
use chrono::{DateTime, Utc};
use rusqlite::{params, OptionalExtension, TransactionBehavior};
use sha2::{Digest, Sha256};
use uuid::Uuid;

const MAX_PARTIAL_CHECKPOINT_BYTES: usize = 32 * 1024;
const PARTIAL_RESPONSE_PREFIX: &str = "Partial response (interrupted):\n\n";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PartialCheckpoint {
    pub session_id: Uuid,
    pub turn_id: Uuid,
    pub attempt_id: String,
    pub revision: u64,
    pub message: String,
    pub provider_id: Option<String>,
    pub model_id: Option<String>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PartialPromotion {
    Absent,
    Cleared,
    Promoted,
}

impl SessionStore {
    /// Remember the latest incomplete answer for one turn.
    ///
    /// The same text does not write again. A turn that already has a saved
    /// assistant message drops any checkpoint instead of accepting a new one.
    /// A turn has one in-flight attempt; a later attempt replaces this row.
    pub fn checkpoint_partial_response(
        &self,
        session_id: Uuid,
        turn_id: Uuid,
        message: &str,
        provider_id: Option<&str>,
        model_id: Option<&str>,
    ) -> Result<Option<u64>> {
        let Some(message) = bounded_checkpoint_message(message) else {
            return Ok(None);
        };
        let transaction =
            rusqlite::Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?;
        if self.saved_assistant_message(session_id, turn_id)? {
            self.delete_partial_checkpoint(session_id, turn_id)?;
            transaction.commit()?;
            return Ok(None);
        }
        let current = self.partial_checkpoint_in_transaction(session_id, turn_id)?;
        if current
            .as_ref()
            .is_some_and(|current| current.message == message)
        {
            let revision = current.map(|current| current.revision);
            transaction.commit()?;
            return Ok(revision);
        }
        let revision = current.map_or(1, |current| current.revision.saturating_add(1));
        let updated_at = Utc::now();
        self.conn.execute(
            "insert into session_partial_checkpoints
             (session_id, turn_id, attempt_id, revision, message, provider_id, model_id, updated_at)
             values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             on conflict(session_id, turn_id) do update set
               attempt_id = excluded.attempt_id,
               revision = excluded.revision,
               message = excluded.message,
               provider_id = excluded.provider_id,
               model_id = excluded.model_id,
               updated_at = excluded.updated_at",
            params![
                session_id.to_string(),
                turn_id.to_string(),
                turn_id.to_string(),
                i64::try_from(revision).unwrap_or(i64::MAX),
                message,
                provider_id.map(bounded_label),
                model_id.map(bounded_label),
                updated_at.to_rfc3339(),
            ],
        )?;
        transaction.commit()?;
        Ok(Some(revision))
    }

    pub fn clear_partial_checkpoint(&self, session_id: Uuid, turn_id: Uuid) -> Result<bool> {
        Ok(self.delete_partial_checkpoint(session_id, turn_id)? > 0)
    }

    pub fn partial_checkpoint(
        &self,
        session_id: Uuid,
        turn_id: Uuid,
    ) -> Result<Option<PartialCheckpoint>> {
        self.partial_checkpoint_in_transaction(session_id, turn_id)
    }

    pub fn list_partial_checkpoints(&self) -> Result<Vec<PartialCheckpoint>> {
        let mut statement = self.conn.prepare(
            "select session_id, turn_id, attempt_id, revision, message, provider_id, model_id, updated_at
             from session_partial_checkpoints order by updated_at asc",
        )?;
        let rows = statement.query_map([], row_to_partial_checkpoint)?;
        rows.collect::<std::result::Result<Vec<_>, _>>()
            .map_err(Into::into)
    }

    /// Display copy for a reload while the run may still be going.
    ///
    /// These events are not appended. A saved answer or an already promoted
    /// interruption hides them.
    pub fn live_partial_events(&self, session_id: Uuid) -> Result<Vec<SessionEvent>> {
        let checkpoints = self.partial_checkpoints_for_session(session_id)?;
        if checkpoints.is_empty() {
            return Ok(Vec::new());
        }
        // History reads stay on the shared log lock. The answer index is what
        // retires a checkpoint; this scan only hides a row already represented
        // in the page the UI is about to render.
        let recent = self.read_recent_events(session_id, MAX_SESSION_EVENTS_READ)?;
        let mut events = Vec::new();
        for checkpoint in checkpoints {
            if recent.iter().any(|event| {
                event.turn_id == Some(checkpoint.turn_id)
                    && (event.kind == SessionEventKind::AssistantMessage
                        || event.payload["partialResponse"] == true)
            }) {
                continue;
            }
            events.push(live_partial_event(&checkpoint));
        }
        Ok(events)
    }

    /// Turn one abandoned checkpoint into a single commentary event.
    ///
    /// A second call finds that event and only removes a leftover row.
    pub fn promote_partial_checkpoint(
        &self,
        session_id: Uuid,
        turn_id: Uuid,
    ) -> Result<PartialPromotion> {
        let Some(checkpoint) = self.partial_checkpoint(session_id, turn_id)? else {
            return Ok(PartialPromotion::Absent);
        };
        self.ensure_turn_index(session_id)?;
        if self.saved_assistant_message(session_id, turn_id)? {
            self.delete_partial_checkpoint(session_id, turn_id)?;
            return Ok(PartialPromotion::Cleared);
        }
        let recent = self.read_recent_events(session_id, MAX_SESSION_EVENTS_READ)?;
        if recent
            .iter()
            .any(|event| event.turn_id == Some(turn_id) && event.payload["partialResponse"] == true)
        {
            self.delete_partial_checkpoint(session_id, turn_id)?;
            return Ok(PartialPromotion::Cleared);
        }
        let mut message =
            String::with_capacity(PARTIAL_RESPONSE_PREFIX.len() + checkpoint.message.len());
        message.push_str(PARTIAL_RESPONSE_PREFIX);
        message.push_str(&checkpoint.message);
        let mut payload = serde_json::json!({
            "kind": "provider-activity",
            "activityKind": "commentary",
            "activityId": partial_activity_id(turn_id),
            "partialResponse": true,
            "incomplete": false,
            "status": "interrupted",
            "providerId": checkpoint.provider_id,
            "modelId": checkpoint.model_id,
            "turnId": turn_id,
            "revision": checkpoint.revision,
        });
        payload["timelineOrder"] = serde_json::json!(1);
        payload["timelineCreatedAt"] = serde_json::json!(checkpoint.updated_at.to_rfc3339());
        self.append_event_with_turn_id(
            session_id,
            SessionEventKind::SystemEvent,
            message,
            payload,
            Some(turn_id),
        )
        .context("save interrupted partial response")?;
        self.delete_partial_checkpoint(session_id, turn_id)?;
        Ok(PartialPromotion::Promoted)
    }

    pub(super) fn clear_saved_answer_checkpoints(
        &self,
        session_id: Uuid,
        messages: &[(Uuid, SessionEvent)],
    ) -> Result<()> {
        let saved: Vec<_> = messages
            .iter()
            .filter(|(_, event)| event.kind == SessionEventKind::AssistantMessage)
            .map(|(turn, _)| *turn)
            .collect();
        if saved.is_empty() {
            return Ok(());
        }
        let mut statement = self.conn.prepare_cached(
            "delete from session_partial_checkpoints where session_id = ?1 and turn_id = ?2",
        )?;
        let session = session_id.to_string();
        for turn in saved {
            statement.execute(params![session, turn.to_string()])?;
        }
        Ok(())
    }

    fn partial_checkpoints_for_session(&self, session_id: Uuid) -> Result<Vec<PartialCheckpoint>> {
        let mut statement = self.conn.prepare(
            "select session_id, turn_id, attempt_id, revision, message, provider_id, model_id, updated_at
             from session_partial_checkpoints where session_id = ?1 order by updated_at asc",
        )?;
        let rows = statement.query_map([session_id.to_string()], row_to_partial_checkpoint)?;
        rows.collect::<std::result::Result<Vec<_>, _>>()
            .map_err(Into::into)
    }

    fn partial_checkpoint_in_transaction(
        &self,
        session_id: Uuid,
        turn_id: Uuid,
    ) -> Result<Option<PartialCheckpoint>> {
        let mut statement = self.conn.prepare_cached(
            "select session_id, turn_id, attempt_id, revision, message, provider_id, model_id, updated_at
             from session_partial_checkpoints where session_id = ?1 and turn_id = ?2",
        )?;
        statement
            .query_row(
                params![session_id.to_string(), turn_id.to_string()],
                row_to_partial_checkpoint,
            )
            .optional()
            .map_err(Into::into)
    }

    fn saved_assistant_message(&self, session_id: Uuid, turn_id: Uuid) -> Result<bool> {
        Ok(self
            .indexed_turn_message(session_id, turn_id, &SessionEventKind::AssistantMessage)?
            .is_some())
    }

    fn delete_partial_checkpoint(&self, session_id: Uuid, turn_id: Uuid) -> Result<usize> {
        Ok(self.conn.execute(
            "delete from session_partial_checkpoints where session_id = ?1 and turn_id = ?2",
            params![session_id.to_string(), turn_id.to_string()],
        )?)
    }
}

fn partial_activity_id(turn_id: Uuid) -> String {
    format!("partial-response:{turn_id}")
}

fn stable_partial_id(turn_id: Uuid) -> Uuid {
    let digest = Sha256::digest(partial_activity_id(turn_id).as_bytes());
    let mut bytes = [0u8; 16];
    bytes.copy_from_slice(&digest[..16]);
    bytes[6] = (bytes[6] & 0x0f) | 0x50;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    Uuid::from_bytes(bytes)
}

fn live_partial_event(checkpoint: &PartialCheckpoint) -> SessionEvent {
    let mut event = SessionEvent::new(
        checkpoint.session_id,
        SessionEventKind::SystemEvent,
        checkpoint.message.clone(),
        serde_json::json!({
            "kind": "provider-activity",
            "activityKind": "commentary",
            "activityId": partial_activity_id(checkpoint.turn_id),
            "partialResponse": true,
            "incomplete": true,
            "status": "running",
            "providerId": checkpoint.provider_id,
            "modelId": checkpoint.model_id,
            "turnId": checkpoint.turn_id,
            "revision": checkpoint.revision,
            "timelineOrder": 1,
            "timelineCreatedAt": checkpoint.updated_at.to_rfc3339(),
        }),
    );
    event.id = stable_partial_id(checkpoint.turn_id);
    event.turn_id = Some(checkpoint.turn_id);
    event.created_at = checkpoint.updated_at;
    event
}

fn bounded_label(value: &str) -> String {
    let value = value.replace('\0', "");
    if value.len() <= 128 {
        return value;
    }
    let mut end = 128;
    while !value.is_char_boundary(end) {
        end -= 1;
    }
    value[..end].to_string()
}

fn bounded_checkpoint_message(message: &str) -> Option<String> {
    let message = message.replace('\0', "");
    let message = crate::security::redact_secrets(&message);
    if message.trim().is_empty() {
        return None;
    }
    if message.len() <= MAX_PARTIAL_CHECKPOINT_BYTES {
        return Some(message);
    }
    let mut end = MAX_PARTIAL_CHECKPOINT_BYTES;
    while !message.is_char_boundary(end) {
        end -= 1;
    }
    let mut bounded = message[..end].to_string();
    bounded.push_str("\n\n[Partial response truncated]");
    Some(bounded)
}

fn row_to_partial_checkpoint(row: &rusqlite::Row<'_>) -> rusqlite::Result<PartialCheckpoint> {
    let revision = u64::try_from(row.get::<_, i64>(3)?).unwrap_or(0);
    let updated_at = DateTime::parse_from_rfc3339(&row.get::<_, String>(7)?)
        .map(|value| value.with_timezone(&Utc))
        .map_err(|error| {
            rusqlite::Error::FromSqlConversionFailure(
                7,
                rusqlite::types::Type::Text,
                Box::new(error),
            )
        })?;
    Ok(PartialCheckpoint {
        session_id: Uuid::parse_str(&row.get::<_, String>(0)?).map_err(|error| {
            rusqlite::Error::FromSqlConversionFailure(
                0,
                rusqlite::types::Type::Text,
                Box::new(error),
            )
        })?,
        turn_id: Uuid::parse_str(&row.get::<_, String>(1)?).map_err(|error| {
            rusqlite::Error::FromSqlConversionFailure(
                1,
                rusqlite::types::Type::Text,
                Box::new(error),
            )
        })?,
        attempt_id: row.get(2)?,
        revision,
        message: row.get(4)?,
        provider_id: row.get(5)?,
        model_id: row.get(6)?,
        updated_at,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{GyroPaths, SessionOrigin};

    fn store() -> (tempfile::TempDir, SessionStore, Uuid, Uuid) {
        let temp = tempfile::tempdir().unwrap();
        let paths = GyroPaths::from_base_dir(temp.path().join("Gyro"));
        let store = SessionStore::open(paths).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "partial")
            .unwrap();
        let turn = Uuid::new_v4();
        store
            .append_event_with_turn_id(
                session.id,
                SessionEventKind::UserMessage,
                "Explain the file",
                serde_json::json!({}),
                Some(turn),
            )
            .unwrap();
        (temp, store, session.id, turn)
    }

    #[test]
    fn checkpoint_survives_reopen_and_identical_text_does_not_rewrite() {
        let (temp, store, session, turn) = store();
        let paths = store.paths().clone();
        let first = store
            .checkpoint_partial_response(session, turn, "The first part.", Some("openai"), None)
            .unwrap();
        let second = store
            .checkpoint_partial_response(session, turn, "The first part.", Some("openai"), None)
            .unwrap();
        assert_eq!(first, Some(1));
        assert_eq!(second, Some(1));
        drop(store);

        let store = SessionStore::open(paths).unwrap();
        let saved = store.partial_checkpoint(session, turn).unwrap().unwrap();
        assert_eq!(saved.revision, 1);
        assert_eq!(saved.message, "The first part.");
        assert_eq!(saved.attempt_id, turn.to_string());
        let next = store
            .checkpoint_partial_response(session, turn, "The first part. And more.", None, None)
            .unwrap();
        assert_eq!(next, Some(2));
        assert!(store.read_events(session).unwrap().iter().all(|event| {
            event.kind != SessionEventKind::AssistantMessage
                && event.payload["partialResponse"] != true
        }));
        let _ = temp;
    }

    #[test]
    fn blank_and_secret_checkpoints_do_not_keep_raw_text() {
        let (_temp, store, session, turn) = store();
        assert_eq!(
            store
                .checkpoint_partial_response(session, turn, "  \0  ", None, None)
                .unwrap(),
            None
        );
        store
            .checkpoint_partial_response(
                session,
                turn,
                "token sk-abcdefghijklmnopqrstuvwxyz012345 stays hidden",
                None,
                None,
            )
            .unwrap();
        let saved = store.partial_checkpoint(session, turn).unwrap().unwrap();
        assert!(!saved
            .message
            .contains("sk-abcdefghijklmnopqrstuvwxyz012345"));
        assert!(saved.message.contains("stays hidden"));
    }

    #[test]
    fn oversized_checkpoint_stops_on_a_character_boundary() {
        let (_temp, store, session, turn) = store();
        let message = format!("{}é", "a".repeat(MAX_PARTIAL_CHECKPOINT_BYTES));
        store
            .checkpoint_partial_response(session, turn, &message, None, None)
            .unwrap();
        let saved = store.partial_checkpoint(session, turn).unwrap().unwrap();
        assert!(saved.message.ends_with("[Partial response truncated]"));
        assert!(saved.message.is_char_boundary(saved.message.len()));
        assert!(!saved.message.contains('é'));
    }

    #[test]
    fn promotion_is_one_event_and_a_saved_answer_clears_the_checkpoint() {
        let (temp, store, session, turn) = store();
        let paths = store.paths().clone();
        store
            .checkpoint_partial_response(session, turn, "An unfinished assertion", None, None)
            .unwrap();
        assert_eq!(
            store.promote_partial_checkpoint(session, turn).unwrap(),
            PartialPromotion::Promoted
        );
        assert_eq!(
            store.promote_partial_checkpoint(session, turn).unwrap(),
            PartialPromotion::Absent
        );
        assert!(store.partial_checkpoint(session, turn).unwrap().is_none());
        let events = store.read_events(session).unwrap();
        let partial = events
            .iter()
            .find(|event| event.payload["partialResponse"] == true)
            .unwrap();
        assert_eq!(partial.kind, SessionEventKind::SystemEvent);
        assert!(partial.message.starts_with(PARTIAL_RESPONSE_PREFIX));
        assert!(partial.message.ends_with("An unfinished assertion"));
        assert_eq!(
            events
                .iter()
                .filter(|event| event.kind == SessionEventKind::AssistantMessage)
                .count(),
            0
        );
        drop(store);

        let store = SessionStore::open(paths).unwrap();
        let retry = Uuid::new_v4();
        store
            .checkpoint_partial_response(session, retry, "Still going", None, None)
            .unwrap();
        store
            .append_event_with_turn_id(
                session,
                SessionEventKind::AssistantMessage,
                "The verified final answer",
                serde_json::json!({"kind":"provider-response"}),
                Some(retry),
            )
            .unwrap();
        assert!(store.partial_checkpoint(session, retry).unwrap().is_none());
        assert_eq!(
            store.promote_partial_checkpoint(session, retry).unwrap(),
            PartialPromotion::Absent
        );
        assert!(store.live_partial_events(session).unwrap().is_empty());
        let _ = temp;
    }

    #[test]
    fn live_partial_is_stable_and_hidden_once_promoted() {
        let (_temp, store, session, turn) = store();
        store
            .checkpoint_partial_response(session, turn, "Visible so far", None, None)
            .unwrap();
        let first = store.live_partial_events(session).unwrap();
        let second = store.live_partial_events(session).unwrap();
        assert_eq!(first.len(), 1);
        assert_eq!(first[0].id, second[0].id);
        assert_eq!(first[0].message, "Visible so far");
        assert_eq!(first[0].payload["incomplete"], true);
        assert_eq!(first[0].payload["status"], "running");
        assert!(store
            .read_events(session)
            .unwrap()
            .iter()
            .all(|event| event.id != first[0].id));
        store.promote_partial_checkpoint(session, turn).unwrap();
        assert!(store.live_partial_events(session).unwrap().is_empty());
    }
}

//! Preserve user-visible output when a provider fails or the user stops it.
//!
//! A commentary event does not claim completion, consume the final-message
//! deduplication slot, or enter model conversation history on the next send.

use crate::{
    provider_timeline::PartialResponse, providers::chat_types::ProviderChatRequest,
    state::managers::ProviderCancellationManager, stores::open_store,
};
use gyro_core::{SessionEvent, SessionEventKind, SessionStore};
use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};
use tauri::Manager;
use uuid::Uuid;

const CHECKPOINT_INTERVAL: Duration = Duration::from_millis(400);
const CHECKPOINT_BYTE_STRIDE: usize = 4 * 1024;

struct CheckpointGate {
    at: Instant,
    len: usize,
    text: String,
}

static CHECKPOINT_GATES: LazyLock<Mutex<HashMap<String, CheckpointGate>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// Save the latest visible answer often enough that a crash keeps it, without
/// writing on every token. The first text is saved immediately; later text
/// waits for 400ms or 4 KiB, whichever comes first.
pub(crate) fn note_progress(app: &tauri::AppHandle, request: &ProviderChatRequest) {
    if request.internal_purpose.is_some() {
        return;
    }
    let Some(turn) = request.turn_id.as_deref() else {
        return;
    };
    let control = app
        .state::<ProviderCancellationManager>()
        .flags
        .lock()
        .ok()
        .and_then(|flags| flags.get(&request.session_id).cloned());
    let text = control.as_ref().and_then(|control| {
        control
            .timeline
            .lock()
            .ok()
            .and_then(|timeline| timeline.recoverable_answer())
    });
    let Some(text) = text else {
        return;
    };
    if !checkpoint_due(&request.session_id, turn, &text) {
        return;
    }
    let (Ok(session), Ok(turn_id)) = (Uuid::parse_str(&request.session_id), Uuid::parse_str(turn))
    else {
        return;
    };
    let Ok(store) = open_store() else {
        return;
    };
    if let Err(error) = store.checkpoint_partial_response(
        session,
        turn_id,
        &text,
        Some(request.provider_id.as_str()),
        request.model_id.as_deref(),
    ) {
        eprintln!(
            "could not checkpoint provider output: {}",
            gyro_core::security::redact_secrets(&error.to_string())
        );
    }
}

pub(crate) fn preserve(app: &tauri::AppHandle, request: &ProviderChatRequest, status: &str) {
    if request.internal_purpose.is_some() || !matches!(status, "failed" | "cancelled") {
        return;
    }
    let control = app
        .state::<ProviderCancellationManager>()
        .flags
        .lock()
        .ok()
        .and_then(|flags| flags.get(&request.session_id).cloned());
    let Some(control) = control else {
        promote_saved_checkpoint(request);
        return;
    };
    let partial = control
        .timeline
        .lock()
        .ok()
        .and_then(|mut timeline| timeline.take_partial_response());
    let Some(partial) = partial else {
        // The timeline can already be gone while a checkpoint still holds the
        // text the user saw. Promote that copy now; startup does the same
        // after a crash.
        promote_saved_checkpoint(request);
        return;
    };
    // No run registry or timeline lock is held during database/file I/O.
    let result = open_store()
        .map_err(anyhow::Error::msg)
        .and_then(|store| persist(&store, request, status, partial));
    if let Err(error) = result {
        if let Ok(mut timeline) = control.timeline.lock() {
            timeline.retry_partial_response();
        }
        // A failed recovery write must not suppress the original terminal frame.
        eprintln!(
            "could not preserve interrupted provider output: {}",
            gyro_core::security::redact_secrets(&error.to_string())
        );
        promote_saved_checkpoint(request);
    } else if let Some(turn) = request.turn_id.as_deref() {
        forget_checkpoint(&request.session_id, turn);
        if let (Ok(session), Ok(turn_id), Ok(store)) = (
            Uuid::parse_str(&request.session_id),
            Uuid::parse_str(turn),
            open_store(),
        ) {
            if let Err(error) = store.clear_partial_checkpoint(session, turn_id) {
                eprintln!(
                    "could not retire provider output checkpoint: {}",
                    gyro_core::security::redact_secrets(&error.to_string())
                );
            }
        }
    }
}

fn promote_saved_checkpoint(request: &ProviderChatRequest) {
    let Some(turn) = request.turn_id.as_deref() else {
        return;
    };
    forget_checkpoint(&request.session_id, turn);
    let (Ok(session), Ok(turn_id)) = (Uuid::parse_str(&request.session_id), Uuid::parse_str(turn))
    else {
        return;
    };
    let Ok(store) = open_store() else {
        return;
    };
    if let Err(error) = store.promote_partial_checkpoint(session, turn_id) {
        eprintln!(
            "could not restore checkpointed provider output: {}",
            gyro_core::security::redact_secrets(&error.to_string())
        );
    }
}

fn checkpoint_due(session: &str, turn: &str, text: &str) -> bool {
    let Ok(mut gates) = CHECKPOINT_GATES.lock() else {
        return false;
    };
    let key = format!("{session}:{turn}");
    let now = Instant::now();
    if let Some(gate) = gates.get(&key) {
        if gate.text == text {
            return false;
        }
        if now.duration_since(gate.at) < CHECKPOINT_INTERVAL
            && text.len() < gate.len.saturating_add(CHECKPOINT_BYTE_STRIDE)
        {
            return false;
        }
    }
    gates.insert(
        key,
        CheckpointGate {
            at: now,
            len: text.len(),
            text: text.to_string(),
        },
    );
    if gates.len() > 64 {
        let stale = gates
            .iter()
            .filter(|(_, gate)| now.duration_since(gate.at) > Duration::from_secs(600))
            .map(|(key, _)| key.clone())
            .collect::<Vec<_>>();
        for key in stale {
            gates.remove(&key);
        }
    }
    true
}

fn forget_checkpoint(session: &str, turn: &str) {
    if let Ok(mut gates) = CHECKPOINT_GATES.lock() {
        gates.remove(&format!("{session}:{turn}"));
    }
}

fn persist(
    store: &SessionStore,
    request: &ProviderChatRequest,
    status: &str,
    partial: PartialResponse,
) -> anyhow::Result<SessionEvent> {
    let session = Uuid::parse_str(&request.session_id)?;
    let turn = request
        .turn_id
        .as_deref()
        .map(Uuid::parse_str)
        .transpose()?;
    let mut payload = serde_json::json!({
        "kind": "provider-activity",
        "activityKind": "commentary",
        "activityId": format!("partial-response:{}", Uuid::new_v4()),
        "partialResponse": true,
        "status": status,
        "providerId": request.provider_id,
        "modelId": request.model_id,
        "turnId": turn,
    });
    partial.position.insert_into(&mut payload);
    if let Some(segments) = partial.segments {
        payload["timelineSegments"] = segments;
    }
    store.append_event_with_turn_id(
        session,
        SessionEventKind::SystemEvent,
        partial.message,
        payload,
        turn,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::provider_timeline::TimelinePosition;
    use gyro_core::{GyroPaths, SessionOrigin};

    fn partial(message: &str) -> PartialResponse {
        PartialResponse {
            message: format!("Partial response (interrupted):\n\n{message}"),
            position: TimelinePosition {
                timeline_order: 3,
                timeline_created_at: chrono::Utc::now().to_rfc3339(),
            },
            segments: None,
        }
    }

    #[test]
    fn interrupted_output_survives_reopen_without_claiming_the_retry_response() {
        for status in ["failed", "cancelled"] {
            let temp = tempfile::tempdir().unwrap();
            let paths = GyroPaths::from_base_dir(temp.path().join("Gyro"));
            let store = SessionStore::open(paths.clone()).unwrap();
            let session = store
                .create_session(temp.path(), SessionOrigin::Desktop, "Recovery")
                .unwrap();
            let turn = Uuid::new_v4();
            let request: ProviderChatRequest = serde_json::from_value(serde_json::json!({
                "sessionId": session.id, "turnId": turn,
                "providerId": "openai", "message": "Explain this file",
            }))
            .unwrap();
            store
                .append_user_turn_message_with_turn_id(
                    session.id,
                    "Explain this file",
                    serde_json::json!({}),
                    turn,
                )
                .unwrap();
            store
                .append_event_with_turn_id(
                    session.id,
                    SessionEventKind::SystemEvent,
                    status,
                    serde_json::json!({"kind":"provider-status", "status":status}),
                    Some(turn),
                )
                .unwrap();
            persist(
                &store,
                &request,
                status,
                partial("The first part of the answer."),
            )
            .unwrap();
            assert_eq!(
                store
                    .latest_provider_status_for_turn(session.id, turn)
                    .unwrap()
                    .as_deref(),
                Some(status)
            );
            drop(store);

            let store = SessionStore::open(paths).unwrap();
            let recovered = store.read_events(session.id).unwrap();
            let partial = recovered
                .iter()
                .find(|event| event.payload["partialResponse"] == true)
                .unwrap();
            assert_eq!(partial.kind, SessionEventKind::SystemEvent);
            assert_eq!(partial.payload["status"], status);
            assert!(partial.message.contains("Partial response (interrupted)"));
            assert!(partial.message.ends_with("The first part of the answer."));
            assert!(store.read_context_events(session.id).unwrap().is_empty());

            store
                .append_event_with_turn_id(
                    session.id,
                    SessionEventKind::AssistantMessage,
                    "The completed answer.",
                    serde_json::json!({"kind":"provider-response"}),
                    Some(turn),
                )
                .unwrap();
            let events = store.read_events(session.id).unwrap();
            assert_eq!(
                events
                    .iter()
                    .filter(|event| event.kind == SessionEventKind::AssistantMessage)
                    .count(),
                1
            );
            assert_eq!(
                events
                    .iter()
                    .filter(|event| event.payload["partialResponse"] == true)
                    .count(),
                1
            );
            assert_eq!(
                store
                    .latest_provider_status_for_turn(session.id, turn)
                    .unwrap()
                    .as_deref(),
                Some(status)
            );
        }
    }
}

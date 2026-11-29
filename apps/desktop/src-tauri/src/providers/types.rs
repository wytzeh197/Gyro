//! Providers types.

use crate::provider_timeline;
use serde::Serialize;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProviderChatStreamEvent<'a> {
    pub(crate) session_id: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) turn_id: Option<&'a str>,
    pub(crate) provider_id: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) model_id: Option<&'a str>,
    pub(crate) event_id: String,
    pub(crate) sequence: u64,
    #[serde(flatten)]
    pub(crate) timeline: provider_timeline::TimelinePosition,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) timeline_segments: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) activity_sequence: Option<u64>,
    pub(crate) phase: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) status: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) text_delta: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) activity_id: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) activity_kind: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) activity_label: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) activity_detail: Option<&'a str>,
    /// The specifics behind a machine identity — see [`ProviderActivity::note`].
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) activity_note: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) additions: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) deletions: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) activity_status: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) error: Option<String>,
    /// How the failure can be repaired, classified by
    /// [`provider_failure_recovery`].
    ///
    /// The stored status event already carries this, but the live surfaces read
    /// the stream. Sending it here is what lets a send the provider rejected
    /// over its own sign-in correct the provider's health immediately, instead
    /// of leaving Settings claiming a verified connection.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) recovery_kind: Option<&'a str>,
    /// Set on a heartbeat once the run has shown nothing for a while. See
    /// [`ProviderQuietClock`].
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) quiet_seconds: Option<u64>,
}

pub(crate) use gyro_core::provider_runtime::types::{
    ProviderActivity, ProviderAdapterKind, ProviderResumeCursor, ProviderRunAttempt,
    ProviderRunnerOutput,
};

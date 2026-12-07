mod artifact_storage;
mod code_review_storage;
mod context_query;
mod feature_lifecycle;
mod partial_checkpoint;
mod project_import_storage;
mod project_memory_candidates;
mod project_memory_storage;
mod review_fix_storage;
mod stored_body;
mod titles;
mod turn_index;
mod workflow_continuation;
mod workflow_drafts;
mod workflow_retention;
mod workflow_storage;
pub use project_import_storage::{ProjectImportCommit, SessionImportSource};

use crate::capabilities::ProjectCapabilityPolicy;
use crate::efficiency::checkpoint::VerificationEvidence;
use crate::json_bytes::fits_json_byte_limit;
use crate::paths::{reject_unsafe_private_file, secure_private_file, GyroPaths};
use crate::worktrees::validate_branch_name;
use anyhow::{anyhow, Context, Result};
use chrono::{DateTime, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::cell::RefCell;
use std::fs::{File, OpenOptions};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::path::Component;
use std::path::{Path, PathBuf};
use uuid::Uuid;

const MAX_SESSION_TITLE_CHARS: usize = 160;
const MAX_SESSION_SUMMARY_CHARS: usize = 600;
const MAX_SESSION_EVENT_MESSAGE_CHARS: usize = 64_000;
const MAX_SESSION_EVENT_PAYLOAD_BYTES: usize = 128 * 1024;
const MAX_SESSION_EVENTS_READ: usize = 1_000;
const SESSION_EVENT_TAIL_CHUNK_BYTES: usize = 64 * 1024;
const MAX_SESSION_EVENT_LINE_BYTES: usize = 1024 * 1024;
const MAX_SESSION_EVENT_TAIL_READ_BYTES: usize = 32 * 1024 * 1024;
const MAX_WORKSPACE_CONTEXT_LOOKUP_BYTES: usize = 8 * 1024 * 1024;
/// The payload marker every workspace-context event carries. A lookup matches
/// it as plain text, so only events that could belong to the turn are decoded.
const WORKSPACE_CONTEXT_MARKER: &str = "workspace-context";
const MAX_SESSION_EVENT_BATCH: usize = 256;
const MAX_SESSION_EVENT_BATCH_BYTES: usize = 8 * 1024 * 1024;
const TRUNCATED_SESSION_EVENT_MARKER: &str = "… [truncated]";
const MAX_MUTATION_PROPOSAL_CONTENT_BYTES: usize = 2 * 1024 * 1024;
/// How much of one turn a lost-baseline lookup reads: rows of recorded edits and
/// the bytes it will decode from them. A turn is a handful of approvals, so the
/// write that started a path sits close to the front; a turn that wrote more
/// than this keeps its per-edit counts for a path whose first write is past the
/// cap, which understates rather than overstates.
const TURN_BASELINE_SCAN_ROWS: i64 = 64;
const TURN_BASELINE_SCAN_BYTES: usize = 8 * 1024 * 1024;
/// Bump when additive schema migrations change so reopen skips table_info scans.
pub(crate) const SESSION_STORE_SCHEMA_VERSION: i32 = 20;
/// Ceiling for one delete's sub-agent cleanup, so a cycle in the data — which
/// the write path cannot create — cannot spin forever.
const MAX_SUBAGENT_SESSION_TREE: usize = 256;
const MAX_WORKSPACE_IDENTITY_ROOTS: usize = 20;

/// One page of session history read from the JSONL log.
///
/// Recent opens still use the bounded tail path. Older pages use
/// [`SessionStore::read_events_before`] so a month-old chat can be walked
/// without loading the entire transcript into memory at once.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionEventPage {
    pub events: Vec<SessionEvent>,
    /// True when the log still has events earlier than this page.
    pub has_more_before: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum SessionOrigin {
    Cli,
    Desktop,
}

impl SessionOrigin {
    fn as_str(&self) -> &'static str {
        match self {
            Self::Cli => "cli",
            Self::Desktop => "desktop",
        }
    }

    fn from_str(value: &str) -> Self {
        match value {
            "desktop" => Self::Desktop,
            _ => Self::Cli,
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum SessionWorkspaceMode {
    Local,
    Worktree,
}

impl SessionWorkspaceMode {
    pub(crate) fn as_str(&self) -> &'static str {
        match self {
            Self::Local => "local",
            Self::Worktree => "worktree",
        }
    }

    pub(crate) fn from_str(value: &str) -> Self {
        match value {
            "worktree" => Self::Worktree,
            _ => Self::Local,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum SessionEventKind {
    SessionCreated,
    UserMessage,
    AssistantMessage,
    CommandRequested,
    CommandOutput,
    FileEditProposed,
    ApprovalRequested,
    PlanUpdated,
    GoalUpdated,
    TaskCheckpoint,
    ChatModeChanged,
    CouncilRunStarted,
    CouncilSeatStarted,
    CouncilSeatCompleted,
    CouncilSeatFailed,
    CouncilSynthesisStarted,
    CouncilSynthesisCompleted,
    CouncilRunCompleted,
    CouncilRunCancelled,
    SystemEvent,
    /// A kind this build does not know, written by a newer Gyro. Reading it
    /// keeps the rest of the chat readable; this build never writes it.
    #[serde(other)]
    Unknown,
}

impl SessionEventKind {
    fn as_str(&self) -> &'static str {
        match self {
            Self::SessionCreated => "session-created",
            Self::UserMessage => "user-message",
            Self::AssistantMessage => "assistant-message",
            Self::CommandRequested => "command-requested",
            Self::CommandOutput => "command-output",
            Self::FileEditProposed => "file-edit-proposed",
            Self::ApprovalRequested => "approval-requested",
            Self::PlanUpdated => "plan-updated",
            Self::GoalUpdated => "goal-updated",
            Self::TaskCheckpoint => "task-checkpoint",
            Self::ChatModeChanged => "chat-mode-changed",
            Self::CouncilRunStarted => "council-run-started",
            Self::CouncilSeatStarted => "council-seat-started",
            Self::CouncilSeatCompleted => "council-seat-completed",
            Self::CouncilSeatFailed => "council-seat-failed",
            Self::CouncilSynthesisStarted => "council-synthesis-started",
            Self::CouncilSynthesisCompleted => "council-synthesis-completed",
            Self::CouncilRunCompleted => "council-run-completed",
            Self::CouncilRunCancelled => "council-run-cancelled",
            Self::SystemEvent => "system-event",
            Self::Unknown => "unknown",
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionEvent {
    pub id: Uuid,
    pub session_id: Uuid,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub kind: SessionEventKind,
    pub message: String,
    pub payload: Value,
}

impl SessionEvent {
    pub fn new(
        session_id: Uuid,
        kind: SessionEventKind,
        message: impl Into<String>,
        payload: Value,
    ) -> Self {
        Self {
            id: Uuid::new_v4(),
            session_id,
            turn_id: None,
            created_at: Utc::now(),
            kind,
            message: message.into(),
            payload,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: Uuid,
    pub title: String,
    pub workspace_path: PathBuf,
    pub workspace_identity: WorkspaceIdentity,
    pub origin: SessionOrigin,
    /// The chat whose turn started this session, when the user did not start
    /// it: a research sub-agent runs in a session of its own so its transcript
    /// stays auditable, but that session belongs to the turn that started it.
    /// It is not listed as a chat of its own, "the latest chat" skips it, and
    /// deleting the chat that started it takes it away too.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_session_id: Option<Uuid>,
    pub workspace_mode: SessionWorkspaceMode,
    pub branch: String,
    pub worktree_name: Option<String>,
    pub provider_id: Option<String>,
    pub provider_label: Option<String>,
    pub model_id: Option<String>,
    pub model_label: Option<String>,
    pub reasoning_effort: Option<String>,
    pub summary: Option<String>,
    pub summary_updated_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub events_path: PathBuf,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub import_source: Option<SessionImportSource>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceRootIdentity {
    pub id: String,
    pub path: PathBuf,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceIdentity {
    pub schema: String,
    pub revision: u64,
    pub roots: Vec<WorkspaceRootIdentity>,
    pub active_root_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree_root_id: Option<String>,
}

impl WorkspaceIdentity {
    pub const SCHEMA: &'static str = "gyro.workspace.v2";

    pub fn for_session(path: &Path, mode: SessionWorkspaceMode) -> Self {
        let id = workspace_root_id(path);
        Self {
            schema: Self::SCHEMA.into(),
            revision: 1,
            roots: vec![WorkspaceRootIdentity {
                id: id.clone(),
                path: path.to_path_buf(),
            }],
            active_root_id: id.clone(),
            worktree_root_id: (mode == SessionWorkspaceMode::Worktree).then_some(id),
        }
    }

    pub fn root(&self, id: &str) -> Option<&Path> {
        self.roots
            .iter()
            .find(|root| root.id == id)
            .map(|root| root.path.as_path())
    }

    pub fn updated(
        &self,
        primary: &Path,
        mode: SessionWorkspaceMode,
        paths: &[PathBuf],
        active_root: &Path,
    ) -> Result<Self> {
        if paths.is_empty() || paths.len() > MAX_WORKSPACE_IDENTITY_ROOTS {
            return Err(anyhow!("workspace must contain between 1 and 20 roots"));
        }
        let primary = primary.canonicalize()?;
        let active_root = active_root.canonicalize()?;
        let mut roots = Vec::with_capacity(paths.len());
        for path in paths {
            let canonical = path.canonicalize()?;
            if !canonical.is_dir() {
                return Err(anyhow!("workspace root must be a directory"));
            }
            if roots
                .iter()
                .any(|root: &WorkspaceRootIdentity| root.path == canonical)
            {
                return Err(anyhow!("workspace roots must be distinct"));
            }
            roots.push(WorkspaceRootIdentity {
                id: workspace_root_id(&canonical),
                path: canonical,
            });
        }
        if roots[0].path != primary {
            return Err(anyhow!("the session's primary root cannot change"));
        }
        let active_root_id = roots
            .iter()
            .find(|root| root.path == active_root)
            .map(|root| root.id.clone())
            .ok_or_else(|| anyhow!("active root must belong to the workspace"))?;
        let worktree_root_id =
            (mode == SessionWorkspaceMode::Worktree).then(|| roots[0].id.clone());
        Ok(Self {
            schema: Self::SCHEMA.into(),
            revision: self.revision.saturating_add(1),
            roots,
            active_root_id,
            worktree_root_id,
        })
    }
}

fn workspace_root_id(path: &Path) -> String {
    let digest = Sha256::digest(path.to_string_lossy().as_bytes());
    let suffix = digest[..8]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    format!("root-{suffix}")
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderSessionBinding {
    pub session_id: Uuid,
    pub provider_id: String,
    pub model_id: Option<String>,
    pub model_label: Option<String>,
    pub reasoning_effort: Option<String>,
    pub resume_cursor_json: Value,
    pub status: String,
    pub last_error: Option<String>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum MutationProposalOperation {
    Create,
    Update,
}

impl MutationProposalOperation {
    fn as_str(&self) -> &'static str {
        match self {
            Self::Create => "create",
            Self::Update => "update",
        }
    }

    fn from_str(value: &str) -> Self {
        match value {
            "create" => Self::Create,
            _ => Self::Update,
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum MutationProposalStatus {
    Pending,
    Applying,
    Applied,
    Rejected,
    Failed,
}

impl MutationProposalStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::Applying => "applying",
            Self::Applied => "applied",
            Self::Rejected => "rejected",
            Self::Failed => "failed",
        }
    }

    fn from_str(value: &str) -> Self {
        match value {
            "applying" => Self::Applying,
            "applied" => Self::Applied,
            "rejected" => Self::Rejected,
            "failed" => Self::Failed,
            _ => Self::Pending,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MutationProposal {
    pub id: Uuid,
    pub session_id: Uuid,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<Uuid>,
    pub workspace_path: PathBuf,
    pub path: String,
    pub operation: MutationProposalOperation,
    pub content: String,
    pub expected_hash: Option<String>,
    pub base_exists: bool,
    pub status: MutationProposalStatus,
    pub error: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateSessionContext {
    pub workspace_mode: SessionWorkspaceMode,
    pub branch: String,
    pub worktree_name: Option<String>,
    pub provider_id: Option<String>,
    pub provider_label: Option<String>,
    pub model_id: Option<String>,
    pub model_label: Option<String>,
    pub reasoning_effort: Option<String>,
}

impl Default for CreateSessionContext {
    fn default() -> Self {
        Self {
            workspace_mode: SessionWorkspaceMode::Local,
            branch: "main".into(),
            worktree_name: None,
            provider_id: None,
            provider_label: None,
            model_id: None,
            model_label: None,
            reasoning_effort: None,
        }
    }
}

pub struct SessionStore {
    paths: GyroPaths,
    conn: crate::sqlite::PooledConnection,
    provider_spend_snapshot: RefCell<Option<crate::usage::ProviderSpendSnapshot>>,
}

impl SessionStore {
    pub fn open(paths: GyroPaths) -> Result<Self> {
        paths.ensure()?;
        reject_unsafe_private_file(&paths.database_path)?;
        let conn = crate::sqlite::open_pooled_database(&paths.database_path)
            .map_err(|error| anyhow!("open {}: {error:#}", paths.database_path.display()))?;
        secure_private_file(&paths.database_path)?;
        let store = Self {
            paths,
            conn,
            provider_spend_snapshot: RefCell::default(),
        };
        store
            .conn
            .ensure_schema(crate::sqlite::StoreSchema::Sessions, || store.initialize())?;
        store.recover_project_imports()?;
        Ok(store)
    }

    /// Run planner maintenance and a passive WAL checkpoint. Used by desktop
    /// shell warm-up so the first interactive list/read is already tuned.
    pub fn maintain(&self) -> Result<()> {
        crate::sqlite::optimize_connection(&self.conn);
        crate::sqlite::checkpoint_wal_passive(&self.conn);
        Ok(())
    }

    /// Cheap corruption probe for warm-up / doctor.
    pub fn quick_check(&self) -> Result<()> {
        crate::sqlite::quick_check(&self.conn)
    }

    pub fn paths(&self) -> &GyroPaths {
        &self.paths
    }

    pub fn create_session(
        &self,
        workspace_path: impl AsRef<Path>,
        origin: SessionOrigin,
        title: impl Into<String>,
    ) -> Result<Session> {
        self.create_session_with_context(
            workspace_path,
            origin,
            title,
            CreateSessionContext::default(),
        )
    }

    pub fn create_session_with_context(
        &self,
        workspace_path: impl AsRef<Path>,
        origin: SessionOrigin,
        title: impl Into<String>,
        context: CreateSessionContext,
    ) -> Result<Session> {
        self.insert_session(workspace_path, origin, title, context, None)
    }

    /// Starts a session a chat's turn owns rather than the user.
    ///
    /// A research sub-agent runs in a session of its own so its transcript is
    /// auditable, but that session is not a chat of its own: the chat list
    /// leaves it out, `latest_session` skips it, and deleting the chat that
    /// started it takes it away too.
    pub fn create_subagent_session(
        &self,
        workspace_path: impl AsRef<Path>,
        origin: SessionOrigin,
        title: impl Into<String>,
        context: CreateSessionContext,
        parent_session_id: Uuid,
    ) -> Result<Session> {
        self.insert_session(
            workspace_path,
            origin,
            title,
            context,
            Some(parent_session_id),
        )
    }

    fn insert_session(
        &self,
        workspace_path: impl AsRef<Path>,
        origin: SessionOrigin,
        title: impl Into<String>,
        context: CreateSessionContext,
        parent_session_id: Option<Uuid>,
    ) -> Result<Session> {
        let now = Utc::now();
        let id = Uuid::new_v4();
        let title = normalize_session_title(title)?;
        let events_path = self.session_events_path(id)?;
        let workspace_path = workspace_path
            .as_ref()
            .canonicalize()
            .unwrap_or_else(|_| workspace_path.as_ref().to_path_buf());
        let session = Session {
            id,
            title,
            workspace_identity: WorkspaceIdentity::for_session(
                &workspace_path,
                context.workspace_mode,
            ),
            workspace_path,
            origin,
            parent_session_id,
            workspace_mode: context.workspace_mode,
            branch: context.branch,
            worktree_name: context.worktree_name,
            provider_id: context.provider_id,
            provider_label: context.provider_label,
            model_id: context.model_id,
            model_label: context.model_label,
            reasoning_effort: context.reasoning_effort,
            summary: None,
            summary_updated_at: None,
            created_at: now,
            updated_at: now,
            events_path,
            import_source: None,
        };

        self.conn.execute(
            "insert into sessions
             (id, title, workspace_path, origin, workspace_mode, branch, worktree_name, provider_id, provider_label, model_id, model_label, reasoning_effort, created_at, updated_at, events_path, workspace_identity_json, parent_session_id)
             values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
            params![
                session.id.to_string(),
                session.title,
                session.workspace_path.to_string_lossy(),
                session.origin.as_str(),
                session.workspace_mode.as_str(),
                session.branch,
                session.worktree_name,
                session.provider_id,
                session.provider_label,
                session.model_id,
                session.model_label,
                session.reasoning_effort,
                session.created_at.to_rfc3339(),
                session.updated_at.to_rfc3339(),
                session.events_path.to_string_lossy(),
                serde_json::to_string(&session.workspace_identity)?,
                session.parent_session_id.map(|id| id.to_string()),
            ],
        )?;

        if let Err(error) = self.append_event(
            session.id,
            SessionEventKind::SessionCreated,
            "Session created",
            serde_json::json!({
                "origin": session.origin.as_str(),
                "workspaceMode": session.workspace_mode.as_str(),
                "workspacePath": session.workspace_path,
                "workspaceIdentity": session.workspace_identity,
                "branch": session.branch,
                "worktreeName": session.worktree_name,
                "providerId": session.provider_id,
                "providerLabel": session.provider_label,
                "modelId": session.model_id,
                "modelLabel": session.model_label,
                "reasoningEffort": session.reasoning_effort,
            }),
        ) {
            // The session is not usable without its first durable event. A full
            // disk can reject the JSONL write after SQLite accepted the row.
            match self.conn.execute(
                "delete from sessions where id = ?1",
                params![session.id.to_string()],
            ) {
                Ok(_) => {
                    if let Err(cleanup_error) = std::fs::remove_file(&session.events_path) {
                        if cleanup_error.kind() != std::io::ErrorKind::NotFound {
                            eprintln!(
                                "could not remove incomplete session log {}: {cleanup_error}",
                                session.events_path.display()
                            );
                        }
                    }
                }
                Err(cleanup_error) => {
                    eprintln!(
                        "could not remove incomplete session {}: {cleanup_error}",
                        session.id
                    );
                }
            }
            return Err(error);
        }

        self.get_session(session.id)?
            .ok_or_else(|| anyhow!("session was not persisted"))
    }

    pub fn get_session(&self, session_id: Uuid) -> Result<Option<Session>> {
        self.conn
            .query_row(
                "select id, title, workspace_path, origin, created_at, updated_at, events_path
                 , workspace_mode, branch, worktree_name, provider_id, provider_label, model_id, model_label, reasoning_effort, summary, summary_updated_at, workspace_identity_json, parent_session_id, import_source_json
                 from sessions where id = ?1",
                params![session_id.to_string()],
                row_to_session,
            )
            .optional()
            .map_err(Into::into)
    }

    pub fn set_workspace_identity(
        &self,
        session_id: Uuid,
        roots: &[PathBuf],
        active_root: &Path,
    ) -> Result<Session> {
        let session = self
            .get_session(session_id)?
            .ok_or_else(|| anyhow!("session not found"))?;
        let identity = session.workspace_identity.updated(
            &session.workspace_path,
            session.workspace_mode,
            roots,
            active_root,
        )?;
        if identity.roots == session.workspace_identity.roots
            && identity.active_root_id == session.workspace_identity.active_root_id
        {
            return Ok(session);
        }
        self.conn.execute(
            "update sessions set workspace_identity_json = ?1 where id = ?2",
            params![serde_json::to_string(&identity)?, session_id.to_string()],
        )?;
        self.append_event(
            session_id,
            SessionEventKind::SystemEvent,
            "Workspace roots changed",
            serde_json::json!({ "workspaceIdentity": identity }),
        )?;
        self.get_session(session_id)?
            .ok_or_else(|| anyhow!("session disappeared after Workspace update"))
    }

    /// The newest chat the user started.
    ///
    /// A session another chat's turn started — a research sub-agent run — is
    /// not a chat the user can resume, so it never answers "the latest chat".
    pub fn latest_session(&self) -> Result<Option<Session>> {
        self.conn
            .query_row(
                "select id, title, workspace_path, origin, created_at, updated_at, events_path
                 , workspace_mode, branch, worktree_name, provider_id, provider_label, model_id, model_label, reasoning_effort, summary, summary_updated_at, workspace_identity_json, parent_session_id, import_source_json
                 from sessions where parent_session_id is null order by updated_at desc limit 1",
                [],
                row_to_session,
            )
            .optional()
            .map_err(Into::into)
    }

    pub fn list_sessions(&self) -> Result<Vec<Session>> {
        self.list_sessions_limited(None)
    }

    /// List sessions newest-first. `limit` caps the result for UI shells that
    /// only need the recent set (sidebar / warm-up).
    pub fn list_sessions_limited(&self, limit: Option<usize>) -> Result<Vec<Session>> {
        let sql = if limit.is_some() {
            "select id, title, workspace_path, origin, created_at, updated_at, events_path
             , workspace_mode, branch, worktree_name, provider_id, provider_label, model_id, model_label, reasoning_effort, summary, summary_updated_at, workspace_identity_json, parent_session_id, import_source_json
             from sessions order by updated_at desc limit ?1"
        } else {
            "select id, title, workspace_path, origin, created_at, updated_at, events_path
             , workspace_mode, branch, worktree_name, provider_id, provider_label, model_id, model_label, reasoning_effort, summary, summary_updated_at, workspace_identity_json, parent_session_id, import_source_json
             from sessions order by updated_at desc"
        };
        let mut stmt = self.conn.prepare(sql)?;
        let rows = if let Some(limit) = limit {
            stmt.query_map(params![limit as i64], row_to_session)?
        } else {
            stmt.query_map([], row_to_session)?
        };
        // One row whose stored values no longer decode must not empty the
        // whole sidebar. Database errors still fail the listing.
        let mut sessions = Vec::new();
        for row in rows {
            match row {
                Ok(session) => sessions.push(session),
                Err(
                    error @ (rusqlite::Error::FromSqlConversionFailure(..)
                    | rusqlite::Error::InvalidColumnType(..)
                    | rusqlite::Error::IntegralValueOutOfRange(..)),
                ) => eprintln!("skipped a session row that could not be read: {error}"),
                Err(error) => return Err(error.into()),
            }
        }
        Ok(sessions)
    }

    pub fn rename_session(
        &self,
        session_id: Uuid,
        title: impl Into<String>,
    ) -> Result<Option<Session>> {
        let title = title.into().trim().to_string();
        let title = normalize_session_title(title)?;

        let transaction = self.conn.unchecked_transaction()?;
        let changed = transaction.execute(
            "update sessions set title = ?1 where id = ?2",
            params![title, session_id.to_string()],
        )?;
        if changed == 0 {
            return Ok(None);
        }
        transaction.execute(
            "insert into session_titles(session_id, source, expected_title, task)
             values (?1, 'manual', ?2, '')
             on conflict(session_id) do update set source = 'manual', expected_title = ?2, task = ''",
            params![session_id.to_string(), title],
        )?;
        transaction.commit()?;
        self.get_session(session_id)
    }

    pub fn update_session_summary(
        &self,
        session_id: Uuid,
        summary: impl Into<String>,
    ) -> Result<Option<Session>> {
        let summary = normalize_session_summary(summary.into())?;
        let updated_at = Utc::now();
        let changed = self.conn.execute(
            "update sessions set summary = ?1, summary_updated_at = ?2 where id = ?3",
            params![summary, updated_at.to_rfc3339(), session_id.to_string()],
        )?;
        if changed == 0 {
            return Ok(None);
        }
        self.get_session(session_id)
    }

    pub fn update_session_branch(
        &self,
        session_id: Uuid,
        branch: impl Into<String>,
    ) -> Result<Option<Session>> {
        let branch = branch.into();
        validate_branch_name(&branch)?;
        let changed = self.conn.execute(
            "update sessions set branch = ?1, updated_at = ?2 where id = ?3",
            params![branch, Utc::now().to_rfc3339(), session_id.to_string()],
        )?;
        if changed == 0 {
            return Ok(None);
        }
        self.get_session(session_id)
    }

    /// Deletes a chat and the sub-agent sessions its turns started.
    ///
    /// A sub-agent run is kept for audit but is not a chat of its own, so once
    /// the chat that started it is gone it would be invisible junk. The whole
    /// tree goes: a chat opened from a call card can run research of its own,
    /// and that session would otherwise be orphaned the same way. One that
    /// cannot be removed does not fail the delete the user did ask for.
    pub fn delete_session(&self, session_id: Uuid) -> Result<bool> {
        self.prepare_feature_session_deletion(session_id)?;
        let deleted = self.delete_session_only(session_id)?;
        let mut pending = self.child_session_ids(session_id)?;
        let mut removed = 0usize;
        while let Some(child) = pending.pop() {
            if removed >= MAX_SUBAGENT_SESSION_TREE {
                eprintln!(
                    "stopped removing sub-agent sessions after {MAX_SUBAGENT_SESSION_TREE} of them"
                );
                break;
            }
            removed += 1;
            match self.delete_session_only(child) {
                Ok(_) => {
                    if let Ok(grandchildren) = self.child_session_ids(child) {
                        pending.extend(grandchildren);
                    }
                }
                Err(error) => eprintln!("could not remove sub-agent session {child}: {error}"),
            }
        }
        Ok(deleted)
    }

    /// The sessions this chat's turns started, whatever they were called.
    fn child_session_ids(&self, session_id: Uuid) -> Result<Vec<Uuid>> {
        let mut stmt = self
            .conn
            .prepare("select id from sessions where parent_session_id = ?1")?;
        let rows = stmt.query_map(params![session_id.to_string()], |row| {
            row.get::<_, String>(0)
        })?;
        let mut children = Vec::new();
        for row in rows {
            children.push(Uuid::parse_str(&row?)?);
        }
        Ok(children)
    }

    fn delete_session_only(&self, session_id: Uuid) -> Result<bool> {
        let Some(session) = self.get_session(session_id)? else {
            let orphaned_events = self.session_events_path(session_id)?;
            if let Err(error) = std::fs::remove_file(&orphaned_events) {
                if error.kind() != std::io::ErrorKind::NotFound {
                    eprintln!(
                        "could not remove orphaned session event log {}: {error}",
                        orphaned_events.display()
                    );
                }
            }
            self.remove_private_session_data(session_id);
            return Ok(false);
        };

        let events_path = self.session_events_path(session.id)?;
        let event_file = if events_path.exists() {
            Some(open_session_event_log_for_append(&events_path)?)
        } else {
            None
        };
        let event_lock = event_file
            .as_ref()
            .map(|file| lock_session_event_file(file, SessionEventFileLockKind::Exclusive))
            .transpose()
            .with_context(|| format!("lock {} for deletion", events_path.display()))?;

        let transaction = self.conn.unchecked_transaction()?;
        transaction.execute(
            "delete from project_import_metadata_commits where session_id = ?1",
            params![session.id.to_string()],
        )?;
        transaction.execute(
            "delete from project_imports where session_id = ?1",
            params![session.id.to_string()],
        )?;
        transaction.execute(
            "delete from provider_session_bindings where session_id = ?1",
            params![session_id.to_string()],
        )?;
        transaction.execute(
            "delete from mutation_proposals where session_id = ?1",
            params![session_id.to_string()],
        )?;
        let changed = transaction.execute(
            "delete from sessions where id = ?1",
            params![session_id.to_string()],
        )?;
        transaction.commit()?;

        drop(event_lock);
        drop(event_file);
        if let Err(error) = std::fs::remove_file(&events_path) {
            if error.kind() != std::io::ErrorKind::NotFound {
                // The database deletion is already durable, so do not report a
                // false transactional failure. A repeated delete retries this
                // private orphan cleanup via the branch above.
                eprintln!(
                    "could not remove deleted session event log {}: {error}",
                    events_path.display()
                );
            }
        }
        self.remove_private_session_data(session_id);
        Ok(changed > 0)
    }

    /// A chat's private workspace and spill copies go with its chat. Best-effort:
    /// the chat is already deleted, and a repeated delete retries this.
    fn remove_private_session_data(&self, session_id: Uuid) {
        if let Err(error) = self.paths.remove_chat_workspace(session_id) {
            eprintln!("could not remove the private workspace of chat {session_id}: {error}");
        }
        if let Err(error) = crate::efficiency::spill::remove_session(&self.paths, session_id) {
            eprintln!("could not remove the spill copies of chat {session_id}: {error}");
        }
    }

    pub fn create_mutation_proposal(
        &self,
        session_id: Uuid,
        turn_id: Option<Uuid>,
        path: impl Into<String>,
        content: impl Into<String>,
        expected_hash: Option<String>,
        base_exists: bool,
    ) -> Result<MutationProposal> {
        self.create_mutation_proposal_at_root(
            session_id,
            turn_id,
            None,
            path,
            content,
            expected_hash,
            base_exists,
        )
    }

    pub fn create_mutation_proposal_at_root(
        &self,
        session_id: Uuid,
        turn_id: Option<Uuid>,
        root_id: Option<&str>,
        path: impl Into<String>,
        content: impl Into<String>,
        expected_hash: Option<String>,
        base_exists: bool,
    ) -> Result<MutationProposal> {
        self.create_mutation_proposal_at_root_with_approval(
            session_id,
            turn_id,
            root_id,
            path,
            content,
            expected_hash,
            base_exists,
            true,
        )
    }

    /// Persist approval visibility in the same insert as the proposal. Callers
    /// must resolve authorization before passing false: a history reader must
    /// never recover a preauthorized write as a request for user approval.
    pub fn create_mutation_proposal_at_root_with_approval(
        &self,
        session_id: Uuid,
        turn_id: Option<Uuid>,
        root_id: Option<&str>,
        path: impl Into<String>,
        content: impl Into<String>,
        expected_hash: Option<String>,
        base_exists: bool,
        approval_required: bool,
    ) -> Result<MutationProposal> {
        let session = self
            .get_session(session_id)?
            .ok_or_else(|| anyhow!("unknown session {session_id}"))?;
        let workspace_path = match root_id {
            Some(id) => session
                .workspace_identity
                .root(id)
                .ok_or_else(|| anyhow!("workspace root is not in this session"))?
                .to_path_buf(),
            None => session.workspace_path,
        };
        let path = normalize_mutation_path(path.into())?;
        let content = content.into();
        if content.len() > MAX_MUTATION_PROPOSAL_CONTENT_BYTES {
            return Err(anyhow!("mutation proposal content is too large"));
        }
        if content.as_bytes().contains(&0) {
            return Err(anyhow!("binary mutation proposals are not supported"));
        }
        if base_exists && expected_hash.as_deref().map_or(true, str::is_empty) {
            return Err(anyhow!(
                "an existing file mutation requires its expected content hash"
            ));
        }
        let now = Utc::now();
        let proposal = MutationProposal {
            id: Uuid::new_v4(),
            session_id,
            turn_id,
            workspace_path,
            path,
            operation: if base_exists {
                MutationProposalOperation::Update
            } else {
                MutationProposalOperation::Create
            },
            content,
            expected_hash,
            base_exists,
            status: MutationProposalStatus::Pending,
            error: None,
            created_at: now,
            updated_at: now,
        };
        self.conn.execute(
            "insert into mutation_proposals
             (id, session_id, turn_id, workspace_path, path, operation, content, expected_hash, base_exists, status, error, created_at, updated_at, surfaced_at)
             values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
            params![
                proposal.id.to_string(),
                proposal.session_id.to_string(),
                proposal.turn_id.map(|id| id.to_string()),
                proposal.workspace_path.to_string_lossy(),
                proposal.path,
                proposal.operation.as_str(),
                stored_body::pack_text(&proposal.content),
                proposal.expected_hash,
                proposal.base_exists,
                proposal.status.as_str(),
                proposal.error,
                proposal.created_at.to_rfc3339(),
                proposal.updated_at.to_rfc3339(),
                (!approval_required).then(|| now.to_rfc3339()),
            ],
        )?;
        self.get_mutation_proposal(proposal.id)?
            .ok_or_else(|| anyhow!("mutation proposal was not persisted"))
    }

    pub(crate) fn save_recorded_edit(&self, edit: &crate::mutations::RecordedEdit) -> Result<()> {
        self.conn.execute(
            "insert into recorded_edits(id,session_id,turn_id,workspace_path,entries_json)
             values (?1,?2,?3,?4,?5)",
            params![
                edit.id.to_string(),
                edit.session_id.to_string(),
                edit.turn_id.to_string(),
                edit.workspace
                    .to_str()
                    .context("workspace path is not Unicode")?,
                stored_body::pack_bytes(
                    &serde_json::to_vec(&edit.entries)?,
                    stored_body::MAX_UNPACKED_BODY
                )?,
            ],
        )?;
        Ok(())
    }

    pub(crate) fn recorded_edit(
        &self,
        session_id: Uuid,
        turn_id: Uuid,
        id: Uuid,
    ) -> Result<Option<crate::mutations::RecordedEdit>> {
        self.conn.query_row(
            "select workspace_path,entries_json from recorded_edits where session_id=?1 and turn_id=?2 and id=?3",
            params![session_id.to_string(), turn_id.to_string(), id.to_string()],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, Vec<u8>>(1)?)),
        ).optional()?.map(|(workspace, entries)| {
            let json = stored_body::unpack_bytes(&entries, stored_body::MAX_UNPACKED_BODY)?;
            Ok(crate::mutations::RecordedEdit {
                id, session_id, turn_id, workspace: PathBuf::from(workspace),
                entries: serde_json::from_slice(&json)?,
            })
        }).transpose()
    }

    pub(crate) fn remove_recorded_edit(&self, id: Uuid) -> Result<()> {
        self.conn
            .execute("delete from recorded_edits where id=?1", [id.to_string()])?;
        Ok(())
    }

    pub fn get_mutation_proposal(&self, proposal_id: Uuid) -> Result<Option<MutationProposal>> {
        self.conn
            .query_row(
                "select id, session_id, turn_id, workspace_path, path, operation, content, expected_hash, base_exists, status, error, created_at, updated_at
                 from mutation_proposals where id = ?1",
                params![proposal_id.to_string()],
                row_to_mutation_proposal,
            )
            .optional()
            .map_err(Into::into)
    }

    pub fn mutation_proposal_status_for_turn(
        &self,
        proposal_id: Uuid,
        session_id: Uuid,
        turn_id: Option<Uuid>,
    ) -> Result<Option<MutationProposalStatus>> {
        let status: Option<String> = self
            .conn
            .query_row(
                "select status from mutation_proposals where id = ?1 and session_id = ?2 and turn_id is ?3",
                params![
                    proposal_id.to_string(),
                    session_id.to_string(),
                    turn_id.map(|id| id.to_string()),
                ],
                |row| row.get(0),
            )
            .optional()?;
        Ok(status.as_deref().map(MutationProposalStatus::from_str))
    }

    /// Whether this turn already applied an edit to this path.
    ///
    /// A turn's line count is measured from the content before its *first* edit
    /// of a path. When this process did not see that edit — the app restarted,
    /// the baseline expired, or another process applied it — the count cannot
    /// be measured from here and the path keeps its per-edit counts.
    pub fn applied_edit_exists(&self, session_id: Uuid, turn_id: Uuid, path: &str) -> Result<bool> {
        let applied: Option<i64> = self
            .conn
            .query_row(
                "select 1 from mutation_proposals
                 where session_id = ?1 and turn_id = ?2 and path = ?3 and status = ?4
                 limit 1",
                params![
                    session_id.to_string(),
                    turn_id.to_string(),
                    path,
                    MutationProposalStatus::Applied.as_str(),
                ],
                |row| row.get(0),
            )
            .optional()?;
        Ok(applied.is_some())
    }

    /// Where a turn's first write of this path started, read back from the
    /// turn's own records.
    ///
    /// The ledger keeps that content in memory, so a process that did not see
    /// the first write — the app restarted mid-turn, the base outlived its life,
    /// the ceilings made room — has nothing to measure the later ones against.
    /// What the turn recorded is still here: the content every applied edit
    /// replaced, oldest first, and the proposal each applied write came from.
    /// The earliest entry for a path *is* where the turn began — provided this
    /// edit did not write it. `edit` names the record of the write being
    /// measured, whose replaced content is where that edit started and not where
    /// the turn did, so it is skipped even when nothing older was kept. The
    /// content returned is always the turn's start, never a later edit's.
    ///
    /// `None` is an honest abstention for a path nothing here can place, and the
    /// caller keeps its per-edit counts. Both scans are bounded by rows and
    /// bytes, so one lookup cannot become an unbounded read of a long turn.
    pub(crate) fn turn_start_baseline(
        &self,
        session_id: Uuid,
        turn_id: Uuid,
        path: &str,
        edit: Uuid,
    ) -> Result<Option<Vec<u8>>> {
        let wanted = crate::turn_changes::normalized_path(path);
        let mut statement = self.conn.prepare(
            "select entries_json from recorded_edits
             where session_id = ?1 and turn_id = ?2 and id <> ?3
             order by rowid limit ?4",
        )?;
        let rows = statement.query_map(
            params![
                session_id.to_string(),
                turn_id.to_string(),
                edit.to_string(),
                TURN_BASELINE_SCAN_ROWS
            ],
            |row| match row.get_ref(0)? {
                rusqlite::types::ValueRef::Blob(bytes) => Ok(bytes.to_vec()),
                other => Ok(other.as_str()?.as_bytes().to_vec()),
            },
        )?;
        let mut start: Option<Option<Vec<u8>>> = None;
        let mut decoded = 0usize;
        'rows: for row in rows {
            let packed = row?;
            if decoded.saturating_add(packed.len()) > TURN_BASELINE_SCAN_BYTES {
                break;
            }
            // Rows from before the packing change are plain JSON, whose bytes
            // were a JSON array of numbers; the entry reader takes both.
            let json = stored_body::unpack_bytes(&packed, stored_body::MAX_UNPACKED_BODY)?;
            decoded = decoded.saturating_add(json.len());
            if decoded > TURN_BASELINE_SCAN_BYTES {
                break;
            }
            let entries: Vec<crate::mutations::RecordedEditEntry> = serde_json::from_slice(&json)?;
            for entry in &entries {
                let (entry_path, before) = entry.wrote();
                if crate::turn_changes::normalized_path(entry_path) == wanted {
                    start = Some(before.map(<[u8]>::to_vec));
                    break 'rows;
                }
            }
        }
        match start {
            // A base this size is one the ledger will not hold either.
            Some(Some(bytes)) if bytes.len() >= crate::turn_changes::MAX_BASE_BYTES => Ok(None),
            Some(Some(bytes)) => Ok(Some(bytes)),
            // The first write recorded no restore content. A path this turn
            // created began as nothing; anything else cannot be measured.
            Some(None) => self.turn_created_path(session_id, turn_id, &wanted),
            None => Ok(None),
        }
    }

    /// Whether the turn itself created this path, judged by the first approval
    /// it made for it. Only an applied create says so: an approval that expected
    /// an existing file, or one that was never applied, says nothing about where
    /// the turn started.
    fn turn_created_path(
        &self,
        session_id: Uuid,
        turn_id: Uuid,
        path: &str,
    ) -> Result<Option<Vec<u8>>> {
        let mut statement = self.conn.prepare(
            "select path, base_exists, status from mutation_proposals
             where session_id = ?1 and turn_id = ?2
             order by rowid limit ?3",
        )?;
        let rows = statement.query_map(
            params![
                session_id.to_string(),
                turn_id.to_string(),
                TURN_BASELINE_SCAN_ROWS
            ],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, bool>(1)?,
                    row.get::<_, String>(2)?,
                ))
            },
        )?;
        for row in rows {
            let (proposal_path, base_exists, status) = row?;
            if crate::turn_changes::normalized_path(&proposal_path) != path {
                continue;
            }
            let created = !base_exists
                && MutationProposalStatus::from_str(&status) == MutationProposalStatus::Applied;
            return Ok(created.then(Vec::new));
        }
        Ok(None)
    }

    pub fn list_pending_mutation_proposals(
        &self,
        session_id: Uuid,
    ) -> Result<Vec<MutationProposal>> {
        let mut stmt = self.conn.prepare(
            "select id, session_id, turn_id, workspace_path, path, operation, content, expected_hash, base_exists, status, error, created_at, updated_at
             from mutation_proposals where session_id = ?1 and status = 'pending'
             order by created_at asc",
        )?;
        let rows = stmt.query_map(params![session_id.to_string()], row_to_mutation_proposal)?;
        rows.collect::<std::result::Result<Vec<_>, _>>()
            .map_err(Into::into)
    }

    pub fn has_unresolved_mutations(&self, session_id: Uuid, turn_ids: &[Uuid]) -> Result<bool> {
        Ok(self.conn.query_row(
            "select exists(select 1 from mutation_proposals
             where session_id = ?1 and status in ('pending', 'applying')
               and turn_id in (select value from json_each(?2)))",
            params![session_id.to_string(), serde_json::to_string(turn_ids)?],
            |row| row.get(0),
        )?)
    }

    pub fn has_applied_workspace_edit_after(
        &self,
        session_id: Uuid,
        workspace: &str,
        observed_at: DateTime<Utc>,
    ) -> Result<bool> {
        Ok(self.conn.query_row(
            "select exists(select 1 from mutation_proposals
             where session_id = ?1 and status = 'applied' and workspace_path = ?2 and updated_at > ?3)",
            params![session_id.to_string(), workspace, observed_at.to_rfc3339()],
            |row| row.get(0),
        )?)
    }

    /// Pending proposals that have not yet been written into the session event
    /// log as approval cards. Used so long-session recovery cannot re-append.
    pub fn list_unsurfaced_pending_mutation_proposals(
        &self,
        session_id: Uuid,
    ) -> Result<Vec<MutationProposal>> {
        let mut stmt = self.conn.prepare(
            "select id, session_id, turn_id, workspace_path, path, operation, content, expected_hash, base_exists, status, error, created_at, updated_at
             from mutation_proposals
             where session_id = ?1 and status = 'pending' and surfaced_at is null
             order by created_at asc",
        )?;
        let rows = stmt.query_map(params![session_id.to_string()], row_to_mutation_proposal)?;
        rows.collect::<std::result::Result<Vec<_>, _>>()
            .map_err(Into::into)
    }

    pub fn mark_mutation_proposal_surfaced(&self, proposal_id: Uuid) -> Result<bool> {
        let changed = self.conn.execute(
            "update mutation_proposals set surfaced_at = ?1
             where id = ?2 and status = 'pending' and surfaced_at is null",
            params![Utc::now().to_rfc3339(), proposal_id.to_string()],
        )?;
        Ok(changed > 0)
    }

    pub fn list_pending_mutation_proposals_all(
        &self,
        limit: usize,
    ) -> Result<Vec<MutationProposal>> {
        let mut stmt = self.conn.prepare(
            "select id, session_id, turn_id, workspace_path, path, operation, content, expected_hash, base_exists, status, error, created_at, updated_at
             from mutation_proposals where status = 'pending'
             order by created_at asc limit ?1",
        )?;
        let rows = stmt.query_map(params![limit as i64], row_to_mutation_proposal)?;
        rows.collect::<std::result::Result<Vec<_>, _>>()
            .map_err(Into::into)
    }

    pub fn resolve_mutation_proposal_status(
        &self,
        proposal_id: Uuid,
        status: MutationProposalStatus,
        error: Option<String>,
    ) -> Result<MutationProposal> {
        if matches!(
            status,
            MutationProposalStatus::Pending | MutationProposalStatus::Applying
        ) {
            return Err(anyhow!("a mutation decision must leave pending state"));
        }
        let current = self
            .get_mutation_proposal(proposal_id)?
            .ok_or_else(|| anyhow!("unknown mutation proposal {proposal_id}"))?;
        if current.status != MutationProposalStatus::Pending {
            if current.status == status {
                return Ok(current);
            }
            return Err(anyhow!(
                "mutation proposal is already {}",
                current.status.as_str()
            ));
        }
        let updated_at = Utc::now();
        let changed = self.conn.execute(
            "update mutation_proposals set status = ?1, error = ?2, updated_at = ?3
             where id = ?4 and status = 'pending'",
            params![
                status.as_str(),
                error,
                updated_at.to_rfc3339(),
                proposal_id.to_string(),
            ],
        )?;
        if changed == 0 {
            return Err(anyhow!("mutation proposal changed while resolving"));
        }
        self.get_mutation_proposal(proposal_id)?
            .ok_or_else(|| anyhow!("mutation proposal disappeared while resolving"))
    }

    pub fn claim_mutation_proposal(&self, proposal_id: Uuid) -> Result<MutationProposal> {
        let updated_at = Utc::now();
        let changed = self.conn.execute(
            "update mutation_proposals set status = 'applying', error = null, updated_at = ?1
             where id = ?2 and status = 'pending'",
            params![updated_at.to_rfc3339(), proposal_id.to_string()],
        )?;
        if changed == 0 {
            let current = self
                .get_mutation_proposal(proposal_id)?
                .ok_or_else(|| anyhow!("unknown mutation proposal {proposal_id}"))?;
            return Err(anyhow!(
                "mutation proposal is already {}",
                current.status.as_str()
            ));
        }
        self.get_mutation_proposal(proposal_id)?
            .ok_or_else(|| anyhow!("mutation proposal disappeared while claiming"))
    }

    pub fn finish_claimed_mutation_proposal(
        &self,
        proposal_id: Uuid,
        status: MutationProposalStatus,
        error: Option<String>,
    ) -> Result<MutationProposal> {
        if !matches!(
            status,
            MutationProposalStatus::Applied | MutationProposalStatus::Failed
        ) {
            return Err(anyhow!(
                "a claimed mutation may only finish as applied or failed"
            ));
        }
        let updated_at = Utc::now();
        let changed = self.conn.execute(
            "update mutation_proposals set status = ?1, error = ?2, updated_at = ?3
             where id = ?4 and status = 'applying'",
            params![
                status.as_str(),
                error,
                updated_at.to_rfc3339(),
                proposal_id.to_string(),
            ],
        )?;
        if changed == 0 {
            let current = self
                .get_mutation_proposal(proposal_id)?
                .ok_or_else(|| anyhow!("unknown mutation proposal {proposal_id}"))?;
            if current.status == status {
                return Ok(current);
            }
            return Err(anyhow!(
                "mutation proposal changed while it was being applied"
            ));
        }
        self.get_mutation_proposal(proposal_id)?
            .ok_or_else(|| anyhow!("mutation proposal disappeared while finishing"))
    }

    pub fn list_applying_mutation_proposals(&self) -> Result<Vec<MutationProposal>> {
        let mut stmt = self.conn.prepare(
            "select id, session_id, turn_id, workspace_path, path, operation, content, expected_hash, base_exists, status, error, created_at, updated_at
             from mutation_proposals where status = 'applying'
             order by updated_at asc limit 1000",
        )?;
        let rows = stmt.query_map([], row_to_mutation_proposal)?;
        rows.collect::<std::result::Result<Vec<_>, _>>()
            .map_err(Into::into)
    }

    pub fn update_session_model(
        &self,
        session_id: Uuid,
        provider_id: Option<String>,
        provider_label: Option<String>,
        model_id: Option<String>,
        model_label: Option<String>,
        reasoning_effort: Option<String>,
    ) -> Result<Option<Session>> {
        // Gyro sessions are local and model-agnostic. When the user hands the
        // same chat to another provider or model, drop provider-side resume
        // cursors so the next turn rebuilds continuity from local history
        // instead of a foreign agent session the new model cannot open.
        let previous = self.get_session(session_id)?;
        let Some(previous) = previous else {
            return Ok(None);
        };
        let provider_changed = previous.provider_id != provider_id;
        let model_changed = previous.model_id != model_id;
        let changed = self.conn.execute(
            "update sessions
             set provider_id = ?1, provider_label = ?2, model_id = ?3, model_label = ?4, reasoning_effort = ?5
             where id = ?6",
            params![
                provider_id,
                provider_label,
                model_id,
                model_label,
                reasoning_effort,
                session_id.to_string(),
            ],
        )?;
        if changed == 0 {
            return Ok(None);
        }
        if provider_changed || model_changed {
            if let Some(source) = previous
                .import_source
                .as_ref()
                .filter(|source| !source.fresh_session_requested)
            {
                // Keep the imported native cursor so selecting its original
                // model again can resume it. The runner rejects incompatible
                // models until the user explicitly requests a fresh session.
                self.conn.execute("delete from provider_session_bindings where session_id = ?1 and provider_id != ?2", params![session_id.to_string(), source.source_kind.provider_id()])?;
            } else {
                let _ = self.clear_all_provider_session_bindings(session_id)?;
            }
        }
        self.get_session(session_id)
    }

    /// Drop every provider resume cursor for a local session.
    ///
    /// Used when the chat is handed to another model so the next turn is not
    /// pinned to a foreign agent conversation the new model cannot reopen.
    pub fn clear_all_provider_session_bindings(&self, session_id: Uuid) -> Result<bool> {
        let changed = self.conn.execute(
            "delete from provider_session_bindings where session_id = ?1",
            params![session_id.to_string()],
        )?;
        Ok(changed > 0)
    }

    pub fn get_provider_session_binding(
        &self,
        session_id: Uuid,
        provider_id: &str,
    ) -> Result<Option<ProviderSessionBinding>> {
        self.conn
            .query_row(
                "select session_id, provider_id, model_id, model_label, reasoning_effort, resume_cursor_json, status, last_error, updated_at
                 from provider_session_bindings
                 where session_id = ?1 and provider_id = ?2",
                params![session_id.to_string(), provider_id],
                row_to_provider_session_binding,
            )
            .optional()
            .map_err(Into::into)
    }

    // Keep the persisted binding fields explicit at this storage boundary; changing this
    // established public API would force unrelated desktop and CLI call-site churn.
    #[allow(clippy::too_many_arguments)]
    pub fn upsert_provider_session_binding(
        &self,
        session_id: Uuid,
        provider_id: impl Into<String>,
        model_id: Option<String>,
        model_label: Option<String>,
        reasoning_effort: Option<String>,
        resume_cursor_json: Value,
        status: impl Into<String>,
        last_error: Option<String>,
    ) -> Result<ProviderSessionBinding> {
        self.get_session(session_id)?
            .ok_or_else(|| anyhow!("unknown session {session_id}"))?;
        let provider_id = normalize_provider_binding_text("provider id", provider_id.into())?;
        let status = normalize_provider_binding_text("provider binding status", status.into())?;
        let resume_cursor_json = validate_provider_resume_cursor(resume_cursor_json)?;
        let resume_cursor_text = serde_json::to_string(&resume_cursor_json)?;
        let updated_at = Utc::now();

        self.conn.execute(
            "insert into provider_session_bindings
             (session_id, provider_id, model_id, model_label, reasoning_effort, resume_cursor_json, status, last_error, updated_at)
             values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
             on conflict(session_id, provider_id) do update set
               model_id = excluded.model_id,
               model_label = excluded.model_label,
               reasoning_effort = excluded.reasoning_effort,
               resume_cursor_json = excluded.resume_cursor_json,
               status = excluded.status,
               last_error = excluded.last_error,
               updated_at = excluded.updated_at",
            params![
                session_id.to_string(),
                provider_id,
                model_id,
                model_label,
                reasoning_effort,
                resume_cursor_text,
                status,
                last_error,
                updated_at.to_rfc3339(),
            ],
        )?;

        self.get_provider_session_binding(session_id, &provider_id)?
            .ok_or_else(|| anyhow!("provider session binding was not persisted"))
    }

    pub fn clear_provider_session_binding(
        &self,
        session_id: Uuid,
        provider_id: &str,
    ) -> Result<bool> {
        let changed = self.conn.execute(
            "delete from provider_session_bindings where session_id = ?1 and provider_id = ?2",
            params![session_id.to_string(), provider_id],
        )?;
        Ok(changed > 0)
    }

    pub fn get_project_capability_policy(
        &self,
        workspace_key: &str,
    ) -> Result<ProjectCapabilityPolicy> {
        let workspace_key = normalize_workspace_key(workspace_key)?;
        let stored = self
            .conn
            .query_row(
                "select policy_json, revision from project_capability_policies where workspace_key = ?1",
                params![workspace_key],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, u64>(1)?)),
            )
            .optional()?;
        let Some((stored, stored_revision)) = stored else {
            return Ok(ProjectCapabilityPolicy::defaults(workspace_key));
        };
        let policy = serde_json::from_str::<ProjectCapabilityPolicy>(&stored)
            .ok()
            // A policy saved before a capability class existed keeps its own
            // choices and picks up the safe default for the new class.
            .map(ProjectCapabilityPolicy::with_missing_classes_defaulted)
            .filter(|policy| policy.validate().is_ok())
            .filter(|policy| policy.workspace_key == workspace_key);
        Ok(policy
            .unwrap_or_else(|| ProjectCapabilityPolicy::deny_all(workspace_key, stored_revision)))
    }

    pub fn save_project_capability_policy(
        &self,
        mut policy: ProjectCapabilityPolicy,
        expected_revision: Option<u64>,
    ) -> Result<ProjectCapabilityPolicy> {
        policy.workspace_key = normalize_workspace_key(&policy.workspace_key)?;
        policy.validate()?;
        let current = self.get_project_capability_policy(&policy.workspace_key)?;
        if let Some(expected_revision) = expected_revision {
            if current.revision != expected_revision {
                return Err(anyhow!(
                    "capability policy changed; expected revision {expected_revision}, found {}",
                    current.revision
                ));
            }
        }
        policy.revision = current.revision.saturating_add(1);
        policy.updated_at = Utc::now();
        policy.validate()?;
        let encoded = serde_json::to_string(&policy)?;
        let saved = self.conn.execute(
            "insert into project_capability_policies
             (workspace_key, policy_json, revision, updated_at)
             values (?1, ?2, ?3, ?4)
             on conflict(workspace_key) do update set
               policy_json = excluded.policy_json,
               revision = excluded.revision,
               updated_at = excluded.updated_at
             where project_capability_policies.revision = ?5",
            params![
                policy.workspace_key,
                encoded,
                policy.revision,
                policy.updated_at.to_rfc3339(),
                current.revision,
            ],
        )?;
        anyhow::ensure!(
            saved == 1,
            "capability policy changed; reload and try again"
        );
        Ok(policy)
    }

    pub fn append_event(
        &self,
        session_id: Uuid,
        kind: SessionEventKind,
        message: impl Into<String>,
        payload: Value,
    ) -> Result<SessionEvent> {
        self.append_event_with_turn_id(session_id, kind, message, payload, None)
    }

    pub fn append_user_turn_message(
        &self,
        session_id: Uuid,
        message: impl Into<String>,
        payload: Value,
    ) -> Result<SessionEvent> {
        self.append_user_turn_message_with_turn_id(session_id, message, payload, Uuid::new_v4())
    }

    pub fn append_user_turn_message_with_turn_id(
        &self,
        session_id: Uuid,
        message: impl Into<String>,
        payload: Value,
        turn_id: Uuid,
    ) -> Result<SessionEvent> {
        self.append_event_with_turn_id(
            session_id,
            SessionEventKind::UserMessage,
            message,
            payload_with_turn_id(payload, turn_id),
            Some(turn_id),
        )
    }

    pub fn append_event_with_turn_id(
        &self,
        session_id: Uuid,
        kind: SessionEventKind,
        message: impl Into<String>,
        payload: Value,
        turn_id: Option<Uuid>,
    ) -> Result<SessionEvent> {
        if kind == SessionEventKind::Unknown {
            return Err(anyhow!("an unknown session event kind cannot be written"));
        }
        let session = self
            .get_session(session_id)?
            .ok_or_else(|| anyhow!("unknown session {session_id}"))?;
        let message = normalize_session_event_message(message)?;
        let payload = validate_session_event_payload(payload)?;
        let events_path = self.session_events_path(session.id)?;
        let mut file = open_session_event_log_for_append(&events_path)?;
        let event_lock = lock_session_event_file(&file, SessionEventFileLockKind::Exclusive)
            .with_context(|| format!("lock {} for append", events_path.display()))?;
        repair_partial_session_event_tail(&mut file, &events_path)?;
        if self.get_session(session_id)?.is_none() {
            drop(event_lock);
            drop(file);
            let _ = std::fs::remove_file(&events_path);
            return Err(anyhow!("session {session_id} was deleted while appending"));
        }
        // A previous writer may have died after fsync but before indexing.
        // Repair before deciding whether this request is a replay.
        self.catch_up_turn_index_locked(session_id, &events_path, &mut file)?;
        if let Some(turn_id) = turn_id.filter(|_| {
            matches!(
                kind,
                SessionEventKind::UserMessage | SessionEventKind::AssistantMessage
            )
        }) {
            if let Some(existing) = self.indexed_turn_message(session_id, turn_id, &kind)? {
                if existing.message == message {
                    return Ok(existing);
                }
                return Err(anyhow!(
                    "turn {turn_id} already contains a different {:?} event",
                    kind
                ));
            }
        }
        let mut event = SessionEvent::new(session_id, kind, message, payload);
        event.turn_id = turn_id;
        let mut encoded_line = serde_json::to_vec(&event)?;
        encoded_line.push(b'\n');
        if encoded_line.len() > MAX_SESSION_EVENT_LINE_BYTES {
            return Err(anyhow!(
                "session event exceeds the {} byte line limit",
                MAX_SESSION_EVENT_LINE_BYTES
            ));
        }
        file.write_all(&encoded_line)?;
        file.flush()?;
        file.sync_data()
            .with_context(|| format!("sync {}", events_path.display()))?;
        // Commit both projections and their durable watermark together, still
        // under the append lock. Failure leaves a replayable tail, not a false
        // claim that the index is complete. The fsynced append remains success.
        if let Err(error) = self.catch_up_turn_index_locked(session_id, &events_path, &mut file) {
            eprintln!("session event was saved but its turn indexes need recovery: {error}");
        }
        Ok(event)
    }

    /// Latest durable provider-status for a turn, independent of the recent
    /// event-read window used by Chat UI loading.
    pub fn latest_provider_status_for_turn(
        &self,
        session_id: Uuid,
        turn_id: Uuid,
    ) -> Result<Option<String>> {
        self.ensure_turn_index(session_id)?;
        self.indexed_provider_status_for_turn(session_id, turn_id)
    }

    fn indexed_provider_status_for_turn(
        &self,
        session_id: Uuid,
        turn_id: Uuid,
    ) -> Result<Option<String>> {
        self.conn
            .query_row(
                "select status from session_turn_status
                 where session_id = ?1 and turn_id = ?2",
                params![session_id.to_string(), turn_id.to_string()],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(Into::into)
    }

    /// The payload of a turn's last durable provider-status event.
    ///
    /// Recovery needs the payload, not just the status: it names the host that
    /// owned the run and the lease version that host held. Reading it from a
    /// window of recent events made an old interrupted turn unrecoverable —
    /// once the turn's start frame aged out of the window, the lease version
    /// aged out with it, the owner looked unknown, and every launch then
    /// deferred to the legacy-host probe instead of closing the turn. The
    /// turn's own log is the copy that survives the window.
    pub fn latest_provider_status_payload_for_turn(
        &self,
        session_id: Uuid,
        turn_id: Uuid,
    ) -> Result<Option<serde_json::Value>> {
        let events = self.read_events(session_id)?;
        Ok(events
            .into_iter()
            .rev()
            .find(|event| {
                event.turn_id == Some(turn_id)
                    && event.payload.get("kind").and_then(|kind| kind.as_str())
                        == Some("provider-status")
            })
            .map(|event| event.payload))
    }

    /// Whether this conversation has a durable provider turn still in flight.
    pub fn has_running_provider_turn(&self, session_id: Uuid) -> Result<bool> {
        self.ensure_turn_index(session_id)?;
        self.conn
            .query_row(
                "select exists(select 1 from session_turn_status where session_id = ?1 and status = 'running')",
                params![session_id.to_string()],
                |row| row.get(0),
            )
            .map_err(Into::into)
    }

    /// Turns whose durable status is still `running`.
    ///
    /// A running row may belong to another live process. Recovery callers must
    /// hold the session's provider lease and recheck its current status before
    /// closing it. A crash or force-quit can leave a row after ownership ends.
    ///
    /// [`latest_provider_status_for_turn`]: Self::latest_provider_status_for_turn
    pub fn list_running_turns(&self) -> Result<Vec<(Uuid, Uuid)>> {
        // A missing running row is just as important as a stale one. Pre-load
        // all turn-index watermarks in one query and compare cheap stat()
        // metadata so unchanged sessions skip open/LOCK_EX/SHA-256 completely,
        // and sessions without logs never create empty .jsonl files on disk.
        let watermarks: std::collections::HashMap<String, (String, u64, String)> = {
            let mut stmt = self.conn.prepare(
                "select session_id, file_identity, indexed_bytes, file_modified
                 from session_turn_index",
            )?;
            let rows = stmt.query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    (
                        row.get::<_, String>(1)?,
                        row.get::<_, u64>(2)?,
                        row.get::<_, String>(3)?,
                    ),
                ))
            })?;
            rows.collect::<rusqlite::Result<_>>()?
        };
        let session_ids = self
            .conn
            .prepare("select id from sessions")?
            .query_map([], |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for id_str in session_ids {
            let Ok(id) = Uuid::parse_str(&id_str) else {
                continue;
            };
            let events_path = self.session_events_path(id)?;
            match std::fs::metadata(&events_path) {
                Ok(meta) => {
                    let current_id = turn_index::identity(&meta);
                    let current_len = meta.len();
                    let current_mod = meta.modified().ok().map(|m| format!("{m:?}"));
                    if let (Some((wm_id, wm_len, wm_mod)), Some(cur_mod)) =
                        (watermarks.get(&id_str), current_mod)
                    {
                        if *wm_id == current_id && *wm_len == current_len && *wm_mod == cur_mod {
                            continue;
                        }
                    }
                    self.ensure_turn_index(id)?;
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    // Only reconcile missing logs if stale index rows exist.
                    if watermarks.contains_key(&id_str) {
                        self.ensure_turn_index(id)?;
                    }
                }
                Err(_) => {
                    self.ensure_turn_index(id)?;
                }
            }
        }
        let mut statement = self.conn.prepare(
            "select session_id, turn_id from session_turn_status
             where status = 'running'
             order by updated_at asc",
        )?;
        let rows = statement.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        let mut turns = Vec::new();
        for row in rows {
            let (session_id, turn_id) = row?;
            // A row whose ids no longer parse cannot be matched to a session,
            // and there is nothing useful to do with it but skip it.
            if let (Ok(session_id), Ok(turn_id)) =
                (Uuid::parse_str(&session_id), Uuid::parse_str(&turn_id))
            {
                turns.push((session_id, turn_id));
            }
        }
        Ok(turns)
    }

    pub fn append_system_events_with_turn_id(
        &self,
        session_id: Uuid,
        entries: Vec<(String, Value, Option<Uuid>)>,
    ) -> Result<Vec<SessionEvent>> {
        if entries.is_empty() {
            return Ok(Vec::new());
        }
        let session = self
            .get_session(session_id)?
            .ok_or_else(|| anyhow!("unknown session {session_id}"))?;
        // One oversize activity used to reject the whole batch and lose every
        // activity of the turn. Oversize entries are truncated instead, and a
        // large batch is written in chunks within the per-write limits.
        let mut events = Vec::with_capacity(entries.len());
        let mut chunks: Vec<Vec<u8>> = Vec::new();
        let mut chunk = Vec::new();
        let mut line = Vec::new();
        let mut chunk_events = 0usize;
        for (message, payload, turn_id) in entries {
            let message = truncate_session_event_message(message);
            let payload = fit_session_event_payload(payload)?;
            let mut event =
                SessionEvent::new(session_id, SessionEventKind::SystemEvent, message, payload);
            event.turn_id = turn_id;
            line.clear();
            serde_json::to_writer(&mut line, &event)?;
            line.push(b'\n');
            if line.len() > MAX_SESSION_EVENT_LINE_BYTES {
                eprintln!(
                    "skipped a session activity over the {MAX_SESSION_EVENT_LINE_BYTES} byte line limit"
                );
                continue;
            }
            if chunk_events == MAX_SESSION_EVENT_BATCH
                || chunk.len().saturating_add(line.len()) > MAX_SESSION_EVENT_BATCH_BYTES
            {
                chunks.push(std::mem::take(&mut chunk));
                chunk_events = 0;
            }
            chunk.extend_from_slice(&line);
            chunk_events += 1;
            events.push(event);
        }
        if !chunk.is_empty() {
            chunks.push(chunk);
        }
        if events.is_empty() {
            return Ok(events);
        }

        let events_path = self.session_events_path(session.id)?;
        let mut file = open_session_event_log_for_append(&events_path)?;
        let event_lock = lock_session_event_file(&file, SessionEventFileLockKind::Exclusive)
            .with_context(|| format!("lock {} for batch append", events_path.display()))?;
        repair_partial_session_event_tail(&mut file, &events_path)?;
        if self.get_session(session_id)?.is_none() {
            drop(event_lock);
            drop(file);
            let _ = std::fs::remove_file(&events_path);
            return Err(anyhow!("session {session_id} was deleted while appending"));
        }
        for chunk in &chunks {
            file.write_all(chunk)?;
        }
        file.flush()?;
        file.sync_data()
            .with_context(|| format!("sync {}", events_path.display()))?;
        if let Err(error) = self.catch_up_turn_index_locked(session_id, &events_path, &mut file) {
            eprintln!("session event batch was saved but its turn indexes need recovery: {error}");
        }
        Ok(events)
    }

    pub fn read_events(&self, session_id: Uuid) -> Result<Vec<SessionEvent>> {
        self.read_recent_events(session_id, MAX_SESSION_EVENTS_READ)
    }

    /// Read the bounded tail and identify its revision under the same log lock.
    pub fn read_events_with_revision(
        &self,
        session_id: Uuid,
    ) -> Result<(Vec<SessionEvent>, Option<String>)> {
        self.read_recent_events_impl(session_id, MAX_SESSION_EVENTS_READ, true, |_| true)
    }

    /// Read conversation, handoff, and compaction signals from the same bounded
    /// tail as `read_events`, with its revision for safe reuse in this turn.
    pub fn read_prompt_history_events(
        &self,
        session_id: Uuid,
    ) -> Result<(Vec<SessionEvent>, Option<String>)> {
        self.read_recent_events_impl(
            session_id,
            MAX_SESSION_EVENTS_READ,
            true,
            line_can_affect_prompt_history,
        )
    }

    /// Read the same bounded tail used to derive task state, screening out
    /// unrelated event records before decoding their payloads.
    pub fn read_task_checkpoint_source_events(
        &self,
        session_id: Uuid,
    ) -> Result<Vec<SessionEvent>> {
        self.read_recent_events_impl(
            session_id,
            MAX_SESSION_EVENTS_READ,
            false,
            line_can_affect_task_checkpoint,
        )
        .map(|(events, _)| events)
    }

    /// Metadata-only display revision. Identity and modification time also
    /// invalidate a same-size replacement; no event text is read or retained.
    pub fn transcript_revision(&self, session_id: Uuid) -> Result<String> {
        let session = self
            .get_session(session_id)?
            .ok_or_else(|| anyhow!("unknown session {session_id}"))?;
        let path = self.session_events_path(session.id)?;
        if !path.exists() {
            return Ok(format!("{session_id}:missing"));
        }
        let file = open_session_event_log_for_read(&path)?;
        let _lock = lock_session_event_file(&file, SessionEventFileLockKind::Shared)?;
        transcript_file_revision(&file, session_id)
    }

    /// Complete display history. Provider context continues to use bounded reads.
    pub fn read_transcript_events(&self, session_id: Uuid) -> Result<Vec<SessionEvent>> {
        let session = self
            .get_session(session_id)?
            .ok_or_else(|| anyhow!("unknown session {session_id}"))?;
        let events_path = self.session_events_path(session.id)?;
        if !events_path.exists() {
            return Ok(Vec::new());
        }
        let file = open_session_event_log_for_read(&events_path)?;
        let _lock = lock_session_event_file(&file, SessionEventFileLockKind::Shared)
            .with_context(|| format!("lock {} for transcript read", events_path.display()))?;
        let mut reader = BufReader::new(&file);
        let mut events = Vec::new();
        let mut line_index = 0;
        while let Some(line) = read_bounded_session_event_line(&mut reader)? {
            if !line.trim().is_empty() {
                if let Some(event) =
                    parse_session_event_line_or_skip(&events_path, line_index, &line)
                {
                    events.push(event);
                }
            }
            line_index += 1;
        }
        Ok(events)
    }

    /// Walks complete events from the start of the log.
    ///
    /// `visit` returns `false` to stop. The returned flag is true when the walk
    /// stopped early, and nothing past that point is read. The visitor runs
    /// under a shared log lock and must not write to this session's log.
    pub fn visit_transcript_events(
        &self,
        session_id: Uuid,
        mut visit: impl FnMut(&SessionEvent) -> bool,
    ) -> Result<bool> {
        self.visit_transcript_events_matching(session_id, |_| true, |event| visit(&event))
    }

    /// Walk complete prompt history, screening out unrelated log records
    /// before decoding them. This has the same locking and stop contract as
    /// `visit_transcript_events` and includes records older than the tail.
    pub fn visit_prompt_history_events(
        &self,
        session_id: Uuid,
        visit: impl FnMut(SessionEvent) -> bool,
    ) -> Result<bool> {
        self.visit_transcript_events_matching(session_id, line_can_affect_prompt_history, visit)
    }

    fn visit_transcript_events_matching(
        &self,
        session_id: Uuid,
        include_line: impl Fn(&str) -> bool,
        mut visit: impl FnMut(SessionEvent) -> bool,
    ) -> Result<bool> {
        let session = self
            .get_session(session_id)?
            .ok_or_else(|| anyhow!("unknown session {session_id}"))?;
        let events_path = self.session_events_path(session.id)?;
        if !events_path.exists() {
            return Ok(false);
        }
        let file = open_session_event_log_for_read(&events_path)?;
        let _lock = lock_session_event_file(&file, SessionEventFileLockKind::Shared)
            .with_context(|| format!("lock {} for transcript read", events_path.display()))?;
        let mut reader = BufReader::new(&file);
        let mut bytes = Vec::new();
        let mut line_index = 0;
        while let Some((_, terminated)) = read_bounded_session_event_bytes(&mut reader, &mut bytes)?
        {
            let line = match std::str::from_utf8(&bytes) {
                Ok(line) => line,
                Err(_) if !terminated => break,
                Err(error) => return Err(error).context("session event log is not valid UTF-8"),
            };
            if !line.trim().is_empty() && include_line(line) {
                if let Some(event) =
                    parse_session_event_line_or_skip(&events_path, line_index, line)
                {
                    if !visit(event) {
                        return Ok(true);
                    }
                }
            }
            line_index += 1;
        }
        Ok(false)
    }

    pub fn read_recent_events(
        &self,
        session_id: Uuid,
        max_recent_events: usize,
    ) -> Result<Vec<SessionEvent>> {
        self.read_recent_events_impl(session_id, max_recent_events, false, |_| true)
            .map(|(events, _)| events)
    }

    fn read_recent_events_impl(
        &self,
        session_id: Uuid,
        max_recent_events: usize,
        include_revision: bool,
        include_line: impl Fn(&str) -> bool,
    ) -> Result<(Vec<SessionEvent>, Option<String>)> {
        let RecentEventLog {
            path,
            first_line,
            tail,
            revision,
        } = self.read_recent_event_log(session_id, max_recent_events, include_revision)?;
        // Keep the selected lines as slices into the tail buffer until JSON
        // parsing has taken ownership of the event fields it needs.
        let recent_lines = tail
            .lines()
            .rev()
            .take(max_recent_events)
            .collect::<Vec<_>>();
        let mut events = recent_lines
            .into_iter()
            .rev()
            .enumerate()
            .filter_map(|(index, line)| {
                if line.is_empty() || !include_line(line) {
                    None
                } else {
                    parse_session_event_line_or_skip(&path, index, line)
                }
            })
            .collect::<Vec<_>>();
        if let Some(first_event) = session_created_from_first_line(&path, first_line.as_deref()) {
            if !events.iter().any(|item| item.id == first_event.id) {
                events.insert(0, first_event);
            }
        }
        Ok((events, revision))
    }

    /// Visit the same bounded snapshot as `read_events`, newest first, without
    /// retaining decoded events. Return `false` from the visitor to stop.
    pub fn visit_recent_events_newest_first(
        &self,
        session_id: Uuid,
        mut visit: impl FnMut(&SessionEvent) -> bool,
    ) -> Result<()> {
        let log = self.read_recent_event_log(session_id, MAX_SESSION_EVENTS_READ, false)?;
        let mut creation = session_created_from_first_line(&log.path, log.first_line.as_deref());
        for (index, line) in log
            .tail
            .lines()
            .rev()
            .take(MAX_SESSION_EVENTS_READ)
            .enumerate()
        {
            if line.is_empty() {
                continue;
            }
            let Some(event) = parse_session_event_line_or_skip(&log.path, index, line) else {
                continue;
            };
            if creation.as_ref().is_some_and(|first| first.id == event.id) {
                creation = None;
            }
            if !visit(&event) {
                return Ok(());
            }
        }
        if let Some(event) = creation.as_ref() {
            visit(event);
        }
        Ok(())
    }

    fn read_recent_event_log(
        &self,
        session_id: Uuid,
        max_recent_events: usize,
        include_revision: bool,
    ) -> Result<RecentEventLog> {
        let session = self
            .get_session(session_id)?
            .ok_or_else(|| anyhow!("unknown session {session_id}"))?;
        let path = self.session_events_path(session.id)?;

        if !path.exists() {
            return Ok(RecentEventLog {
                path,
                first_line: None,
                tail: String::new(),
                revision: include_revision.then(|| format!("{session_id}:missing")),
            });
        }

        let mut file = open_session_event_log_for_read(&path)?;
        let _lock = lock_session_event_file(&file, SessionEventFileLockKind::Shared)
            .with_context(|| format!("lock {} for read", path.display()))?;
        let revision = include_revision
            .then(|| transcript_file_revision(&file, session_id).ok())
            .flatten();
        let first_line = read_bounded_session_event_line(&mut BufReader::new(file.try_clone()?))?;
        let tail = read_recent_event_tail(&mut file, max_recent_events)?;
        Ok(RecentEventLog {
            path,
            first_line,
            tail,
            revision,
        })
    }

    /// The workspace-context event a turn already persisted, if any.
    ///
    /// A retried or resumed turn reuses the snapshot its earlier attempt wrote.
    /// The lookup walks back from the end of the session log and stops at the
    /// newest matching event, so a long chat pays for its recent tail instead
    /// of a fixed window of older turns.
    pub fn latest_workspace_context_event(
        &self,
        session_id: Uuid,
        turn_id: Uuid,
    ) -> Result<Option<SessionEvent>> {
        let session = self
            .get_session(session_id)?
            .ok_or_else(|| anyhow!("unknown session {session_id}"))?;
        let events_path = self.session_events_path(session.id)?;
        if !events_path.exists() {
            return Ok(None);
        }
        let mut file = open_session_event_log_for_read(&events_path)?;
        let _lock = lock_session_event_file(&file, SessionEventFileLockKind::Shared)
            .with_context(|| format!("lock {} for workspace context", events_path.display()))?;
        let mut found = None;
        // Both markers are literal substrings of the serialized event, so a
        // long chat pays JSON decoding only for lines that could belong to this
        // turn instead of every event in the tail window.
        let turn_marker = turn_id.to_string();
        visit_recent_event_lines(&mut file, MAX_WORKSPACE_CONTEXT_LOOKUP_BYTES, |line| {
            if !line.contains(&turn_marker) || !line.contains(WORKSPACE_CONTEXT_MARKER) {
                return false;
            }
            let Some(event) = parse_session_event_line_or_skip(&events_path, 0, line) else {
                return false;
            };
            if event.turn_id == Some(turn_id)
                && event.payload.get("kind").and_then(Value::as_str) == Some("workspace-context")
            {
                found = Some(event);
                return true;
            }
            false
        })?;
        Ok(found)
    }

    /// Read durable chat context independently of the bounded transcript tail.
    /// The SQLite rows are a rebuildable index over JSONL, never its source of truth.
    pub fn read_context_events(&self, session_id: Uuid) -> Result<Vec<SessionEvent>> {
        self.read_context_events_filtered(
            session_id,
            context_query::ALL_CONTEXT,
            [session_id.to_string()],
        )
    }
    /// Read the ordered goal changes, including earlier revisions and clears.
    pub fn read_goal_events(&self, session_id: Uuid) -> Result<Vec<SessionEvent>> {
        self.read_context_events_filtered(
            session_id,
            context_query::GOAL_CONTEXT,
            [session_id.to_string()],
        )
    }
    /// Latest structured records plus durable routing evidence, without loading every old checkpoint.
    pub fn read_efficiency_context_events(&self, session_id: Uuid) -> Result<Vec<SessionEvent>> {
        self.read_context_events_filtered(
            session_id,
            context_query::EFFICIENCY_CONTEXT,
            [session_id.to_string()],
        )
    }

    pub fn read_workspace_test_outcomes_for_turns(
        &self,
        session_id: Uuid,
        turn_ids: &[Uuid],
    ) -> Result<Vec<SessionEvent>> {
        self.read_context_events_filtered(
            session_id,
            context_query::WORKSPACE_TEST_OUTCOMES_FOR_TURNS,
            params![session_id.to_string(), serde_json::to_string(turn_ids)?],
        )
    }

    /// Retrieve the durable exit evidence for an exact session and workspace output.
    pub fn read_workspace_output_receipt(
        &self,
        session_id: Uuid,
        workspace: &str,
        output_id: &str,
    ) -> Result<Option<(VerificationEvidence, DateTime<Utc>)>> {
        Ok(self
            .read_context_events_filtered(
                session_id,
                context_query::WORKSPACE_OUTPUT_RECEIPT,
                params![session_id.to_string(), workspace, output_id],
            )?
            .into_iter()
            .next()
            .and_then(|event| {
                VerificationEvidence::from_task_event(&event, workspace)
                    .map(|receipt| (receipt, event.created_at))
            }))
    }

    fn read_context_events_filtered(
        &self,
        session_id: Uuid,
        sql: &str,
        query_params: impl rusqlite::Params,
    ) -> Result<Vec<SessionEvent>> {
        self.ensure_turn_index(session_id)?;
        let session = self
            .get_session(session_id)?
            .ok_or_else(|| anyhow!("unknown session {session_id}"))?;
        let events_path = self.session_events_path(session.id)?;
        if !events_path.exists() {
            return Ok(Vec::new());
        }
        let mut file = open_session_event_log_for_read(&events_path)?;
        let _lock = lock_session_event_file(&file, SessionEventFileLockKind::Shared)
            .with_context(|| format!("lock {} for context indexing", events_path.display()))?;
        let file_len = file.seek(SeekFrom::End(0))?;
        let has_complete_tail = if file_len == 0 {
            true
        } else {
            file.seek(SeekFrom::End(-1))?;
            let mut last = [0u8; 1];
            file.read_exact(&mut last)?;
            last[0] == b'\n'
        };
        let indexed_bytes: u64 = self
            .conn
            .query_row(
                "select indexed_bytes from session_context_index where session_id = ?1",
                params![session_id.to_string()],
                |row| row.get(0),
            )
            .optional()?
            .unwrap_or(0);
        let scan_start = if indexed_bytes > file_len {
            0
        } else {
            indexed_bytes
        };
        file.seek(SeekFrom::Start(scan_start))?;
        let mut reader = BufReader::new(&mut file);
        let mut offset = scan_start;
        let mut preceding_assistant: Option<(u64, SessionEvent)> = None;
        let mut context_events = Vec::new();
        while let Some((line, bytes_read)) = read_bounded_session_event_record(&mut reader)? {
            // Count consumed bytes, including CRLF, instead of issuing a seek
            // syscall for every record in a cold or appended context index.
            let next_offset = offset + bytes_read as u64;
            if next_offset == file_len && !has_complete_tail {
                break;
            }
            let event = if line.is_empty() {
                None
            } else {
                parse_session_event_line_or_skip(&events_path, 0, &line)
            };
            if let Some(event) = event {
                if event.kind == SessionEventKind::AssistantMessage {
                    preceding_assistant = Some((offset, event.clone()));
                }
                if event.kind == SessionEventKind::PlanUpdated
                    && event.payload.get("content").is_none()
                    && event.payload.get("markdown").is_none()
                {
                    let adjacent = preceding_assistant.as_ref().filter(|(_, assistant)| {
                        assistant.turn_id.is_some() && assistant.turn_id == event.turn_id
                    });
                    if let Some((assistant_offset, assistant)) = adjacent {
                        context_events.push((*assistant_offset, assistant.clone()));
                    } else if let Some(turn_id) = event.turn_id {
                        // A read may have indexed the assistant before its
                        // plan marker was appended. Its turn index keeps the
                        // Markdown fallback available across that boundary.
                        if let Some(assistant) = self.indexed_turn_message(
                            session_id,
                            turn_id,
                            &SessionEventKind::AssistantMessage,
                        )? {
                            context_events.push((offset.saturating_sub(1), assistant));
                        }
                    }
                }
                if matches!(
                    &event.kind,
                    SessionEventKind::GoalUpdated
                        | SessionEventKind::PlanUpdated
                        | SessionEventKind::ChatModeChanged
                        | SessionEventKind::TaskCheckpoint
                ) || (event.kind == SessionEventKind::SystemEvent
                    && (event.payload["kind"] == "efficiency-phase-route"
                        || event.payload["workspaceTaskOutcome"].is_object()))
                {
                    context_events.push((offset, event));
                }
            }
            offset = next_offset;
        }
        drop(reader);
        drop(_lock);
        if offset != indexed_bytes || indexed_bytes > file_len {
            // Immediate: this reads then writes, and a deferred transaction
            // that upgrades mid-way gets SQLITE_BUSY without waiting out the
            // busy timeout when another process wrote in between.
            let transaction = rusqlite::Transaction::new_unchecked(
                &self.conn,
                rusqlite::TransactionBehavior::Immediate,
            )?;
            let current_offset: u64 = transaction
                .query_row(
                    "select indexed_bytes from session_context_index where session_id = ?1",
                    params![session_id.to_string()],
                    |row| row.get(0),
                )
                .optional()?
                .unwrap_or(0);
            // Another reader may have indexed further since this scan measured
            // the log, which only grows. Only an index past the log as it is
            // now means the log was truncated or replaced.
            let current_len = std::fs::metadata(&events_path)
                .map(|metadata| metadata.len())
                .unwrap_or(file_len)
                .max(file_len);
            let reset_index = current_offset > current_len;
            if reset_index {
                transaction.execute(
                    "delete from session_context_events where session_id = ?1",
                    params![session_id.to_string()],
                )?;
            }
            {
                let mut insert = transaction.prepare(
                    "insert or ignore into session_context_events
                     (session_id, event_id, log_offset, event_json)
                     values (?1, ?2, ?3, ?4)",
                )?;
                let session_key = session_id.to_string();
                for (event_offset, event) in context_events {
                    insert.execute(params![
                        session_key,
                        event.id.to_string(),
                        event_offset,
                        serde_json::to_string(&event)?,
                    ])?;
                }
            }
            transaction.execute(
                "insert into session_context_index (session_id, indexed_bytes)
                 values (?1, ?2)
                 on conflict(session_id) do update set indexed_bytes = excluded.indexed_bytes",
                params![
                    session_id.to_string(),
                    if reset_index {
                        offset
                    } else {
                        offset.max(current_offset)
                    },
                ],
            )?;
            transaction.commit()?;
        }

        let mut statement = self.conn.prepare(sql)?;
        let rows = statement.query_map(query_params, |row| row.get::<_, String>(0))?;
        rows.map(|row| {
            let encoded = row?;
            serde_json::from_str(&encoded).map_err(Into::into)
        })
        .collect()
    }

    /// Read up to `limit` events that appear **before** `before_event_id` in the
    /// JSONL log (older history). Returns oldest→newest order within the page.
    ///
    /// `has_more_before` is true when the log still has events earlier than this
    /// page, so the UI can offer another "load earlier" step without scanning
    /// the whole file again just to decide.
    pub fn read_events_before(
        &self,
        session_id: Uuid,
        before_event_id: Uuid,
        limit: usize,
    ) -> Result<SessionEventPage> {
        if limit == 0 {
            return Ok(SessionEventPage {
                events: Vec::new(),
                has_more_before: false,
            });
        }
        let session = self
            .get_session(session_id)?
            .ok_or_else(|| anyhow!("unknown session {session_id}"))?;
        let events_path = self.session_events_path(session.id)?;
        if !events_path.exists() {
            return Ok(SessionEventPage {
                events: Vec::new(),
                has_more_before: false,
            });
        }

        let file = open_session_event_log_for_read(&events_path)?;
        let _lock = lock_session_event_file(&file, SessionEventFileLockKind::Shared)
            .with_context(|| format!("lock {} for read", events_path.display()))?;
        let mut reader = BufReader::new(&file);
        // Raw lines only: parsing every line up to the cursor made each "load
        // earlier" page cost the whole history. Only a line that mentions the
        // cursor id is parsed to confirm it, and only the page itself is
        // decoded.
        let cursor_text = before_event_id.to_string();
        let mut ring: std::collections::VecDeque<(usize, String)> =
            std::collections::VecDeque::with_capacity(limit.saturating_add(1));
        let mut dropped_before_ring = false;
        let mut found_cursor = false;
        let mut line_index = 0usize;
        loop {
            let Some(line) = read_bounded_session_event_line(&mut reader)
                .with_context(|| format!("read {}", events_path.display()))?
            else {
                break;
            };
            if line.trim().is_empty() {
                line_index = line_index.saturating_add(1);
                continue;
            }
            let index = line_index;
            line_index = line_index.saturating_add(1);
            if line.contains(&cursor_text)
                && serde_json::from_str::<SessionEvent>(&line)
                    .is_ok_and(|event| event.id == before_event_id)
            {
                found_cursor = true;
                break;
            }
            if ring.len() == limit {
                ring.pop_front();
                dropped_before_ring = true;
            }
            ring.push_back((index, line));
        }
        if !found_cursor {
            return Ok(SessionEventPage {
                events: Vec::new(),
                has_more_before: false,
            });
        }
        Ok(SessionEventPage {
            events: ring
                .iter()
                .filter_map(|(index, line)| {
                    parse_session_event_line_or_skip(&events_path, *index, line)
                })
                .collect(),
            has_more_before: dropped_before_ring,
        })
    }

    fn session_events_path(&self, session_id: Uuid) -> Result<PathBuf> {
        let imported = self
            .paths
            .sessions_dir
            .join(format!("import-{session_id}.jsonl"));
        let path = if imported.exists() {
            imported
        } else {
            self.paths.sessions_dir.join(format!("{session_id}.jsonl"))
        };
        if let Ok(metadata) = std::fs::symlink_metadata(&path) {
            if metadata.file_type().is_symlink() {
                return Err(anyhow!("session event file cannot be a symlink"));
            }
        }
        Ok(path)
    }

    fn initialize(&self) -> Result<()> {
        let user_version = crate::sqlite::ensure_supported_schema(&self.conn)?;
        if user_version == SESSION_STORE_SCHEMA_VERSION {
            self.ensure_current_schema()?;
        } else {
            // The app and the CLI can both open an old database at once. One
            // writer migrates; the other waits, then sees the new version.
            let transaction = rusqlite::Transaction::new_unchecked(
                &self.conn,
                rusqlite::TransactionBehavior::Immediate,
            )?;
            let user_version = crate::sqlite::ensure_supported_schema(&transaction)?;
            if user_version == SESSION_STORE_SCHEMA_VERSION {
                self.ensure_current_schema()?;
            } else {
                // This write reservation excludes competing SQLite writers while
                // a separate read connection snapshots the last committed state.
                crate::sqlite::recovery::before_migration(
                    &self.paths,
                    user_version,
                    SESSION_STORE_SCHEMA_VERSION,
                )?;
                self.migrate_schema()?;
            }
            transaction.commit()?;
        }
        // After the migration transaction so VACUUM is allowed to run.
        self.pack_stored_bodies()?;
        Ok(())
    }

    /// Idempotent checks for a database already at the current version.
    fn ensure_current_schema(&self) -> Result<()> {
        self.ensure_core_tables()?;
        self.ensure_provider_session_index()?;
        self.ensure_column("parent_session_id", "parent_session_id text")?;
        self.ensure_parent_session_index()?;
        self.ensure_column("import_source_json", "import_source_json text")?;
        self.ensure_project_import_schema()?;
        crate::usage::ensure_usage_schema(&self.conn)?;
        crate::file_review::ensure_file_review_schema(&self.conn)?;
        project_memory_storage::ensure_schema(&self.conn)?;
        project_memory_candidates::ensure_schema(&self.conn)?;
        code_review_storage::ensure_schema(&self.conn)?;
        workflow_storage::ensure_schema(&self.conn)?;
        workflow_drafts::ensure_schema(&self.conn)?;
        review_fix_storage::ensure_schema(&self.conn)?;
        artifact_storage::ensure_schema(&self.conn)?;
        Ok(())
    }

    fn migrate_schema(&self) -> Result<()> {
        self.ensure_core_tables()?;
        self.ensure_column(
            "workspace_mode",
            "workspace_mode text not null default 'local'",
        )?;
        self.ensure_column("branch", "branch text not null default 'main'")?;
        self.ensure_column("worktree_name", "worktree_name text")?;
        self.ensure_column("provider_id", "provider_id text")?;
        self.ensure_provider_session_index()?;
        self.ensure_column("provider_label", "provider_label text")?;
        self.ensure_column("model_id", "model_id text")?;
        self.ensure_column("model_label", "model_label text")?;
        self.ensure_column("reasoning_effort", "reasoning_effort text")?;
        self.ensure_column("summary", "summary text")?;
        self.ensure_column("summary_updated_at", "summary_updated_at text")?;
        self.ensure_column("workspace_identity_json", "workspace_identity_json text")?;
        // A session a turn started records the chat that started it; sessions
        // that predate the column are the user's own chats, so null is right.
        self.ensure_column("parent_session_id", "parent_session_id text")?;
        self.ensure_parent_session_index()?;
        self.ensure_column("import_source_json", "import_source_json text")?;
        self.ensure_project_import_schema()?;
        self.ensure_provider_binding_column("reasoning_effort", "reasoning_effort text")?;
        self.ensure_mutation_proposal_column("surfaced_at", "surfaced_at text")?;
        crate::usage::ensure_usage_schema(&self.conn)?;
        crate::file_review::ensure_file_review_schema(&self.conn)?;
        project_memory_storage::ensure_schema(&self.conn)?;
        project_memory_candidates::ensure_schema(&self.conn)?;
        code_review_storage::ensure_schema(&self.conn)?;
        workflow_storage::ensure_schema(&self.conn)?;
        workflow_drafts::ensure_schema(&self.conn)?;
        review_fix_storage::ensure_schema(&self.conn)?;
        artifact_storage::ensure_schema(&self.conn)?;
        self.conn
            .pragma_update(None, "user_version", SESSION_STORE_SCHEMA_VERSION)?;
        Ok(())
    }

    /// Pack file bodies that are still plain text or JSON byte arrays.
    ///
    /// The bytes Gyro reads back are unchanged. `VACUUM` runs only when the
    /// rewrite freed at least a mebibyte, and a failed vacuum is retried on
    /// the next open instead of keeping every later launch waiting on it
    /// after the bodies are already packed.
    fn pack_stored_bodies(&self) -> Result<()> {
        if !self.conn.is_autocommit() {
            return Ok(());
        }
        let (packed, vacuumed, bytes_saved): (i64, i64, i64) = self.conn.query_row(
            "select bodies_packed, vacuumed, bytes_saved from storage_maintenance where id = 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?;
        let mut bytes_saved = bytes_saved.max(0) as u64;
        if packed == 0 {
            bytes_saved = bytes_saved
                .saturating_add(stored_body::pack_proposal_text(&self.conn)?)
                .saturating_add(self.repack_recorded_edits()?);
            self.conn.execute(
                "update storage_maintenance set bodies_packed = 1, bytes_saved = ?1 where id = 1",
                [bytes_saved as i64],
            )?;
        }
        if vacuumed == 0 {
            self.conn
                .execute_batch("pragma wal_checkpoint(truncate);")?;
            let free_pages: i64 = self
                .conn
                .query_row("pragma freelist_count", [], |row| row.get(0))?;
            let page_size: i64 = self
                .conn
                .query_row("pragma page_size", [], |row| row.get(0))?;
            let free_bytes = free_pages.saturating_mul(page_size).max(0) as u64;
            if bytes_saved >= 1024 * 1024 || free_bytes >= 1024 * 1024 {
                self.conn.execute_batch("VACUUM")?;
            }
            self.conn.execute(
                "update storage_maintenance set vacuumed = 1 where id = 1",
                [],
            )?;
        }
        Ok(())
    }

    fn repack_recorded_edits(&self) -> Result<u64> {
        let mut list = self
            .conn
            .prepare("select id, session_id, turn_id, entries_json from recorded_edits")?;
        let rows = list
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, Vec<u8>>(3)?,
                ))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        drop(list);
        let mut saved = 0u64;
        for (id, session_id, turn_id, bytes) in rows {
            let json = stored_body::unpack_bytes(&bytes, stored_body::MAX_UNPACKED_BODY)?;
            let entries: Vec<crate::mutations::RecordedEditEntry> = serde_json::from_slice(&json)?;
            let packed = stored_body::pack_bytes(
                &serde_json::to_vec(&entries)?,
                stored_body::MAX_UNPACKED_BODY,
            )?;
            if packed.len() < bytes.len() {
                saved = saved.saturating_add((bytes.len() - packed.len()) as u64);
                self.conn.execute(
                    "update recorded_edits set entries_json = ?1
                     where id = ?2 and session_id = ?3 and turn_id = ?4",
                    params![packed, id, session_id, turn_id],
                )?;
            }
        }
        Ok(saved)
    }

    fn ensure_core_tables(&self) -> Result<()> {
        self.conn.execute_batch(
            "create table if not exists sessions (
               id text primary key not null,
               title text not null,
               workspace_path text not null,
               origin text not null,
               workspace_mode text not null default 'local',
               branch text not null default 'main',
               worktree_name text,
               provider_id text,
               provider_label text,
               model_id text,
               model_label text,
               reasoning_effort text,
               summary text,
               summary_updated_at text,
               workspace_identity_json text,
               parent_session_id text,
               created_at text not null,
               updated_at text not null,
               events_path text not null
             );

             create table if not exists session_titles (
               session_id text primary key not null references sessions(id) on delete cascade,
               source text not null,
               expected_title text not null,
               task text not null
             );

             create index if not exists idx_sessions_updated_at
             on sessions(updated_at desc);

             create index if not exists idx_sessions_workspace_path
             on sessions(workspace_path);

             create table if not exists provider_session_bindings (
               session_id text not null,
               provider_id text not null,
               model_id text,
               model_label text,
               reasoning_effort text,
               resume_cursor_json text not null,
               status text not null,
               last_error text,
               updated_at text not null,
               primary key (session_id, provider_id)
             );

             create index if not exists idx_provider_session_bindings_updated_at
             on provider_session_bindings(updated_at desc);

             create table if not exists recorded_edits (
               id text primary key not null,
               session_id text not null,
               turn_id text not null,
               workspace_path text not null,
               entries_json blob not null,
               foreign key (session_id) references sessions(id) on delete cascade
             );

             create index if not exists idx_recorded_edits_session_turn
             on recorded_edits(session_id, turn_id);

             create table if not exists mutation_proposals (
               id text primary key not null,
               session_id text not null,
               turn_id text,
               workspace_path text not null,
               path text not null,
               operation text not null,
               content text not null,
               expected_hash text,
               base_exists integer not null,
               status text not null,
               error text,
               created_at text not null,
               updated_at text not null,
               surfaced_at text,
               foreign key (session_id) references sessions(id) on delete cascade
             );

             create index if not exists idx_mutation_proposals_session_status
             on mutation_proposals(session_id, status, created_at asc);

             create index if not exists idx_mutation_proposals_status_updated
             on mutation_proposals(status, updated_at asc);

             create table if not exists project_capability_policies (
               workspace_key text primary key not null,
               policy_json text not null,
               revision integer not null,
               updated_at text not null
             );

             create table if not exists session_turn_messages (
               session_id text not null,
               turn_id text not null,
               kind text not null,
               event_id text not null,
               message text not null,
               created_at text not null,
               primary key (session_id, turn_id, kind),
               foreign key (session_id) references sessions(id) on delete cascade
             );

             create table if not exists session_turn_status (
               session_id text not null,
               turn_id text not null,
               status text not null,
               updated_at text not null,
               primary key (session_id, turn_id),
               foreign key (session_id) references sessions(id) on delete cascade
             );

             create index if not exists idx_session_turn_status_running
             on session_turn_status(updated_at asc) where status = 'running';

             create table if not exists session_turn_retry_evidence (
               session_id text not null references sessions(id) on delete cascade,
               turn_id text not null,
               interrupted integer not null,
               tool_work integer not null,
               primary key (session_id, turn_id)
             );

             create table if not exists session_turn_index (
               session_id text primary key not null references sessions(id) on delete cascade,
               file_identity text not null,
               indexed_bytes integer not null,
               file_modified text not null,
               anchor text not null
             );

             create table if not exists session_context_index (
               session_id text primary key not null,
               indexed_bytes integer not null,
               foreign key (session_id) references sessions(id) on delete cascade
             );

             create table if not exists session_context_events (
               session_id text not null,
               event_id text primary key not null,
               log_offset integer not null,
               event_json text not null,
               foreign key (session_id) references sessions(id) on delete cascade
             );

             create index if not exists idx_session_context_events_order
             on session_context_events(session_id, log_offset);

             create table if not exists session_partial_checkpoints (
               session_id text not null,
               turn_id text not null,
               attempt_id text not null,
               revision integer not null,
               message text not null,
               provider_id text,
               model_id text,
               updated_at text not null,
               primary key (session_id, turn_id),
               foreign key (session_id) references sessions(id) on delete cascade
             );

             create table if not exists storage_maintenance (
               id integer primary key check (id = 1),
               bodies_packed integer not null default 0,
               vacuumed integer not null default 0,
               bytes_saved integer not null default 0
             );
             insert or ignore into storage_maintenance (id, bodies_packed, vacuumed, bytes_saved)
             values (1, 0, 0, 0);",
        )?;
        Ok(())
    }

    fn ensure_provider_session_index(&self) -> Result<()> {
        // Legacy databases do not have provider_id until migrate_schema adds
        // it. Creating this index with the base tables aborts that migration.
        self.conn.execute_batch(
            "create index if not exists idx_sessions_provider_id on sessions(provider_id);",
        )?;
        Ok(())
    }

    fn indexed_turn_message(
        &self,
        session_id: Uuid,
        turn_id: Uuid,
        kind: &SessionEventKind,
    ) -> Result<Option<SessionEvent>> {
        if let Some((event_id, message, created_at)) = self
            .conn
            .query_row(
                "select event_id, message, created_at from session_turn_messages
                 where session_id = ?1 and turn_id = ?2 and kind = ?3",
                params![session_id.to_string(), turn_id.to_string(), kind.as_str()],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                    ))
                },
            )
            .optional()?
        {
            let event_id = Uuid::parse_str(&event_id).map_err(|error| anyhow!(error))?;
            let created_at = DateTime::parse_from_rfc3339(&created_at)
                .map(|value| value.with_timezone(&Utc))
                .map_err(|error| anyhow!(error))?;
            return Ok(Some(SessionEvent {
                id: event_id,
                session_id,
                turn_id: Some(turn_id),
                kind: kind.clone(),
                message,
                payload: Value::Null,
                created_at,
            }));
        }
        Ok(None)
    }

    fn record_turn_message_index(
        &self,
        session_id: Uuid,
        turn_id: Uuid,
        event: &SessionEvent,
    ) -> Result<()> {
        self.conn.execute(
            "insert into session_turn_messages
             (session_id, turn_id, kind, event_id, message, created_at)
             values (?1, ?2, ?3, ?4, ?5, ?6)
             on conflict(session_id, turn_id, kind) do nothing",
            params![
                session_id.to_string(),
                turn_id.to_string(),
                event.kind.as_str(),
                event.id.to_string(),
                event.message,
                event.created_at.to_rfc3339(),
            ],
        )?;
        Ok(())
    }

    fn record_turn_provider_status(
        &self,
        session_id: Uuid,
        turn_id: Uuid,
        status: &str,
    ) -> Result<()> {
        self.conn.execute(
            "insert into session_turn_status (session_id, turn_id, status, updated_at)
             values (?1, ?2, ?3, ?4)
             on conflict(session_id, turn_id) do update set
               status = excluded.status,
               updated_at = excluded.updated_at",
            params![
                session_id.to_string(),
                turn_id.to_string(),
                status,
                Utc::now().to_rfc3339(),
            ],
        )?;
        Ok(())
    }

    /// Append one provider call to the usage ledger.
    ///
    /// Callers record every call, including failed and cancelled ones: a run
    /// that burned tokens and then timed out still spent them.
    pub fn link_efficiency_task(&self, task: Uuid, session: Uuid, turn: Uuid) -> Result<()> {
        crate::efficiency::accounting::link(&self.conn, task, session, turn)
    }
    pub fn record_efficiency_metadata(
        &self,
        usage: Uuid,
        price: Option<&crate::efficiency::pricing::PriceSnapshot>,
        attribution: &crate::efficiency::context::Attribution,
    ) -> Result<()> {
        crate::efficiency::accounting::metadata(&self.conn, usage, price, attribution)
    }

    /// Fill in prices for calls recorded before a snapshot matched them.
    pub fn backfill_call_prices(
        &self,
        prices: &[crate::efficiency::pricing::PriceSnapshot],
    ) -> Result<usize> {
        crate::efficiency::accounting::backfill_prices(&self.conn, prices)
    }
    pub fn efficiency_task_totals(
        &self,
        task: Uuid,
    ) -> Result<crate::efficiency::accounting::TaskTotals> {
        crate::efficiency::accounting::totals(&self.conn, task)
    }

    pub fn record_usage(&self, entry: &crate::usage::UsageEntry) -> Result<Uuid> {
        crate::usage::insert_usage_entry(&self.conn, entry)
    }

    /// Summaries already bought for these exact file contents.
    pub fn cached_file_change_summaries(
        &self,
        workspace_key: &str,
        wanted: &[(String, String)],
    ) -> Result<Vec<crate::file_review::FileChangeSummary>> {
        crate::file_review::cached_summaries(&self.conn, workspace_key, wanted)
    }

    /// Remember what a change-summary call produced, so it is bought once.
    pub fn store_file_change_summaries(
        &self,
        workspace_key: &str,
        summaries: &[crate::file_review::FileChangeSummary],
    ) -> Result<()> {
        crate::file_review::store_summaries(&self.conn, workspace_key, summaries)
    }

    pub fn note_usage_call(&self, session_id: Uuid, turn_id: Uuid) -> Result<()> {
        crate::usage_receipts::note_call(&self.conn, session_id, turn_id)
    }

    pub fn session_usage_tokens(
        &self,
        session_id: Uuid,
    ) -> Result<Option<crate::usage::UsageTokens>> {
        crate::usage_receipts::session_tokens(&self.conn, session_id)
    }

    pub fn task_usage_tokens(
        &self,
        session_id: Uuid,
        turn_id: Uuid,
    ) -> Result<Option<crate::usage::UsageTokens>> {
        crate::usage_receipts::task_tokens(&self.conn, session_id, turn_id)
    }

    /// Count direct ledger entries for one turn, including supporting calls.
    pub fn turn_usage_call_count(&self, session_id: Uuid, turn_id: Uuid) -> Result<usize> {
        crate::usage_receipts::turn_call_count(&self.conn, session_id, turn_id)
    }

    pub fn direct_turn_usage_tokens(
        &self,
        session_id: Uuid,
        turn_id: Uuid,
    ) -> Result<Option<crate::usage::UsageTokens>> {
        crate::usage_receipts::direct_turn_tokens(&self.conn, session_id, turn_id)
    }

    pub fn provider_usage_outside_turn_since(
        &self,
        provider_id: &str,
        since: chrono::DateTime<chrono::Utc>,
        session_id: Uuid,
        turn_id: Uuid,
    ) -> Result<crate::usage::UsageTotals> {
        crate::usage::provider_usage_outside_turn_since(
            &self.conn,
            provider_id,
            since,
            session_id,
            turn_id,
        )
    }

    pub fn link_usage_turn(
        &self,
        child_session: Uuid,
        child_turn: Uuid,
        parent_session: Uuid,
        parent_turn: Uuid,
    ) -> Result<()> {
        crate::usage_receipts::link_turn(
            &self.conn,
            child_session,
            child_turn,
            parent_session,
            parent_turn,
        )
    }

    /// What one chat has cost, across every call it produced.
    pub fn session_usage_totals(&self, session_id: Uuid) -> Result<crate::usage::UsageTotals> {
        crate::usage::session_usage_totals(&self.conn, session_id)
    }

    /// What every provider has cost since a point in time.
    pub fn usage_totals_since(
        &self,
        since: chrono::DateTime<chrono::Utc>,
    ) -> Result<crate::usage::UsageTotals> {
        crate::usage::usage_totals_since(&self.conn, since)
    }

    /// Call counts in the guard window, split by attended and unattended work.
    pub fn recent_usage(
        &self,
        since: chrono::DateTime<chrono::Utc>,
    ) -> Result<crate::usage::RecentUsage> {
        crate::usage::recent_usage(&self.conn, since)
    }

    /// Measure one budget against the ledger.
    pub fn budget_state(
        &self,
        budget: &crate::usage::UsageBudget,
        now: chrono::DateTime<chrono::Utc>,
    ) -> Result<crate::usage::BudgetState> {
        crate::usage::budget_state(&self.conn, budget, now)
    }

    /// What one provider has cost since a point in time.
    pub fn provider_usage_totals_since(
        &self,
        provider_id: &str,
        since: chrono::DateTime<chrono::Utc>,
    ) -> Result<crate::usage::UsageTotals> {
        crate::usage::provider_usage_totals_since(&self.conn, provider_id, since)
    }

    /// Count committed spend for a provider budget refresh.
    pub fn provider_token_spend_since(
        &self,
        provider_id: &str,
        since: chrono::DateTime<chrono::Utc>,
    ) -> Result<u64> {
        crate::usage::provider_token_spend_since(
            &self.conn,
            provider_id,
            since,
            &mut self.provider_spend_snapshot.borrow_mut(),
        )
    }

    /// Keep the newest plan-limit reading for each window a provider named.
    pub fn record_provider_rate_limits(
        &self,
        provider_id: &str,
        windows: &[crate::usage::ProviderRateLimitRecord],
    ) -> Result<()> {
        crate::usage::record_provider_rate_limits(&self.conn, provider_id, windows)
    }

    /// Swap in a complete poll reading, dropping windows it no longer names.
    pub fn replace_provider_rate_limits(
        &self,
        provider_id: &str,
        windows: &[crate::usage::ProviderRateLimitRecord],
    ) -> Result<()> {
        crate::usage::replace_provider_rate_limits(&self.conn, provider_id, windows)
    }

    /// The last plan-limit reading for each of a provider's live windows.
    pub fn provider_rate_limits(
        &self,
        provider_id: &str,
        now: chrono::DateTime<chrono::Utc>,
    ) -> Result<Vec<crate::usage::ProviderRateLimitRecord>> {
        crate::usage::provider_rate_limits(&self.conn, provider_id, now)
    }

    fn ensure_provider_binding_column(&self, column_name: &str, definition: &str) -> Result<()> {
        let mut stmt = self
            .conn
            .prepare("pragma table_info(provider_session_bindings)")?;
        let columns = stmt
            .query_map([], |row| row.get::<_, String>(1))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        if columns.iter().any(|column| column == column_name) {
            return Ok(());
        }
        crate::sqlite::add_column_if_missing(&self.conn, "provider_session_bindings", definition)
    }

    fn ensure_mutation_proposal_column(&self, column_name: &str, definition: &str) -> Result<()> {
        let mut stmt = self.conn.prepare("pragma table_info(mutation_proposals)")?;
        let columns = stmt
            .query_map([], |row| row.get::<_, String>(1))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        if columns.iter().any(|column| column == column_name) {
            return Ok(());
        }
        crate::sqlite::add_column_if_missing(&self.conn, "mutation_proposals", definition)
    }

    fn ensure_column(&self, column_name: &str, definition: &str) -> Result<()> {
        let mut stmt = self.conn.prepare("pragma table_info(sessions)")?;
        let columns = stmt
            .query_map([], |row| row.get::<_, String>(1))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        if columns.iter().any(|column| column == column_name) {
            return Ok(());
        }
        crate::sqlite::add_column_if_missing(&self.conn, "sessions", definition)
    }

    fn ensure_parent_session_index(&self) -> Result<()> {
        self.conn.execute_batch(
            "create index if not exists idx_sessions_parent_session_id
             on sessions(parent_session_id);",
        )?;
        Ok(())
    }
}

struct RecentEventLog {
    path: PathBuf,
    first_line: Option<String>,
    tail: String,
    revision: Option<String>,
}

fn session_created_from_first_line(path: &Path, line: Option<&str>) -> Option<SessionEvent> {
    line.filter(|line| !line.trim().is_empty())
        .and_then(|line| parse_session_event_line_or_skip(path, 0, line))
        .filter(|event| event.kind == SessionEventKind::SessionCreated)
}

/// Check for a spoken turn, checkpoint, model switch, or occupancy signal
/// before decoding an event. A marker anywhere is enough to pass the line to
/// the ordinary parser. Unicode escapes can disguise a marker in imported
/// JSONL, so those lines always get parsed as well.
fn line_can_affect_prompt_history(line: &str) -> bool {
    static MARKERS: std::sync::LazyLock<regex::bytes::Regex> = std::sync::LazyLock::new(|| {
        regex::bytes::Regex::new(concat!(
            r#""(?:session-created|user-message|assistant-message|contextSummary|contextUsage|model-switch)""#,
            r#"|"activityKind"\s*:\s*"context"|\\u"#,
        ))
        .expect("valid prompt history markers")
    });
    MARKERS.is_match(line.as_bytes())
}

fn line_can_affect_task_checkpoint(line: &str) -> bool {
    // Structured checkpoints come from the durable context index. The tail
    // supplies conversation, goal/plan changes, and verification/routing
    // receipts, including legacy test and task capability IDs.
    static MARKERS: std::sync::LazyLock<regex::bytes::Regex> = std::sync::LazyLock::new(|| {
        regex::bytes::Regex::new(concat!(
            r#""(?:user-message|assistant-message|goal-updated|plan-updated|task-check-recorded|workspaceTaskOutcome|efficiency-phase-route)""#,
            r#"|run_(?:test|task)|\\u"#,
        ))
        .expect("valid task checkpoint markers")
    });
    MARKERS.is_match(line.as_bytes())
}

fn provider_status_from_payload(payload: &Value) -> Option<String> {
    let object = payload.as_object()?;
    if object.get("kind")?.as_str()? != "provider-status" {
        return None;
    }
    object
        .get("status")
        .and_then(Value::as_str)
        .map(str::to_string)
}

fn open_session_event_log_for_append(path: &Path) -> Result<File> {
    let mut options = OpenOptions::new();
    options.append(true).create(true).read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600).custom_flags(libc::O_NOFOLLOW);
    }
    let file = options
        .open(path)
        .with_context(|| format!("open {}", path.display()))?;
    let metadata = file.metadata()?;
    if !metadata.file_type().is_file() {
        return Err(anyhow!(
            "session event path is not a regular file: {}",
            path.display()
        ));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if metadata.permissions().mode() & 0o7777 != 0o600 {
            file.set_permissions(std::fs::Permissions::from_mode(0o600))?;
        }
    }
    Ok(file)
}

fn repair_partial_session_event_tail(file: &mut File, path: &Path) -> Result<()> {
    let file_len = file.seek(SeekFrom::End(0))?;
    if file_len == 0 {
        return Ok(());
    }
    file.seek(SeekFrom::End(-1))?;
    let mut last = [0u8; 1];
    file.read_exact(&mut last)?;
    if last[0] == b'\n' {
        return Ok(());
    }

    let mut position = file_len;
    let mut chunk = vec![0u8; SESSION_EVENT_TAIL_CHUNK_BYTES];
    while position > 0 {
        let chunk_len = usize::try_from(position.min(chunk.len() as u64))?;
        position -= chunk_len as u64;
        file.seek(SeekFrom::Start(position))?;
        file.read_exact(&mut chunk[..chunk_len])?;
        if let Some(newline) = chunk[..chunk_len].iter().rposition(|byte| *byte == b'\n') {
            file.set_len(position + newline as u64 + 1)
                .with_context(|| format!("repair partial session event in {}", path.display()))?;
            file.sync_data()?;
            return Ok(());
        }
    }
    file.set_len(0)
        .with_context(|| format!("remove partial session event in {}", path.display()))?;
    file.sync_data()?;
    Ok(())
}

fn transcript_file_revision(file: &File, session_id: Uuid) -> Result<String> {
    let metadata = file.metadata()?;
    let modified = metadata
        .modified()?
        .duration_since(std::time::UNIX_EPOCH)
        .map(|time| time.as_nanos())
        .unwrap_or(0);
    #[cfg(unix)]
    let identity = {
        use std::os::unix::fs::MetadataExt;
        format!("{}:{}", metadata.dev(), metadata.ino())
    };
    #[cfg(not(unix))]
    let identity = metadata
        .created()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|time| time.as_nanos())
        .unwrap_or(0)
        .to_string();
    Ok(format!(
        "{session_id}:{identity}:{}:{modified}",
        metadata.len()
    ))
}

fn open_session_event_log_for_read(path: &Path) -> Result<File> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let file = options
        .open(path)
        .with_context(|| format!("open {}", path.display()))?;
    if !file.metadata()?.file_type().is_file() {
        return Err(anyhow!(
            "session event path is not a regular file: {}",
            path.display()
        ));
    }
    Ok(file)
}

#[derive(Clone, Copy)]
enum SessionEventFileLockKind {
    Shared,
    Exclusive,
}

struct SessionEventFileLock {
    #[cfg(unix)]
    file: File,
}

fn lock_session_event_file(
    file: &File,
    kind: SessionEventFileLockKind,
) -> Result<SessionEventFileLock> {
    #[cfg(unix)]
    {
        use std::os::fd::AsRawFd;

        // Clone the handle so the guard owns an open descriptor referencing the
        // same open file description. Drop always unlocks a valid fd even if
        // the caller moves or drops `file` first.
        let owned = file
            .try_clone()
            .context("clone session event file for lock")?;
        let descriptor = owned.as_raw_fd();
        let operation = match kind {
            SessionEventFileLockKind::Shared => libc::LOCK_SH,
            SessionEventFileLockKind::Exclusive => libc::LOCK_EX,
        };
        loop {
            if unsafe { libc::flock(descriptor, operation) } == 0 {
                return Ok(SessionEventFileLock { file: owned });
            }
            let error = std::io::Error::last_os_error();
            if error.kind() != std::io::ErrorKind::Interrupted {
                return Err(error).context("lock session event file");
            }
        }
    }
    #[cfg(not(unix))]
    {
        let _ = file;
        let _ = kind;
        Ok(SessionEventFileLock {})
    }
}

impl Drop for SessionEventFileLock {
    fn drop(&mut self) {
        #[cfg(unix)]
        unsafe {
            use std::os::fd::AsRawFd;
            libc::flock(self.file.as_raw_fd(), libc::LOCK_UN);
        }
    }
}

fn read_bounded_session_event_line(reader: &mut impl BufRead) -> Result<Option<String>> {
    Ok(read_bounded_session_event_record(reader)?.map(|(line, _)| line))
}

/// The decoded record and its exact consumed byte count, before trimming CRLF.
fn read_bounded_session_event_record(reader: &mut impl BufRead) -> Result<Option<(String, usize)>> {
    let mut bytes = Vec::new();
    let Some((read, has_trailing_newline)) = read_bounded_session_event_bytes(reader, &mut bytes)?
    else {
        return Ok(None);
    };
    match String::from_utf8(bytes) {
        Ok(line) => Ok(Some((line, read))),
        // An interrupted append can stop inside a UTF-8 character. Leave
        // those bytes unconsumed by the context index until append repairs
        // the tail; completed records must still decode strictly.
        Err(_) if !has_trailing_newline => Ok(None),
        Err(error) => Err(error).context("session event log is not valid UTF-8"),
    }
}

fn read_bounded_session_event_bytes(
    reader: &mut impl BufRead,
    bytes: &mut Vec<u8>,
) -> Result<Option<(usize, bool)>> {
    bytes.clear();
    let read = reader
        .take((MAX_SESSION_EVENT_LINE_BYTES + 1) as u64)
        .read_until(b'\n', bytes)?;
    if read == 0 {
        return Ok(None);
    }
    if bytes.len() > MAX_SESSION_EVENT_LINE_BYTES {
        return Err(anyhow!(
            "session event line exceeds the {} byte limit",
            MAX_SESSION_EVENT_LINE_BYTES
        ));
    }
    let has_trailing_newline = bytes.last() == Some(&b'\n');
    while bytes
        .last()
        .is_some_and(|byte| *byte == b'\n' || *byte == b'\r')
    {
        bytes.pop();
    }
    Ok(Some((read, has_trailing_newline)))
}

#[cfg(test)]
thread_local! {
    static TAIL_READ_PEAK: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

fn note_tail_buffer(bytes: usize) {
    #[cfg(test)]
    TAIL_READ_PEAK.with(|peak| {
        if bytes > peak.get() {
            peak.set(bytes);
        }
    });
    #[cfg(not(test))]
    {
        let _ = bytes;
    }
}

/// Bytes from the end of the log the doubling windows used to cover:
/// 64 KiB, then 128 KiB, and so on, until a window reaches `max_bytes`.
fn covered_event_tail_span(file_len: u64, max_bytes: usize) -> u64 {
    if file_len == 0 || max_bytes == 0 {
        return 0;
    }
    let mut window_bytes = SESSION_EVENT_TAIL_CHUNK_BYTES.min(max_bytes);
    let mut covered = window_bytes as u64;
    while window_bytes < max_bytes && covered < file_len {
        window_bytes = (window_bytes.saturating_mul(2)).min(max_bytes);
        covered = covered.saturating_add(window_bytes as u64);
    }
    covered.min(file_len)
}

fn visit_event_line(bytes: &[u8], visit: &mut impl FnMut(&str) -> bool) -> bool {
    if bytes.is_empty() {
        return false;
    }
    let text = String::from_utf8_lossy(bytes);
    !text.is_empty() && visit(text.as_ref())
}

fn visit_joined_line(prefix: &[u8], suffix: &[u8], visit: &mut impl FnMut(&str) -> bool) -> bool {
    if suffix.is_empty() {
        return visit_event_line(prefix, visit);
    }
    let mut line = Vec::with_capacity(prefix.len() + suffix.len());
    line.extend_from_slice(prefix);
    line.extend_from_slice(suffix);
    note_tail_buffer(line.len());
    visit_event_line(&line, visit)
}

/// Largest chunk the walk holds. A recent line stops after 64 KiB; a deep
/// scan grows toward this instead of allocating the whole tail.
const EVENT_WALK_CHUNK_BYTES: usize = 1024 * 1024;

/// `pending` is the start of a line whose end was already seen in a later chunk.
fn visit_event_chunk(
    chunk: &[u8],
    pending: &mut Vec<u8>,
    at_floor: bool,
    visit: &mut impl FnMut(&str) -> bool,
) -> bool {
    let Some(last_newline) = memchr::memrchr(b'\n', chunk) else {
        if at_floor {
            return visit_joined_line(chunk, pending, visit);
        }
        let mut combined = Vec::with_capacity(chunk.len() + pending.len());
        combined.extend_from_slice(chunk);
        combined.append(pending);
        note_tail_buffer(combined.len());
        *pending = combined;
        return false;
    };
    if visit_joined_line(&chunk[last_newline + 1..], pending, visit) {
        return true;
    }
    pending.clear();
    let body = &chunk[..last_newline];
    let (prefix, complete) = match memchr::memchr(b'\n', body) {
        Some(index) => (&body[..index], &body[index + 1..]),
        None => (body, &[][..]),
    };
    if !complete.is_empty() {
        let text = String::from_utf8_lossy(complete);
        for line in text.split('\n').rev() {
            if !line.is_empty() && visit(line) {
                return true;
            }
        }
    }
    if at_floor {
        return visit_event_line(prefix, visit);
    }
    pending.extend_from_slice(prefix);
    note_tail_buffer(pending.len());
    false
}

/// Positioned read. `pread` keeps a long tail from paying a seek on every chunk.
fn read_file_exact_at(file: &mut File, buf: &mut [u8], offset: u64) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        std::os::unix::fs::FileExt::read_exact_at(file, buf, offset)
    }
    #[cfg(not(unix))]
    {
        file.seek(SeekFrom::Start(offset))?;
        file.read_exact(buf)
    }
}

/// Visits complete event lines from the end of the log, newest first.
///
/// Stops when `visit` returns true or the tail span has been read. A reused
/// chunk carries a line across a boundary, so a long chat does not allocate
/// that span.
fn visit_recent_event_lines(
    file: &mut std::fs::File,
    max_bytes: usize,
    mut visit: impl FnMut(&str) -> bool,
) -> Result<bool> {
    let file_len = file.seek(SeekFrom::End(0))?;
    let span = covered_event_tail_span(file_len, max_bytes);
    if span == 0 {
        return Ok(false);
    }
    let floor = file_len - span;
    let mut scratch = vec![0u8; SESSION_EVENT_TAIL_CHUNK_BYTES.min(span as usize).max(1)];
    note_tail_buffer(scratch.len());
    let mut pending = Vec::new();
    let mut position = file_len;
    let mut dropping_partial_tail = false;
    let mut first_chunk = true;
    while position > floor {
        let remaining = position - floor;
        let chunk_len = usize::try_from(remaining.min(scratch.len() as u64))?;
        position -= chunk_len as u64;
        read_file_exact_at(file, &mut scratch[..chunk_len], position)?;
        let chunk = &scratch[..chunk_len];
        let at_floor = position == floor;
        if first_chunk {
            first_chunk = false;
            // A crashed append leaves a partial last line. Drop it even when
            // it crosses a chunk boundary.
            if !chunk.ends_with(b"\n") {
                dropping_partial_tail = true;
            }
        }
        let found = if dropping_partial_tail {
            if let Some(newline) = memchr::memrchr(b'\n', chunk) {
                dropping_partial_tail = false;
                visit_event_chunk(&chunk[..=newline], &mut pending, at_floor, &mut visit)
            } else {
                false
            }
        } else {
            visit_event_chunk(chunk, &mut pending, at_floor, &mut visit)
        };
        if found || (dropping_partial_tail && at_floor) {
            return Ok(found);
        }
        if position > floor && scratch.len() < EVENT_WALK_CHUNK_BYTES {
            let next = usize::try_from(position - floor).unwrap_or(EVENT_WALK_CHUNK_BYTES);
            let grown = scratch
                .len()
                .saturating_mul(4)
                .min(EVENT_WALK_CHUNK_BYTES)
                .min(next);
            if grown > scratch.len() {
                scratch.resize(grown, 0);
                note_tail_buffer(scratch.len());
            }
        }
    }
    Ok(false)
}

fn read_recent_event_tail(file: &mut std::fs::File, max_lines: usize) -> Result<String> {
    if max_lines == 0 {
        return Ok(String::new());
    }
    let file_len = file.seek(SeekFrom::End(0))?;
    if file_len == 0 {
        return Ok(String::new());
    }

    // Find the kept range with one reused chunk, then read it once. Keeping
    // every chunk until they were copied held the tail twice.
    let mut scratch = vec![0u8; SESSION_EVENT_TAIL_CHUNK_BYTES];
    let mut position = file_len;
    let mut newline_count = 0usize;
    let mut current_line_bytes = 0usize;
    let mut bytes_read = 0usize;
    let max_tail_bytes = max_lines
        .saturating_add(1)
        .saturating_mul(MAX_SESSION_EVENT_LINE_BYTES)
        .min(MAX_SESSION_EVENT_TAIL_READ_BYTES);
    while position > 0 && newline_count <= max_lines {
        if bytes_read >= max_tail_bytes {
            // Large events (command output) can fill the byte budget before
            // `max_lines` lines are found. Return the complete lines already
            // read — the partial first one is dropped below — rather than
            // making the chat unopenable.
            break;
        }
        let remaining_limit = max_tail_bytes - bytes_read;
        let chunk_len = usize::try_from(
            position
                .min(scratch.len() as u64)
                .min(remaining_limit as u64),
        )?;
        position -= chunk_len as u64;
        read_file_exact_at(file, &mut scratch[..chunk_len], position)?;
        bytes_read += chunk_len;
        let chunk = &scratch[..chunk_len];
        let mut end = chunk.len();
        for newline in memchr::memrchr_iter(b'\n', chunk) {
            current_line_bytes += end - newline - 1;
            anyhow::ensure!(
                current_line_bytes <= MAX_SESSION_EVENT_LINE_BYTES,
                "session event line exceeds the {} byte limit",
                MAX_SESSION_EVENT_LINE_BYTES
            );
            newline_count += 1;
            current_line_bytes = 0;
            end = newline;
        }
        current_line_bytes += end;
        anyhow::ensure!(
            current_line_bytes <= MAX_SESSION_EVENT_LINE_BYTES,
            "session event line exceeds the {} byte limit",
            MAX_SESSION_EVENT_LINE_BYTES
        );
    }
    let length = usize::try_from(file_len - position)?;
    note_tail_buffer(scratch.len().saturating_add(length));
    let mut bytes = vec![0u8; length];
    if length > 0 {
        read_file_exact_at(file, &mut bytes, position)?;
    }
    if position > 0 {
        if let Some(first_newline) = bytes.iter().position(|byte| *byte == b'\n') {
            bytes.drain(..=first_newline);
        } else {
            bytes.clear();
        }
    }

    if bytes.last() != Some(&b'\n') {
        let tail_start = bytes
            .iter()
            .rposition(|byte| *byte == b'\n')
            .map_or(0, |index| index + 1);
        // Check the unfinished record before UTF-8 decoding the whole tail,
        // otherwise a truncated character hides every earlier valid event.
        if serde_json::from_slice::<SessionEvent>(&bytes[tail_start..]).is_err() {
            bytes.truncate(tail_start);
        }
    }
    String::from_utf8(bytes).context("session event log is not valid UTF-8")
}

fn row_to_provider_session_binding(
    row: &rusqlite::Row<'_>,
) -> rusqlite::Result<ProviderSessionBinding> {
    let session_id: String = row.get(0)?;
    let provider_id: String = row.get(1)?;
    let model_id: Option<String> = row.get(2)?;
    let model_label: Option<String> = row.get(3)?;
    let reasoning_effort: Option<String> = row.get(4)?;
    let resume_cursor_json: String = row.get(5)?;
    let status: String = row.get(6)?;
    let last_error: Option<String> = row.get(7)?;
    let updated_at: String = row.get(8)?;

    Ok(ProviderSessionBinding {
        session_id: Uuid::parse_str(&session_id).map_err(parse_error)?,
        provider_id,
        model_id,
        model_label,
        reasoning_effort,
        resume_cursor_json: serde_json::from_str(&resume_cursor_json).map_err(parse_error)?,
        status,
        last_error,
        updated_at: DateTime::parse_from_rfc3339(&updated_at)
            .map_err(parse_error)?
            .with_timezone(&Utc),
    })
}

fn row_to_mutation_proposal(row: &rusqlite::Row<'_>) -> rusqlite::Result<MutationProposal> {
    let id: String = row.get(0)?;
    let session_id: String = row.get(1)?;
    let turn_id: Option<String> = row.get(2)?;
    let workspace_path: String = row.get(3)?;
    let operation: String = row.get(5)?;
    let status: String = row.get(9)?;
    let created_at: String = row.get(11)?;
    let updated_at: String = row.get(12)?;
    Ok(MutationProposal {
        id: Uuid::parse_str(&id).map_err(parse_error)?,
        session_id: Uuid::parse_str(&session_id).map_err(parse_error)?,
        turn_id: turn_id
            .map(|value| Uuid::parse_str(&value).map_err(parse_error))
            .transpose()?,
        workspace_path: PathBuf::from(workspace_path),
        path: row.get(4)?,
        operation: MutationProposalOperation::from_str(&operation),
        content: stored_body::text_from_sql(row.get_ref(6)?)?,
        expected_hash: row.get(7)?,
        base_exists: row.get(8)?,
        status: MutationProposalStatus::from_str(&status),
        error: row.get(10)?,
        created_at: DateTime::parse_from_rfc3339(&created_at)
            .map_err(parse_error)?
            .with_timezone(&Utc),
        updated_at: DateTime::parse_from_rfc3339(&updated_at)
            .map_err(parse_error)?
            .with_timezone(&Utc),
    })
}

fn row_to_session(row: &rusqlite::Row<'_>) -> rusqlite::Result<Session> {
    let id: String = row.get(0)?;
    let title: String = row.get(1)?;
    let workspace_path: String = row.get(2)?;
    let origin: String = row.get(3)?;
    let created_at: String = row.get(4)?;
    let updated_at: String = row.get(5)?;
    let events_path: String = row.get(6)?;
    let workspace_mode: String = row.get(7)?;
    let branch: String = row.get(8)?;
    let worktree_name: Option<String> = row.get(9)?;
    let provider_id: Option<String> = row.get(10)?;
    let provider_label: Option<String> = row.get(11)?;
    let model_id: Option<String> = row.get(12)?;
    let model_label: Option<String> = row.get(13)?;
    let reasoning_effort: Option<String> = row.get(14)?;
    let summary: Option<String> = row.get(15)?;
    let summary_updated_at: Option<String> = row.get(16)?;
    let workspace_identity_json: Option<String> = row.get(17)?;
    let parent_session_id: Option<String> = row.get(18)?;
    let import_source_json: Option<String> = row.get(19)?;
    let workspace_path = PathBuf::from(workspace_path);
    let workspace_mode = SessionWorkspaceMode::from_str(&workspace_mode);
    let workspace_identity = workspace_identity_json
        .map(|json| serde_json::from_str::<WorkspaceIdentity>(&json).map_err(parse_error))
        .transpose()?
        .unwrap_or_else(|| WorkspaceIdentity::for_session(&workspace_path, workspace_mode));

    Ok(Session {
        id: Uuid::parse_str(&id).map_err(parse_error)?,
        title,
        workspace_path,
        workspace_identity,
        origin: SessionOrigin::from_str(&origin),
        parent_session_id: parent_session_id
            .map(|value| Uuid::parse_str(&value).map_err(parse_error))
            .transpose()?,
        workspace_mode,
        branch,
        worktree_name,
        provider_id,
        provider_label,
        model_id,
        model_label,
        reasoning_effort,
        summary,
        summary_updated_at: summary_updated_at
            .map(|value| {
                DateTime::parse_from_rfc3339(&value)
                    .map(|value| value.with_timezone(&Utc))
                    .map_err(parse_error)
            })
            .transpose()?,
        created_at: DateTime::parse_from_rfc3339(&created_at)
            .map_err(parse_error)?
            .with_timezone(&Utc),
        updated_at: DateTime::parse_from_rfc3339(&updated_at)
            .map_err(parse_error)?
            .with_timezone(&Utc),
        events_path: PathBuf::from(events_path),
        import_source: import_source_json
            .map(|json| serde_json::from_str(&json).map_err(parse_error))
            .transpose()?,
    })
}

fn parse_error(error: impl std::error::Error + Send + Sync + 'static) -> rusqlite::Error {
    rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(error))
}

fn parse_session_event_line(
    events_path: &Path,
    line_number: usize,
    line: &str,
) -> Result<SessionEvent> {
    serde_json::from_str::<SessionEvent>(line).with_context(|| {
        format!(
            "parse session event {} at line {}",
            events_path.display(),
            line_number + 1
        )
    })
}

/// Read paths skip a complete line they cannot decode rather than making the
/// whole chat unreadable. The line stays in the log; only its position is
/// reported, never its content.
fn parse_session_event_line_or_skip(
    events_path: &Path,
    line_number: usize,
    line: &str,
) -> Option<SessionEvent> {
    match parse_session_event_line(events_path, line_number, line) {
        Ok(event) => Some(event),
        Err(error) => {
            eprintln!("skipped an unreadable session event: {error:#}");
            None
        }
    }
}

fn normalize_session_title(title: impl Into<String>) -> Result<String> {
    let title = title.into().trim().to_string();
    if title.is_empty() {
        return Err(anyhow!("session title cannot be empty"));
    }
    if title.chars().count() > MAX_SESSION_TITLE_CHARS {
        return Err(anyhow!(
            "session title cannot exceed {MAX_SESSION_TITLE_CHARS} characters"
        ));
    }
    Ok(title)
}

fn normalize_session_event_message(message: impl Into<String>) -> Result<String> {
    let message = message.into().replace('\0', "");
    if message.chars().count() > MAX_SESSION_EVENT_MESSAGE_CHARS {
        return Err(anyhow!(
            "session event message cannot exceed {MAX_SESSION_EVENT_MESSAGE_CHARS} characters"
        ));
    }
    Ok(message)
}

fn normalize_session_summary(summary: String) -> Result<String> {
    let summary = summary.replace('\0', "").trim().to_string();
    if summary.is_empty() {
        return Err(anyhow!("session summary cannot be empty"));
    }
    if summary.chars().count() > MAX_SESSION_SUMMARY_CHARS {
        return Err(anyhow!(
            "session summary cannot exceed {MAX_SESSION_SUMMARY_CHARS} characters"
        ));
    }
    Ok(summary)
}

fn normalize_mutation_path(path: String) -> Result<String> {
    let path = path.replace('\0', "").trim().to_string();
    if path.is_empty() {
        return Err(anyhow!("mutation proposal path cannot be empty"));
    }
    let parsed = Path::new(&path);
    if parsed.is_absolute()
        || parsed.components().any(|component| {
            matches!(
                component,
                Component::ParentDir | Component::RootDir | Component::Prefix(_)
            )
        })
    {
        return Err(anyhow!(
            "mutation proposal path must stay inside the workspace"
        ));
    }
    Ok(parsed.to_string_lossy().to_string())
}

fn validate_session_event_payload(payload: Value) -> Result<Value> {
    if !fits_json_byte_limit(&payload, MAX_SESSION_EVENT_PAYLOAD_BYTES)? {
        return Err(anyhow!(
            "session event payload cannot exceed {MAX_SESSION_EVENT_PAYLOAD_BYTES} bytes"
        ));
    }
    Ok(payload)
}

/// Cut `text` to at most `max_chars` characters, ending with the truncation
/// marker when anything was removed. Works in characters, so the cut is always
/// on a UTF-8 boundary.
fn truncate_chars_with_marker(text: &str, max_chars: usize) -> Option<String> {
    if text.len() <= max_chars || text.chars().count() <= max_chars {
        return None;
    }
    let marker_chars = TRUNCATED_SESSION_EVENT_MARKER.chars().count();
    let kept = max_chars.saturating_sub(marker_chars);
    let (end, _) = text.char_indices().nth(kept)?;
    let mut truncated = String::with_capacity(end + TRUNCATED_SESSION_EVENT_MARKER.len());
    truncated.push_str(&text[..end]);
    truncated.push_str(TRUNCATED_SESSION_EVENT_MARKER);
    Some(truncated)
}

/// Batch appends keep an oversize message, truncated, instead of failing.
fn truncate_session_event_message(message: String) -> String {
    let message = message.replace('\0', "");
    truncate_chars_with_marker(&message, MAX_SESSION_EVENT_MESSAGE_CHARS).unwrap_or(message)
}

/// Batch appends keep an oversize payload by shortening its longest strings
/// until it fits, and mark it `payloadTruncated`. A payload whose bulk is not
/// in strings keeps only its small top-level fields.
fn fit_session_event_payload(payload: Value) -> Result<Value> {
    if fits_json_byte_limit(&payload, MAX_SESSION_EVENT_PAYLOAD_BYTES)? {
        return Ok(payload);
    }
    // Short strings (ids, kinds, statuses) are never cut: a payload that only
    // fits by cutting those falls through to the reduced form below.
    let mut cap = longest_json_string_chars(&payload);
    loop {
        cap /= 2;
        if cap < 256 {
            break;
        }
        let mut candidate = clone_with_capped_json_strings(&payload, cap);
        mark_payload_truncated(&mut candidate);
        if fits_json_byte_limit(&candidate, MAX_SESSION_EVENT_PAYLOAD_BYTES)? {
            return Ok(candidate);
        }
    }
    let mut reduced = serde_json::Map::new();
    if let Value::Object(object) = &payload {
        for (key, value) in object {
            if fits_json_byte_limit(value, 1024)? {
                reduced.insert(key.clone(), value.clone());
            }
        }
    }
    let mut reduced = Value::Object(reduced);
    mark_payload_truncated(&mut reduced);
    if fits_json_byte_limit(&reduced, MAX_SESSION_EVENT_PAYLOAD_BYTES)? {
        return Ok(reduced);
    }
    Ok(serde_json::json!({ "payloadTruncated": true }))
}

fn longest_json_string_chars(value: &Value) -> usize {
    match value {
        Value::String(text) => text.chars().count(),
        Value::Array(items) => items
            .iter()
            .map(longest_json_string_chars)
            .max()
            .unwrap_or(0),
        Value::Object(object) => object
            .values()
            .map(longest_json_string_chars)
            .max()
            .unwrap_or(0),
        _ => 0,
    }
}

fn clone_with_capped_json_strings(value: &Value, max_chars: usize) -> Value {
    match value {
        Value::String(text) => Value::String(
            truncate_chars_with_marker(text, max_chars).unwrap_or_else(|| text.clone()),
        ),
        Value::Array(items) => Value::Array(
            items
                .iter()
                .map(|item| clone_with_capped_json_strings(item, max_chars))
                .collect(),
        ),
        Value::Object(object) => Value::Object(
            object
                .iter()
                .map(|(key, value)| {
                    (
                        key.clone(),
                        clone_with_capped_json_strings(value, max_chars),
                    )
                })
                .collect(),
        ),
        _ => value.clone(),
    }
}

fn mark_payload_truncated(payload: &mut Value) {
    if let Value::Object(object) = payload {
        object.insert("payloadTruncated".into(), Value::Bool(true));
    }
}

fn normalize_provider_binding_text(label: &str, value: String) -> Result<String> {
    let value = value.replace('\0', "").trim().to_string();
    if value.is_empty() {
        return Err(anyhow!("{label} cannot be empty"));
    }
    Ok(value)
}

fn normalize_workspace_key(value: &str) -> Result<String> {
    let cleaned = value.replace('\0', "");
    let value = cleaned.trim().trim_end_matches('/');
    if value.is_empty() || !Path::new(value).is_absolute() {
        return Err(anyhow!("capability workspace key must be an absolute path"));
    }
    Ok(value.to_string())
}

fn validate_provider_resume_cursor(cursor: Value) -> Result<Value> {
    crate::harness::validate_provider_resume_cursor_value(cursor)
}

fn payload_with_turn_id(payload: Value, turn_id: Uuid) -> Value {
    match payload {
        Value::Object(mut object) => {
            object.insert("turnId".into(), Value::String(turn_id.to_string()));
            Value::Object(object)
        }
        value => serde_json::json!({
            "value": value,
            "turnId": turn_id,
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Seek, SeekFrom, Write};

    #[test]
    fn failed_first_event_does_not_leave_an_incomplete_session() {
        let temp = tempfile::tempdir().unwrap();
        let paths = GyroPaths::from_base_dir(temp.path().join("Gyro"));
        let store = SessionStore::open(paths.clone()).unwrap();
        std::fs::remove_dir(&paths.sessions_dir).unwrap();
        std::fs::write(&paths.sessions_dir, b"not a directory").unwrap();

        assert!(store
            .create_session(temp.path(), SessionOrigin::Desktop, "failed session")
            .is_err());
        let count: i64 = store
            .conn
            .query_row("select count(*) from sessions", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 0);
    }

    #[test]
    fn creates_session_and_appends_jsonl_events() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Cli, "test session")
            .unwrap();
        assert_eq!(session.workspace_mode, SessionWorkspaceMode::Local);
        assert_eq!(session.branch, "main");

        store
            .append_event(
                session.id,
                SessionEventKind::UserMessage,
                "hello",
                serde_json::json!({ "source": "test" }),
            )
            .unwrap();

        let events = store.read_events(session.id).unwrap();
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].kind, SessionEventKind::SessionCreated);
        assert_eq!(events[1].message, "hello");
        assert!(store.latest_session().unwrap().is_some());
    }

    #[test]
    fn finds_the_workspace_context_event_for_its_turn_only() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "workspace chat")
            .unwrap();
        let turn_id = Uuid::new_v4();
        store
            .append_event_with_turn_id(
                session.id,
                SessionEventKind::SystemEvent,
                "Workspace context attached",
                serde_json::json!({
                    "kind": "workspace-context",
                    "schema": "gyro.workspace-context.v1",
                    "snapshot": { "schema": "gyro.workspace-context.v1", "revision": 7 },
                }),
                Some(turn_id),
            )
            .unwrap();
        for index in 0..64 {
            store
                .append_event_with_turn_id(
                    session.id,
                    SessionEventKind::AssistantMessage,
                    format!("later message {index}"),
                    serde_json::json!({ "index": index }),
                    Some(Uuid::new_v4()),
                )
                .unwrap();
        }

        let found = store
            .latest_workspace_context_event(session.id, turn_id)
            .unwrap()
            .expect("workspace context event");
        assert_eq!(found.turn_id, Some(turn_id));
        assert_eq!(found.payload["kind"], "workspace-context");
        assert_eq!(found.payload["snapshot"]["revision"], 7);
        assert!(store
            .latest_workspace_context_event(session.id, Uuid::new_v4())
            .unwrap()
            .is_none());
    }

    #[test]
    fn workspace_context_lookup_reads_events_larger_than_the_tail_window() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "large context")
            .unwrap();
        let turn_id = Uuid::new_v4();
        store
            .append_event_with_turn_id(
                session.id,
                SessionEventKind::SystemEvent,
                "Workspace context attached",
                serde_json::json!({
                    "kind": "workspace-context",
                    "snapshot": {
                        "schema": "gyro.workspace-context.v1",
                        "revision": 9,
                        "buffers": ["x".repeat(90 * 1024)],
                    },
                }),
                Some(turn_id),
            )
            .unwrap();
        for index in 0..16 {
            store
                .append_event_with_turn_id(
                    session.id,
                    SessionEventKind::AssistantMessage,
                    format!("after {index}"),
                    serde_json::json!({ "index": index }),
                    Some(Uuid::new_v4()),
                )
                .unwrap();
        }

        let found = store
            .latest_workspace_context_event(session.id, turn_id)
            .unwrap()
            .expect("workspace context event spanning the tail window");
        assert_eq!(found.payload["snapshot"]["revision"], 9);
    }

    #[test]
    fn workspace_context_lookup_reads_a_crowded_tail() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "busy chat")
            .unwrap();
        for index in 0..240 {
            store
                .append_event_with_turn_id(
                    session.id,
                    SessionEventKind::UserMessage,
                    format!("turn {index}"),
                    serde_json::json!({ "index": index }),
                    Some(Uuid::new_v4()),
                )
                .unwrap();
        }
        let turn_id = Uuid::new_v4();
        store
            .append_event_with_turn_id(
                session.id,
                SessionEventKind::SystemEvent,
                "Workspace context attached",
                serde_json::json!({
                    "kind": "workspace-context",
                    "snapshot": { "revision": 41 },
                }),
                Some(turn_id),
            )
            .unwrap();
        for index in 0..80 {
            store
                .append_event_with_turn_id(
                    session.id,
                    SessionEventKind::UserMessage,
                    format!("later {index}"),
                    serde_json::json!({ "index": index }),
                    Some(Uuid::new_v4()),
                )
                .unwrap();
        }

        let found = store
            .latest_workspace_context_event(session.id, turn_id)
            .unwrap()
            .expect("workspace context event behind a crowded tail");
        assert_eq!(found.turn_id, Some(turn_id));
        assert_eq!(found.payload["snapshot"]["revision"], 41);
        assert!(store
            .latest_workspace_context_event(session.id, Uuid::new_v4())
            .unwrap()
            .is_none());
    }

    #[test]
    fn a_subagent_session_records_the_chat_that_started_it() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let parent = store
            .create_session(temp.path(), SessionOrigin::Desktop, "ask the model")
            .unwrap();
        let child = store
            .create_subagent_session(
                temp.path(),
                SessionOrigin::Desktop,
                "Research: where do the sidebar chats come from?",
                CreateSessionContext::default(),
                parent.id,
            )
            .unwrap();

        assert_eq!(child.parent_session_id, Some(parent.id));
        assert_eq!(parent.parent_session_id, None);
        let paths = GyroPaths::from_base_dir(temp.path().join("Gyro"));
        let reopened = SessionStore::open(paths).unwrap();
        let persisted = reopened.get_session(child.id).unwrap().unwrap();
        assert_eq!(persisted.parent_session_id, Some(parent.id));
    }

    #[test]
    fn the_latest_chat_skips_a_subagent_session() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let parent = store
            .create_session(temp.path(), SessionOrigin::Desktop, "the chat I opened")
            .unwrap();
        store
            .create_subagent_session(
                temp.path(),
                SessionOrigin::Desktop,
                "Research: am I the latest chat?",
                CreateSessionContext::default(),
                parent.id,
            )
            .unwrap();

        // The child is the newest row, but "the latest chat" means the chat the
        // user started.
        let latest = store.latest_session().unwrap().unwrap();
        assert_eq!(latest.id, parent.id);
    }

    #[test]
    fn deleting_a_chat_deletes_the_subagent_sessions_it_started() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let parent = store
            .create_session(temp.path(), SessionOrigin::Desktop, "delete me")
            .unwrap();
        let child = store
            .create_subagent_session(
                temp.path(),
                SessionOrigin::Desktop,
                "Research: kept only while the chat lives",
                CreateSessionContext::default(),
                parent.id,
            )
            .unwrap();
        let unrelated = store
            .create_session(temp.path(), SessionOrigin::Desktop, "leave me alone")
            .unwrap();
        // A sub-agent chat can be opened from its call card and run research of
        // its own, so the tree is removed a level at a time rather than just the
        // first one.
        let grandchild = store
            .create_subagent_session(
                temp.path(),
                SessionOrigin::Desktop,
                "Research: one level further",
                CreateSessionContext::default(),
                child.id,
            )
            .unwrap();
        let child_log = child.events_path.clone();

        let spill_address = crate::efficiency::spill::address("test", "read", "private output");
        for session in [&parent, &child, &grandchild, &unrelated] {
            let _scope = crate::efficiency::spill::SessionScope::start(store.paths(), session.id);
            assert!(crate::efficiency::spill::persist(
                &spill_address,
                "private output"
            ));
        }

        assert!(store.delete_session(parent.id).unwrap());

        assert!(store.get_session(parent.id).unwrap().is_none());
        assert!(store.get_session(child.id).unwrap().is_none());
        assert!(store.get_session(grandchild.id).unwrap().is_none());
        assert!(!child_log.exists());
        assert!(store.get_session(unrelated.id).unwrap().is_some());
        for session in [&parent, &child, &grandchild] {
            let _scope = crate::efficiency::spill::SessionScope::start(store.paths(), session.id);
            assert!(
                crate::efficiency::spill::read_scoped_window(&spill_address, 0, 100)
                    .unwrap()
                    .is_none()
            );
        }
        let _scope = crate::efficiency::spill::SessionScope::start(store.paths(), unrelated.id);
        assert!(
            crate::efficiency::spill::read_scoped_window(&spill_address, 0, 100)
                .unwrap()
                .is_some()
        );
    }

    #[cfg(unix)]
    #[test]
    fn creates_private_session_event_logs() {
        use std::os::unix::fs::PermissionsExt;

        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "private log")
            .unwrap();

        assert_eq!(
            std::fs::metadata(&session.events_path)
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o600
        );
        assert_eq!(
            std::fs::metadata(&store.paths.database_path)
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o600
        );
    }

    #[test]
    fn concurrent_session_event_appends_remain_valid_and_complete() {
        const WRITERS: usize = 6;
        const EVENTS_PER_WRITER: usize = 20;

        let temp = tempfile::tempdir().unwrap();
        let paths = GyroPaths::from_base_dir(temp.path().join("Gyro"));
        let store = SessionStore::open(paths.clone()).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "concurrent log")
            .unwrap();
        let barrier = std::sync::Arc::new(std::sync::Barrier::new(WRITERS));
        let threads = (0..WRITERS)
            .map(|writer| {
                let paths = paths.clone();
                let barrier = std::sync::Arc::clone(&barrier);
                let session_id = session.id;
                std::thread::spawn(move || {
                    let store = SessionStore::open(paths).unwrap();
                    barrier.wait();
                    for sequence in 0..EVENTS_PER_WRITER {
                        store
                            .append_event(
                                session_id,
                                SessionEventKind::SystemEvent,
                                format!("writer-{writer}-event-{sequence}"),
                                serde_json::json!({ "writer": writer, "sequence": sequence }),
                            )
                            .unwrap();
                    }
                })
            })
            .collect::<Vec<_>>();
        for thread in threads {
            thread.join().unwrap();
        }

        let expected = 1 + WRITERS * EVENTS_PER_WRITER;
        let events = store.read_recent_events(session.id, expected).unwrap();
        assert_eq!(events.len(), expected);
        assert_eq!(
            events
                .iter()
                .map(|event| event.id)
                .collect::<std::collections::HashSet<_>>()
                .len(),
            expected
        );
    }

    #[cfg(unix)]
    #[test]
    fn exclusive_session_event_lock_blocks_an_independent_writer() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "locked log")
            .unwrap();
        let first_file = open_session_event_log_for_append(&session.events_path).unwrap();
        let first_lock =
            lock_session_event_file(&first_file, SessionEventFileLockKind::Exclusive).unwrap();
        let path = session.events_path.clone();
        let (sender, receiver) = std::sync::mpsc::channel();
        let writer = std::thread::spawn(move || {
            let second_file = open_session_event_log_for_append(&path).unwrap();
            let _second_lock =
                lock_session_event_file(&second_file, SessionEventFileLockKind::Exclusive).unwrap();
            sender.send(()).unwrap();
        });

        assert!(receiver
            .recv_timeout(std::time::Duration::from_millis(50))
            .is_err());
        drop(first_lock);
        receiver
            .recv_timeout(std::time::Duration::from_secs(2))
            .unwrap();
        writer.join().unwrap();
    }

    #[test]
    fn appends_user_turn_messages_with_turn_identity() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "turn session")
            .unwrap();

        let event = store
            .append_user_turn_message(
                session.id,
                "inspect this",
                serde_json::json!({ "surface": "desktop" }),
            )
            .unwrap();

        let turn_id = event.turn_id.expect("turn id should be present");
        assert_eq!(event.payload["turnId"], turn_id.to_string());

        let events = store.read_events(session.id).unwrap();
        assert_eq!(events[1].turn_id, Some(turn_id));
    }

    #[test]
    fn appends_user_turn_messages_with_existing_turn_identity() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "turn session")
            .unwrap();
        let turn_id = Uuid::new_v4();

        let event = store
            .append_user_turn_message_with_turn_id(
                session.id,
                "inspect this",
                serde_json::json!({ "surface": "desktop" }),
                turn_id,
            )
            .unwrap();

        assert_eq!(event.turn_id, Some(turn_id));
        assert_eq!(event.payload["turnId"], turn_id.to_string());
    }

    #[test]
    fn turn_message_append_is_idempotent_and_rejects_conflicts() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "idempotent turn")
            .unwrap();
        let turn_id = Uuid::new_v4();

        let first = store
            .append_user_turn_message_with_turn_id(
                session.id,
                "hello",
                serde_json::json!({"attempt": 1}),
                turn_id,
            )
            .unwrap();
        let replay = store
            .append_user_turn_message_with_turn_id(
                session.id,
                "hello",
                serde_json::json!({"attempt": 2}),
                turn_id,
            )
            .unwrap();

        assert_eq!(replay.id, first.id);
        assert_eq!(store.read_events(session.id).unwrap().len(), 2);
        let error = store
            .append_user_turn_message_with_turn_id(
                session.id,
                "different",
                serde_json::json!({}),
                turn_id,
            )
            .unwrap_err();
        assert!(error.to_string().contains("already contains a different"));
    }

    #[test]
    fn turn_provider_status_index_survives_event_window() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "turn status")
            .unwrap();
        let turn_id = Uuid::new_v4();
        assert!(!store.has_running_provider_turn(session.id).unwrap());
        store
            .append_event_with_turn_id(
                session.id,
                SessionEventKind::SystemEvent,
                "running",
                serde_json::json!({ "kind": "provider-status", "status": "running" }),
                Some(turn_id),
            )
            .unwrap();
        for index in 0..50 {
            store
                .append_event(
                    session.id,
                    SessionEventKind::SystemEvent,
                    format!("noise {index}"),
                    serde_json::json!({ "n": index }),
                )
                .unwrap();
        }
        assert_eq!(
            store
                .latest_provider_status_for_turn(session.id, turn_id)
                .unwrap()
                .as_deref(),
            Some("running")
        );
        assert!(store.has_running_provider_turn(session.id).unwrap());
        assert!(!store.has_running_provider_turn(Uuid::new_v4()).unwrap());
        store
            .append_event_with_turn_id(
                session.id,
                SessionEventKind::SystemEvent,
                "done",
                serde_json::json!({ "kind": "provider-status", "status": "done" }),
                Some(turn_id),
            )
            .unwrap();
        assert_eq!(
            store
                .latest_provider_status_for_turn(session.id, turn_id)
                .unwrap()
                .as_deref(),
            Some("done")
        );
        assert!(!store.has_running_provider_turn(session.id).unwrap());
    }

    #[cfg(unix)]
    #[test]
    fn provider_status_index_updates_follow_the_durable_append_order() {
        use std::os::fd::AsRawFd;
        use std::time::{Duration, Instant};

        let temp = tempfile::tempdir().unwrap();
        let paths = GyroPaths::from_base_dir(temp.path().join("Gyro"));
        let store = SessionStore::open(paths.clone()).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "ordered status")
            .unwrap();
        let running_store = SessionStore::open(paths.clone()).unwrap();
        let done_store = SessionStore::open(paths).unwrap();
        let turn_id = Uuid::new_v4();
        let session_id = session.id;
        // WAL permits the append's session read, but holds its status-index
        // write after the JSONL record is durable. A second appender must not
        // overtake that blocked update and publish a later status first.
        store.conn.execute_batch("begin immediate;").unwrap();
        let running = std::thread::spawn(move || {
            running_store.append_event_with_turn_id(
                session_id,
                SessionEventKind::SystemEvent,
                "running",
                serde_json::json!({ "kind": "provider-status", "status": "running" }),
                Some(turn_id),
            )
        });
        let deadline = Instant::now() + Duration::from_secs(2);
        let mut saw_running = false;
        while Instant::now() < deadline {
            if std::fs::read_to_string(&session.events_path)
                .unwrap()
                .contains("\"status\":\"running\"")
            {
                saw_running = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(1));
        }
        let done = std::thread::spawn(move || {
            done_store.append_event_with_turn_id(
                session_id,
                SessionEventKind::SystemEvent,
                "done",
                serde_json::json!({ "kind": "provider-status", "status": "done" }),
                Some(turn_id),
            )
        });
        let probe = open_session_event_log_for_append(&session.events_path).unwrap();
        let deadline = Instant::now() + Duration::from_millis(100);
        let mut released_before_index = false;
        while Instant::now() < deadline {
            if unsafe { libc::flock(probe.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == 0 {
                released_before_index = true;
                unsafe { libc::flock(probe.as_raw_fd(), libc::LOCK_UN) };
                break;
            }
            assert_eq!(
                std::io::Error::last_os_error().kind(),
                std::io::ErrorKind::WouldBlock
            );
            std::thread::sleep(Duration::from_millis(1));
        }
        // Always unblock and join both writers before asserting the invariant.
        store.conn.execute_batch("rollback;").unwrap();
        running.join().unwrap().unwrap();
        done.join().unwrap().unwrap();
        assert!(
            saw_running,
            "the first writer must reach the durable append"
        );
        assert!(
            !released_before_index,
            "the append lock was released while its status-index write was blocked"
        );
        let events = store.read_events(session_id).unwrap();
        assert_eq!(events.last().unwrap().payload["status"], "done");
        assert_eq!(
            store
                .latest_provider_status_for_turn(session_id, turn_id)
                .unwrap(),
            Some("done".to_owned())
        );
        assert!(!store.has_running_provider_turn(session_id).unwrap());
    }

    #[test]
    fn status_index_failure_preserves_a_successful_durable_append() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "failed status index")
            .unwrap();
        store
            .conn
            .execute_batch(
                "create temp trigger reject_status before insert on session_turn_status
             begin select raise(abort, 'injected index failure'); end;",
            )
            .unwrap();
        let turn_id = Uuid::new_v4();
        let event = store
            .append_event_with_turn_id(
                session.id,
                SessionEventKind::SystemEvent,
                "done",
                serde_json::json!({ "kind": "provider-status", "status": "done" }),
                Some(turn_id),
            )
            .unwrap();
        assert_eq!(
            store.read_events(session.id).unwrap().last().unwrap().id,
            event.id
        );
        assert!(store
            .latest_provider_status_for_turn(session.id, turn_id)
            .is_err());
        store
            .conn
            .execute_batch("drop trigger reject_status;")
            .unwrap();
        assert_eq!(
            store
                .latest_provider_status_for_turn(session.id, turn_id)
                .unwrap()
                .as_deref(),
            Some("done")
        );
        assert_eq!(
            store.get_session(session.id).unwrap().unwrap().updated_at,
            event.created_at
        );
    }

    #[test]
    fn late_event_cannot_move_session_activity_backwards() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "Concurrent writers")
            .unwrap();
        let latest = store
            .append_event(
                session.id,
                SessionEventKind::SystemEvent,
                "latest",
                Value::Null,
            )
            .unwrap();
        let mut earlier = SessionEvent::new(
            session.id,
            SessionEventKind::SystemEvent,
            "earlier",
            Value::Null,
        );
        earlier.created_at = latest.created_at - chrono::TimeDelta::seconds(1);
        append_raw_lines(
            &session.events_path,
            &[serde_json::to_string(&earlier).unwrap()],
        );

        store.ensure_turn_index(session.id).unwrap();
        assert_eq!(
            store.get_session(session.id).unwrap().unwrap().updated_at,
            latest.created_at
        );
    }

    #[test]
    fn preauthorized_mutation_is_never_recovered_as_an_approval() {
        let temp = tempfile::tempdir().unwrap();
        let paths = GyroPaths::from_base_dir(temp.path().join("Gyro"));
        let store = SessionStore::open(paths.clone()).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "full access")
            .unwrap();
        let proposal = store
            .create_mutation_proposal_at_root_with_approval(
                session.id,
                None,
                None,
                "file.txt",
                "content\n",
                None,
                false,
                false,
            )
            .unwrap();
        // Pause before applying. A separate connection observes the exact
        // interleaving that previously surfaced an unwanted approval card.
        let reader = SessionStore::open(paths).unwrap();
        assert_eq!(
            reader
                .get_mutation_proposal(proposal.id)
                .unwrap()
                .unwrap()
                .status,
            MutationProposalStatus::Pending
        );
        assert!(reader
            .list_unsurfaced_pending_mutation_proposals(session.id)
            .unwrap()
            .is_empty());
        assert!(!temp.path().join("file.txt").exists());
    }

    #[test]
    fn unsurfaced_pending_mutation_proposals_are_marked_once() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "surface once")
            .unwrap();
        let proposal = store
            .create_mutation_proposal(session.id, None, "file.txt", "content\n", None, false)
            .unwrap();
        assert_eq!(
            store
                .list_unsurfaced_pending_mutation_proposals(session.id)
                .unwrap()
                .len(),
            1
        );
        assert!(store.mark_mutation_proposal_surfaced(proposal.id).unwrap());
        assert!(store
            .list_unsurfaced_pending_mutation_proposals(session.id)
            .unwrap()
            .is_empty());
        assert!(!store.mark_mutation_proposal_surfaced(proposal.id).unwrap());
    }

    #[test]
    fn appends_system_event_batch_in_order() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "event batch")
            .unwrap();
        let turn_id = Uuid::new_v4();
        let appended = store
            .append_system_events_with_turn_id(
                session.id,
                (0..3)
                    .map(|index| {
                        (
                            format!("activity {index}"),
                            serde_json::json!({"index": index}),
                            Some(turn_id),
                        )
                    })
                    .collect(),
            )
            .unwrap();

        assert_eq!(appended.len(), 3);
        assert_eq!(appended[0].message, "activity 0");
        assert_eq!(appended[2].message, "activity 2");
        assert!(appended.iter().all(|event| event.turn_id == Some(turn_id)));
        assert_eq!(store.read_events(session.id).unwrap().len(), 4);
    }

    #[test]
    fn prompt_history_read_keeps_spoken_turns_and_context_signals() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "read prompt history")
            .unwrap();
        let append = |kind, payload| {
            store
                .append_event(session.id, kind, "fixture", payload)
                .unwrap()
        };
        let cases = [
            (
                SessionEventKind::CommandOutput,
                serde_json::json!({"output":"x".repeat(16_000)}),
                false,
            ),
            (
                SessionEventKind::SystemEvent,
                serde_json::json!({"kind":"provider-activity","activityKind":"tool"}),
                false,
            ),
            (SessionEventKind::UserMessage, Value::Null, true),
            (SessionEventKind::AssistantMessage, Value::Null, true),
            (
                SessionEventKind::SystemEvent,
                serde_json::json!({"kind":"model-switch"}),
                true,
            ),
            (
                SessionEventKind::SystemEvent,
                serde_json::json!({"contextSummary":"earlier decisions"}),
                true,
            ),
            (
                SessionEventKind::SystemEvent,
                serde_json::json!({
                    "kind":"provider-activity","activityKind":"context",
                    "activityId":"context-compaction-1","status":"done",
                }),
                true,
            ),
            (
                SessionEventKind::CommandOutput,
                serde_json::json!({"contextUsage":{"inputTokens":500}}),
                true,
            ),
        ];
        let mut expected = vec![store.read_events(session.id).unwrap()[0].id];
        for (kind, payload, keep) in cases {
            let event = append(kind, payload);
            if keep {
                expected.push(event.id);
            }
        }
        let (projected, revision) = store.read_prompt_history_events(session.id).unwrap();
        assert_eq!(
            projected.iter().map(|event| event.id).collect::<Vec<_>>(),
            expected
        );
        assert_eq!(
            revision.unwrap(),
            store.transcript_revision(session.id).unwrap()
        );
        assert_eq!(
            store.read_events(session.id).unwrap().len(),
            projected.len() + 2
        );
        // Imported records may escape a key or reorder the header.
        assert!(line_can_affect_prompt_history(
            r#"{"payload":{"\u0063ontextUsage":{"inputTokens":2}},"kind":"command-output"}"#
        ));
    }

    #[test]
    fn newest_first_session_scan_matches_the_bounded_tail_and_can_stop() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "Latest events")
            .unwrap();
        let path = store.session_events_path(session.id).unwrap();
        let assert_same_events = || {
            let expected = store.read_events(session.id).unwrap();
            let mut ids = Vec::new();
            store
                .visit_recent_events_newest_first(session.id, |event| {
                    ids.push(event.id);
                    true
                })
                .unwrap();
            assert_eq!(
                ids,
                expected
                    .iter()
                    .rev()
                    .map(|event| event.id)
                    .collect::<Vec<_>>()
            );
            ids
        };
        assert_eq!(assert_same_events().len(), 1);

        let mut writer =
            std::io::BufWriter::new(OpenOptions::new().append(true).open(path).unwrap());
        for index in 0..MAX_SESSION_EVENTS_READ + 12 {
            let event = SessionEvent::new(
                session.id,
                SessionEventKind::CommandOutput,
                format!("Check {index}"),
                serde_json::json!({"text": "café".repeat(20)}),
            );
            serde_json::to_writer(&mut writer, &event).unwrap();
            writer.write_all(b"\r\n").unwrap();
        }
        writer.write_all(b"broken record\n{\"incomplete\"").unwrap();
        writer.flush().unwrap();
        let ids = assert_same_events();
        assert_eq!(ids.len(), MAX_SESSION_EVENTS_READ);
        let mut visited = Vec::new();
        store
            .visit_recent_events_newest_first(session.id, |event| {
                visited.push(event.id);
                visited.len() < 3
            })
            .unwrap();
        assert_eq!(visited, &ids[..3]);
    }

    #[test]
    fn checkpoint_projection_preserves_task_state_and_legacy_evidence() {
        use crate::efficiency::checkpoint::TaskCheckpoint;
        let dir = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(dir.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(dir.path(), SessionOrigin::Desktop, "Checkpoint")
            .unwrap();
        let turn = Uuid::new_v4();
        let workspace = "/workspace";
        let cases = [
            (
                SessionEventKind::GoalUpdated,
                serde_json::json!({"text":"Keep offline validation"}),
            ),
            (
                SessionEventKind::UserMessage,
                serde_json::json!({"attachments":[{"kind":"file","path":"main.rs"}]}),
            ),
            (
                SessionEventKind::CommandOutput,
                serde_json::json!({"stdout":"unrelated output".repeat(1500)}),
            ),
            (
                SessionEventKind::SystemEvent,
                serde_json::json!({"kind":"efficiency-phase-route","escalated":true}),
            ),
            (
                SessionEventKind::SystemEvent,
                serde_json::json!({"kind":"task-check-recorded","sourceTurnId": turn, "reportId":"review"}),
            ),
            (
                SessionEventKind::SystemEvent,
                serde_json::json!({"capabilityId":"local_run_test","result":{"data":{"id":"legacy","exitCode":0}}}),
            ),
            (
                SessionEventKind::SystemEvent,
                serde_json::json!({
                    "status":"completed",
                    "workspaceTaskOutcome": {
                        "workspaceKey": workspace,
                        "receipt": {
                            "eventId": Uuid::new_v4(), "outputId": "current",
                            "outcome": {"exitCode":0}, "sourceTruncated":false,
                            "availability":"revalidate",
                        }
                    }
                }),
            ),
            (
                SessionEventKind::PlanUpdated,
                serde_json::json!({"content":"Run offline tests"}),
            ),
            (SessionEventKind::AssistantMessage, Value::Null),
        ];
        let mut writer = std::io::BufWriter::new(
            OpenOptions::new()
                .append(true)
                .open(&session.events_path)
                .unwrap(),
        );
        for (kind, payload) in cases {
            let mut event = SessionEvent::new(session.id, kind, "Test offline first", payload);
            event.turn_id = Some(turn);
            let line = serde_json::to_string(&event)
                .unwrap()
                .replace("run_test", r"run_t\u0065st");
            writeln!(writer, "{line}").unwrap();
        }
        writer.flush().unwrap();

        let full = store.read_events(session.id).unwrap();
        let projected = store
            .read_task_checkpoint_source_events(session.id)
            .unwrap();
        assert_eq!(projected.len() + 1, full.len());
        assert!(projected
            .iter()
            .any(|event| event.payload["kind"] == "efficiency-phase-route"));
        let expected = TaskCheckpoint::derive(session.id, &full, workspace, 7);
        let actual = TaskCheckpoint::derive(session.id, &projected, workspace, 7);
        assert_eq!(actual.verification.len(), 3);
        assert_eq!(actual.attachment_references.len(), 1);
        assert_eq!(
            serde_json::to_value(actual).unwrap(),
            serde_json::to_value(expected).unwrap()
        );
    }

    #[test]
    fn append_repairs_a_partial_jsonl_tail_before_writing() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "partial tail")
            .unwrap();
        let mut file = OpenOptions::new()
            .append(true)
            .open(&session.events_path)
            .unwrap();
        file.write_all(br#"{"partial":true"#).unwrap();
        file.sync_data().unwrap();

        store
            .append_event(
                session.id,
                SessionEventKind::SystemEvent,
                "after recovery",
                serde_json::json!({}),
            )
            .unwrap();

        let events = store.read_events(session.id).unwrap();
        assert_eq!(events.len(), 2);
        assert_eq!(events[1].message, "after recovery");
        let repaired = std::fs::read_to_string(&session.events_path).unwrap();
        assert!(!repaired.contains("\"partial\""));
        assert!(repaired
            .lines()
            .all(|line| { serde_json::from_str::<SessionEvent>(line).is_ok() }));
    }

    #[test]
    fn incomplete_utf8_tail_does_not_hide_durable_session_history() {
        let temp = tempfile::tempdir().unwrap();
        let paths = GyroPaths::from_base_dir(temp.path().join("Gyro"));
        let store = SessionStore::open(paths.clone()).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "interrupted write")
            .unwrap();
        let goal = store
            .append_event(
                session.id,
                SessionEventKind::GoalUpdated,
                "Keep the completed work",
                serde_json::json!({"action":"set","text":"Ship","status":"active"}),
            )
            .unwrap();
        let durable = std::fs::read(&session.events_path).unwrap();
        // A process can exit after writing only part of an emoji's four bytes.
        let mut file = OpenOptions::new()
            .append(true)
            .open(&session.events_path)
            .unwrap();
        file.write_all(b"{\"message\":\"interrupted \xf0\x9f")
            .unwrap();
        file.sync_data().unwrap();
        drop(file);
        let interrupted = std::fs::read(&session.events_path).unwrap();
        drop(store);
        let store = SessionStore::open(paths).unwrap();

        let recent = store.read_events(session.id);
        let transcript = store.read_transcript_events(session.id);
        let context = store.read_context_events(session.id);
        assert!(
            recent.is_ok() && transcript.is_ok() && context.is_ok(),
            "incomplete UTF-8 must not hide durable events: recent={recent:?}, transcript={transcript:?}, context={context:?}"
        );
        for events in [recent.unwrap(), transcript.unwrap()] {
            assert_eq!(events.len(), 2);
            assert_eq!(events.last().unwrap().id, goal.id);
        }
        assert_eq!(context.unwrap()[0].id, goal.id);
        let indexed_bytes: u64 = store
            .conn
            .query_row(
                "select indexed_bytes from session_context_index where session_id = ?1",
                params![session.id.to_string()],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(indexed_bytes, durable.len() as u64);
        assert_eq!(
            store.read_context_events(session.id).unwrap()[0].id,
            goal.id
        );

        // Recovery reads leave the file alone; the next append repairs only
        // the unfinished record and remains visible to the context index.
        assert_eq!(std::fs::read(&session.events_path).unwrap(), interrupted);
        let resumed = store
            .append_event(
                session.id,
                SessionEventKind::GoalUpdated,
                "Continue after recovery",
                serde_json::json!({"action":"set","text":"Finish","status":"active"}),
            )
            .unwrap();
        assert_eq!(store.read_transcript_events(session.id).unwrap().len(), 3);
        let context = store.read_context_events(session.id).unwrap();
        assert_eq!(context.len(), 2);
        assert_eq!(context[1].id, resumed.id);
        let repaired = std::fs::read_to_string(&session.events_path).unwrap();
        assert!(!repaired.contains("interrupted"));
    }

    #[test]
    fn complete_records_still_reject_invalid_utf8() {
        let bytes = b"{\"message\":\"invalid \xf0\x9f\"}\n";
        assert!(read_bounded_session_event_line(&mut &bytes[..]).is_err());
        let mut file = tempfile::tempfile().unwrap();
        file.write_all(bytes).unwrap();
        assert!(read_recent_event_tail(&mut file, 10).is_err());
    }

    #[test]
    fn recent_event_tail_enforces_the_line_limit_across_chunks() {
        for line_len in [
            MAX_SESSION_EVENT_LINE_BYTES,
            MAX_SESSION_EVENT_LINE_BYTES + 1,
        ] {
            let mut file = tempfile::tempfile().unwrap();
            file.write_all(b"older\n").unwrap();
            file.write_all(&vec![b'x'; line_len]).unwrap();
            file.write_all(b"\nnewer\n").unwrap();
            let tail = read_recent_event_tail(&mut file, 3);
            if line_len == MAX_SESSION_EVENT_LINE_BYTES {
                let tail = tail.unwrap();
                let lines: Vec<_> = tail.lines().collect();
                assert_eq!(lines.len(), 3);
                assert_eq!(lines[0], "older");
                assert_eq!(lines[1].len(), line_len);
                assert_eq!(lines[2], "newer");
            } else {
                assert!(tail.unwrap_err().to_string().contains("line exceeds"));
            }
        }
    }

    /// The previous walker. Kept here so the replacement can be checked against
    /// the same lines and so the test can report its buffer peak.
    fn wide_window_lines(file: &mut std::fs::File, max_bytes: usize) -> (Vec<String>, usize) {
        let file_len = file.seek(SeekFrom::End(0)).unwrap();
        let mut peak = 0usize;
        let mut lines = Vec::new();
        if file_len == 0 || max_bytes == 0 {
            return (lines, peak);
        }
        let mut window_bytes = SESSION_EVENT_TAIL_CHUNK_BYTES.min(max_bytes);
        let mut window_end = file_len;
        while window_end > 0 {
            let window_start = window_end.saturating_sub(window_bytes as u64);
            let length = usize::try_from(window_end - window_start).unwrap();
            peak = peak.max(length);
            file.seek(SeekFrom::Start(window_start)).unwrap();
            let mut buffer = vec![0u8; length];
            file.read_exact(&mut buffer).unwrap();
            let line_start = if window_start == 0 {
                0
            } else {
                match buffer.iter().position(|byte| *byte == b'\n') {
                    Some(newline) => newline + 1,
                    None => {
                        window_end = window_start;
                        if window_bytes >= max_bytes {
                            break;
                        }
                        window_bytes = (window_bytes.saturating_mul(2)).min(max_bytes);
                        continue;
                    }
                }
            };
            let mut line_end = buffer.len();
            if window_end == file_len && !buffer.ends_with(b"\n") {
                line_end = buffer
                    .iter()
                    .rposition(|byte| *byte == b'\n')
                    .map(|newline| newline + 1)
                    .unwrap_or(0);
            }
            if line_end > line_start {
                let text = String::from_utf8_lossy(&buffer[line_start..line_end]);
                for line in text.split('\n').rev().filter(|line| !line.is_empty()) {
                    lines.push(line.to_string());
                }
            }
            let aligned_start = window_start + line_start as u64;
            if aligned_start == 0 || window_bytes >= max_bytes {
                break;
            }
            window_end = aligned_start;
            window_bytes = (window_bytes.saturating_mul(2)).min(max_bytes);
        }
        (lines, peak)
    }

    fn wide_window_find(
        file: &mut std::fs::File,
        max_bytes: usize,
        mut visit: impl FnMut(&str) -> bool,
    ) -> (bool, usize) {
        let file_len = file.seek(std::io::SeekFrom::End(0)).unwrap();
        let mut peak = 0usize;
        if file_len == 0 || max_bytes == 0 {
            return (false, peak);
        }
        let mut window_bytes = SESSION_EVENT_TAIL_CHUNK_BYTES.min(max_bytes);
        let mut window_end = file_len;
        while window_end > 0 {
            let window_start = window_end.saturating_sub(window_bytes as u64);
            let length = usize::try_from(window_end - window_start).unwrap();
            peak = peak.max(length);
            file.seek(std::io::SeekFrom::Start(window_start)).unwrap();
            let mut buffer = vec![0u8; length];
            file.read_exact(&mut buffer).unwrap();
            let line_start = if window_start == 0 {
                0
            } else {
                match buffer.iter().position(|byte| *byte == b'\n') {
                    Some(newline) => newline + 1,
                    None => {
                        window_end = window_start;
                        if window_bytes >= max_bytes {
                            break;
                        }
                        window_bytes = (window_bytes.saturating_mul(2)).min(max_bytes);
                        continue;
                    }
                }
            };
            let mut line_end = buffer.len();
            if window_end == file_len && !buffer.ends_with(b"\n") {
                line_end = buffer
                    .iter()
                    .rposition(|byte| *byte == b'\n')
                    .map(|newline| newline + 1)
                    .unwrap_or(0);
            }
            if line_end > line_start {
                let text = String::from_utf8_lossy(&buffer[line_start..line_end]);
                for line in text.split('\n').rev().filter(|line| !line.is_empty()) {
                    if visit(line) {
                        return (true, peak);
                    }
                }
            }
            let aligned_start = window_start + line_start as u64;
            if aligned_start == 0 || window_bytes >= max_bytes {
                break;
            }
            window_end = aligned_start;
            window_bytes = (window_bytes.saturating_mul(2)).min(max_bytes);
        }
        (false, peak)
    }

    fn chunked_lines(bytes: &[u8], max_bytes: usize) -> Vec<String> {
        let mut file = tempfile::tempfile().unwrap();
        file.write_all(bytes).unwrap();
        let mut lines = Vec::new();
        visit_recent_event_lines(&mut file, max_bytes, |line| {
            lines.push(line.to_string());
            false
        })
        .unwrap();
        lines
    }

    #[test]
    fn chunked_event_walk_matches_the_wide_windows_and_holds_less() {
        let long = format!("{}\n", "L".repeat(70 * 1024));
        for bytes in [
            b"aa\nbb\ncc\n".as_slice(),
            b"aa\nbb".as_slice(),
            b"no-newline-at-all".as_slice(),
            b"".as_slice(),
            long.as_bytes(),
        ] {
            let mut old_file = tempfile::tempfile().unwrap();
            old_file.write_all(bytes).unwrap();
            let (expected, _) = wide_window_lines(&mut old_file, 8 * 1024 * 1024);
            assert_eq!(chunked_lines(bytes, 8 * 1024 * 1024), expected, "{bytes:?}");
        }

        let mut file = tempfile::tempfile().unwrap();
        writeln!(
            file,
            "{{\"kind\":\"workspace-context\",\"turn\":\"target\"}}"
        )
        .unwrap();
        let blob = "x".repeat(1_800);
        for index in 0..4_000 {
            writeln!(file, "{{\"n\":{index},\"blob\":\"{blob}\"}}").unwrap();
        }
        let bytes = file.seek(SeekFrom::End(0)).unwrap();
        let find = |line: &str| line.contains("\"turn\":\"target\"");
        let time_chunked = |file: &mut std::fs::File| {
            file.seek(SeekFrom::Start(0)).unwrap();
            TAIL_READ_PEAK.with(|peak| peak.set(0));
            let started = std::time::Instant::now();
            let mut found = false;
            let stopped = visit_recent_event_lines(file, 8 * 1024 * 1024, |line| {
                found = find(line);
                found
            })
            .unwrap();
            (
                stopped && found,
                started.elapsed().as_micros(),
                TAIL_READ_PEAK.with(|peak| peak.get()),
            )
        };
        let time_wide = |file: &mut std::fs::File| {
            file.seek(SeekFrom::Start(0)).unwrap();
            let started = std::time::Instant::now();
            let (found, peak) = wide_window_find(file, 8 * 1024 * 1024, find);
            (found, started.elapsed().as_micros(), peak)
        };
        // First pass warms the page cache. The recorded times are the second pass.
        let _ = time_wide(&mut file);
        let _ = time_chunked(&mut file);
        let (wide_found, wide_us, wide_peak) = time_wide(&mut file);
        let (chunked, chunked_us, chunked_peak) = time_chunked(&mut file);

        eprintln!(
            "event walk deep log_bytes={bytes} wide_window_us={wide_us} wide_window_peak={wide_peak} chunked_us={chunked_us} chunked_peak={chunked_peak}"
        );
        assert!(chunked);
        assert!(wide_found);
        assert!(
            chunked_peak < wide_peak / 2,
            "{chunked_peak} vs {wide_peak}"
        );
        assert!(chunked_peak <= EVENT_WALK_CHUNK_BYTES);

        // The usual lookup hits a workspace-context line at the end of the log
        // and must stop inside the first 64 KiB chunk.
        let mut recent = tempfile::tempfile().unwrap();
        for index in 0..4_000 {
            writeln!(recent, "{{\"n\":{index},\"blob\":\"{blob}\"}}").unwrap();
        }
        writeln!(
            recent,
            "{{\"kind\":\"workspace-context\",\"turn\":\"target\"}}"
        )
        .unwrap();
        let recent_bytes = recent.seek(SeekFrom::End(0)).unwrap();
        let _ = time_wide(&mut recent);
        let _ = time_chunked(&mut recent);
        let (recent_wide_found, recent_wide_us, recent_wide_peak) = time_wide(&mut recent);
        let (recent_chunked, recent_chunked_us, recent_chunked_peak) = time_chunked(&mut recent);
        eprintln!(
            "event walk recent log_bytes={recent_bytes} wide_window_us={recent_wide_us} wide_window_peak={recent_wide_peak} chunked_us={recent_chunked_us} chunked_peak={recent_chunked_peak}"
        );
        assert!(recent_chunked);
        assert!(recent_wide_found);
        assert!(recent_chunked_peak <= SESSION_EVENT_TAIL_CHUNK_BYTES);
    }

    #[test]
    fn complete_event_without_final_newline_remains_readable() {
        let event = SessionEvent::new(
            Uuid::new_v4(),
            SessionEventKind::AssistantMessage,
            "Complete response 🦊",
            serde_json::json!({}),
        );
        let bytes = serde_json::to_vec(&event).unwrap();
        let line = read_bounded_session_event_line(&mut bytes.as_slice())
            .unwrap()
            .unwrap();
        assert_eq!(
            serde_json::from_str::<SessionEvent>(&line).unwrap().id,
            event.id
        );
        let mut file = tempfile::tempfile().unwrap();
        file.write_all(&bytes).unwrap();
        let recent = read_recent_event_tail(&mut file, 10).unwrap();
        let mut lines = recent.lines();
        assert_eq!(
            serde_json::from_str::<SessionEvent>(lines.next().unwrap())
                .unwrap()
                .id,
            event.id
        );
        assert!(lines.next().is_none());
    }

    #[test]
    fn appends_plan_update_events() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "plan session")
            .unwrap();

        store
            .append_event(
                session.id,
                SessionEventKind::PlanUpdated,
                "Plan updated",
                serde_json::json!({
                    "action": "add-item",
                    "item": { "id": "inspect", "title": "Inspect the task" },
                }),
            )
            .unwrap();

        let events = store.read_events(session.id).unwrap();
        assert_eq!(events[1].kind, SessionEventKind::PlanUpdated);
        assert_eq!(events[1].payload["action"], "add-item");
    }

    #[test]
    fn reads_recent_events_without_parsing_full_history() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "long session")
            .unwrap();

        for index in 0..12 {
            store
                .append_event(
                    session.id,
                    SessionEventKind::UserMessage,
                    format!("message {index}"),
                    serde_json::json!({ "index": index }),
                )
                .unwrap();
        }

        let events = store.read_recent_events(session.id, 3).unwrap();
        assert_eq!(events.len(), 4);
        assert_eq!(events[0].kind, SessionEventKind::SessionCreated);
        assert_eq!(events[1].message, "message 9");
        assert_eq!(events[2].message, "message 10");
        assert_eq!(events[3].message, "message 11");
    }

    #[test]
    fn reads_events_before_a_cursor_for_older_history() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "history page")
            .unwrap();

        let mut ids = Vec::new();
        for index in 0..8 {
            let event = store
                .append_event(
                    session.id,
                    SessionEventKind::UserMessage,
                    format!("message {index}"),
                    serde_json::json!({ "index": index }),
                )
                .unwrap();
            ids.push(event.id);
        }

        let page = store.read_events_before(session.id, ids[5], 3).unwrap();
        assert_eq!(page.events.len(), 3);
        assert_eq!(page.events[0].message, "message 2");
        assert_eq!(page.events[1].message, "message 3");
        assert_eq!(page.events[2].message, "message 4");
        assert!(page.has_more_before);

        let earlier = store
            .read_events_before(session.id, page.events[0].id, 10)
            .unwrap();
        assert_eq!(earlier.events[0].kind, SessionEventKind::SessionCreated);
        assert_eq!(earlier.events.last().unwrap().message, "message 1");
        assert!(!earlier.has_more_before);

        let missing = store
            .read_events_before(session.id, Uuid::new_v4(), 3)
            .unwrap();
        assert!(missing.events.is_empty());
        assert!(!missing.has_more_before);
    }

    #[test]
    fn context_events_survive_a_long_transcript_and_incremental_reopen() {
        let temp = tempfile::tempdir().unwrap();
        let paths = GyroPaths::from_base_dir(temp.path().join("Gyro"));
        let store = SessionStore::open(paths.clone()).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "long context")
            .unwrap();
        let turn_id = Uuid::new_v4();
        let goal = store
            .append_event(
                session.id,
                SessionEventKind::GoalUpdated,
                "Goal set",
                serde_json::json!({"action":"set","text":"Ship Gyro","status":"active"}),
            )
            .unwrap();
        let assistant = store
            .append_event_with_turn_id(
                session.id,
                SessionEventKind::AssistantMessage,
                "A complete plan",
                serde_json::json!({}),
                Some(turn_id),
            )
            .unwrap();
        assert_eq!(store.read_context_events(session.id).unwrap().len(), 1);
        let plan = store
            .append_event_with_turn_id(
                session.id,
                SessionEventKind::PlanUpdated,
                "Plan created",
                serde_json::json!({"action":"replace","items":[]}),
                Some(turn_id),
            )
            .unwrap();
        let first_context = store.read_context_events(session.id).unwrap();
        assert_eq!(
            first_context
                .iter()
                .map(|event| event.id)
                .collect::<Vec<_>>(),
            vec![goal.id, assistant.id, plan.id]
        );

        let mut writer = std::io::BufWriter::new(
            OpenOptions::new()
                .append(true)
                .open(&session.events_path)
                .unwrap(),
        );
        for index in 0..1_100 {
            let event = SessionEvent::new(
                session.id,
                SessionEventKind::SystemEvent,
                format!("activity {index}"),
                serde_json::json!({}),
            );
            writeln!(writer, "{}", serde_json::to_string(&event).unwrap()).unwrap();
        }
        writer.flush().unwrap();
        assert!(store
            .read_recent_events(session.id, 400)
            .unwrap()
            .iter()
            .all(|event| event.id != goal.id && event.id != plan.id));
        drop(store);

        let reopened = SessionStore::open(paths).unwrap();
        let context = reopened.read_context_events(session.id).unwrap();
        assert_eq!(
            context.iter().map(|event| event.id).collect::<Vec<_>>(),
            vec![goal.id, assistant.id, plan.id]
        );
        reopened
            .append_event(
                session.id,
                SessionEventKind::GoalUpdated,
                "Goal cleared",
                serde_json::json!({"action":"clear"}),
            )
            .unwrap();
        let updated = reopened.read_context_events(session.id).unwrap();
        assert_eq!(updated.len(), 4);
        assert_eq!(updated.last().unwrap().payload["action"], "clear");
    }

    #[test]
    fn recovers_events_before_an_interrupted_trailing_write() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "recover session")
            .unwrap();
        store
            .append_event(
                session.id,
                SessionEventKind::UserMessage,
                "durable message",
                serde_json::json!({ "source": "test" }),
            )
            .unwrap();
        let mut file = OpenOptions::new()
            .append(true)
            .open(&session.events_path)
            .unwrap();
        file.write_all(br#"{"id":"interrupted""#).unwrap();
        file.flush().unwrap();

        let events = store.read_events(session.id).unwrap();
        assert_eq!(events.len(), 2);
        assert_eq!(events[1].message, "durable message");
    }

    fn append_raw_lines(path: &Path, lines: &[String]) {
        let mut file = OpenOptions::new().append(true).open(path).unwrap();
        for line in lines {
            file.write_all(line.as_bytes()).unwrap();
            file.write_all(b"\n").unwrap();
        }
        file.flush().unwrap();
    }

    fn raw_event_line(
        session_id: Uuid,
        kind: SessionEventKind,
        message: &str,
        turn_id: Option<Uuid>,
    ) -> (Uuid, String) {
        let mut event = SessionEvent::new(session_id, kind, message, serde_json::json!({}));
        event.turn_id = turn_id;
        (event.id, serde_json::to_string(&event).unwrap())
    }

    #[test]
    fn skips_corrupt_and_newer_event_lines_instead_of_failing_the_chat() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "corrupt session")
            .unwrap();
        let (_, before) = raw_event_line(session.id, SessionEventKind::UserMessage, "before", None);
        let mut newer = serde_json::from_str::<Value>(&before).unwrap();
        newer["id"] = Value::String(Uuid::new_v4().to_string());
        newer["kind"] = Value::String("kind-from-a-newer-gyro".into());
        newer["message"] = Value::String("newer".into());
        append_raw_lines(
            &session.events_path,
            &[
                before,
                "not-json".into(),
                serde_json::to_string(&newer).unwrap(),
            ],
        );
        let after = store
            .append_event(
                session.id,
                SessionEventKind::GoalUpdated,
                "after",
                serde_json::json!({"action":"set","text":"Ship","status":"active"}),
            )
            .unwrap();

        let events = store.read_events(session.id).unwrap();
        assert_eq!(
            events
                .iter()
                .map(|event| event.message.as_str())
                .collect::<Vec<_>>(),
            vec!["Session created", "before", "newer", "after"]
        );
        assert_eq!(events[2].kind, SessionEventKind::Unknown);
        let page = store.read_events_before(session.id, after.id, 10).unwrap();
        assert_eq!(page.events.len(), 3);
        assert_eq!(store.read_context_events(session.id).unwrap().len(), 1);
        // This build never writes a kind it does not know.
        assert!(store
            .append_event(
                session.id,
                SessionEventKind::Unknown,
                "never",
                serde_json::json!({})
            )
            .is_err());
    }

    #[test]
    fn opens_a_chat_whose_recent_events_exceed_the_tail_read_budget() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "large output")
            .unwrap();
        // 40 events of ~900 KB each: more than the 32 MB tail budget before
        // the requested number of lines is found.
        let large = "x".repeat(900 * 1024);
        let lines = (0..40)
            .map(|index| {
                let mut event = SessionEvent::new(
                    session.id,
                    SessionEventKind::CommandOutput,
                    format!("output {index}"),
                    serde_json::json!({ "output": large }),
                );
                event.turn_id = None;
                serde_json::to_string(&event).unwrap()
            })
            .collect::<Vec<_>>();
        append_raw_lines(&session.events_path, &lines);

        let events = store.read_events(session.id).unwrap();
        assert_eq!(events[0].kind, SessionEventKind::SessionCreated);
        assert_eq!(events.last().unwrap().message, "output 39");
        assert!(events.len() > 2 && events.len() < 41, "{}", events.len());
        // Sending to the chat still works.
        store
            .append_user_turn_message(session.id, "still here", serde_json::json!({}))
            .unwrap();
    }

    #[test]
    fn an_unindexed_durable_turn_is_recovered_before_replay_checks() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "indexed")
            .unwrap();
        store
            .append_user_turn_message(session.id, "first", serde_json::json!({}))
            .unwrap();
        // A crash between log fsync and index commit must not permit a replay.
        let turn_id = Uuid::new_v4();
        let (unindexed_id, line) = raw_event_line(
            session.id,
            SessionEventKind::UserMessage,
            "unindexed",
            Some(turn_id),
        );
        append_raw_lines(&session.events_path, &[line]);
        let mismatch = store
            .append_user_turn_message_with_turn_id(
                session.id,
                "second",
                serde_json::json!({}),
                turn_id,
            )
            .unwrap_err();
        assert!(mismatch
            .to_string()
            .contains("already contains a different"));
        let replay = store
            .append_user_turn_message_with_turn_id(
                session.id,
                "unindexed",
                serde_json::json!({}),
                turn_id,
            )
            .unwrap();
        assert_eq!(replay.id, unindexed_id);
    }

    #[test]
    fn a_legacy_log_still_catches_replays_and_never_blocks_an_append() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "legacy")
            .unwrap();
        let turn_id = Uuid::new_v4();
        let (legacy_id, line) = raw_event_line(
            session.id,
            SessionEventKind::UserMessage,
            "from before the index",
            Some(turn_id),
        );
        append_raw_lines(&session.events_path, &[line]);
        let replay = store
            .append_user_turn_message_with_turn_id(
                session.id,
                "from before the index",
                serde_json::json!({}),
                turn_id,
            )
            .unwrap();
        assert_eq!(replay.id, legacy_id);

        // A log the legacy scan cannot read only loses the replay check.
        let other = store
            .create_session(temp.path(), SessionOrigin::Desktop, "unreadable legacy")
            .unwrap();
        append_raw_lines(
            &other.events_path,
            &["x".repeat(MAX_SESSION_EVENT_LINE_BYTES + 1)],
        );
        store
            .append_user_turn_message(other.id, "sent anyway", serde_json::json!({}))
            .unwrap();
    }

    #[test]
    fn listing_skips_a_session_row_it_cannot_decode() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let good = store
            .create_session(temp.path(), SessionOrigin::Desktop, "good")
            .unwrap();
        let bad_identity = store
            .create_session(temp.path(), SessionOrigin::Desktop, "bad identity")
            .unwrap();
        let bad_date = store
            .create_session(temp.path(), SessionOrigin::Desktop, "bad date")
            .unwrap();
        store
            .conn
            .execute(
                "update sessions set workspace_identity_json = '{broken' where id = ?1",
                params![bad_identity.id.to_string()],
            )
            .unwrap();
        store
            .conn
            .execute(
                "update sessions set created_at = 'yesterday' where id = ?1",
                params![bad_date.id.to_string()],
            )
            .unwrap();

        let listed = store.list_sessions().unwrap();
        assert_eq!(
            listed.iter().map(|session| session.id).collect::<Vec<_>>(),
            vec![good.id]
        );
        assert_eq!(store.list_sessions_limited(Some(10)).unwrap().len(), 1);
    }

    #[test]
    fn concurrent_opens_migrate_a_legacy_database_once() {
        const OPENERS: usize = 8;
        for _ in 0..3 {
            let temp = tempfile::tempdir().unwrap();
            let paths = GyroPaths::from_base_dir(temp.path().join("Gyro"));
            paths.ensure().unwrap();
            // A database from before most additive columns existed.
            let conn = Connection::open(&paths.database_path).unwrap();
            conn.execute_batch(
                "create table sessions (
                   id text primary key not null,
                   title text not null,
                   workspace_path text not null,
                   origin text not null,
                   created_at text not null,
                   updated_at text not null,
                   events_path text not null
                 );
                 create table provider_session_bindings (
                   session_id text not null,
                   provider_id text not null,
                   model_id text,
                   model_label text,
                   resume_cursor_json text not null,
                   status text not null,
                   last_error text,
                   updated_at text not null,
                   primary key (session_id, provider_id)
                 );",
            )
            .unwrap();
            drop(conn);

            let barrier = std::sync::Arc::new(std::sync::Barrier::new(OPENERS));
            let threads = (0..OPENERS)
                .map(|_| {
                    let paths = paths.clone();
                    let barrier = std::sync::Arc::clone(&barrier);
                    std::thread::spawn(move || {
                        barrier.wait();
                        SessionStore::open(paths).map(|_| ())
                    })
                })
                .collect::<Vec<_>>();
            for thread in threads {
                thread.join().unwrap().unwrap();
            }
            let store = SessionStore::open(paths).unwrap();
            let version: i32 = store
                .conn
                .query_row("pragma user_version", [], |row| row.get(0))
                .unwrap();
            assert_eq!(version, SESSION_STORE_SCHEMA_VERSION);
            store
                .create_session(temp.path(), SessionOrigin::Cli, "after migration")
                .unwrap();
        }
    }

    #[test]
    fn load_earlier_matches_only_the_cursor_event_and_skips_corrupt_history() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "cursor text")
            .unwrap();
        append_raw_lines(&session.events_path, &["not-json".into()]);
        let cursor_id = Uuid::new_v4();
        // An earlier event that mentions the cursor id is not the cursor.
        let mentions = store
            .append_event(
                session.id,
                SessionEventKind::SystemEvent,
                format!("see {cursor_id}"),
                serde_json::json!({ "relatedId": cursor_id }),
            )
            .unwrap();
        let mut cursor = SessionEvent::new(
            session.id,
            SessionEventKind::UserMessage,
            "cursor",
            serde_json::json!({}),
        );
        cursor.id = cursor_id;
        append_raw_lines(
            &session.events_path,
            &[serde_json::to_string(&cursor).unwrap()],
        );

        let page = store.read_events_before(session.id, cursor_id, 1).unwrap();
        assert_eq!(page.events.len(), 1);
        assert_eq!(page.events[0].id, mentions.id);
        assert!(page.has_more_before);
        let all = store.read_events_before(session.id, cursor_id, 10).unwrap();
        assert_eq!(
            all.events.iter().map(|event| event.id).collect::<Vec<_>>(),
            vec![store.read_events(session.id).unwrap()[0].id, mentions.id]
        );
        assert!(!all.has_more_before);
    }

    #[test]
    fn activity_batch_truncates_oversize_entries_and_splits_large_batches() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "big batch")
            .unwrap();
        let turn_id = Uuid::new_v4();
        // Multi-byte text, so a byte-based cut would split a character.
        let huge_detail = "é".repeat(MAX_SESSION_EVENT_PAYLOAD_BYTES);
        let huge_message = "m".repeat(MAX_SESSION_EVENT_MESSAGE_CHARS + 10);
        let bulky = "b".repeat(100 * 1024);
        let mut entries = vec![(
            huge_message,
            serde_json::json!({
                "kind": "provider-activity",
                "activityId": "big",
                "detail": huge_detail,
            }),
            Some(turn_id),
        )];
        // 300 entries of ~100 KB: over both the 256-event and 8 MB limits.
        entries.extend((0..300).map(|index| {
            (
                format!("activity {index}"),
                serde_json::json!({ "kind": "provider-activity", "detail": bulky }),
                Some(turn_id),
            )
        }));

        let appended = store
            .append_system_events_with_turn_id(session.id, entries)
            .unwrap();
        assert_eq!(appended.len(), 301);
        let big = &appended[0];
        assert_eq!(big.message.chars().count(), MAX_SESSION_EVENT_MESSAGE_CHARS);
        assert!(big.message.ends_with(TRUNCATED_SESSION_EVENT_MARKER));
        assert_eq!(big.payload["kind"], "provider-activity");
        assert_eq!(big.payload["activityId"], "big");
        assert_eq!(big.payload["payloadTruncated"], true);
        let detail = big.payload["detail"].as_str().unwrap();
        assert!(detail.ends_with(TRUNCATED_SESSION_EVENT_MARKER));
        assert!(serde_json::to_vec(&big.payload).unwrap().len() <= MAX_SESSION_EVENT_PAYLOAD_BYTES);
        assert!(appended[1].payload.get("payloadTruncated").is_none());

        let events = store.read_recent_events(session.id, 400).unwrap();
        assert_eq!(events.len(), 302);
        assert_eq!(events[1].id, big.id);
        assert_eq!(events.last().unwrap().message, "activity 299");
    }

    #[test]
    fn context_indexing_from_several_processes_does_not_fail_on_a_stale_snapshot() {
        const READERS: usize = 4;
        let temp = tempfile::tempdir().unwrap();
        let paths = GyroPaths::from_base_dir(temp.path().join("Gyro"));
        let store = SessionStore::open(paths.clone()).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "shared context")
            .unwrap();
        let barrier = std::sync::Arc::new(std::sync::Barrier::new(READERS));
        let threads = (0..READERS)
            .map(|reader| {
                let paths = paths.clone();
                let barrier = std::sync::Arc::clone(&barrier);
                let session_id = session.id;
                std::thread::spawn(move || {
                    let store = SessionStore::open(paths).unwrap();
                    barrier.wait();
                    for round in 0..15 {
                        store
                            .append_event(
                                session_id,
                                SessionEventKind::GoalUpdated,
                                format!("goal {reader}-{round}"),
                                serde_json::json!({"action":"set","text":"x","status":"active"}),
                            )
                            .unwrap();
                        store.read_context_events(session_id).unwrap();
                    }
                })
            })
            .collect::<Vec<_>>();
        for thread in threads {
            thread.join().unwrap();
        }
        assert_eq!(
            store.read_context_events(session.id).unwrap().len(),
            READERS * 15
        );
    }

    #[test]
    fn deleting_a_projectless_chat_removes_its_private_workspace() {
        let temp = tempfile::tempdir().unwrap();
        let paths = GyroPaths::from_base_dir(temp.path().join("Gyro"));
        let store = SessionStore::open(paths.clone()).unwrap();
        let session = store
            .create_session("", SessionOrigin::Desktop, "no project")
            .unwrap();
        let kept = store
            .create_session("", SessionOrigin::Desktop, "another")
            .unwrap();
        let workspace = paths.ensure_chat_workspace(session.id).unwrap();
        let kept_workspace = paths.ensure_chat_workspace(kept.id).unwrap();
        std::fs::write(workspace.join("scratch.txt"), b"work").unwrap();

        assert!(store.delete_session(session.id).unwrap());
        assert!(!workspace.exists());
        assert!(kept_workspace.is_dir());
    }

    #[test]
    fn rejects_oversized_first_session_event_line() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "oversized first line")
            .unwrap();
        std::fs::write(
            &session.events_path,
            vec![b'x'; MAX_SESSION_EVENT_LINE_BYTES + 1],
        )
        .unwrap();

        let error = store.read_events(session.id).unwrap_err().to_string();
        assert!(error.contains("line exceeds"), "unexpected error: {error}");
    }

    #[test]
    fn rejects_oversized_trailing_session_event_line() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "oversized tail")
            .unwrap();
        let mut file = OpenOptions::new()
            .append(true)
            .open(&session.events_path)
            .unwrap();
        file.write_all(&vec![b'x'; MAX_SESSION_EVENT_LINE_BYTES + 1])
            .unwrap();
        file.flush().unwrap();

        let error = store.read_events(session.id).unwrap_err().to_string();
        assert!(error.contains("line exceeds"), "unexpected error: {error}");
    }

    #[test]
    fn pagination_rejects_oversized_historical_event_lines() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(
                temp.path(),
                SessionOrigin::Desktop,
                "oversized history page",
            )
            .unwrap();
        let cursor = SessionEvent::new(
            session.id,
            SessionEventKind::AssistantMessage,
            "cursor",
            serde_json::json!({}),
        );
        let event_prefix = serde_json::to_string(&SessionEvent::new(
            session.id,
            SessionEventKind::UserMessage,
            "older",
            serde_json::json!({}),
        ))
        .unwrap();
        let oversized_line = "x".repeat(MAX_SESSION_EVENT_LINE_BYTES + 1);
        let cursor_line = serde_json::to_string(&cursor).unwrap();
        std::fs::write(
            &session.events_path,
            format!("{event_prefix}\n{oversized_line}\n{cursor_line}\n"),
        )
        .unwrap();

        let error = store
            .read_events_before(session.id, cursor.id, 10)
            .unwrap_err()
            .chain()
            .map(ToString::to_string)
            .collect::<Vec<_>>()
            .join(": ");
        assert!(error.contains("line exceeds"), "unexpected error: {error}");
    }

    #[test]
    fn measures_long_session_tail_loading_against_full_scan() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "long benchmark")
            .unwrap();
        let mut writer = std::io::BufWriter::new(
            OpenOptions::new()
                .append(true)
                .open(&session.events_path)
                .unwrap(),
        );
        for index in 0..50_000 {
            let event = SessionEvent::new(
                session.id,
                SessionEventKind::AssistantMessage,
                format!("event {index}"),
                serde_json::json!({ "index": index }),
            );
            writeln!(writer, "{}", serde_json::to_string(&event).unwrap()).unwrap();
        }
        writer.flush().unwrap();

        let full_scan_started = std::time::Instant::now();
        let mut old_recent = std::collections::VecDeque::with_capacity(1_001);
        for line in BufReader::new(std::fs::File::open(&session.events_path).unwrap()).lines() {
            old_recent.push_back(line.unwrap());
            if old_recent.len() > 1_000 {
                old_recent.pop_front();
            }
        }
        let old_recent = old_recent
            .iter()
            .map(|line| serde_json::from_str::<SessionEvent>(line).unwrap())
            .collect::<Vec<_>>();
        let full_scan_elapsed = full_scan_started.elapsed();

        let tail_started = std::time::Instant::now();
        let tail = store.read_recent_events(session.id, 1_000).unwrap();
        let tail_elapsed = tail_started.elapsed();

        assert_eq!(old_recent.len(), 1_000);
        assert_eq!(old_recent.last().unwrap().message, "event 49999");
        assert_eq!(tail.len(), 1_001);
        assert_eq!(tail.last().unwrap().message, "event 49999");
        eprintln!(
            "long-session-load full-scan={}us tail-read={}us events=50001 retained=1001",
            full_scan_elapsed.as_micros(),
            tail_elapsed.as_micros()
        );
    }

    #[test]
    fn rejects_oversized_session_event_messages() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "bounded session")
            .unwrap();
        let message = "a".repeat(MAX_SESSION_EVENT_MESSAGE_CHARS + 1);

        let error = store
            .append_event(
                session.id,
                SessionEventKind::UserMessage,
                message,
                serde_json::json!({ "source": "test" }),
            )
            .unwrap_err();

        assert!(error.to_string().contains("session event message"));
    }

    #[test]
    fn ignores_tampered_session_event_paths_for_writes() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "path session")
            .unwrap();
        let outside_path = temp.path().join("outside.jsonl");
        store
            .conn
            .execute(
                "update sessions set events_path = ?1 where id = ?2",
                rusqlite::params![outside_path.to_string_lossy(), session.id.to_string()],
            )
            .unwrap();

        store
            .append_event(
                session.id,
                SessionEventKind::UserMessage,
                "hello",
                serde_json::json!({ "source": "test" }),
            )
            .unwrap();

        assert!(!outside_path.exists());
        assert!(store
            .paths
            .sessions_dir
            .join(format!("{}.jsonl", session.id))
            .exists());
    }

    #[test]
    fn stores_worktree_session_context() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session_with_context(
                temp.path(),
                SessionOrigin::Desktop,
                "worktree session",
                CreateSessionContext {
                    workspace_mode: SessionWorkspaceMode::Worktree,
                    branch: "gyro/test-worktree".into(),
                    worktree_name: Some("gyro-test-worktree".into()),
                    ..CreateSessionContext::default()
                },
            )
            .unwrap();

        let stored = store.get_session(session.id).unwrap().unwrap();
        assert_eq!(stored.workspace_mode, SessionWorkspaceMode::Worktree);
        assert_eq!(stored.branch, "gyro/test-worktree");
        assert_eq!(stored.worktree_name.as_deref(), Some("gyro-test-worktree"));
        assert_eq!(
            stored.workspace_identity.worktree_root_id.as_deref(),
            Some(stored.workspace_identity.roots[0].id.as_str())
        );
    }

    #[test]
    fn persists_workspace_roots_and_recovers_legacy_single_root() {
        let temp = tempfile::tempdir().unwrap();
        let primary = temp.path().join("primary");
        let second = temp.path().join("second");
        std::fs::create_dir_all(&primary).unwrap();
        std::fs::create_dir_all(&second).unwrap();
        let paths = GyroPaths::from_base_dir(temp.path().join("Gyro"));
        let store = SessionStore::open(paths.clone()).unwrap();
        let session = store
            .create_session(&primary, SessionOrigin::Desktop, "multi-root")
            .unwrap();
        let updated = store
            .set_workspace_identity(session.id, &[primary.clone(), second.clone()], &second)
            .unwrap();
        assert_eq!(updated.workspace_identity.roots.len(), 2);
        assert_eq!(
            updated
                .workspace_identity
                .root(&updated.workspace_identity.active_root_id),
            Some(second.canonicalize().unwrap().as_path())
        );
        assert!(store
            .set_workspace_identity(session.id, &[second.clone(), primary.clone()], &second)
            .is_err());
        drop(store);
        let reopened = SessionStore::open(paths).unwrap();
        assert_eq!(
            reopened
                .get_session(session.id)
                .unwrap()
                .unwrap()
                .workspace_identity,
            updated.workspace_identity
        );
        reopened
            .conn
            .execute(
                "update sessions set workspace_identity_json = null where id = ?1",
                params![session.id.to_string()],
            )
            .unwrap();
        let legacy = reopened.get_session(session.id).unwrap().unwrap();
        assert_eq!(legacy.workspace_identity.roots.len(), 1);
        assert_eq!(
            legacy.workspace_identity.roots[0].path,
            primary.canonicalize().unwrap()
        );
    }

    #[test]
    fn stores_and_updates_session_model() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session_with_context(
                temp.path(),
                SessionOrigin::Desktop,
                "model session",
                CreateSessionContext {
                    provider_id: Some("openai".into()),
                    provider_label: Some("OpenAI".into()),
                    model_id: Some("gpt-5.5".into()),
                    model_label: Some("GPT-5.5".into()),
                    reasoning_effort: Some("high".into()),
                    ..CreateSessionContext::default()
                },
            )
            .unwrap();

        let stored = store.get_session(session.id).unwrap().unwrap();
        assert_eq!(stored.provider_id.as_deref(), Some("openai"));
        assert_eq!(stored.provider_label.as_deref(), Some("OpenAI"));
        assert_eq!(stored.model_id.as_deref(), Some("gpt-5.5"));
        assert_eq!(stored.model_label.as_deref(), Some("GPT-5.5"));
        assert_eq!(stored.reasoning_effort.as_deref(), Some("high"));

        let updated = store
            .update_session_model(
                session.id,
                Some("anthropic".into()),
                Some("Anthropic".into()),
                Some("claude-sonnet-5".into()),
                Some("Claude Sonnet 5".into()),
                None,
            )
            .unwrap()
            .unwrap();
        assert_eq!(updated.provider_id.as_deref(), Some("anthropic"));
        assert_eq!(updated.model_id.as_deref(), Some("claude-sonnet-5"));
        assert_eq!(updated.updated_at, stored.updated_at);
    }

    #[test]
    fn model_handoff_clears_provider_resume_bindings() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session_with_context(
                temp.path(),
                SessionOrigin::Desktop,
                "handoff session",
                CreateSessionContext {
                    provider_id: Some("xai".into()),
                    provider_label: Some("xAI".into()),
                    model_id: Some("grok-4".into()),
                    model_label: Some("Grok 4".into()),
                    ..CreateSessionContext::default()
                },
            )
            .unwrap();
        store
            .upsert_provider_session_binding(
                session.id,
                "xai",
                Some("grok-4".into()),
                Some("Grok 4".into()),
                None,
                serde_json::json!({ "kind": "xai-acp-session", "sessionId": Uuid::new_v4() }),
                "ready",
                None,
            )
            .unwrap();
        assert!(store
            .get_provider_session_binding(session.id, "xai")
            .unwrap()
            .is_some());

        // Hand the same local session to another model — the foreign agent
        // cursor must not pin the next turn to an unopenable conversation.
        store
            .update_session_model(
                session.id,
                Some("xai".into()),
                Some("xAI".into()),
                Some("grok-4.5".into()),
                Some("Grok 4.5".into()),
                None,
            )
            .unwrap()
            .unwrap();
        assert!(store
            .get_provider_session_binding(session.id, "xai")
            .unwrap()
            .is_none());
    }

    #[test]
    fn stores_and_updates_session_branch() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "branch session")
            .unwrap();

        let updated = store
            .update_session_branch(session.id, "feature/branch-picker")
            .unwrap()
            .unwrap();
        assert_eq!(updated.branch, "feature/branch-picker");
        assert!(store
            .update_session_branch(session.id, "../invalid")
            .is_err());
    }

    #[test]
    fn stores_updates_and_clears_provider_session_bindings() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "binding session")
            .unwrap();

        let binding = store
            .upsert_provider_session_binding(
                session.id,
                "openai",
                Some("gpt-5.5".into()),
                Some("GPT-5.5".into()),
                Some("high".into()),
                serde_json::json!({ "kind": "codex-session", "sessionId": Uuid::new_v4() }),
                "ready",
                None,
            )
            .unwrap();
        assert_eq!(binding.session_id, session.id);
        assert_eq!(binding.provider_id, "openai");
        assert_eq!(binding.status, "ready");
        assert_eq!(binding.reasoning_effort.as_deref(), Some("high"));
        assert_eq!(binding.resume_cursor_json["kind"], "codex-session");

        let updated = store
            .upsert_provider_session_binding(
                session.id,
                "openai",
                Some("gpt-5.4".into()),
                Some("GPT-5.4".into()),
                Some("medium".into()),
                serde_json::json!({ "kind": "codex-session", "sessionId": Uuid::new_v4() }),
                "failed",
                Some("stale cursor".into()),
            )
            .unwrap();
        assert_eq!(updated.model_id.as_deref(), Some("gpt-5.4"));
        assert_eq!(updated.last_error.as_deref(), Some("stale cursor"));

        assert!(store
            .clear_provider_session_binding(session.id, "openai")
            .unwrap());
        assert!(store
            .get_provider_session_binding(session.id, "openai")
            .unwrap()
            .is_none());
    }

    #[test]
    fn stores_versioned_project_capability_policies() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let workspace_key = temp.path().display().to_string();
        let policy = store.get_project_capability_policy(&workspace_key).unwrap();
        assert_eq!(policy.revision, 0);

        let stored = store
            .save_project_capability_policy(policy.clone(), Some(0))
            .unwrap();
        assert_eq!(stored.revision, 1);
        assert_eq!(
            store.get_project_capability_policy(&workspace_key).unwrap(),
            stored
        );
        assert!(store
            .save_project_capability_policy(policy, Some(0))
            .unwrap_err()
            .to_string()
            .contains("expected revision"));
    }

    #[test]
    fn malformed_capability_policy_fails_closed_without_breaking_chat_storage() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let workspace_key = temp.path().display().to_string();
        store
            .conn
            .execute(
                "insert into project_capability_policies
                 (workspace_key, policy_json, revision, updated_at)
                 values (?1, ?2, ?3, ?4)",
                params![workspace_key, "{not-json", 7_u64, Utc::now().to_rfc3339()],
            )
            .unwrap();

        let recovered = store.get_project_capability_policy(&workspace_key).unwrap();
        assert_eq!(recovered.revision, 7);
        assert!(recovered
            .classes
            .values()
            .all(|access| *access == crate::capabilities::CapabilityAccess::Deny));
    }

    #[test]
    fn capability_policy_saved_before_a_class_existed_keeps_its_choices() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let workspace_key = temp.path().display().to_string();

        // Simulate a policy written by an older build: valid, but with no entry
        // for the GitHub classes. The user's own choice here is Deny for
        // terminal execution, which must survive the upgrade.
        let mut legacy = ProjectCapabilityPolicy::defaults(workspace_key.clone());
        legacy.classes.insert(
            crate::capabilities::CapabilityClass::TerminalExecute,
            crate::capabilities::CapabilityAccess::Deny,
        );
        legacy
            .classes
            .remove(&crate::capabilities::CapabilityClass::GithubInspect);
        legacy
            .classes
            .remove(&crate::capabilities::CapabilityClass::GithubWrite);
        store
            .conn
            .execute(
                "insert into project_capability_policies
                 (workspace_key, policy_json, revision, updated_at)
                 values (?1, ?2, ?3, ?4)",
                params![
                    workspace_key,
                    serde_json::to_string(&legacy).unwrap(),
                    3_u64,
                    Utc::now().to_rfc3339()
                ],
            )
            .unwrap();

        let recovered = store.get_project_capability_policy(&workspace_key).unwrap();
        // Not downgraded to deny-all...
        assert_eq!(
            recovered.access_for(crate::capabilities::CapabilityClass::WorkspaceInspect),
            crate::capabilities::CapabilityAccess::Allow
        );
        // ...the user's explicit Deny is preserved...
        assert_eq!(
            recovered.access_for(crate::capabilities::CapabilityClass::TerminalExecute),
            crate::capabilities::CapabilityAccess::Deny
        );
        // ...and the new classes arrive at their safe defaults.
        assert_eq!(
            recovered.access_for(crate::capabilities::CapabilityClass::GithubInspect),
            crate::capabilities::CapabilityAccess::Allow
        );
        assert_eq!(
            recovered.access_for(crate::capabilities::CapabilityClass::GithubWrite),
            crate::capabilities::CapabilityAccess::Ask
        );
    }

    #[test]
    fn rejects_oversized_provider_resume_cursors() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "binding session")
            .unwrap();

        let error = store
            .upsert_provider_session_binding(
                session.id,
                "openai",
                None,
                None,
                None,
                serde_json::json!({ "kind": "codex-session", "blob": "a".repeat(crate::harness::MAX_HARNESS_RESUME_CURSOR_BYTES + 1) }),
                "ready",
                None,
            )
            .unwrap_err();

        assert!(error.to_string().contains("provider resume cursor"));
    }

    #[test]
    fn deleting_session_clears_provider_session_bindings() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "binding session")
            .unwrap();

        store
            .upsert_provider_session_binding(
                session.id,
                "openai",
                None,
                None,
                None,
                serde_json::json!({ "kind": "codex-session", "sessionId": Uuid::new_v4() }),
                "ready",
                None,
            )
            .unwrap();

        assert!(store.delete_session(session.id).unwrap());
        assert!(store
            .get_provider_session_binding(session.id, "openai")
            .unwrap()
            .is_none());
    }

    #[test]
    fn renames_and_deletes_sessions() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "old title")
            .unwrap();
        let events_path = session.events_path.clone();
        assert!(events_path.exists());

        let renamed = store
            .rename_session(session.id, "  new title  ")
            .unwrap()
            .unwrap();
        assert_eq!(renamed.title, "new title");
        assert_eq!(renamed.updated_at, session.updated_at);
        assert_eq!(store.latest_session().unwrap().unwrap().title, "new title");

        assert!(store
            .rename_session(Uuid::new_v4(), "missing")
            .unwrap()
            .is_none());
        assert!(store.rename_session(session.id, " ").is_err());

        assert!(store.delete_session(session.id).unwrap());
        assert!(store.get_session(session.id).unwrap().is_none());
        assert!(!events_path.exists());
        assert!(!store.delete_session(session.id).unwrap());
    }

    #[test]
    fn stores_a_bounded_durable_session_summary() {
        let temp = tempfile::tempdir().unwrap();
        let paths = GyroPaths::from_base_dir(temp.path().join("Gyro"));
        let store = SessionStore::open(paths.clone()).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "summary session")
            .unwrap();
        let summarized = store
            .update_session_summary(
                session.id,
                "Inspected the project and identified the provider boundary.",
            )
            .unwrap()
            .unwrap();
        assert_eq!(
            summarized.summary.as_deref(),
            Some("Inspected the project and identified the provider boundary.")
        );
        assert!(summarized.summary_updated_at.is_some());
        drop(store);

        let reopened = SessionStore::open(paths).unwrap();
        assert_eq!(
            reopened
                .get_session(session.id)
                .unwrap()
                .unwrap()
                .summary
                .as_deref(),
            summarized.summary.as_deref()
        );
        assert!(reopened
            .update_session_summary(session.id, "x".repeat(MAX_SESSION_SUMMARY_CHARS + 1))
            .is_err());
    }

    #[test]
    fn persists_and_resolves_mutation_proposals_across_store_reopen() {
        let temp = tempfile::tempdir().unwrap();
        let paths = GyroPaths::from_base_dir(temp.path().join("Gyro"));
        let session_id;
        let proposal_id;
        let turn_id = Some(Uuid::new_v4());
        {
            let store = SessionStore::open(paths.clone()).unwrap();
            let session = store
                .create_session(temp.path(), SessionOrigin::Desktop, "mutation session")
                .unwrap();
            session_id = session.id;
            let proposal = store
                .create_mutation_proposal(
                    session.id,
                    turn_id,
                    "src/main.rs",
                    "fn main() {}\n",
                    None,
                    false,
                )
                .unwrap();
            proposal_id = proposal.id;
            assert_eq!(proposal.operation, MutationProposalOperation::Create);
            assert_eq!(proposal.status, MutationProposalStatus::Pending);
        }

        let store = SessionStore::open(paths).unwrap();
        let pending = store.list_pending_mutation_proposals(session_id).unwrap();
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].id, proposal_id);
        assert_eq!(
            store
                .mutation_proposal_status_for_turn(proposal_id, session_id, turn_id)
                .unwrap(),
            Some(MutationProposalStatus::Pending),
        );
        for (owner, turn) in [
            (Uuid::new_v4(), turn_id),
            (session_id, Some(Uuid::new_v4())),
            (session_id, None),
        ] {
            assert_eq!(
                store
                    .mutation_proposal_status_for_turn(proposal_id, owner, turn)
                    .unwrap(),
                None,
            );
        }
        let rejected = store
            .resolve_mutation_proposal_status(proposal_id, MutationProposalStatus::Rejected, None)
            .unwrap();
        assert_eq!(rejected.status, MutationProposalStatus::Rejected);
        assert_eq!(
            store
                .mutation_proposal_status_for_turn(proposal_id, session_id, turn_id)
                .unwrap(),
            Some(MutationProposalStatus::Rejected),
        );
        assert!(store
            .list_pending_mutation_proposals(session_id)
            .unwrap()
            .is_empty());
        assert_eq!(
            store
                .resolve_mutation_proposal_status(
                    proposal_id,
                    MutationProposalStatus::Rejected,
                    None,
                )
                .unwrap()
                .status,
            MutationProposalStatus::Rejected
        );
    }

    /// A row as the store wrote it before bodies were packed: the replaced file
    /// bytes as a JSON array of numbers, stored as plain text.
    fn insert_recorded_edit_row(
        store: &SessionStore,
        workspace: &Path,
        session: Uuid,
        turn: Uuid,
        id: Uuid,
        entries: serde_json::Value,
    ) {
        store
            .conn
            .execute(
                "insert into recorded_edits(id,session_id,turn_id,workspace_path,entries_json)
                 values (?1,?2,?3,?4,?5)",
                params![
                    id.to_string(),
                    session.to_string(),
                    turn.to_string(),
                    workspace.to_string_lossy(),
                    entries.to_string().into_bytes(),
                ],
            )
            .unwrap();
    }

    #[test]
    fn a_lost_turn_start_is_read_back_from_the_turns_first_write() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "baseline")
            .unwrap();
        let turn = Uuid::new_v4();

        let first_edit = Uuid::new_v4();
        insert_recorded_edit_row(
            &store,
            temp.path(),
            session.id,
            turn,
            first_edit,
            serde_json::json!([{ "path": "./src/app.ts", "before": [97, 10], "after_hash": "a" }]),
        );
        let second_edit = Uuid::new_v4();
        insert_recorded_edit_row(
            &store,
            temp.path(),
            session.id,
            turn,
            second_edit,
            serde_json::json!([{ "path": "src/app.ts", "before": [97, 10, 98, 10], "after_hash": "b" }]),
        );

        assert_eq!(
            store
                .turn_start_baseline(session.id, turn, "src/app.ts", second_edit)
                .unwrap(),
            Some(b"a\n".to_vec()),
            "the oldest write of the path is where the turn started"
        );
        assert_eq!(
            store
                .turn_start_baseline(session.id, turn, "./src/app.ts", Uuid::new_v4())
                .unwrap(),
            Some(b"a\n".to_vec()),
            "a path is matched the way the ledger compares it"
        );
        assert_eq!(
            store
                .turn_start_baseline(session.id, turn, "src/app.ts", first_edit)
                .unwrap(),
            Some(b"a\nb\n".to_vec()),
            "the edit being measured is never its own evidence"
        );
    }

    #[test]
    fn a_lost_turn_start_follows_the_create_or_abstains() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "created")
            .unwrap();
        let turn = Uuid::new_v4();

        // A create keeps no restore content, because there was nothing to
        // restore; the proposal it came from says the turn made the file.
        let created = store
            .create_mutation_proposal(session.id, Some(turn), "new.txt", "one\n", None, false)
            .unwrap();
        store
            .conn
            .execute(
                "update mutation_proposals set status = 'applied' where id = ?1",
                [created.id.to_string()],
            )
            .unwrap();
        insert_recorded_edit_row(
            &store,
            temp.path(),
            session.id,
            turn,
            Uuid::new_v4(),
            serde_json::json!([{ "path": "new.txt", "after_hash": "hash" }]),
        );
        assert_eq!(
            store
                .turn_start_baseline(session.id, turn, "new.txt", Uuid::new_v4())
                .unwrap(),
            Some(Vec::new()),
            "a file the turn created began as nothing"
        );

        // The same absence of restore content on a path that already existed
        // says nothing about where the turn started.
        let update = store
            .create_mutation_proposal(
                session.id,
                Some(turn),
                "existing.txt",
                "two\n",
                Some("hash".to_string()),
                true,
            )
            .unwrap();
        store
            .conn
            .execute(
                "update mutation_proposals set status = 'applied' where id = ?1",
                [update.id.to_string()],
            )
            .unwrap();
        insert_recorded_edit_row(
            &store,
            temp.path(),
            session.id,
            turn,
            Uuid::new_v4(),
            serde_json::json!([{ "path": "existing.txt", "after_hash": "hash" }]),
        );
        assert_eq!(
            store
                .turn_start_baseline(session.id, turn, "existing.txt", Uuid::new_v4())
                .unwrap(),
            None,
            "a write that kept no restore content leaves the path unmeasured"
        );
    }

    #[test]
    fn a_lost_turn_start_stops_at_the_scan_cap() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "capped")
            .unwrap();
        let turn = Uuid::new_v4();
        for index in 0..TURN_BASELINE_SCAN_ROWS {
            insert_recorded_edit_row(
                &store,
                temp.path(),
                session.id,
                turn,
                Uuid::new_v4(),
                serde_json::json!([{
                    "path": format!("src/other{index}.ts"),
                    "before": [97, 10],
                    "after_hash": "a",
                }]),
            );
        }
        insert_recorded_edit_row(
            &store,
            temp.path(),
            session.id,
            turn,
            Uuid::new_v4(),
            serde_json::json!([{ "path": "src/late.ts", "before": [97, 10], "after_hash": "a" }]),
        );

        assert_eq!(
            store
                .turn_start_baseline(session.id, turn, "src/other0.ts", Uuid::new_v4())
                .unwrap(),
            Some(b"a\n".to_vec())
        );
        assert_eq!(
            store
                .turn_start_baseline(session.id, turn, "src/late.ts", Uuid::new_v4())
                .unwrap(),
            None,
            "a first write past the cap is not read, so its path keeps its own counts"
        );
    }

    #[test]
    fn mutation_proposals_reject_unsafe_paths_and_unhashed_updates() {
        let temp = tempfile::tempdir().unwrap();
        let store = SessionStore::open(GyroPaths::from_base_dir(temp.path().join("Gyro"))).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "mutation validation")
            .unwrap();

        assert!(store
            .create_mutation_proposal(session.id, None, "../outside", "no", None, false)
            .is_err());
        assert!(store
            .create_mutation_proposal(session.id, None, "src/lib.rs", "new", None, true)
            .is_err());
    }

    #[test]
    fn packed_proposal_text_and_recorded_edits_roundtrip() {
        let temp = tempfile::tempdir().unwrap();
        let paths = GyroPaths::from_base_dir(temp.path().join("Gyro"));
        let store = SessionStore::open(paths).unwrap();
        let session = store
            .create_session(temp.path(), SessionOrigin::Desktop, "pack")
            .unwrap();
        let content = "café 🦀\n".repeat(8_000);
        let proposal = store
            .create_mutation_proposal(
                session.id,
                None,
                "src/main.rs",
                content.clone(),
                None,
                false,
            )
            .unwrap();
        assert_eq!(proposal.content, content);
        let (kind, stored_len): (String, i64) = store
            .conn
            .query_row(
                "select typeof(content), length(cast(content as blob))
                 from mutation_proposals where id = ?1",
                [proposal.id.to_string()],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(kind, "blob");
        assert!(stored_len < content.len() as i64, "{stored_len}");

        let body = "a".repeat(80_000);
        let file = temp.path().join("edited.txt");
        std::fs::write(&file, &body).unwrap();
        let turn_id = Uuid::new_v4();
        let edit = store
            .create_mutation_proposal(
                session.id,
                Some(turn_id),
                "edited.txt",
                "agent edit\n",
                Some(crate::mutations::content_hash(body.as_bytes())),
                true,
            )
            .unwrap();
        crate::mutations::decide_mutation_proposal(
            &store,
            edit.id,
            crate::mutations::MutationDecision::Approve,
        )
        .unwrap();
        let edit_len: i64 = store
            .conn
            .query_row(
                "select length(entries_json) from recorded_edits where id = ?1",
                [edit.id.to_string()],
                |row| row.get(0),
            )
            .unwrap();
        assert!(edit_len < body.len() as i64, "{edit_len}");
        std::fs::write(&file, "agent edit\n").unwrap();
        crate::mutations::undo_recorded_edit(&store, session.id, turn_id, edit.id, |_, _| Ok(()))
            .unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), body.as_bytes());

        store
            .conn
            .execute(
                "update mutation_proposals set content = ?1 where id = ?2",
                rusqlite::params![content.clone(), proposal.id.to_string()],
            )
            .unwrap();
        store
            .conn
            .execute(
                "update storage_maintenance
                 set bodies_packed = 0, vacuumed = 0, bytes_saved = 0 where id = 1",
                [],
            )
            .unwrap();
        store.pack_stored_bodies().unwrap();
        assert_eq!(
            store
                .get_mutation_proposal(proposal.id)
                .unwrap()
                .unwrap()
                .content,
            content
        );
        let flags: (i64, i64) = store
            .conn
            .query_row(
                "select bodies_packed, vacuumed from storage_maintenance where id = 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(flags, (1, 1));
    }

    #[test]
    #[ignore = "local measurement of a database copy"]
    fn measure_local_database_pack() {
        use sha2::{Digest, Sha256};
        let dir = std::env::var("GYRO_PACK_MEASURE_DIR").expect("GYRO_PACK_MEASURE_DIR");
        let paths = GyroPaths::from_base_dir(std::path::PathBuf::from(dir));
        let before_len = std::fs::metadata(&paths.database_path).unwrap().len();
        let before = crate::sqlite::open_private_database(&paths.database_path).unwrap();
        let mut proposal_hash = Sha256::new();
        let mut proposals = before
            .prepare("select id, content from mutation_proposals order by id")
            .unwrap();
        for row in proposals
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .unwrap()
        {
            let (id, content) = row.unwrap();
            proposal_hash.update(id.as_bytes());
            proposal_hash.update(content.as_bytes());
        }
        drop(proposals);
        let mut edit_hash = Sha256::new();
        let mut edits = before
            .prepare("select id, entries_json from recorded_edits order by id")
            .unwrap();
        let edit_rows = edits
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, Vec<u8>>(1)?))
            })
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        drop(edits);
        for (id, bytes) in &edit_rows {
            let json = stored_body::unpack_bytes(bytes, stored_body::MAX_UNPACKED_BODY).unwrap();
            let entries: Vec<crate::mutations::RecordedEditEntry> =
                serde_json::from_slice(&json).unwrap();
            edit_hash.update(id.as_bytes());
            edit_hash.update(crate::mutations::recorded_entries_digest(&entries));
        }
        let proposal_before = proposal_hash.finalize();
        let edit_before = edit_hash.finalize();
        let edit_bytes_before: i64 = before
            .query_row(
                "select coalesce(sum(length(entries_json)), 0) from recorded_edits",
                [],
                |row| row.get(0),
            )
            .unwrap();
        drop(before);
        let started = std::time::Instant::now();
        let store = SessionStore::open(paths.clone()).unwrap();
        let elapsed = started.elapsed();
        let mut proposal_hash = Sha256::new();
        let mut proposals = store
            .conn
            .prepare("select id, content from mutation_proposals order by id")
            .unwrap();
        for row in proposals
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    stored_body::text_from_sql(row.get_ref(1)?)?,
                ))
            })
            .unwrap()
        {
            let (id, content) = row.unwrap();
            proposal_hash.update(id.as_bytes());
            proposal_hash.update(content.as_bytes());
        }
        drop(proposals);
        let mut edit_hash = Sha256::new();
        let mut edits = store
            .conn
            .prepare("select id, entries_json from recorded_edits order by id")
            .unwrap();
        for row in edits
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, Vec<u8>>(1)?))
            })
            .unwrap()
        {
            let (id, bytes) = row.unwrap();
            let json = stored_body::unpack_bytes(&bytes, stored_body::MAX_UNPACKED_BODY).unwrap();
            let entries: Vec<crate::mutations::RecordedEditEntry> =
                serde_json::from_slice(&json).unwrap();
            edit_hash.update(id.as_bytes());
            edit_hash.update(crate::mutations::recorded_entries_digest(&entries));
        }
        let after_len = std::fs::metadata(&paths.database_path).unwrap().len();
        let edit_bytes_after: i64 = store
            .conn
            .query_row(
                "select coalesce(sum(length(entries_json)), 0) from recorded_edits",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let proposal_bytes_after: i64 = store
            .conn
            .query_row(
                "select coalesce(sum(length(cast(content as blob))), 0) from mutation_proposals",
                [],
                |row| row.get(0),
            )
            .unwrap();
        println!(
            "pack bytes {before_len} -> {after_len} in {elapsed:?}; proposal bodies {proposal_bytes_after}; recorded edits {edit_bytes_before} -> {edit_bytes_after}"
        );
        assert_eq!(
            proposal_hash.finalize().as_slice(),
            proposal_before.as_slice()
        );
        assert_eq!(edit_hash.finalize().as_slice(), edit_before.as_slice());
    }
}

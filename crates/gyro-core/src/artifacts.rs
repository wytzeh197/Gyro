//! Durable artifact types and validation shared across Gyro core, CLI, and desktop.
use anyhow::{bail, ensure, Result};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub const ARTIFACT_SCHEMA_V1: &str = "gyro.artifact.v1";
pub const MAX_ARTIFACT_CONTENT_BYTES: usize = 256 * 1024;
pub const MAX_ARTIFACT_ID_CHARS: usize = 120;
pub const MAX_ARTIFACT_TITLE_CHARS: usize = 200;
pub const MAX_ARTIFACT_SUMMARY_CHARS: usize = 500;
pub const MAX_ARTIFACT_CHANGE_NOTE_CHARS: usize = 240;
pub const MAX_ARTIFACTS_PER_SESSION: usize = 200;
pub const MAX_REVISIONS_PER_ARTIFACT: usize = 50;

pub const ALLOWED_ARTIFACT_KINDS: &[&str] = &[
    "canvas",
    "table",
    "diagram",
    "decision",
    "command",
    "workspace",
    "preview",
    "memory",
];

pub const ALLOWED_CANVAS_FORMATS: &[&str] = &["text", "markdown", "code", "html", "design"];

pub const ALLOWED_ARTIFACT_STATUSES: &[&str] =
    &["streaming", "ready", "stale", "failed", "completed"];

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredArtifactSummary {
    pub session_id: Uuid,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_title: Option<String>,
    pub artifact_id: String,
    pub workspace_path: String,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub format: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    pub status: String,
    pub revision: i64,
    pub pinned: bool,
    pub source: String,
    pub content_bytes: usize,
    pub created_at: String,
    pub updated_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub deleted_at: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredArtifact {
    pub session_id: Uuid,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_title: Option<String>,
    pub artifact_id: String,
    pub workspace_path: String,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub format: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    pub status: String,
    pub content: String,
    pub revision: i64,
    pub pinned: bool,
    pub source: String,
    pub content_bytes: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created_by_turn_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub updated_by_turn_id: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub deleted_at: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactRevision {
    pub session_id: Uuid,
    pub artifact_id: String,
    pub revision: i64,
    pub title: String,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub format: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    pub content: String,
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub change_note: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    pub created_at: String,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactListFilter {
    pub session_id: Option<Uuid>,
    pub workspace_path: Option<String>,
    pub kind: Option<String>,
    pub format: Option<String>,
    pub query: Option<String>,
    #[serde(default)]
    pub pinned_only: bool,
    #[serde(default)]
    pub include_deleted: bool,
    #[serde(default)]
    pub only_deleted: bool,
    #[serde(default)]
    pub offset: usize,
    pub limit: Option<usize>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactListPage {
    pub items: Vec<StoredArtifactSummary>,
    pub total: usize,
    pub returned: usize,
    pub offset: usize,
    pub has_more: bool,
    pub next_offset: Option<usize>,
}

#[derive(Clone, Debug)]
pub struct ArtifactCreateInput {
    pub session_id: Uuid,
    pub workspace_path: String,
    pub artifact_id: Option<String>,
    pub kind: String,
    pub format: Option<String>,
    pub language: Option<String>,
    pub title: String,
    pub summary: Option<String>,
    pub status: Option<String>,
    pub content: String,
    pub source: String,
    pub turn_id: Option<String>,
    pub change_note: Option<String>,
    pub upsert: bool,
}

#[derive(Clone, Debug)]
pub struct ArtifactUpdateInput {
    pub session_id: Uuid,
    pub artifact_id: String,
    pub title: Option<String>,
    pub summary: Option<Option<String>>,
    pub format: Option<String>,
    pub language: Option<Option<String>>,
    pub status: Option<String>,
    pub pinned: Option<bool>,
    pub content: Option<String>,
    pub old_string: Option<String>,
    pub new_string: Option<String>,
    pub replace_all: bool,
    pub expected_revision: Option<i64>,
    /// Design sessions send several ops per turn. Coalescing keeps one
    /// revision per turn so the 50-revision history survives a long design.
    pub coalesce_turn: bool,
    pub source: String,
    pub turn_id: Option<String>,
    pub change_note: Option<String>,
}

pub fn normalize_artifact_kind(kind: &str) -> Result<String> {
    let trimmed = kind.trim().to_ascii_lowercase();
    ensure!(
        ALLOWED_ARTIFACT_KINDS.contains(&trimmed.as_str()),
        "unsupported artifact kind {:?}; expected one of: {}",
        kind,
        ALLOWED_ARTIFACT_KINDS.join(", ")
    );
    Ok(trimmed)
}

pub fn normalize_canvas_format(format: Option<&str>) -> Result<Option<String>> {
    let Some(raw) = format.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let lower = raw.to_ascii_lowercase();
    let canonical = match lower.as_str() {
        "md" => "markdown",
        "txt" | "plain" => "text",
        other => other,
    };
    ensure!(
        ALLOWED_CANVAS_FORMATS.contains(&canonical),
        "unsupported canvas format {:?}; expected one of: {}",
        raw,
        ALLOWED_CANVAS_FORMATS.join(", ")
    );
    Ok(Some(canonical.to_string()))
}

pub fn normalize_artifact_status(status: Option<&str>) -> Result<String> {
    let Some(raw) = status.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok("ready".to_string());
    };
    let lower = raw.to_ascii_lowercase();
    ensure!(
        ALLOWED_ARTIFACT_STATUSES.contains(&lower.as_str()),
        "unsupported artifact status {:?}; expected one of: {}",
        raw,
        ALLOWED_ARTIFACT_STATUSES.join(", ")
    );
    Ok(lower)
}

pub fn normalize_artifact_source(source: &str) -> String {
    match source.trim().to_ascii_lowercase().as_str() {
        "user" => "user".to_string(),
        _ => "model".to_string(),
    }
}

pub fn normalize_artifact_id(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    ensure!(!trimmed.is_empty(), "artifact id must not be empty");
    ensure!(
        trimmed.chars().count() <= MAX_ARTIFACT_ID_CHARS,
        "artifact id exceeds {MAX_ARTIFACT_ID_CHARS} characters"
    );
    ensure!(
        !trimmed.chars().any(|ch| ch.is_control()),
        "artifact id must not contain control characters"
    );
    Ok(trimmed.to_string())
}

pub fn slugify_artifact_id(title: &str) -> String {
    let mut slug = String::new();
    let mut prev_dash = false;
    for ch in title.chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash && !slug.is_empty() {
            slug.push('-');
            prev_dash = true;
        }
        if slug.len() >= 64 {
            break;
        }
    }
    let slug = slug.trim_matches('-').to_string();
    if slug.is_empty() {
        "artifact".to_string()
    } else {
        slug
    }
}

pub fn normalize_artifact_title(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    ensure!(!trimmed.is_empty(), "artifact title must not be empty");
    let clean: String = trimmed
        .chars()
        .map(|ch| if ch.is_control() { ' ' } else { ch })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    ensure!(!clean.is_empty(), "artifact title must not be empty");
    Ok(clean.chars().take(MAX_ARTIFACT_TITLE_CHARS).collect())
}

pub fn normalize_optional_text(raw: Option<&str>, max_chars: usize) -> Option<String> {
    let trimmed = raw?.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(trimmed.chars().take(max_chars).collect())
}

pub fn validate_artifact_content(kind: &str, content: &str) -> Result<()> {
    ensure!(
        !content.trim().is_empty(),
        "artifact content must not be empty"
    );
    ensure!(
        content.len() <= MAX_ARTIFACT_CONTENT_BYTES,
        "artifact content exceeds the {} KiB limit (got {} bytes); save larger outputs to a workspace file",
        MAX_ARTIFACT_CONTENT_BYTES / 1024,
        content.len()
    );
    if matches!(
        kind,
        "table" | "diagram" | "decision" | "command" | "workspace" | "preview" | "memory"
    ) {
        let parsed: serde_json::Value = serde_json::from_str(content).map_err(|error| {
            anyhow::anyhow!("structured {kind} artifact content must be valid JSON: {error}")
        })?;
        ensure!(
            parsed.is_object(),
            "structured {kind} artifact content must be a JSON object"
        );
    }
    Ok(())
}

/// A design artifact stores a scene, so its content must parse as one.
pub fn validate_canvas_format_content(format: Option<&str>, content: &str) -> Result<()> {
    if format == Some("design") {
        crate::design::DesignDoc::parse(content)?;
    }
    Ok(())
}

pub fn apply_artifact_text_patch(
    current: &str,
    old_string: &str,
    new_string: &str,
    replace_all: bool,
) -> Result<String> {
    ensure!(!old_string.is_empty(), "oldString must not be empty");
    if old_string == new_string {
        bail!("newString must differ from oldString");
    }
    let occurrences = current.matches(old_string).count();
    if occurrences == 0 {
        bail!("oldString was not found in the artifact content; read the artifact first with gyro_artifact_read");
    }
    if occurrences > 1 && !replace_all {
        bail!(
            "oldString matched {occurrences} locations in the artifact; provide more surrounding context or pass replaceAll: true"
        );
    }
    let updated = if replace_all {
        current.replace(old_string, new_string)
    } else {
        current.replacen(old_string, new_string, 1)
    };
    Ok(updated)
}

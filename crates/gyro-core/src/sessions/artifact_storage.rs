use super::SessionStore;
use crate::artifacts::{
    apply_artifact_text_patch, normalize_artifact_id, normalize_artifact_kind,
    normalize_artifact_source, normalize_artifact_status, normalize_artifact_title,
    normalize_canvas_format, normalize_optional_text, slugify_artifact_id,
    validate_artifact_content, validate_canvas_format_content, ArtifactCreateInput,
    ArtifactListFilter, ArtifactListPage, ArtifactRevision, ArtifactUpdateInput, StoredArtifact,
    StoredArtifactSummary, MAX_ARTIFACTS_PER_SESSION, MAX_ARTIFACT_CHANGE_NOTE_CHARS,
    MAX_ARTIFACT_SUMMARY_CHARS, MAX_REVISIONS_PER_ARTIFACT,
};
use anyhow::{anyhow, ensure, Result};
use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde_json::Value;
use uuid::Uuid;

pub(super) fn ensure_schema(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "create table if not exists artifacts (
           session_id text not null references sessions(id) on delete cascade,
           artifact_id text not null,
           workspace_path text not null,
           kind text not null,
           format text,
           language text,
           title text not null,
           summary text,
           status text not null default 'ready',
           content text not null,
           revision integer not null default 1,
           pinned integer not null default 0,
           source text not null default 'model',
           created_by_turn_id text,
           updated_by_turn_id text,
           created_at text not null,
           updated_at text not null,
           deleted_at text,
           primary key (session_id, artifact_id)
         );
         create index if not exists idx_artifacts_workspace_updated
           on artifacts(workspace_path, updated_at desc);
         create index if not exists idx_artifacts_session_updated
           on artifacts(session_id, updated_at desc);
         create table if not exists artifact_revisions (
           session_id text not null,
           artifact_id text not null,
           revision integer not null,
           title text not null,
           kind text not null,
           format text,
           language text,
           content text not null,
           source text not null default 'model',
           change_note text,
           turn_id text,
           created_at text not null,
           primary key (session_id, artifact_id, revision),
           foreign key (session_id, artifact_id)
             references artifacts(session_id, artifact_id) on delete cascade
         );",
    )?;
    Ok(())
}

fn summary_from_row(row: &Row<'_>) -> rusqlite::Result<StoredArtifactSummary> {
    let session_id_str: String = row.get(0)?;
    let session_id = Uuid::parse_str(&session_id_str).map_err(|err| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(err))
    })?;
    let content_bytes: i64 = row.get(13)?;
    Ok(StoredArtifactSummary {
        session_id,
        session_title: row.get(1)?,
        artifact_id: row.get(2)?,
        workspace_path: row.get(3)?,
        kind: row.get(4)?,
        format: row.get(5)?,
        language: row.get(6)?,
        title: row.get(7)?,
        summary: row.get(8)?,
        status: row.get(9)?,
        revision: row.get(10)?,
        pinned: row.get::<_, i64>(11)? != 0,
        source: row.get(12)?,
        content_bytes: content_bytes.max(0) as usize,
        created_at: row.get(14)?,
        updated_at: row.get(15)?,
        deleted_at: row.get(16)?,
    })
}

fn artifact_from_row(row: &Row<'_>) -> rusqlite::Result<StoredArtifact> {
    let session_id_str: String = row.get(0)?;
    let session_id = Uuid::parse_str(&session_id_str).map_err(|err| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(err))
    })?;
    let content: String = row.get(10)?;
    let content_bytes = content.len();
    Ok(StoredArtifact {
        session_id,
        session_title: row.get(1)?,
        artifact_id: row.get(2)?,
        workspace_path: row.get(3)?,
        kind: row.get(4)?,
        format: row.get(5)?,
        language: row.get(6)?,
        title: row.get(7)?,
        summary: row.get(8)?,
        status: row.get(9)?,
        content,
        revision: row.get(11)?,
        pinned: row.get::<_, i64>(12)? != 0,
        source: row.get(13)?,
        content_bytes,
        created_by_turn_id: row.get(14)?,
        updated_by_turn_id: row.get(15)?,
        created_at: row.get(16)?,
        updated_at: row.get(17)?,
        deleted_at: row.get(18)?,
    })
}

fn revision_from_row(row: &Row<'_>) -> rusqlite::Result<ArtifactRevision> {
    let session_id_str: String = row.get(0)?;
    let session_id = Uuid::parse_str(&session_id_str).map_err(|err| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(err))
    })?;
    Ok(ArtifactRevision {
        session_id,
        artifact_id: row.get(1)?,
        revision: row.get(2)?,
        title: row.get(3)?,
        kind: row.get(4)?,
        format: row.get(5)?,
        language: row.get(6)?,
        content: row.get(7)?,
        source: row.get(8)?,
        change_note: row.get(9)?,
        turn_id: row.get(10)?,
        created_at: row.get(11)?,
    })
}

fn record_revision(
    conn: &Connection,
    session_id: &str,
    artifact_id: &str,
    revision: i64,
    title: &str,
    kind: &str,
    format: Option<&str>,
    language: Option<&str>,
    content: &str,
    source: &str,
    change_note: Option<&str>,
    turn_id: Option<&str>,
    created_at: &str,
) -> Result<()> {
    conn.execute(
        "insert or replace into artifact_revisions (
           session_id, artifact_id, revision, title, kind, format, language,
           content, source, change_note, turn_id, created_at
         ) values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
        params![
            session_id,
            artifact_id,
            revision,
            title,
            kind,
            format,
            language,
            content,
            source,
            change_note,
            turn_id,
            created_at
        ],
    )?;
    conn.execute(
        "delete from artifact_revisions
         where session_id = ?1 and artifact_id = ?2
           and revision not in (
             select revision from artifact_revisions
             where session_id = ?1 and artifact_id = ?2
             order by revision desc
             limit ?3
           )",
        params![session_id, artifact_id, MAX_REVISIONS_PER_ARTIFACT as i64],
    )?;
    Ok(())
}

impl SessionStore {
    pub fn list_artifacts(&self, filter: &ArtifactListFilter) -> Result<ArtifactListPage> {
        let mut clauses: Vec<String> = Vec::new();
        let mut values: Vec<rusqlite::types::Value> = Vec::new();

        if let Some(session_id) = filter.session_id {
            clauses.push(format!("a.session_id = ?{}", values.len() + 1));
            values.push(session_id.to_string().into());
        }
        if let Some(workspace_path) = filter
            .workspace_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            clauses.push(format!("a.workspace_path = ?{}", values.len() + 1));
            values.push(workspace_path.to_string().into());
        }
        if let Some(kind) = filter
            .kind
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            clauses.push(format!("a.kind = ?{}", values.len() + 1));
            values.push(kind.to_ascii_lowercase().into());
        }
        if let Some(format) = filter
            .format
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            clauses.push(format!("a.format = ?{}", values.len() + 1));
            values.push(format.to_ascii_lowercase().into());
        }
        if filter.pinned_only {
            clauses.push("a.pinned = 1".into());
        }
        if filter.only_deleted {
            clauses.push("a.deleted_at is not null".into());
        } else if !filter.include_deleted {
            clauses.push("a.deleted_at is null".into());
        }
        if let Some(query) = filter
            .query
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let pattern = format!("%{}%", query.to_lowercase());
            let idx = values.len() + 1;
            clauses.push(format!(
                "(lower(a.title) like ?{idx} or lower(coalesce(a.summary, '')) like ?{idx} or lower(a.artifact_id) like ?{idx} or lower(a.content) like ?{idx})"
            ));
            values.push(pattern.into());
        }

        let where_sql = if clauses.is_empty() {
            String::new()
        } else {
            format!("where {}", clauses.join(" and "))
        };

        let count_sql = format!("select count(*) from artifacts a {where_sql}");
        let total: i64 = self.conn.query_row(
            &count_sql,
            rusqlite::params_from_iter(values.iter()),
            |row| row.get(0),
        )?;
        let total = total.max(0) as usize;

        let limit = filter.limit.unwrap_or(100).clamp(1, 200);
        let offset = filter.offset;
        let limit_idx = values.len() + 1;
        let offset_idx = values.len() + 2;
        values.push((limit as i64).into());
        values.push((offset as i64).into());

        let sql = format!(
            "select a.session_id, s.title, a.artifact_id, a.workspace_path, a.kind, a.format,
                    a.language, a.title, a.summary, a.status, a.revision, a.pinned, a.source,
                    length(cast(a.content as blob)), a.created_at, a.updated_at, a.deleted_at
             from artifacts a
             left join sessions s on s.id = a.session_id
             {where_sql}
             order by a.pinned desc, a.updated_at desc, a.rowid desc
             limit ?{limit_idx} offset ?{offset_idx}"
        );
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(values.iter()), summary_from_row)?;
        let items: Vec<StoredArtifactSummary> = rows.collect::<rusqlite::Result<Vec<_>>>()?;
        let returned = items.len();
        let has_more = offset.saturating_add(returned) < total;
        let next_offset = has_more.then_some(offset.saturating_add(returned));
        Ok(ArtifactListPage {
            items,
            total,
            returned,
            offset,
            has_more,
            next_offset,
        })
    }

    pub fn get_artifact(
        &self,
        session_id: Uuid,
        artifact_id: &str,
        include_deleted: bool,
    ) -> Result<Option<StoredArtifact>> {
        let deleted_clause = if include_deleted {
            ""
        } else {
            " and a.deleted_at is null"
        };
        let sql = format!(
            "select a.session_id, s.title, a.artifact_id, a.workspace_path, a.kind, a.format,
                    a.language, a.title, a.summary, a.status, a.content, a.revision, a.pinned,
                    a.source, a.created_by_turn_id, a.updated_by_turn_id, a.created_at,
                    a.updated_at, a.deleted_at
             from artifacts a
             left join sessions s on s.id = a.session_id
             where a.session_id = ?1 and a.artifact_id = ?2{deleted_clause}"
        );
        self.conn
            .query_row(
                &sql,
                params![session_id.to_string(), artifact_id],
                artifact_from_row,
            )
            .optional()
            .map_err(Into::into)
    }

    pub fn list_session_artifacts_full(
        &self,
        session_id: Uuid,
        include_deleted: bool,
    ) -> Result<Vec<StoredArtifact>> {
        let deleted_clause = if include_deleted {
            ""
        } else {
            " and a.deleted_at is null"
        };
        let sql = format!(
            "select a.session_id, s.title, a.artifact_id, a.workspace_path, a.kind, a.format,
                    a.language, a.title, a.summary, a.status, a.content, a.revision, a.pinned,
                    a.source, a.created_by_turn_id, a.updated_by_turn_id, a.created_at,
                    a.updated_at, a.deleted_at
             from artifacts a
             left join sessions s on s.id = a.session_id
             where a.session_id = ?1{deleted_clause}
             order by a.pinned desc, a.updated_at desc, a.rowid desc
             limit ?2"
        );
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map(
            params![session_id.to_string(), MAX_ARTIFACTS_PER_SESSION as i64],
            artifact_from_row,
        )?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(Into::into)
    }

    pub fn list_artifact_revisions(
        &self,
        session_id: Uuid,
        artifact_id: &str,
    ) -> Result<Vec<ArtifactRevision>> {
        let mut stmt = self.conn.prepare(
            "select session_id, artifact_id, revision, title, kind, format, language,
                    content, source, change_note, turn_id, created_at
             from artifact_revisions
             where session_id = ?1 and artifact_id = ?2
             order by revision desc
             limit ?3",
        )?;
        let rows = stmt.query_map(
            params![
                session_id.to_string(),
                artifact_id,
                MAX_REVISIONS_PER_ARTIFACT as i64
            ],
            revision_from_row,
        )?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(Into::into)
    }

    pub fn create_artifact(&self, input: ArtifactCreateInput) -> Result<StoredArtifact> {
        let kind = normalize_artifact_kind(&input.kind)?;
        let format = if kind == "canvas" {
            Some(normalize_canvas_format(input.format.as_deref())?.unwrap_or_else(|| "text".into()))
        } else {
            normalize_canvas_format(input.format.as_deref())?
        };
        let title = normalize_artifact_title(&input.title)?;
        let summary = normalize_optional_text(input.summary.as_deref(), MAX_ARTIFACT_SUMMARY_CHARS);
        let language = normalize_optional_text(input.language.as_deref(), 40);
        let status = normalize_artifact_status(input.status.as_deref())?;
        let source = normalize_artifact_source(&input.source);
        let change_note =
            normalize_optional_text(input.change_note.as_deref(), MAX_ARTIFACT_CHANGE_NOTE_CHARS);
        validate_artifact_content(&kind, &input.content)?;
        validate_canvas_format_content(format.as_deref(), &input.content)?;

        let session_str = input.session_id.to_string();
        let workspace_path = if input.workspace_path.trim().is_empty() {
            self.conn
                .query_row(
                    "select workspace_path from sessions where id = ?1",
                    [&session_str],
                    |row| row.get::<_, String>(0),
                )
                .optional()?
                .unwrap_or_default()
        } else {
            input.workspace_path.trim().to_string()
        };

        let tx = rusqlite::Transaction::new_unchecked(
            &self.conn,
            rusqlite::TransactionBehavior::Immediate,
        )?;

        let active_count: i64 = tx.query_row(
            "select count(*) from artifacts where session_id = ?1 and deleted_at is null",
            [&session_str],
            |row| row.get(0),
        )?;

        let artifact_id = match input
            .artifact_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(explicit) => normalize_artifact_id(explicit)?,
            None => {
                let base = slugify_artifact_id(&title);
                let mut candidate = base.clone();
                let mut suffix = 2usize;
                loop {
                    let exists: bool = tx.query_row(
                        "select exists(select 1 from artifacts where session_id = ?1 and artifact_id = ?2)",
                        params![&session_str, &candidate],
                        |row| row.get(0),
                    )?;
                    if !exists {
                        break candidate;
                    }
                    candidate = format!("{base}-{suffix}");
                    suffix += 1;
                }
            }
        };

        let existing: Option<(i64, Option<String>)> = tx
            .query_row(
                "select revision, deleted_at from artifacts where session_id = ?1 and artifact_id = ?2",
                params![&session_str, &artifact_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;

        let now = Utc::now().to_rfc3339();

        match existing {
            Some((prev_rev, None)) => {
                if !input.upsert {
                    return Err(anyhow!(
                        "artifact {artifact_id:?} already exists in this chat (revision {prev_rev}); use gyro_artifact_update to revise it or pick a new id"
                    ));
                }
                let next_rev = prev_rev + 1;
                tx.execute(
                    "update artifacts
                     set workspace_path = ?3, kind = ?4, format = ?5, language = ?6,
                         title = ?7, summary = ?8, status = ?9, content = ?10,
                         revision = ?11, source = ?12, updated_by_turn_id = ?13,
                         updated_at = ?14, deleted_at = null
                     where session_id = ?1 and artifact_id = ?2",
                    params![
                        &session_str,
                        &artifact_id,
                        &workspace_path,
                        &kind,
                        &format,
                        &language,
                        &title,
                        &summary,
                        &status,
                        &input.content,
                        next_rev,
                        &source,
                        &input.turn_id,
                        &now,
                    ],
                )?;
                record_revision(
                    &tx,
                    &session_str,
                    &artifact_id,
                    next_rev,
                    &title,
                    &kind,
                    format.as_deref(),
                    language.as_deref(),
                    &input.content,
                    &source,
                    change_note.as_deref(),
                    input.turn_id.as_deref(),
                    &now,
                )?;
            }
            Some((prev_rev, Some(_))) => {
                // Reviving a previously deleted artifact ID keeps monotonic revisions.
                ensure!(
                    (active_count as usize) < MAX_ARTIFACTS_PER_SESSION,
                    "session already has the maximum of {MAX_ARTIFACTS_PER_SESSION} active artifacts; delete unused ones first"
                );
                let next_rev = prev_rev + 1;
                tx.execute(
                    "update artifacts
                     set workspace_path = ?3, kind = ?4, format = ?5, language = ?6,
                         title = ?7, summary = ?8, status = ?9, content = ?10,
                         revision = ?11, source = ?12, updated_by_turn_id = ?13,
                         updated_at = ?14, deleted_at = null
                     where session_id = ?1 and artifact_id = ?2",
                    params![
                        &session_str,
                        &artifact_id,
                        &workspace_path,
                        &kind,
                        &format,
                        &language,
                        &title,
                        &summary,
                        &status,
                        &input.content,
                        next_rev,
                        &source,
                        &input.turn_id,
                        &now,
                    ],
                )?;
                record_revision(
                    &tx,
                    &session_str,
                    &artifact_id,
                    next_rev,
                    &title,
                    &kind,
                    format.as_deref(),
                    language.as_deref(),
                    &input.content,
                    &source,
                    change_note.as_deref().or(Some("Recreated artifact")),
                    input.turn_id.as_deref(),
                    &now,
                )?;
            }
            None => {
                ensure!(
                    (active_count as usize) < MAX_ARTIFACTS_PER_SESSION,
                    "session already has the maximum of {MAX_ARTIFACTS_PER_SESSION} active artifacts; delete unused ones first"
                );
                tx.execute(
                    "insert into artifacts (
                       session_id, artifact_id, workspace_path, kind, format, language,
                       title, summary, status, content, revision, pinned, source,
                       created_by_turn_id, updated_by_turn_id, created_at, updated_at, deleted_at
                     ) values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 1, 0, ?11, ?12, ?12, ?13, ?13, null)",
                    params![
                        &session_str,
                        &artifact_id,
                        &workspace_path,
                        &kind,
                        &format,
                        &language,
                        &title,
                        &summary,
                        &status,
                        &input.content,
                        &source,
                        &input.turn_id,
                        &now,
                    ],
                )?;
                record_revision(
                    &tx,
                    &session_str,
                    &artifact_id,
                    1,
                    &title,
                    &kind,
                    format.as_deref(),
                    language.as_deref(),
                    &input.content,
                    &source,
                    change_note.as_deref().or(Some("Initial version")),
                    input.turn_id.as_deref(),
                    &now,
                )?;
            }
        }

        tx.commit()?;
        self.get_artifact(input.session_id, &artifact_id, false)?
            .ok_or_else(|| anyhow!("created artifact could not be reloaded"))
    }

    pub fn update_artifact(&self, input: ArtifactUpdateInput) -> Result<StoredArtifact> {
        let artifact_id = normalize_artifact_id(&input.artifact_id)?;
        let session_str = input.session_id.to_string();
        let source = normalize_artifact_source(&input.source);
        let change_note =
            normalize_optional_text(input.change_note.as_deref(), MAX_ARTIFACT_CHANGE_NOTE_CHARS);

        let tx = rusqlite::Transaction::new_unchecked(
            &self.conn,
            rusqlite::TransactionBehavior::Immediate,
        )?;

        let current: StoredArtifact = tx
            .query_row(
                "select a.session_id, s.title, a.artifact_id, a.workspace_path, a.kind, a.format,
                        a.language, a.title, a.summary, a.status, a.content, a.revision, a.pinned,
                        a.source, a.created_by_turn_id, a.updated_by_turn_id, a.created_at,
                        a.updated_at, a.deleted_at
                 from artifacts a
                 left join sessions s on s.id = a.session_id
                 where a.session_id = ?1 and a.artifact_id = ?2 and a.deleted_at is null",
                params![&session_str, &artifact_id],
                artifact_from_row,
            )
            .optional()?
            .ok_or_else(|| {
                anyhow!(
                    "artifact {artifact_id:?} was not found in this chat (it may have been deleted)"
                )
            })?;

        if let Some(expected) = input.expected_revision {
            ensure!(
                current.revision == expected,
                "artifact {artifact_id:?} is at revision {} (expected {expected}); read it again with gyro_artifact_read before updating",
                current.revision
            );
        }

        let next_title = match input.title.as_deref() {
            Some(raw) => normalize_artifact_title(raw)?,
            None => current.title.clone(),
        };
        let next_summary = match input.summary {
            Some(opt) => normalize_optional_text(opt.as_deref(), MAX_ARTIFACT_SUMMARY_CHARS),
            None => current.summary.clone(),
        };
        let next_format = match input.format.as_deref() {
            Some(raw) => normalize_canvas_format(Some(raw))?,
            None => current.format.clone(),
        };
        let next_language = match input.language {
            Some(opt) => normalize_optional_text(opt.as_deref(), 40),
            None => current.language.clone(),
        };
        let next_status = match input.status.as_deref() {
            Some(raw) => normalize_artifact_status(Some(raw))?,
            None => current.status.clone(),
        };
        let next_pinned = input.pinned.unwrap_or(current.pinned);

        let next_content = match (input.content, input.old_string, input.new_string) {
            (Some(_), Some(_), _) | (Some(_), _, Some(_)) => {
                return Err(anyhow!(
                    "pass either content or oldString/newString, not both"
                ));
            }
            (Some(full), None, None) => full,
            (None, Some(old_str), Some(new_str)) => {
                apply_artifact_text_patch(&current.content, &old_str, &new_str, input.replace_all)?
            }
            (None, Some(_), None) | (None, None, Some(_)) => {
                return Err(anyhow!(
                    "both oldString and newString are required for a text patch"
                ));
            }
            (None, None, None) => current.content.clone(),
        };

        validate_artifact_content(&current.kind, &next_content)?;
        validate_canvas_format_content(next_format.as_deref(), &next_content)?;

        let content_or_meta_changed = next_content != current.content
            || next_title != current.title
            || next_format != current.format
            || next_language != current.language;
        let only_pin_or_status = !content_or_meta_changed
            && (next_pinned != current.pinned
                || next_summary != current.summary
                || next_status != current.status);

        let now = Utc::now().to_rfc3339();
        // A design turn applies several op batches. Coalescing them into the
        // revision that this turn started keeps one history entry per turn, so
        // a long design session does not burn the 50-revision cap.
        let coalesce_turn = input.coalesce_turn
            && content_or_meta_changed
            && match input.turn_id.as_deref() {
                Some(turn) => current.updated_by_turn_id.as_deref() == Some(turn),
                None => false,
            };
        let next_revision = if content_or_meta_changed && !coalesce_turn {
            current.revision + 1
        } else {
            current.revision
        };

        if content_or_meta_changed || only_pin_or_status {
            tx.execute(
                "update artifacts
                 set title = ?3, summary = ?4, format = ?5, language = ?6,
                     status = ?7, pinned = ?8, content = ?9, revision = ?10,
                     source = ?11, updated_by_turn_id = ?12, updated_at = ?13
                 where session_id = ?1 and artifact_id = ?2",
                params![
                    &session_str,
                    &artifact_id,
                    &next_title,
                    &next_summary,
                    &next_format,
                    &next_language,
                    &next_status,
                    if next_pinned { 1i64 } else { 0i64 },
                    &next_content,
                    next_revision,
                    &source,
                    input
                        .turn_id
                        .as_deref()
                        .or(current.updated_by_turn_id.as_deref()),
                    &now,
                ],
            )?;
            if content_or_meta_changed {
                record_revision(
                    &tx,
                    &session_str,
                    &artifact_id,
                    next_revision,
                    &next_title,
                    &current.kind,
                    next_format.as_deref(),
                    next_language.as_deref(),
                    &next_content,
                    &source,
                    change_note.as_deref(),
                    input.turn_id.as_deref(),
                    &now,
                )?;
            }
        }

        tx.commit()?;
        self.get_artifact(input.session_id, &artifact_id, false)?
            .ok_or_else(|| anyhow!("updated artifact could not be reloaded"))
    }

    pub fn restore_artifact_revision(
        &self,
        session_id: Uuid,
        artifact_id: &str,
        target_revision: i64,
        source: &str,
    ) -> Result<StoredArtifact> {
        let session_str = session_id.to_string();
        let artifact_id = normalize_artifact_id(artifact_id)?;
        let rev: ArtifactRevision = self
            .conn
            .query_row(
                "select session_id, artifact_id, revision, title, kind, format, language,
                        content, source, change_note, turn_id, created_at
                 from artifact_revisions
                 where session_id = ?1 and artifact_id = ?2 and revision = ?3",
                params![&session_str, &artifact_id, target_revision],
                revision_from_row,
            )
            .optional()?
            .ok_or_else(|| {
                anyhow!("revision {target_revision} of artifact {artifact_id:?} was not found")
            })?;

        self.update_artifact(ArtifactUpdateInput {
            session_id,
            artifact_id,
            title: Some(rev.title),
            summary: None,
            format: rev.format,
            language: Some(rev.language),
            status: None,
            pinned: None,
            content: Some(rev.content),
            old_string: None,
            new_string: None,
            replace_all: false,
            expected_revision: None,
            coalesce_turn: false,
            source: source.to_string(),
            turn_id: None,
            change_note: Some(format!("Restored revision v{target_revision}")),
        })
    }

    pub fn delete_artifact(
        &self,
        session_id: Uuid,
        artifact_id: &str,
        permanent: bool,
    ) -> Result<bool> {
        let artifact_id = normalize_artifact_id(artifact_id)?;
        let session_str = session_id.to_string();
        if permanent {
            let changed = self.conn.execute(
                "delete from artifacts where session_id = ?1 and artifact_id = ?2",
                params![&session_str, &artifact_id],
            )?;
            Ok(changed > 0)
        } else {
            let now = Utc::now().to_rfc3339();
            let changed = self.conn.execute(
                "update artifacts set deleted_at = ?3, updated_at = ?3
                 where session_id = ?1 and artifact_id = ?2 and deleted_at is null",
                params![&session_str, &artifact_id, &now],
            )?;
            Ok(changed > 0)
        }
    }

    pub fn restore_deleted_artifact(
        &self,
        session_id: Uuid,
        artifact_id: &str,
    ) -> Result<StoredArtifact> {
        let artifact_id = normalize_artifact_id(artifact_id)?;
        let session_str = session_id.to_string();
        let now = Utc::now().to_rfc3339();
        let changed = self.conn.execute(
            "update artifacts set deleted_at = null, updated_at = ?3
             where session_id = ?1 and artifact_id = ?2 and deleted_at is not null",
            params![&session_str, &artifact_id, &now],
        )?;
        ensure!(
            changed > 0,
            "deleted artifact {artifact_id:?} was not found"
        );
        self.get_artifact(session_id, &artifact_id, false)?
            .ok_or_else(|| anyhow!("restored artifact could not be reloaded"))
    }

    /// Persist `GYRO_ARTIFACTS:` marker items into the durable SQLite store.
    /// Supports both create/upsert and `operation: "delete"`.
    pub fn sync_marker_artifacts(
        &self,
        session_id: Uuid,
        workspace_path: &str,
        turn_id: Option<&str>,
        items: &[Value],
    ) -> Result<Vec<(String, String)>> {
        let mut applied = Vec::new();
        for item in items {
            let Some(obj) = item.as_object() else {
                continue;
            };
            let Some(id) = obj
                .get("id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            else {
                continue;
            };
            if obj.get("operation").and_then(Value::as_str) == Some("delete")
                || obj.get("kind").and_then(Value::as_str) == Some("delete")
            {
                if self.delete_artifact(session_id, id, false)? {
                    applied.push((id.to_string(), "deleted".to_string()));
                }
                continue;
            }
            let Some(kind) = obj.get("kind").and_then(Value::as_str) else {
                continue;
            };
            if kind == "completion" {
                continue;
            }
            if !crate::artifacts::ALLOWED_ARTIFACT_KINDS.contains(&kind) {
                continue;
            }
            let title = obj
                .get("title")
                .and_then(Value::as_str)
                .unwrap_or(id)
                .to_string();
            let status = obj
                .get("status")
                .and_then(Value::as_str)
                .map(ToString::to_string);
            let (format, language, content, summary) = if kind == "canvas" {
                let Some(text) = obj.get("content").and_then(Value::as_str) else {
                    continue;
                };
                (
                    obj.get("format")
                        .and_then(Value::as_str)
                        .map(ToString::to_string),
                    obj.get("language")
                        .and_then(Value::as_str)
                        .map(ToString::to_string),
                    text.to_string(),
                    obj.get("summary")
                        .and_then(Value::as_str)
                        .map(ToString::to_string),
                )
            } else {
                let serialized = serde_json::to_string(item)?;
                (
                    None,
                    None,
                    serialized,
                    obj.get("summary")
                        .or_else(|| obj.get("description"))
                        .or_else(|| obj.get("purpose"))
                        .and_then(Value::as_str)
                        .map(ToString::to_string),
                )
            };
            let existed = self.get_artifact(session_id, id, false)?.is_some();
            if self
                .create_artifact(ArtifactCreateInput {
                    session_id,
                    workspace_path: workspace_path.to_string(),
                    artifact_id: Some(id.to_string()),
                    kind: kind.to_string(),
                    format,
                    language,
                    title,
                    summary,
                    status,
                    content,
                    source: "model".to_string(),
                    turn_id: turn_id.map(ToString::to_string),
                    change_note: None,
                    upsert: true,
                })
                .is_ok()
            {
                applied.push((
                    id.to_string(),
                    if existed { "updated" } else { "created" }.to_string(),
                ));
            }
        }
        Ok(applied)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{GyroPaths, SessionOrigin};
    use tempfile::tempdir;

    fn test_store() -> (tempfile::TempDir, SessionStore, Uuid) {
        let dir = tempdir().unwrap();
        let paths = GyroPaths::from_base_dir(dir.path().to_path_buf());
        let store = SessionStore::open(paths).unwrap();
        let session = store
            .create_session("/tmp/workspace-a", SessionOrigin::Desktop, "Artifacts test")
            .unwrap();
        (dir, store, session.id)
    }

    #[test]
    fn artifact_lifecycle_revisions_patch_and_soft_delete() {
        let (_dir, store, session_id) = test_store();

        let created = store
            .create_artifact(ArtifactCreateInput {
                session_id,
                workspace_path: "/tmp/workspace-a".into(),
                artifact_id: None,
                kind: "canvas".into(),
                format: Some("markdown".into()),
                language: None,
                title: "Launch Plan!".into(),
                summary: Some("Initial draft".into()),
                status: None,
                content: "# Launch Plan\n\n- Ship v1\n- Celebrate".into(),
                source: "model".into(),
                turn_id: Some("turn-1".into()),
                change_note: None,
                upsert: false,
            })
            .unwrap();
        assert_eq!(created.artifact_id, "launch-plan");
        assert_eq!(created.revision, 1);
        assert_eq!(created.format.as_deref(), Some("markdown"));

        // Duplicate id without upsert fails with clear guidance.
        let dup = store.create_artifact(ArtifactCreateInput {
            session_id,
            workspace_path: "/tmp/workspace-a".into(),
            artifact_id: Some("launch-plan".into()),
            kind: "canvas".into(),
            format: Some("markdown".into()),
            language: None,
            title: "Launch Plan".into(),
            summary: None,
            status: None,
            content: "Other".into(),
            source: "model".into(),
            turn_id: None,
            change_note: None,
            upsert: false,
        });
        assert!(dup.is_err());

        // Surgical patch update increments revision and preserves history.
        let patched = store
            .update_artifact(ArtifactUpdateInput {
                session_id,
                artifact_id: "launch-plan".into(),
                title: None,
                summary: None,
                format: None,
                language: None,
                status: None,
                pinned: Some(true),
                content: None,
                old_string: Some("- Ship v1".into()),
                new_string: Some("- Ship v2".into()),
                replace_all: false,
                expected_revision: Some(1),
                coalesce_turn: false,
                source: "user".into(),
                turn_id: None,
                change_note: Some("Bump target version".into()),
            })
            .unwrap();
        assert_eq!(patched.revision, 2);
        assert!(patched.pinned);
        assert!(patched.content.contains("- Ship v2"));

        // Stale expected_revision is rejected.
        let stale = store.update_artifact(ArtifactUpdateInput {
            session_id,
            artifact_id: "launch-plan".into(),
            title: Some("Stale".into()),
            summary: None,
            format: None,
            language: None,
            status: None,
            pinned: None,
            content: None,
            old_string: None,
            new_string: None,
            replace_all: false,
            expected_revision: Some(1),
            coalesce_turn: false,
            source: "model".into(),
            turn_id: None,
            change_note: None,
        });
        assert!(stale.is_err());

        let revisions = store
            .list_artifact_revisions(session_id, "launch-plan")
            .unwrap();
        assert_eq!(revisions.len(), 2);
        assert_eq!(revisions[0].revision, 2);
        assert_eq!(revisions[1].revision, 1);

        // Restore revision 1 creates revision 3 non-destructively.
        let restored = store
            .restore_artifact_revision(session_id, "launch-plan", 1, "user")
            .unwrap();
        assert_eq!(restored.revision, 3);
        assert!(restored.content.contains("- Ship v1"));

        // Soft delete hides from default list, appears in only_deleted, and can be restored.
        assert!(store
            .delete_artifact(session_id, "launch-plan", false)
            .unwrap());
        assert!(store
            .get_artifact(session_id, "launch-plan", false)
            .unwrap()
            .is_none());
        let active_page = store
            .list_artifacts(&ArtifactListFilter {
                session_id: Some(session_id),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(active_page.total, 0);

        let trash_page = store
            .list_artifacts(&ArtifactListFilter {
                session_id: Some(session_id),
                only_deleted: true,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(trash_page.total, 1);

        let revived = store
            .restore_deleted_artifact(session_id, "launch-plan")
            .unwrap();
        assert!(revived.deleted_at.is_none());

        // Marker sync supports create, update, and delete.
        let synced = store
            .sync_marker_artifacts(
                session_id,
                "/tmp/workspace-a",
                Some("turn-2"),
                &[
                    serde_json::json!({
                        "id": "calc",
                        "kind": "canvas",
                        "title": "Calculator",
                        "format": "html",
                        "content": "<button>1</button>"
                    }),
                    serde_json::json!({
                        "id": "launch-plan",
                        "operation": "delete"
                    }),
                ],
            )
            .unwrap();
        assert_eq!(
            synced,
            vec![
                ("calc".into(), "created".into()),
                ("launch-plan".into(), "deleted".into())
            ]
        );
        assert!(store
            .get_artifact(session_id, "calc", false)
            .unwrap()
            .is_some());
        assert!(store
            .get_artifact(session_id, "launch-plan", false)
            .unwrap()
            .is_none());

        // Permanent delete removes row completely.
        assert!(store.delete_artifact(session_id, "calc", true).unwrap());
        assert!(store
            .get_artifact(session_id, "calc", true)
            .unwrap()
            .is_none());
    }

    #[test]
    fn design_turns_coalesce_into_one_revision_each() {
        let (_dir, store, session_id) = test_store();
        let design = |ids: &[&str]| {
            let nodes = ids
                .iter()
                .map(|id| serde_json::json!({ "id": id, "type": "frame" }))
                .collect::<Vec<_>>();
            serde_json::json!({
                "schema": "gyro.design.v1",
                "name": "Landing",
                "nodes": nodes,
            })
            .to_string()
        };
        let created = store
            .create_artifact(ArtifactCreateInput {
                session_id,
                workspace_path: "/tmp/workspace-a".into(),
                artifact_id: Some("landing".into()),
                kind: "canvas".into(),
                format: Some("design".into()),
                language: None,
                title: "Landing".into(),
                summary: None,
                status: None,
                content: design(&["hero"]),
                source: "model".into(),
                turn_id: Some("turn-1".into()),
                change_note: None,
                upsert: false,
            })
            .unwrap();
        assert_eq!(created.revision, 1);

        let update = |content: String, turn: &str, coalesce: bool| {
            store
                .update_artifact(ArtifactUpdateInput {
                    session_id,
                    artifact_id: "landing".into(),
                    title: None,
                    summary: None,
                    format: None,
                    language: None,
                    status: None,
                    pinned: None,
                    content: Some(content),
                    old_string: None,
                    new_string: None,
                    replace_all: false,
                    expected_revision: None,
                    coalesce_turn: coalesce,
                    source: "model".into(),
                    turn_id: Some(turn.to_string()),
                    change_note: Some("Canvas design op".into()),
                })
                .unwrap()
        };

        // Three op batches in turn 1 stay on revision 1.
        let same_turn = update(design(&["hero", "title"]), "turn-1", true);
        assert_eq!(same_turn.revision, 1);
        let still_same_turn = update(design(&["hero", "title", "cta"]), "turn-1", true);
        assert_eq!(still_same_turn.revision, 1);
        assert!(still_same_turn.content.contains("\"cta\""));

        // A new turn opens a new revision, and repeats inside it coalesce.
        let next_turn = update(design(&["hero", "title", "cta", "footer"]), "turn-2", true);
        assert_eq!(next_turn.revision, 2);
        let repeated = update(
            design(&["hero", "title", "cta", "footer", "note"]),
            "turn-2",
            true,
        );
        assert_eq!(repeated.revision, 2);

        // Without coalescing, every write is its own revision.
        let explicit = update(design(&["hero"]), "turn-2", false);
        assert_eq!(explicit.revision, 3);

        let revisions = store
            .list_artifact_revisions(session_id, "landing")
            .unwrap();
        assert_eq!(revisions.len(), 3);
        assert_eq!(
            revisions.iter().map(|rev| rev.revision).collect::<Vec<_>>(),
            vec![3, 2, 1]
        );
        assert!(revisions[1].content.contains("\"note\""));
        assert!(revisions[2].content.contains("\"hero\""));
    }
}

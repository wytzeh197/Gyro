//! Lossless packing for file bodies kept in SQLite.
//!
//! Plain text stays a text value when packing would not shrink it. Gzipped
//! bodies are blobs. Readers accept both, so a crash in the middle of a
//! rewrite never hides a proposal.

use anyhow::{Context, Result};
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use rusqlite::types::{ToSql, ToSqlOutput, ValueRef};
use rusqlite::{params, Connection, OptionalExtension};
use std::io::{Read, Write};

pub(super) const MAX_UNPACKED_BODY: usize = 64 * 1024 * 1024;
const MIN_PACK_BYTES: usize = 64;
const GZIP_MAGIC: [u8; 2] = [0x1f, 0x8b];

pub(super) enum PackedText {
    Text(String),
    Blob(Vec<u8>),
}

impl ToSql for PackedText {
    fn to_sql(&self) -> rusqlite::Result<ToSqlOutput<'_>> {
        match self {
            PackedText::Text(text) => Ok(ToSqlOutput::Borrowed(ValueRef::Text(text.as_bytes()))),
            PackedText::Blob(bytes) => Ok(ToSqlOutput::Borrowed(ValueRef::Blob(bytes))),
        }
    }
}

pub(super) fn pack_text(text: &str) -> PackedText {
    match pack_bytes(text.as_bytes(), super::MAX_MUTATION_PROPOSAL_CONTENT_BYTES) {
        Ok(bytes) if bytes.starts_with(&GZIP_MAGIC) => PackedText::Blob(bytes),
        _ => PackedText::Text(text.to_owned()),
    }
}

pub(super) fn pack_bytes(raw: &[u8], max: usize) -> Result<Vec<u8>> {
    if raw.len() < MIN_PACK_BYTES || raw.len() > max {
        return Ok(raw.to_vec());
    }
    let packed = gzip(raw)?;
    if packed.len() + 16 < raw.len() {
        Ok(packed)
    } else {
        Ok(raw.to_vec())
    }
}

pub(super) fn unpack_bytes(bytes: &[u8], max: usize) -> Result<Vec<u8>> {
    if bytes.starts_with(&GZIP_MAGIC) {
        gunzip_limited(bytes, max).context("unpack stored body")
    } else if bytes.len() > max {
        anyhow::bail!("stored body exceeds its {max} byte limit");
    } else {
        Ok(bytes.to_vec())
    }
}

pub(super) fn text_from_sql(value: ValueRef<'_>) -> rusqlite::Result<String> {
    let bytes = match value {
        ValueRef::Text(bytes) | ValueRef::Blob(bytes) => bytes,
        other => {
            return Err(rusqlite::Error::InvalidColumnType(
                6,
                "content".to_owned(),
                other.data_type(),
            ));
        }
    };
    let plain = if value.data_type() == rusqlite::types::Type::Blob {
        unpack_bytes(bytes, super::MAX_MUTATION_PROPOSAL_CONTENT_BYTES)
    } else {
        Ok(bytes.to_vec())
    }
    .map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(6, value.data_type(), error.into())
    })?;
    String::from_utf8(plain).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(6, value.data_type(), Box::new(error))
    })
}

/// Rewrite plain-text proposal bodies in place. Returns how many bytes the
/// stored values shed. Rows that do not shrink stay text.
pub(super) fn pack_proposal_text(conn: &Connection) -> Result<u64> {
    let mut list = conn.prepare(
        "select id from mutation_proposals
         where typeof(content) = 'text' and length(cast(content as blob)) >= ?1
         order by rowid",
    )?;
    let ids = list
        .query_map([MIN_PACK_BYTES as i64], |row| row.get::<_, String>(0))?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    drop(list);
    let mut saved = 0u64;
    let mut pending = 0u32;
    let mut tx =
        rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)?;
    for id in ids {
        let Some(content) = tx
            .query_row(
                "select content from mutation_proposals where id = ?1 and typeof(content) = 'text'",
                [&id],
                |row| row.get::<_, String>(0),
            )
            .optional()?
        else {
            continue;
        };
        let PackedText::Blob(bytes) = pack_text(&content) else {
            continue;
        };
        let before = content.len();
        tx.execute(
            "update mutation_proposals set content = ?1 where id = ?2 and typeof(content) = 'text'",
            params![bytes, id],
        )?;
        saved = saved.saturating_add(before.saturating_sub(bytes.len()) as u64);
        pending += 1;
        if pending == 32 {
            tx.commit()?;
            pending = 0;
            tx = rusqlite::Transaction::new_unchecked(
                conn,
                rusqlite::TransactionBehavior::Immediate,
            )?;
        }
    }
    tx.commit()?;
    Ok(saved)
}

fn gzip(raw: &[u8]) -> Result<Vec<u8>> {
    let mut encoder = GzEncoder::new(Vec::new(), Compression::new(6));
    encoder.write_all(raw).context("pack stored body")?;
    encoder.finish().context("finish packed body")
}

fn gunzip_limited(bytes: &[u8], max: usize) -> Result<Vec<u8>> {
    let mut decoder = GzDecoder::new(bytes);
    let mut out = Vec::new();
    let mut buf = [0u8; 8192];
    loop {
        let read = decoder.read(&mut buf).context("unpack stored body")?;
        if read == 0 {
            break;
        }
        if out.len().saturating_add(read) > max {
            anyhow::bail!("unpacked body exceeds its {max} byte limit");
        }
        out.extend_from_slice(&buf[..read]);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gzip_roundtrip_preserves_unicode() {
        let text = "café 🦀\n".repeat(80);
        let packed = pack_bytes(text.as_bytes(), MAX_UNPACKED_BODY).unwrap();
        assert!(packed.starts_with(&GZIP_MAGIC));
        assert!(packed.len() < text.len());
        let plain = unpack_bytes(&packed, MAX_UNPACKED_BODY).unwrap();
        assert_eq!(plain, text.as_bytes());
    }

    #[test]
    fn short_text_stays_plain() {
        let packed = pack_text("fn main() {}\n");
        assert!(matches!(packed, PackedText::Text(_)));
    }

    #[test]
    fn unpack_rejects_a_bomb_past_the_limit() {
        let packed = gzip(&vec![b'a'; 4096]).unwrap();
        let error = gunzip_limited(&packed, 100).unwrap_err();
        assert!(error.to_string().contains("exceeds"), "{error}");
    }

    #[test]
    fn text_and_blob_columns_decode_to_the_same_string() {
        let text = "token = 1;\n".repeat(40);
        let blob = pack_bytes(text.as_bytes(), MAX_UNPACKED_BODY).unwrap();
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("create table sample (body)").unwrap();
        conn.execute("insert into sample (body) values (?1)", [&text])
            .unwrap();
        conn.execute("insert into sample (body) values (?1)", [&blob])
            .unwrap();
        let mut stmt = conn
            .prepare("select body from sample order by rowid")
            .unwrap();
        let rows = stmt
            .query_map([], |row| text_from_sql(row.get_ref(0)?))
            .unwrap()
            .collect::<std::result::Result<Vec<_>, _>>()
            .unwrap();
        assert_eq!(rows, vec![text.clone(), text]);
    }
}

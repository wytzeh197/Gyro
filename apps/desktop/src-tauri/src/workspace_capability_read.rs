//! Workspace reads honor their advertised ranges and the serialized tool budget.
use crate::{
    app::limits::{MAX_WORKSPACE_FILE_EDIT_BYTES, MAX_WORKSPACE_SEARCH_FALLBACK_BYTES},
    capabilities::access::{capability_argument_string, capability_positive_position},
    capability_workspace_helpers::{
        encoded_text_bytes, json_escape_extra_bytes, workspace_result_byte_limit,
    },
    ide::debug::redact_json_strings,
    state::{managers::ide_evidence_snapshot, provider_run::BoundProviderCapabilityContext},
    workspace::{files::read_workspace_file_with_limit, types::WorkspaceFileContent},
};
use gyro_core::{
    efficiency::compaction::serialized_json_bytes, CapabilityId, CapabilityRequest,
    CapabilityResourceRef,
};
use serde_json::{json, Value};
use std::{
    borrow::Cow,
    collections::HashSet,
    path::Path,
    sync::{Mutex, OnceLock},
};

pub(super) fn execute(
    app: &tauri::AppHandle,
    bound: &BoundProviderCapabilityContext,
    request: &CapabilityRequest,
) -> anyhow::Result<(String, Value, Option<CapabilityResourceRef>)> {
    let arguments = &request.arguments;
    let max_bytes = workspace_result_byte_limit(arguments)?;
    let requested_path = capability_argument_string(arguments, "path")?;
    // Spill identifiers are deterministic and are not access tokens. Only the
    // host-bound session may recover copies produced in its own namespace.
    if gyro_core::efficiency::spill::is_address(requested_path) {
        let paths = gyro_core::GyroPaths::for_current_user()?;
        let _scope = gyro_core::efficiency::spill::SessionScope::start(
            &paths,
            uuid::Uuid::parse_str(&bound.session_id)?,
        );
        return read_spill(&bound.session_id, arguments, requested_path, max_bytes);
    }
    let path = gyro_core::normalize_capability_relative_path(requested_path)?;
    let workspace = bound.workspace.display().to_string();
    let editor_read = request.capability_id == CapabilityId::WorkspaceReadEditor;
    let known_hash = if editor_read {
        None
    } else {
        known_content_hash(arguments)?
    };
    let ranged = editor_read
        || request.capability_id == CapabilityId::WorkspaceReadRange
        || ["line", "endLine", "column", "endColumn"]
            .iter()
            .any(|key| arguments.get(key).is_some());
    let data = if !ranged {
        finish_workspace_read(
            read_disk_file_data(&workspace, &path)?,
            known_hash,
            max_bytes,
        )?
    } else {
        let selection_only = arguments
            .get("selectionOnly")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let context = ide_evidence_snapshot(app, bound)?;
        let (buffer, selection) = match (editor_read, selection_only) {
            (false, _) => (None, None),
            (true, true) => (
                None,
                context.selection.as_ref().filter(|selection| {
                    selection.get("path").and_then(Value::as_str) == Some(&path)
                        && selection.get("text").and_then(Value::as_str).is_some()
                }),
            ),
            (true, false) => (
                context
                    .buffers
                    .iter()
                    .find(|buffer| buffer.get("path").and_then(Value::as_str) == Some(&path)),
                None,
            ),
        };
        let disk_file;
        let (content, hash, disk_hash, dirty, source) = if editor_read && selection_only {
            let selection = selection.ok_or_else(|| {
                anyhow::anyhow!("No text selection is available for this editor file")
            })?;
            if selection["truncated"].as_bool().unwrap_or(false) {
                anyhow::bail!(
                    "Editor selection exceeds the live-text limit; select a smaller range"
                );
            }
            (
                selection["text"].as_str().unwrap(),
                selection["contentHash"].clone(),
                Value::Null,
                true,
                "editor-selection",
            )
        } else if let Some(buffer) = buffer {
            let held = held_editor_text(buffer)?;
            (
                held.content,
                held.hash,
                held.disk_hash,
                held.dirty,
                "editor-buffer",
            )
        } else if editor_read {
            anyhow::bail!(
                "No live editor buffer is available for this file. Nothing was read. Read the saved file with gyro_workspace_read, or open the file in the editor and retry gyro_workspace_read_editor."
            );
        } else {
            disk_file = read_range_source(&workspace, &path)?;
            (
                disk_file.content.as_str(),
                json!(disk_file.content_hash),
                Value::Null,
                false,
                "disk",
            )
        };
        let unchanged = same_content_hash(known_hash, hash.as_str());
        // A range can start inside a secret. Mask the complete source before
        // selecting text, preserving the positions of every character.
        let masked = if unchanged {
            // The verification reply only needs to validate the positions.
            Cow::Borrowed(content)
        } else if let Some(version) = hash.as_str().filter(|_| !editor_read) {
            mask_disk_read(content, version)
        } else {
            gyro_core::security::redact_secrets_preserving_positions_cow(content)
        };
        let (mut data, selected) = select_masked_range(content, &masked, arguments)?;
        data["path"] = json!(path);
        data["source"] = json!(source);
        data["dirty"] = json!(dirty);
        data["contentHash"] = hash;
        data["diskHash"] = disk_hash;
        data["contextRevision"] = json!(context.revision);
        if editor_read && !selection_only {
            data["documentVersion"] = buffer
                .and_then(|item| item.get("documentVersion"))
                .cloned()
                .unwrap_or(Value::Null);
        }
        if unchanged {
            finish_workspace_read(data, known_hash, max_bytes)?
        } else {
            bound_read_text(data, Cow::Borrowed(selected), max_bytes)?
        }
    };
    let summary = if data["unchanged"] == true {
        format!("Verified {path} is unchanged; reused previously read evidence")
    } else if editor_read {
        format!("Read live editor text for {path}")
    } else if ranged {
        format!("Read {path}:{}-{}", data["line"], data["endLine"])
    } else {
        format!("Read {path}")
    };
    let resource = CapabilityResourceRef {
        id: format!("workspace:{}:{}", request.context.session_id, path),
        kind: if ranged { "ide" } else { "workspace" }.into(),
        label: path,
    };
    Ok((summary, data, Some(resource)))
}

/// Mark a complete, budgeted page only after the broker has bounded its data.
/// Recovery reads already have their own paging contract.
pub(super) fn exact_model_page(id: CapabilityId, arguments: &Value, data: &Value) -> bool {
    use gyro_core::efficiency::spill::{FRESH_READ_DEFAULT_BYTES, FRESH_READ_MAX_BYTES};

    matches!(
        id,
        CapabilityId::WorkspaceRead
            | CapabilityId::WorkspaceReadRange
            | CapabilityId::WorkspaceReadEditor
    ) && data["source"] != "spill"
        && arguments["maxBytes"]
            .as_u64()
            .is_some_and(|bytes| bytes <= FRESH_READ_MAX_BYTES as u64)
        && data["content"]
            .as_str()
            .is_some_and(|content| content.len() > FRESH_READ_DEFAULT_BYTES)
}

/// A tool window is bounded tighter than the tool budget itself: the address exists because the
/// value was too expensive to carry, so a single read must not reintroduce it wholesale.
const SPILL_TOOL_WINDOW: usize = 64 * 1024;

/// Headroom for the address, window numbers, and JSON keys. The content uses
/// the remaining encoded byte budget.
const SPILL_RESULT_OVERHEAD: usize = 512;

/// Read one window of a retired copy.
///
/// The enclosing entry point binds the verified session before reading. A
/// different session's copy, a swept copy, and an old unscoped copy are all
/// unavailable; knowing the address never bypasses this ownership boundary.
fn read_spill(
    session_id: &str,
    arguments: &Value,
    address: &str,
    max_bytes: usize,
) -> anyhow::Result<(String, Value, Option<CapabilityResourceRef>)> {
    let offset = arguments.get("offset").and_then(Value::as_u64).unwrap_or(0) as usize;
    let content_budget = max_bytes.saturating_sub(SPILL_RESULT_OVERHEAD).max(1);
    let limit = content_budget.min(SPILL_TOOL_WINDOW);
    let Some(mut window) =
        gyro_core::efficiency::spill::read_scoped_window(address, offset, limit)?
    else {
        anyhow::bail!(
            "{address} is not a copy this session can read: it was swept, or never written"
        );
    };
    fit_spill_text_to_json_budget(&mut window.text, content_budget);
    let (summary, data) = spill_payload(&window);
    let resource = CapabilityResourceRef {
        id: format!("spill:{session_id}:{address}"),
        kind: "spill".into(),
        label: window.address.clone(),
    };
    Ok((summary, data, Some(resource)))
}

/// Fit the UTF-8 text inside an encoded JSON string, excluding its two quotes.
fn fit_spill_text_to_json_budget(text: &mut String, mut remaining: usize) {
    if text.len().saturating_mul(6) <= remaining {
        return;
    }
    let mut end = text
        .bytes()
        .take_while(|&byte| {
            let encoded = 1 + json_escape_extra_bytes(byte);
            let Some(next) = remaining.checked_sub(encoded) else {
                return false;
            };
            remaining = next;
            true
        })
        .count();
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text.truncate(end);
}

/// The window as the tool reports it. The numbers are the ones the CLI prints, so a reader can
/// copy the next offset from either surface without doing arithmetic.
fn spill_payload(window: &gyro_core::efficiency::spill::SpillRead) -> (String, Value) {
    let end = window.offset + window.text.len();
    let next = window.next_offset();
    let summary = match next {
        Some(next) => format!(
            "Read {} bytes {end} of {} · next offset={next}",
            window.address, window.total_bytes
        ),
        None => format!(
            "Read {} bytes {end} of {} (complete)",
            window.address, window.total_bytes
        ),
    };
    let data = json!({
        "address": window.address,
        "offset": window.offset,
        "bytes": window.text.len(),
        "totalBytes": window.total_bytes,
        "truncated": window.truncated(),
        "nextOffset": next,
        "content": window.text,
        "source": "spill",
        "historical": true,
        "note": "Retained evidence from an earlier execution, not current workspace state. Never repeat an action merely to recover its output.",
    });
    (summary, data)
}

#[cfg(test)]
mod spill_read_tests {
    use super::*;
    use gyro_core::efficiency::spill::SpillRead;

    fn window(offset: usize, text: &str, total_bytes: usize) -> SpillRead {
        SpillRead {
            address: "spill://cap/tool/deadbeef00000000".to_owned(),
            text: text.to_owned(),
            offset,
            total_bytes,
        }
    }

    #[test]
    fn spill_addresses_route_and_paths_do_not() {
        assert!(gyro_core::efficiency::spill::is_address(
            "spill://cap/tool/deadbeef00000000"
        ));
        assert!(!gyro_core::efficiency::spill::is_address("src/lib.rs"));
        assert!(!gyro_core::efficiency::spill::is_address("./spill/x"));
    }

    #[test]
    fn a_partial_window_names_the_next_offset() {
        let (summary, data) = spill_payload(&window(0, &"a".repeat(40), 100));
        assert!(summary.contains("bytes 40 of 100"), "{summary}");
        assert!(summary.contains("next offset=40"), "{summary}");
        assert_eq!(data["nextOffset"], json!(40));
        assert_eq!(data["truncated"], json!(true));
        assert_eq!(data["bytes"], json!(40));
        assert_eq!(data["source"], json!("spill"));
        assert_eq!(data["offset"], json!(0));
    }

    #[test]
    fn the_last_window_says_so_instead_of_naming_a_next_one() {
        let (summary, data) = spill_payload(&window(90, "0123456789", 100));
        assert!(summary.contains("bytes 100 of 100"), "{summary}");
        assert!(summary.contains("complete"), "{summary}");
        assert_eq!(data["nextOffset"], Value::Null);
        assert_eq!(data["truncated"], json!(false));
    }

    #[test]
    fn recovered_spill_pages_fit_the_encoded_budget_and_join_without_gaps() {
        use gyro_core::efficiency::spill::{self, SessionScope};
        let directory = tempfile::tempdir().unwrap();
        let paths = gyro_core::GyroPaths::from_base_dir(directory.path().join("Gyro"));
        let session = uuid::Uuid::new_v4();
        let _scope = SessionScope::start(&paths, session);
        let text = "\0\u{001f}\u{0008}\r\n\t\\\"é🦀".repeat(5_000);
        let address = spill::address("workspace-search", "result-data", &text);
        assert!(spill::persist(&address, &text));

        for budget in [
            1024,
            16 * 1024,
            gyro_core::capabilities::MAX_CAPABILITY_RESULT_BYTES,
        ] {
            let raw_page_limit = (budget - SPILL_RESULT_OVERHEAD).min(SPILL_TOOL_WINDOW);
            let raw = spill::read_scoped_window(&address, 0, raw_page_limit)
                .unwrap()
                .unwrap();
            assert!(serde_json::to_vec(&spill_payload(&raw).1).unwrap().len() > budget);

            let mut recovered = String::new();
            loop {
                let (_, page, _) = read_spill(
                    &session.to_string(),
                    &json!({"offset":recovered.len()}),
                    &address,
                    budget,
                )
                .unwrap();
                assert!(serde_json::to_vec(&page).unwrap().len() <= budget);
                assert_eq!(page["offset"], recovered.len());
                let body = page["content"].as_str().unwrap();
                assert!(!body.is_empty());
                recovered.push_str(body);
                if page["truncated"] == false {
                    assert!(page["nextOffset"].is_null());
                    break;
                }
                assert_eq!(page["nextOffset"], recovered.len());
                assert!(recovered.len() < text.len());
            }
            assert_eq!(recovered, text);
        }
    }

    #[test]
    fn retired_field_pages_keep_text_budget_and_continuation() {
        use gyro_core::efficiency::spill::{self, SessionScope};

        let directory = tempfile::tempdir().unwrap();
        let paths = gyro_core::GyroPaths::from_base_dir(directory.path().join("data"));
        let session = uuid::Uuid::new_v4();
        let _scope = SessionScope::start(&paths, session);
        let text = "\0\u{001f}\r\n\"🦀é".repeat(244);
        let snapshot = json!({"content":text,"contentHash":"owned source"}).to_string();
        let address = spill::address("workspace-read", "result-data", &snapshot);
        assert!(spill::persist(&address, &snapshot));
        let field = format!("{address}#content");
        let mut returned = String::new();
        loop {
            let (_, page, _) = read_spill(
                &session.to_string(),
                &json!({"offset":returned.len()}),
                &field,
                1024,
            )
            .unwrap();
            assert!(serde_json::to_vec(&page).unwrap().len() <= 1024);
            assert_eq!(page["address"], field);
            assert_eq!(page["offset"], returned.len());
            assert_eq!(page["totalBytes"], text.len());
            let body = page["content"].as_str().unwrap();
            assert!(!body.is_empty());
            returned.push_str(body);
            if page["truncated"] == false {
                break;
            }
            assert_eq!(page["nextOffset"], returned.len());
        }
        assert_eq!(returned, text);
    }

    #[test]
    fn fresh_reads_use_the_same_bounded_window_on_api_and_mcp() {
        use gyro_core::{CapabilityResponse, CapabilityResult, GyroPaths};
        let temp = tempfile::tempdir().unwrap();
        let paths = GyroPaths::from_base_dir(temp.path().join("Gyro"));
        let _scope =
            gyro_core::efficiency::spill::SessionScope::start(&paths, uuid::Uuid::new_v4());
        for id in [
            CapabilityId::WorkspaceRead,
            CapabilityId::WorkspaceReadRange,
            CapabilityId::WorkspaceReadEditor,
        ] {
            for lines in [500, 2000] {
                let text = "fn line() {}\n".repeat(lines);
                let data = json!({"path":"source.rs", "source":"disk", "contentHash":"version",
                    "line":1, "endLine":lines, "content":text});
                let response = CapabilityResponse::completed(
                    "test",
                    CapabilityResult {
                        call_id: uuid::Uuid::new_v4(),
                        capability_id: id,
                        summary: "Read source".into(),
                        data,
                        resource: None,
                    },
                );
                let api: Value = serde_json::from_str(
                    &gyro_core::provider_runtime::tool_batch::model_response_text(&response)
                        .unwrap(),
                )
                .unwrap();
                let mcp = crate::capabilities::mcp_server::capability_mcp_response(
                    &paths, response, false,
                )
                .unwrap();
                let native: Value =
                    serde_json::from_str(mcp["content"][0]["text"].as_str().unwrap()).unwrap();
                for actual in [&api["result"]["data"], &native["data"]] {
                    let content = actual["content"].as_str().unwrap();
                    if lines == 500 {
                        assert!(content == text, "{id:?} fragmented a 6.5KB fresh read");
                    } else {
                        assert!(content.contains("spill://") && content.len() <= 8192);
                    }
                    assert_eq!(actual["contentHash"], "version");
                    assert_eq!(actual["endLine"], lines);
                }
            }
        }
    }

    #[test]
    fn explicit_workspace_pages_reach_api_and_mcp_with_contiguous_text() {
        use gyro_core::{CapabilityResponse, CapabilityResult, GyroPaths};

        let temp = tempfile::tempdir().unwrap();
        let paths = GyroPaths::from_base_dir(temp.path().join("Gyro"));
        let _scope =
            gyro_core::efficiency::spill::SessionScope::start(&paths, uuid::Uuid::new_v4());
        let prefix = "fn example() { \"🧪\" }\n".repeat(260);
        let target = "const WANTED_RESULT: &str = \"amber-falcon\";\n";
        let text = format!("{prefix}{target}{}", prefix.repeat(4));
        let arguments = json!({"maxBytes": 12 * 1024});
        let budget = workspace_result_byte_limit(&arguments).unwrap();
        let metadata = json!({
            "path":"source.rs","source":"disk","line":1,"column":1,"contentHash":"fixture",
        });
        let page = bound_read_text(metadata, Cow::Borrowed(&text), budget).unwrap();
        assert!(serialized_json_bytes(&page).unwrap() <= budget);
        assert_eq!(page["truncated"], true);
        let body = page["content"].as_str().unwrap();
        assert!(body.contains(target));
        assert!(text.starts_with(body));

        for id in [
            CapabilityId::WorkspaceRead,
            CapabilityId::WorkspaceReadRange,
            CapabilityId::WorkspaceReadEditor,
        ] {
            let baseline = CapabilityResponse::completed(
                "test",
                CapabilityResult {
                    call_id: uuid::Uuid::new_v4(),
                    capability_id: id,
                    summary: "Read source.rs".into(),
                    data: page.clone(),
                    resource: None,
                },
            );
            let ordinary: Value = serde_json::from_str(
                &gyro_core::provider_runtime::tool_batch::model_response_text(&baseline).unwrap(),
            )
            .unwrap();
            let preview = ordinary["result"]["data"]["content"].as_str().unwrap();
            assert!(!preview.contains(target));
            assert!(preview.contains("spill://"));
            for args in [
                json!({}),
                json!({"maxBytes":null}),
                json!({"maxBytes":20000}),
            ] {
                assert!(!exact_model_page(id, &args, &page));
            }

            let mut response = baseline;
            response.exact_workspace_page = exact_model_page(id, &arguments, &page);
            assert!(response.exact_workspace_page);
            // MCP receives the broker reply over IPC. Old replies without the
            // optional flag use the default preview, as in the baseline above.
            let copy: CapabilityResponse =
                serde_json::from_slice(&serde_json::to_vec(&response).unwrap()).unwrap();
            let api: Value = serde_json::from_str(
                &gyro_core::provider_runtime::tool_batch::model_response_text(&copy).unwrap(),
            )
            .unwrap();
            let mcp = crate::capabilities::mcp_server::capability_mcp_response(&paths, copy, false)
                .unwrap();
            let native: Value =
                serde_json::from_str(mcp["content"][0]["text"].as_str().unwrap()).unwrap();
            assert_eq!(api["result"]["data"], page);
            assert_eq!(native["data"], page);
            assert!(api.get("exactWorkspacePage").is_none());
            assert!(native.get("exactWorkspacePage").is_none());
        }
    }

    #[test]
    fn recovered_windows_stay_exact_through_api_and_mcp_serializers() {
        use gyro_core::{CapabilityResponse, CapabilityResult, GyroPaths};
        let paths = GyroPaths::from_base_dir(std::env::temp_dir().join("gyro-spill-wire-test"));
        let text = format!(
            "{}MIDDLE MUST SURVIVE{}",
            "α".repeat(2200),
            "β".repeat(2200)
        );
        for id in [
            CapabilityId::WorkspaceRead,
            CapabilityId::WorkspaceReadRange,
            CapabilityId::WorkspaceReadEditor,
        ] {
            for offset in [0, 1234] {
                let (summary, data) =
                    spill_payload(&window(offset, &text, offset + text.len() + 321));
                let response = CapabilityResponse::completed(
                    "test",
                    CapabilityResult {
                        call_id: uuid::Uuid::new_v4(),
                        capability_id: id,
                        summary,
                        data: data.clone(),
                        resource: None,
                    },
                );
                let api: Value = serde_json::from_str(
                    &gyro_core::provider_runtime::tool_batch::model_response_text(&response)
                        .unwrap(),
                )
                .unwrap();
                let mcp = crate::capabilities::mcp_server::capability_mcp_response(
                    &paths, response, false,
                )
                .unwrap();
                let native: Value =
                    serde_json::from_str(mcp["content"][0]["text"].as_str().unwrap()).unwrap();
                for (route, actual) in [("api", &api["result"]["data"]), ("mcp", &native["data"])] {
                    assert!(
                        actual == &data,
                        "{id:?} {route} re-spilled an explicitly recovered window"
                    );
                    assert_eq!(actual["bytes"], text.len());
                    assert_eq!(actual["nextOffset"], offset + text.len());
                }
            }
        }
    }

    #[test]
    fn an_address_with_no_copy_reports_absence_not_a_workspace_miss() {
        let temp = tempfile::tempdir().unwrap();
        let paths = gyro_core::GyroPaths::from_base_dir(temp.path().join("Gyro"));
        let _scope =
            gyro_core::efficiency::spill::SessionScope::start(&paths, uuid::Uuid::new_v4());
        let error = read_spill(
            "session",
            &json!({ "path": "spill://cap/tool/0000000000000000" }),
            "spill://cap/tool/0000000000000000",
            8192,
        )
        .err()
        .expect("no copy was ever written at this address");
        assert!(error.to_string().contains("never written"), "{error}");
    }

    #[test]
    fn api_and_native_spills_can_only_be_recovered_by_the_bound_session() {
        use gyro_core::efficiency::spill::{self, SessionScope};
        use gyro_core::{CapabilityResponse, CapabilityResult, GyroPaths};
        let temp = tempfile::tempdir().unwrap();
        let paths = GyroPaths::from_base_dir(temp.path().join("Gyro"));
        let owner = uuid::Uuid::new_v4();
        let other = uuid::Uuid::new_v4();
        let id = CapabilityId::WorkspaceRead;
        let text = "private source evidence\n".repeat(1500);
        let address = spill::address(id.as_str(), id.provider_tool_name(), &text);
        {
            let _scope = SessionScope::start(&paths, owner);
            let response = CapabilityResponse::completed(
                "test",
                CapabilityResult {
                    call_id: uuid::Uuid::new_v4(),
                    capability_id: id,
                    summary: "Read source".into(),
                    data: json!({"content":text, "path":"source.rs", "source":"disk"}),
                    resource: None,
                },
            );
            let api =
                gyro_core::provider_runtime::tool_batch::model_response_text(&response).unwrap();
            let native =
                crate::capabilities::mcp_server::capability_mcp_response(&paths, response, false)
                    .unwrap();
            assert!(api.contains(&address));
            assert!(native["content"][0]["text"]
                .as_str()
                .unwrap()
                .contains(&address));
            let (_, recovered, _) =
                read_spill(&owner.to_string(), &json!({}), &address, 8192).unwrap();
            assert!(text.starts_with(recovered["content"].as_str().unwrap()));
            assert!(!recovered["content"].as_str().unwrap().is_empty());
        }
        let _scope = SessionScope::start(&paths, other);
        assert!(read_spill(&other.to_string(), &json!({}), &address, 8192).is_err());
    }
}

fn known_content_hash(arguments: &Value) -> anyhow::Result<Option<&str>> {
    arguments
        .get("knownContentHash")
        .map(|value| {
            value
                .as_str()
                .filter(|hash| {
                    hash.len() == 64 && hash.bytes().all(|byte| byte.is_ascii_hexdigit())
                })
                .ok_or_else(|| {
                    anyhow::anyhow!("knownContentHash must be a SHA-256 hash from a previous read")
                })
        })
        .transpose()
}

fn same_content_hash(known: Option<&str>, observed: Option<&str>) -> bool {
    known
        .zip(observed)
        .is_some_and(|(known, observed)| known.eq_ignore_ascii_case(observed))
}

fn finish_workspace_read(
    mut data: Value,
    known_hash: Option<&str>,
    max_bytes: usize,
) -> anyhow::Result<Value> {
    if !same_content_hash(known_hash, data["contentHash"].as_str()) {
        return bound_read_result(data, max_bytes);
    }
    // The whole-file hash came from the current read. Return verification of
    // that version without formatting, masking, or paging the discarded text.
    if let Some(object) = data.as_object_mut() {
        object.remove("content");
        object.remove("nextLine");
        object.remove("nextColumn");
    }
    data["unchanged"] = json!(true);
    data["contentOmitted"] = json!(true);
    let data = redact_json_strings(data);
    anyhow::ensure!(
        serialized_json_bytes(&data)? <= max_bytes,
        "Workspace read metadata exceeds maxBytes; increase the byte budget"
    );
    Ok(data)
}

/// Text the bridge is actually holding for one open buffer.
///
/// Complete unsaved text is disclosed. A clean buffer with no copied text is
/// not live editor text. A dirty buffer that did not fit in the evidence
/// snapshot is refused rather than returned as a prefix.
#[derive(Debug)]
pub(super) struct HeldEditorText<'a> {
    pub content: &'a str,
    pub hash: Value,
    pub disk_hash: Value,
    pub dirty: bool,
}

pub(super) fn held_editor_text(buffer: &Value) -> anyhow::Result<HeldEditorText<'_>> {
    if buffer["truncated"].as_bool().unwrap_or(false) {
        anyhow::bail!(
            "Editor buffer exceeds the live-text limit; select a smaller range and use selectionOnly"
        );
    }
    let dirty = buffer["dirty"].as_bool().unwrap_or(false);
    if let Some(content) = buffer.get("content").and_then(Value::as_str) {
        return Ok(HeldEditorText {
            content,
            hash: buffer["contentHash"].clone(),
            disk_hash: buffer["diskHash"].clone(),
            dirty,
        });
    }
    if dirty {
        anyhow::bail!(
            "Unsaved editor text did not fit in the workspace evidence budget; save the file or read the selection with selectionOnly"
        );
    }
    anyhow::bail!(
        "This open file has no unsaved editor text; read it with gyro_workspace_read_range"
    );
}

/// Keep missing-path recovery separate from permission, confinement and content
/// failures. Never retry under another directory or turn a failed read into a
/// create: the next model call must choose and authorize the correct path.
fn missing_path_guidance(workspace: &str, path: &str, error: anyhow::Error) -> anyhow::Error {
    if error.chain().any(|cause| {
        cause
            .downcast_ref::<std::io::Error>()
            .is_some_and(|error| error.kind() == std::io::ErrorKind::NotFound)
    }) {
        error.context(format!(
            "Workspace file {path:?} was not found. {}",
            crate::capability_workspace_helpers::workspace_path_recovery(
                Path::new(workspace),
                path
            )
        ))
    } else {
        error
    }
}

fn read_disk_file_data(workspace: &str, path: &str) -> anyhow::Result<Value> {
    // Guarded edits accept a complete-file hash. Reading through the edit
    // limit avoids advertising a preview hash as the hash of a larger file.
    let file = read_workspace_file_with_limit(workspace, path, MAX_WORKSPACE_FILE_EDIT_BYTES)
        .map_err(|error| missing_path_guidance(workspace, path, error))?;
    let candidate =
        gyro_core::security::assert_path_inside_workspace(Path::new(workspace), Path::new(path))?;
    let modified_at = candidate
        .metadata()
        .and_then(|m| m.modified())
        .ok()
        .map(chrono::DateTime::<chrono::Utc>::from)
        .map(|v| v.to_rfc3339());
    let mut data = json!({"path": file.path, "content": null, "truncated": file.truncated,
        "sizeBytes": file.size_bytes,
        "contentHash": if file.truncated { None } else { Some(file.content_hash) },
        "modifiedAt": modified_at, "line": 1, "column": 1});
    data["content"] = Value::String(file.content);
    Ok(data)
}

fn read_range_source(workspace: &str, path: &str) -> anyhow::Result<WorkspaceFileContent> {
    // Ranges must not be selected from the 256 KiB UI preview: later lines
    // would silently look like EOF. Bound input with the existing search budget.
    let file = read_workspace_file_with_limit(
        workspace,
        path,
        MAX_WORKSPACE_SEARCH_FALLBACK_BYTES as usize,
    )
    .map_err(|error| missing_path_guidance(workspace, path, error))?;
    if file.truncated {
        anyhow::bail!("File exceeds the workspace range scan limit; use a targeted terminal read");
    }
    Ok(file)
}

#[cfg(test)]
fn select_range(content: &str, arguments: &Value) -> anyhow::Result<Value> {
    let (mut data, text) = select_range_span(content, arguments)?;
    data["content"] = Value::String(text.to_owned());
    Ok(data)
}

fn select_range_span<'a>(content: &'a str, arguments: &Value) -> anyhow::Result<(Value, &'a str)> {
    let line = capability_positive_position(arguments, "line")?.unwrap_or(1);
    let requested_end =
        capability_positive_position(arguments, "endLine")?.unwrap_or(line.saturating_add(199));
    let column = capability_positive_position(arguments, "column")?.unwrap_or(1);
    let end_column = capability_positive_position(arguments, "endColumn")?;
    if requested_end < line {
        anyhow::bail!(
            "Workspace range endLine must not precede line. Nothing was read. Pass an endLine at or after line."
        );
    }
    if requested_end == line && end_column.is_some_and(|end| end < column) {
        anyhow::bail!(
            "Workspace range endColumn must not precede column. Nothing was read. Pass an endColumn at or after column."
        );
    }
    // Copy at most 2,000 lines. A longer ask is the next page, not a failed read:
    // the serialized budget cannot return more, and the continuation covers it.
    let end = requested_end.min(line.saturating_add(1_999));
    let line_limited = end < requested_end;
    let mut actual_end = 0;
    let mut span = 0..0;
    let mut offset = 0;
    let mut omitted_a_line = false;
    // Stop at the first line past the window so a range near the top of a large
    // file does not walk its tail. One extra line tells a clamped window from EOF.
    for (index, source) in content.split('\n').enumerate() {
        let number = index as u64 + 1;
        if number > end {
            omitted_a_line = true;
            break;
        }
        actual_end = number;
        if number >= line {
            if number == line {
                span.start = offset + utf16_offset(source, (column - 1) as usize)?;
            }
            // endColumn applies to the requested end line. A clamped window keeps
            // its last line whole so the next page starts at the omitted line.
            let stop = if number == requested_end {
                end_column.map(|c| (c - 1) as usize)
            } else {
                None
            };
            let stop = stop
                .map(|column| utf16_offset(source, column))
                .transpose()?
                .unwrap_or(source.len());
            span.end = offset + stop;
        }
        offset += source.len() + 1;
    }
    Ok((
        json!({"line": line, "startLine": line, "endLine": actual_end, "column": column,
            "truncated": line_limited && omitted_a_line}),
        &content[span],
    ))
}

fn select_masked_range<'a>(
    content: &str,
    masked: &'a str,
    arguments: &Value,
) -> anyhow::Result<(Value, &'a str)> {
    let (mut data, text) = select_range_span(masked, arguments)?;
    if masked != content {
        data["redacted"] = json!(true);
    }
    Ok((data, text))
}

fn mask_disk_read<'a>(content: &'a str, verified_hash: &str) -> Cow<'a, str> {
    const MIN_CACHED_READ_BYTES: usize = 8 * 1024;
    const MAX_CACHED_VERSIONS: usize = 256;
    static SCANNED_VERSIONS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    if content.len() < MIN_CACHED_READ_BYTES {
        return gyro_core::security::redact_secrets_preserving_positions_cow(content);
    }
    // The hash is computed from the complete bytes just read from disk. A
    // cache hit skips rescanning those bytes, never the disk read itself.
    // Store only hashes of files whose scan left the text unchanged.
    let versions = SCANNED_VERSIONS.get_or_init(Mutex::default);
    if versions
        .lock()
        .is_ok_and(|versions| versions.contains(verified_hash))
    {
        return Cow::Borrowed(content);
    }
    let masked = gyro_core::security::redact_secrets_preserving_positions_cow(content);
    if masked.as_ref() == content {
        if let Ok(mut versions) = versions.lock() {
            if versions.len() >= MAX_CACHED_VERSIONS {
                versions.clear();
            }
            versions.insert(verified_hash.to_owned());
        }
        Cow::Borrowed(content)
    } else {
        masked
    }
}

// All editor, LSP and search positions are 1-based UTF-16 columns. Reject a
// position within a surrogate pair so neither a read nor continuation drops it.
fn utf16_offset(line: &str, column: usize) -> anyhow::Result<usize> {
    let mut units = 0;
    for (offset, character) in line.char_indices() {
        if units == column {
            return Ok(offset);
        }
        units += character.len_utf16();
        if units > column {
            anyhow::bail!(
                "Workspace column must not split a UTF-16 surrogate pair. Nothing was read. Move the column to the start of the character and retry."
            );
        }
    }
    Ok(line.len())
}

fn continuation(content: &str, line: u64, column: u64) -> (u64, u64) {
    let newlines = content.bytes().filter(|b| *b == b'\n').count() as u64;
    if newlines == 0 {
        (line, column + content.encode_utf16().count() as u64)
    } else {
        (
            line + newlines,
            content
                .rsplit('\n')
                .next()
                .unwrap_or("")
                .encode_utf16()
                .count() as u64
                + 1,
        )
    }
}

#[derive(Clone, Copy)]
struct ReadPrefix {
    encoded_bytes: usize,
    line: u64,
    column: u64,
}

/// Fit text plus the UTF-16 continuation numbers into the remaining budget.
/// The budget already accounts for one digit per continuation number.
fn longest_read_prefix(
    content: &str,
    encoded_bytes: usize,
    start: ReadPrefix,
    budget: usize,
) -> Option<(usize, ReadPrefix)> {
    // Find a prefix that fits even with the longest possible continuation.
    // Walking back from the capped text usually visits only the metadata's
    // worth of bytes. Finish forward without indexing every UTF-8 boundary.
    const EXTRA_COORDINATE_DIGITS: usize = 2 * u64::MAX.ilog10() as usize;
    let guaranteed = budget.saturating_sub(EXTRA_COORDINATE_DIGITS);
    let mut end = content.len();
    let mut used = encoded_bytes;
    while used > guaranteed || !content.is_char_boundary(end) {
        end -= 1;
        used -= 1 + json_escape_extra_bytes(content.as_bytes()[end]);
    }

    let (line, column) = continuation(&content[..end], start.line, start.column);
    let mut prefix = ReadPrefix {
        encoded_bytes: used,
        line,
        column,
    };
    let fits = |prefix: ReadPrefix| {
        prefix.encoded_bytes
            + prefix.line.checked_ilog10().unwrap_or(0) as usize
            + prefix.column.checked_ilog10().unwrap_or(0) as usize
            <= budget
    };
    let mut best = fits(prefix).then_some((end, prefix));
    for (offset, character) in content[end..].char_indices() {
        prefix.encoded_bytes += character.len_utf8()
            + if character.is_ascii() {
                json_escape_extra_bytes(character as u8)
            } else {
                0
            };
        if prefix.encoded_bytes > budget {
            break;
        }
        if character == '\n' {
            prefix.line += 1;
            prefix.column = 1;
        } else {
            prefix.column += character.len_utf16() as u64;
        }
        // A newline can shrink the metadata as the column resets. A
        // non-fitting prefix does not rule out the next character.
        if fits(prefix) {
            best = Some((end + offset + character.len_utf8(), prefix));
        }
    }
    best
}

fn bound_read_result(mut data: Value, max_bytes: usize) -> anyhow::Result<Value> {
    let raw = data
        .as_object_mut()
        .and_then(|object| object.remove("content"))
        .and_then(|value| match value {
            Value::String(text) => Some(text),
            _ => None,
        })
        .unwrap_or_default();
    bound_read_text(data, Cow::Owned(raw), max_bytes)
}

fn bound_read_text(mut data: Value, raw: Cow<'_, str>, max_bytes: usize) -> anyhow::Result<Value> {
    // A shorter redaction marker would shift continuation columns and can
    // skip source characters on the next chunk. Mask while preserving positions
    // and redact the remaining metadata separately.
    let masked = gyro_core::security::redact_secrets_preserving_positions_cow(&raw);
    data = redact_json_strings(data);
    if masked.as_ref() != raw.as_ref() {
        data["redacted"] = json!(true);
    }
    let full = masked.as_ref();
    let full_len = full.len();
    // The serialized payload is never smaller than its text, so text past the
    // result budget can never fit. Cutting it first keeps the boundary search
    // below from indexing every character of a 64 MB minified line.
    let mut cap = full_len.min(max_bytes);
    while !full.is_char_boundary(cap) {
        cap -= 1;
    }
    let content = &full[..cap];
    let already_truncated = data["truncated"].as_bool().unwrap_or(false);
    let empty = ReadPrefix {
        encoded_bytes: 0,
        line: data["line"].as_u64().unwrap_or(1),
        column: data["column"].as_u64().unwrap_or(1),
    };
    data["content"] = Value::String(String::new());
    let encoded_bytes = encoded_text_bytes(content);
    // Cutting the raw text to maxBytes leaves at most three spare bytes for
    // UTF-8 alignment. A capped prefix always needs a second cut for metadata.
    if cap == full_len {
        data["truncated"] = json!(already_truncated);
        if already_truncated {
            let (line, column) = continuation(content, empty.line, empty.column);
            data["nextLine"] = json!(line);
            data["nextColumn"] = json!(column);
        }
        if serialized_json_bytes(&data)? + encoded_bytes <= max_bytes {
            data["content"] = Value::String(match masked {
                Cow::Borrowed(_) => raw.into_owned(),
                Cow::Owned(text) => text,
            });
            return Ok(data);
        }
    }
    // Size the truncated metadata once, using one-digit placeholders. The
    // omitted text and any extra coordinate digits share the remaining cap.
    data["truncated"] = json!(true);
    data["nextLine"] = json!(0);
    data["nextColumn"] = json!(0);
    let metadata = serialized_json_bytes(&data)?;
    let Some((end, prefix)) = max_bytes
        .checked_sub(metadata)
        .and_then(|budget| longest_read_prefix(content, encoded_bytes, empty, budget))
    else {
        anyhow::bail!("Workspace read metadata exceeds maxBytes; increase the byte budget");
    };
    data["nextLine"] = json!(prefix.line);
    data["nextColumn"] = json!(prefix.column);
    data["content"] = Value::String(content[..end].to_owned());
    gyro_core::validate_capability_result_data(data)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        app::limits::MAX_WORKSPACE_FILE_PREVIEW_BYTES,
        capability_workspace_helpers::{
            redact_workspace_capability_result, DEFAULT_WORKSPACE_RESULT_BYTES,
        },
        ide::task_discovery::content_hash,
    };
    use std::fs;

    #[test]
    fn read_budget_counts_the_same_json_bytes_as_the_wire_serializer() {
        let mut text: String = (0u8..=127).map(char::from).collect();
        text.push_str("é🧪\u{2028}\u{2029}ﬁ");
        assert_eq!(
            encoded_text_bytes(&text) + 2,
            serde_json::to_vec(&text).unwrap().len()
        );
    }

    #[test]
    fn missing_reads_keep_exact_root_paths_and_never_rebase_or_create() {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join("src")).unwrap();
        fs::write(root.path().join("clamp.test.mjs"), "original root test\n").unwrap();
        let workspace = root.path().to_str().unwrap();
        for error in [
            read_disk_file_data(workspace, "src/clamp.test.mjs").unwrap_err(),
            read_range_source(workspace, "src/clamp.test.mjs").unwrap_err(),
        ] {
            assert!(error.chain().any(|cause| cause
                .downcast_ref::<std::io::Error>()
                .is_some_and(|error| error.kind() == std::io::ErrorKind::NotFound)));
            let message = error.to_string();
            assert!(message.contains("selected workspace root"));
            assert!(message.contains("bare filename names a root file"));
            assert!(message.contains("Do not create"));
            assert!(message.contains(
                "Existing file with this name at the workspace root: \"clamp.test.mjs\""
            ));
        }
        assert!(!root.path().join("src/clamp.test.mjs").exists());
        assert_eq!(
            read_disk_file_data(workspace, "clamp.test.mjs").unwrap()["content"],
            "original root test\n"
        );
        assert_eq!(
            read_range_source(workspace, "clamp.test.mjs")
                .unwrap()
                .content,
            "original root test\n"
        );
    }

    #[cfg(unix)]
    #[test]
    fn recovery_hints_do_not_follow_symlinks_or_disclose_sensitive_candidates() {
        let root = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        fs::write(other.path().join("secret.txt"), "outside").unwrap();
        std::os::unix::fs::symlink(
            other.path().join("secret.txt"),
            root.path().join("alias.txt"),
        )
        .unwrap();
        fs::write(root.path().join(".env"), "private").unwrap();
        for path in ["src/alias.txt", "src/.env", "src/absent.txt"] {
            let hint =
                crate::capability_workspace_helpers::workspace_path_recovery(root.path(), path);
            assert!(!hint.contains("Existing file"), "{hint}");
            assert!(!hint.contains("outside") && !hint.contains("private"));
        }
    }

    #[test]
    fn missing_path_recovery_does_not_reclassify_permission_or_content_failures() {
        for error in [
            anyhow::Error::from(std::io::Error::from(std::io::ErrorKind::PermissionDenied)),
            anyhow::anyhow!("binary workspace files cannot be previewed"),
            anyhow::anyhow!("workspace path escapes its root"),
        ] {
            let original = error.to_string();
            assert_eq!(
                missing_path_guidance("/unavailable-test-workspace", "file.txt", error).to_string(),
                original
            );
        }
    }

    #[test]
    fn held_editor_text_accepts_only_complete_live_buffers() {
        let buffer = json!({"path":"a.ts","content":"let x = 1\n","dirty":true,"diskHash":"abc"});
        let held = held_editor_text(&buffer).unwrap();
        assert_eq!(held.content, "let x = 1\n");
        assert!(held.dirty);
        assert_eq!(held.disk_hash, json!("abc"));

        let over_budget = json!({"path":"a.ts","dirty":true});
        assert!(held_editor_text(&over_budget)
            .unwrap_err()
            .to_string()
            .contains("evidence budget"));

        let clean = json!({"path":"a.ts","dirty":false});
        assert!(held_editor_text(&clean)
            .unwrap_err()
            .to_string()
            .contains("gyro_workspace_read_range"));

        let truncated = json!({"path":"a.ts","content":"partial","truncated":true,"dirty":true});
        assert!(held_editor_text(&truncated)
            .unwrap_err()
            .to_string()
            .contains("live-text limit"));
    }

    #[test]
    fn conditional_reads_use_a_fresh_full_file_hash() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("file.rs");
        fs::write(&path, "old source").unwrap();
        let first = read_disk_file_data(temp.path().to_str().unwrap(), "file.rs").unwrap();
        let known = json!({"knownContentHash": first["contentHash"].as_str().unwrap().to_ascii_uppercase()});
        let known = known_content_hash(&known).unwrap();
        let first = finish_workspace_read(first, known, DEFAULT_WORKSPACE_RESULT_BYTES).unwrap();
        assert!(first.get("content").is_none());
        assert_eq!(first["unchanged"], true);
        assert_eq!(first["contentOmitted"], true);
        let original_time = path.metadata().unwrap().modified().unwrap();
        fs::write(&path, "new source").unwrap();
        fs::File::open(&path)
            .unwrap()
            .set_modified(original_time)
            .unwrap();
        let changed = read_disk_file_data(temp.path().to_str().unwrap(), "file.rs").unwrap();
        let changed =
            finish_workspace_read(changed, known, DEFAULT_WORKSPACE_RESULT_BYTES).unwrap();
        assert_eq!(changed["content"], "new source");
        assert_eq!(changed["modifiedAt"], first["modifiedAt"]);
        assert_eq!(changed["sizeBytes"], first["sizeBytes"]);
        assert!(changed.get("unchanged").is_none());
        assert!(known_content_hash(&json!({"knownContentHash":"invalid"})).is_err());
        let unknown = finish_workspace_read(
            json!({"content":"partial source","contentHash":null}),
            known,
            DEFAULT_WORKSPACE_RESULT_BYTES,
        )
        .unwrap();
        assert_eq!(unknown["content"], "partial source");
    }

    #[test]
    fn matching_hash_returns_verification_without_creating_a_preview() {
        let text = "password=synthetic-check-value 🧪\n".repeat(1000);
        let hash = content_hash(text.as_bytes());
        let (mut range, selected) =
            select_range_span(&text, &json!({"line":1,"endLine":800,"column":1})).unwrap();
        assert!(selected.len() > 1024);
        range["contentHash"] = json!(hash);
        let reply = finish_workspace_read(range, Some(&hash), 1024).unwrap();
        assert_eq!(reply["unchanged"], true);
        assert_eq!(reply["contentOmitted"], true);
        assert_eq!(reply["endLine"], 800);
        assert_eq!(reply["truncated"], false);
        assert!(reply.get("content").is_none());
        assert!(reply.get("nextLine").is_none());
        assert!(reply.get("nextColumn").is_none());
        assert!(serde_json::to_vec(&reply).unwrap().len() < 1024);
        assert!(select_range_span("a🧪b", &json!({"line":1,"column":3})).is_err());
    }

    #[test]
    fn repaired_byte_hints_read_files_with_bounded_continuable_results() {
        let temp = tempfile::tempdir().unwrap();
        let text = ".window { color: red; }\n".repeat(1000);
        fs::write(temp.path().join("styles.css"), &text).unwrap();
        let file = read_range_source(temp.path().to_str().unwrap(), "styles.css").unwrap();
        for value in [json!(null), json!(-1), json!(0), json!(512), json!(200000)] {
            let arguments = json!({"path":"styles.css","line":1,"endLine":1,"maxBytes":value});
            let budget = workspace_result_byte_limit(&arguments).unwrap();
            let masked = mask_disk_read(&file.content, &file.content_hash);
            let (mut data, selected) =
                select_masked_range(&file.content, &masked, &arguments).unwrap();
            data["contentHash"] = json!(file.content_hash);
            let result = bound_read_text(data, Cow::Borrowed(selected), budget).unwrap();
            assert_eq!(result["content"], ".window { color: red; }");
            assert_eq!(result["contentHash"], file.content_hash);
            assert!(serde_json::to_vec(&result).unwrap().len() <= budget);

            let truncated = bound_read_result(
                json!({"content":text,"line":1,"column":1,"truncated":false}),
                budget.min(DEFAULT_WORKSPACE_RESULT_BYTES),
            )
            .unwrap();
            assert_eq!(truncated["truncated"], true);
            let rest = select_range(
                &text,
                &json!({
                    "line":truncated["nextLine"], "column":truncated["nextColumn"],
                    "endLine":1001,
                }),
            )
            .unwrap();
            assert_eq!(
                text,
                format!(
                    "{}{}",
                    truncated["content"].as_str().unwrap(),
                    rest["content"].as_str().unwrap()
                )
            );
            assert!(serde_json::to_vec(&truncated).unwrap().len() <= budget);
        }
    }

    #[test]
    fn workspace_read_honors_range_beyond_preview() {
        let temp = tempfile::tempdir().unwrap();
        let text = format!(
            "{}TARGET\nafter\n",
            "long prefix line padding padding padding\n".repeat(10_000)
        );
        fs::write(temp.path().join("large.tsx"), text).unwrap();
        let file = read_range_source(temp.path().to_str().unwrap(), "large.tsx").unwrap();
        let data = select_range(&file.content, &json!({"line":10001,"endLine":10001})).unwrap();
        assert_eq!(data["content"], "TARGET");
        assert_eq!(data["truncated"], false);
    }

    #[test]
    fn workspace_read_bounds_escaped_unicode_and_can_continue() {
        let text = "\u{0001}é\\\"".repeat(50_000);
        let result = bound_read_result(
            json!({"content":text,"line":1,"column":1,"truncated":false}),
            DEFAULT_WORKSPACE_RESULT_BYTES,
        )
        .unwrap();
        assert!(result["truncated"].as_bool().unwrap());
        assert!(
            serde_json::to_vec(&result).unwrap().len()
                <= gyro_core::capabilities::MAX_CAPABILITY_RESULT_BYTES
        );
        let rest = select_range(
            &text,
            &json!({"line":result["nextLine"],"column":result["nextColumn"],"endLine":1}),
        )
        .unwrap();
        assert_eq!(
            format!(
                "{}{}",
                result["content"].as_str().unwrap(),
                rest["content"].as_str().unwrap()
            ),
            text
        );
    }

    #[test]
    fn workspace_read_bounds_a_huge_minified_line() {
        let text = "é".repeat(8 * 1024 * 1024);
        let result = bound_read_result(
            json!({"content":text,"line":1,"column":1,"truncated":false}),
            DEFAULT_WORKSPACE_RESULT_BYTES,
        )
        .unwrap();
        assert_eq!(result["truncated"], true);
        assert_eq!(result["nextLine"], 1);
        let returned = result["content"].as_str().unwrap().chars().count() as u64;
        assert_eq!(result["nextColumn"], returned + 1);
        assert!(
            serde_json::to_vec(&result).unwrap().len()
                <= gyro_core::capabilities::MAX_CAPABILITY_RESULT_BYTES
        );
    }

    #[test]
    fn workspace_read_preview_truncation_has_continuation() {
        let result = bound_read_result(
            json!({"content":"first\nseé", "line":1,"column":1,"truncated":true}),
            DEFAULT_WORKSPACE_RESULT_BYTES,
        )
        .unwrap();
        assert_eq!(result["nextLine"], 2);
        assert_eq!(result["nextColumn"], 4);
    }

    #[test]
    fn workspace_read_includes_newline_when_resetting_the_column_makes_it_fit() {
        let expected = json!({
            "content":"é\n", "line":1, "column":10000,
            "truncated":true, "nextLine":2, "nextColumn":1,
        });
        let budget = serialized_json_bytes(&expected).unwrap();
        let page = bound_read_result(
            json!({"content":"é\nMORE","line":1,"column":10000,"truncated":true}),
            budget,
        )
        .unwrap();
        assert_eq!(page, expected);
    }

    #[test]
    fn workspace_read_ranges_validate_positions_and_columns() {
        let backwards = select_range("text", &json!({"line":2,"endLine":1}))
            .unwrap_err()
            .to_string();
        assert!(backwards.contains("Nothing was read"), "{backwards}");
        assert!(backwards.contains("endLine"), "{backwards}");
        let split = select_range("a🧪b", &json!({"line":1,"column":3}))
            .unwrap_err()
            .to_string();
        assert!(split.contains("Nothing was read"), "{split}");
        assert!(split.contains("surrogate"), "{split}");
        assert!(select_range("text", &json!({"line":0})).is_err());
        let short = select_range("text", &json!({"line":1,"endLine":2001})).unwrap();
        assert_eq!(short["content"], "text");
        assert_eq!(short["truncated"], false);
        let data = select_range(
            "aébc\nnext",
            &json!({"line":1,"endLine":1,"column":2,"endColumn":4}),
        )
        .unwrap();
        assert_eq!(data["content"], "éb");
        assert_eq!(
            select_range("text", &json!({"line":3})).unwrap()["content"],
            ""
        );
    }

    #[test]
    fn workspace_read_clamps_a_span_over_two_thousand_lines() {
        let inside = select_range("L1\nL2\nL3", &json!({"line":1,"endLine":2})).unwrap();
        assert_eq!(inside["truncated"], false);
        assert_eq!(inside["content"], "L1\nL2");

        let exact: String = (1..=2_000)
            .map(|n| format!("L{n}"))
            .collect::<Vec<_>>()
            .join("\n");
        let boundary = select_range(&exact, &json!({"line":1,"endLine":9_000})).unwrap();
        assert_eq!(boundary["truncated"], false);
        assert_eq!(boundary["endLine"], 2_000);

        let lines: String = (1..=2_002)
            .map(|n| format!("L{n}"))
            .collect::<Vec<_>>()
            .join("\n");
        let capped =
            select_range(&lines, &json!({"line":1,"endLine":2_002,"endColumn":2})).unwrap();
        assert_eq!(capped["truncated"], true);
        assert_eq!(capped["endLine"], 2_000);
        let capped_text = capped["content"].as_str().unwrap();
        assert_eq!(capped_text.lines().count(), 2_000);
        assert!(capped_text.ends_with("L2000"));
        let page = bound_read_result(capped, DEFAULT_WORKSPACE_RESULT_BYTES).unwrap();
        let rest = select_range(
            &lines,
            &json!({
                "line": page["nextLine"],
                "column": page["nextColumn"],
                "endLine": 2_002
            }),
        )
        .unwrap();
        assert_eq!(
            format!(
                "{}{}",
                page["content"].as_str().unwrap(),
                rest["content"].as_str().unwrap()
            ),
            lines
        );
    }

    #[test]
    fn workspace_reads_use_editor_utf16_columns_and_continuations() {
        let selected = select_range(
            "a🦀b",
            &json!({"line":1,"endLine":1,"column":2,"endColumn":4}),
        )
        .unwrap();
        assert_eq!(selected["content"], "🦀");
        assert!(select_range("a🦀b", &json!({"column":3})).is_err());
        let text = "🦀".repeat(2000);
        let result = bound_read_result(json!({"content":text,"line":1,"column":1}), 1024).unwrap();
        let rest = select_range(
            &text,
            &json!({"line":1,"endLine":1,"column":result["nextColumn"]}),
        )
        .unwrap();
        assert_eq!(
            format!(
                "{}{}",
                result["content"].as_str().unwrap(),
                rest["content"].as_str().unwrap()
            ),
            text
        );
        assert!(serde_json::to_vec(&result).unwrap().len() <= 1024);
    }

    #[test]
    fn workspace_read_hash_covers_complete_editable_file() {
        let workspace = tempfile::tempdir().unwrap();
        let content = "x".repeat(MAX_WORKSPACE_FILE_PREVIEW_BYTES + 20);
        fs::write(workspace.path().join("file.txt"), &content).unwrap();
        let result = bound_read_result(
            read_disk_file_data(workspace.path().to_str().unwrap(), "file.txt").unwrap(),
            DEFAULT_WORKSPACE_RESULT_BYTES,
        )
        .unwrap();
        assert_eq!(result["truncated"], true);
        assert_eq!(result["contentHash"], content_hash(content.as_bytes()));
        assert!(serde_json::to_vec(&result).unwrap().len() <= DEFAULT_WORKSPACE_RESULT_BYTES);
        fs::write(
            workspace.path().join("large.txt"),
            "x".repeat(MAX_WORKSPACE_FILE_EDIT_BYTES + 1),
        )
        .unwrap();
        let partial = read_disk_file_data(workspace.path().to_str().unwrap(), "large.txt").unwrap();
        assert!(partial["contentHash"].is_null());
    }

    #[test]
    fn redacted_read_chunks_keep_source_columns() {
        let secret = "sk-abcdefghijklmnopqrstuvwxyz123456";
        let text = format!("\"token\":\"{secret}\" {}", "🦀".repeat(1000));
        let result = bound_read_result(json!({"content":text,"line":1,"column":1}), 1024).unwrap();
        assert_eq!(result["redacted"], true);
        assert!(!result["content"].as_str().unwrap().contains(secret));
        let final_result =
            redact_workspace_capability_result(CapabilityId::WorkspaceRead, result.clone());
        assert_eq!(result["content"], final_result["content"]);
        let rest = select_range(
            &text,
            &json!({"line":1,"endLine":1,"column":result["nextColumn"]}),
        )
        .unwrap();
        assert_eq!(
            format!(
                "{}{}",
                result["content"].as_str().unwrap(),
                rest["content"].as_str().unwrap()
            ),
            gyro_core::security::redact_secrets_preserving_positions(&text)
        );
    }

    #[test]
    fn redacted_astral_secret_can_continue_at_a_byte_cutoff() {
        let text = format!("{{\"token\":\"{}\"}} after", "🦀".repeat(1000));
        let masked = gyro_core::security::redact_secrets_preserving_positions(&text);
        let result = bound_read_result(json!({"content":text,"line":1,"column":1}), 1024).unwrap();
        let arguments = json!({"line":1,"endLine":1,"column":result["nextColumn"]});
        // The returned continuation must be a source codepoint boundary even
        // when the last source character was itself masked as a secret.
        assert!(select_range(&text, &arguments).is_ok());
        let rest = select_range(&masked, &arguments).unwrap();
        assert_eq!(
            format!(
                "{}{}",
                result["content"].as_str().unwrap(),
                rest["content"].as_str().unwrap()
            ),
            masked
        );
    }

    #[test]
    fn continued_range_inside_a_secret_keeps_its_suffix_masked() {
        let text = format!("{{\"token\":\"sk-{}\"}} after", "a".repeat(3000));
        let masked = gyro_core::security::redact_secrets_preserving_positions_cow(&text);
        let page = |arguments: &Value| {
            let (data, selected) = select_masked_range(&text, &masked, arguments).unwrap();
            bound_read_text(data, Cow::Borrowed(selected), 1024).unwrap()
        };
        let first = page(&json!({"line":1,"endLine":1}));
        assert_eq!(first["truncated"], true);
        let column = first["nextColumn"].as_u64().unwrap();
        let arguments = json!({"line":1,"endLine":1,"column":column,"endColumn":column+10});
        assert_eq!(
            select_range(&text, &arguments).unwrap()["content"],
            "a".repeat(10)
        );
        let continued = page(&arguments);
        assert_eq!(continued["content"], "*".repeat(10));
        assert_eq!(continued["redacted"], true);
    }

    #[test]
    fn a_borrowed_range_also_masks_secrets_revealed_by_the_range_boundary() {
        let token = format!("ghp_{}", "z".repeat(24));
        let source = format!("a{token} after");
        let masked = gyro_core::security::redact_secrets_preserving_positions_cow(&source);
        assert_eq!(masked, source);
        let (data, selected) =
            select_masked_range(&source, &masked, &json!({"line":1,"column":2})).unwrap();
        let reply = bound_read_text(data, Cow::Borrowed(selected), 1024).unwrap();
        assert_eq!(
            reply["content"],
            format!("{} after", "*".repeat(token.len()))
        );
        assert_eq!(reply["redacted"], true);
    }

    #[test]
    fn repeated_disk_ranges_mask_changed_bytes_even_with_the_same_file_size() {
        let workspace = tempfile::tempdir().unwrap();
        let root = workspace.path().to_str().unwrap();
        let path = workspace.path().join("source.txt");
        let sensitive = format!("token = \"{}\"", "z".repeat(50));
        let clean = "x".repeat(sensitive.len());
        let background = "ordinary workspace input and valid UTF-16 positions\r\n".repeat(400);
        fs::write(&path, format!("{clean}\r\n{background}")).unwrap();
        let arguments = json!({"line":1, "endLine":1, "column":17, "endColumn":30});
        let page = |file: &WorkspaceFileContent| {
            let masked = mask_disk_read(&file.content, &file.content_hash);
            let (data, selected) = select_masked_range(&file.content, &masked, &arguments).unwrap();
            bound_read_text(data, Cow::Borrowed(selected), 1024).unwrap()
        };
        let first = read_range_source(root, "source.txt").unwrap();
        let previous = page(&first);
        let repeated = page(&first);
        assert_eq!(repeated, previous);
        assert_eq!(repeated["content"], "x".repeat(13));

        fs::write(&path, format!("{sensitive}\r\n{background}")).unwrap();
        let changed = read_range_source(root, "source.txt").unwrap();
        assert_eq!(first.size_bytes, changed.size_bytes);
        assert_ne!(first.content_hash, changed.content_hash);
        let masked = page(&changed);
        assert_eq!(masked["redacted"], true);
        assert_eq!(masked["content"], "*".repeat(13));
    }
}

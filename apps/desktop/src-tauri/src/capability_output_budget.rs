//! Model-facing observations retain full backing data and return bounded pages.
use crate::{
    capability_workspace_helpers::{
        encoded_text_bytes, workspace_result_byte_limit, workspace_result_bytes_schema,
    },
    ide::debug::redact_json_strings,
    terminal_wait,
};
use gyro_core::{
    efficiency::compaction::{message_bytes, serialized_json_bytes},
    security::redact_secrets_cow,
    CapabilityId,
};
use serde_json::{json, Value};
use std::{borrow::Cow, ops::Range};

#[derive(Clone, Copy)]
pub(super) struct TextField<'a> {
    pub pointer: &'a str,
    pub window: &'a str,
    pub offset: &'a str,
    pub tail: bool,
}

pub(super) fn offset(arguments: &Value, name: &str) -> anyhow::Result<Option<usize>> {
    arguments
        .get(name)
        .map(|value| {
            value
                .as_u64()
                .and_then(|value| usize::try_from(value).ok())
                .ok_or_else(|| {
                    anyhow::anyhow!(
                        "capability argument `{name}` must be a nonnegative integer. Nothing was returned. Omit `{name}` or pass a nonnegative integer."
                    )
                })
        })
        .transpose()
}

pub(super) fn offset_schema() -> Value {
    json!({"type":"integer","minimum":0,"description":"Character offset from the previous result's window. Reuse its nextOffset or previousOffset to read another page."})
}

struct TextSource<'a> {
    field: TextField<'a>,
    text: Cow<'a, str>,
    total: usize,
    requested_start: Option<usize>,
    first_char: usize,
    first_byte: usize,
    boundaries: Option<Vec<usize>>,
}

impl TextSource<'_> {
    fn range(&self, count: usize) -> Range<usize> {
        let start = self.requested_start.map_or_else(
            || {
                if self.field.tail {
                    self.total.saturating_sub(count)
                } else {
                    0
                }
            },
            |start| start.min(self.total),
        );
        start..start.saturating_add(count).min(self.total)
    }

    fn byte_offset(&self, char_offset: usize) -> usize {
        let index = char_offset - self.first_char;
        self.first_byte
            + self
                .boundaries
                .as_ref()
                .map_or(index, |offsets| offsets[index])
    }
}

fn char_byte_offset(text: &str, total: usize, offset: usize) -> usize {
    if offset == total {
        return text.len();
    }
    let index = if offset <= total / 2 {
        text.char_indices().nth(offset)
    } else {
        text.char_indices().rev().nth(total - offset - 1)
    };
    index.expect("character offset is within the text").0
}

pub(super) fn text_result(
    data: Value,
    fields: &[TextField<'_>],
    arguments: &Value,
) -> anyhow::Result<Value> {
    let max_bytes = workspace_result_byte_limit(arguments)?;
    let mut data = redact_json_strings(data);
    let texts: Vec<_> = fields
        .iter()
        .filter_map(|field| {
            let Value::String(text) = data.pointer_mut(field.pointer)? else {
                return None;
            };
            Some((*field, Cow::Owned(std::mem::take(text))))
        })
        .collect();
    page_text(data, texts, arguments, max_bytes)
}

/// Clone the metadata for a response while borrowing retained stdout and stderr.
pub(super) fn command_output_metadata(output: &Value) -> Value {
    if let Some(fields) = output.as_object() {
        Value::Object(
            fields
                .iter()
                .map(|(key, value)| {
                    let value = if matches!(key.as_str(), "stdout" | "stderr") && value.is_string()
                    {
                        Value::String(String::new())
                    } else {
                        value.clone()
                    };
                    (key.clone(), value)
                })
                .collect(),
        )
    } else {
        output.clone()
    }
}

pub(super) fn borrowed_text_result<'a>(
    metadata: Value,
    texts: &[(TextField<'a>, Option<&'a str>)],
    arguments: &Value,
) -> anyhow::Result<Value> {
    let max_bytes = workspace_result_byte_limit(arguments)?;
    // Redact before applying offsets. A secret may cross a page boundary.
    let texts = texts
        .iter()
        .filter_map(|(field, text)| text.map(|text| (*field, redact_secrets_cow(text))));
    page_text(redact_json_strings(metadata), texts, arguments, max_bytes)
}

fn page_text<'a>(
    mut data: Value,
    texts: impl IntoIterator<Item = (TextField<'a>, Cow<'a, str>)>,
    arguments: &Value,
    max_bytes: usize,
) -> anyhow::Result<Value> {
    let mut sources = Vec::new();
    for (field, text) in texts {
        let total = text.chars().count();
        let requested_start = offset(arguments, field.offset)?;
        // Every candidate in the byte-budget search uses at most max_bytes
        // characters. Retain only the range those candidates can address.
        let first_char = requested_start
            .map(|start| start.min(total))
            .unwrap_or_else(|| {
                if field.tail {
                    total.saturating_sub(max_bytes)
                } else {
                    0
                }
            });
        let count = (total - first_char).min(max_bytes);
        let (first_byte, boundaries) = if total == text.len() {
            (first_char, None)
        } else {
            let first_byte = char_byte_offset(&text, total, first_char);
            let tail = &text[first_byte..];
            let boundaries: Vec<_> = tail
                .char_indices()
                .map(|(index, _)| index)
                .chain(std::iter::once(tail.len()))
                .take(count + 1)
                .collect();
            (first_byte, Some(boundaries))
        };
        sources.push(TextSource {
            field,
            text,
            total,
            requested_start,
            first_char,
            first_byte,
            boundaries,
        });
    }
    let update_metadata = |data: &mut Value, count: usize| {
        for source in &sources {
            let Range { start, end } = source.range(count);
            data[source.field.window] = json!({
                "offset": start, "returnedChars": end - start, "totalChars": source.total,
                "truncated": start > 0 || end < source.total,
                "nextOffset": (end < source.total).then_some(end),
                "previousOffset": (start > 0).then_some(start.saturating_sub(count.max(1))),
            });
            // A follow-up requests an exact page, including an explicit zero.
            // Keep this within the measured result so both serializers can
            // distinguish paging from an automatic preview of the same size.
            if let Some(requested) = source.requested_start {
                data[source.field.window]["requestedOffset"] = json!(requested);
            }
        }
    };
    let (mut low, mut high) = (0, max_bytes);
    let mut accepted_text_bytes = 0;
    while low < high {
        let middle = low + (high - low).div_ceil(2);
        // A wider page grows at either end. Count just the newly included
        // text and serialize the exact cursor metadata separately.
        let added_text_bytes = sources
            .iter()
            .map(|source| {
                let candidate = source.range(middle);
                let accepted = source.range(low);
                let addition = if candidate.start < accepted.start {
                    candidate.start..accepted.start
                } else {
                    accepted.end..candidate.end
                };
                encoded_text_bytes(
                    &source.text
                        [source.byte_offset(addition.start)..source.byte_offset(addition.end)],
                )
            })
            .sum::<usize>();
        update_metadata(&mut data, middle);
        if serialized_json_bytes(&data)? + accepted_text_bytes + added_text_bytes <= max_bytes {
            low = middle;
            accepted_text_bytes += added_text_bytes;
        } else {
            high = middle - 1;
        }
    }
    update_metadata(&mut data, low);
    if serialized_json_bytes(&data)? + accepted_text_bytes > max_bytes
        || (low == 0 && sources.iter().any(|source| source.total != 0))
    {
        anyhow::bail!("Observation metadata exceeds maxBytes; increase the byte budget");
    }
    for source in sources {
        let Range { start, end } = source.range(low);
        let (start, end) = (source.byte_offset(start), source.byte_offset(end));
        if let Some(value) = data.pointer_mut(source.field.pointer) {
            let text = match source.text {
                Cow::Borrowed(text) => text[start..end].to_owned(),
                Cow::Owned(mut text) => {
                    text.truncate(end);
                    text.drain(..start);
                    if text.capacity() > text.len().saturating_mul(2) {
                        text.shrink_to_fit();
                    }
                    text
                }
            };
            *value = Value::String(text);
        }
    }
    Ok(data)
}

pub(super) fn array_result(mut data: Value, key: &str, max_bytes: usize) -> anyhow::Result<Value> {
    data = redact_json_strings(data);
    let mut entries = data
        .get_mut(key)
        .and_then(Value::as_array_mut)
        .map(std::mem::take)
        .unwrap_or_default();
    data[key] = Value::Array(Vec::new());
    let offset = data["offset"].as_u64().unwrap_or(0);
    let total = data["total"].as_u64();
    let source_more = data["hasMore"].as_bool().unwrap_or(false);
    let source_count = entries.len();
    let update_metadata = |data: &mut Value, count: usize| {
        let next = offset.saturating_add(count as u64);
        data["returned"] = json!(count);
        data["offset"] = json!(offset);
        let has_more = total.map_or(count < source_count || source_more, |total| next < total);
        data["hasMore"] = json!(has_more);
        data["nextOffset"] = if has_more { json!(next) } else { Value::Null };
        data["truncated"] = json!(count < source_count || has_more);
    };

    // Measure each entry once. The empty array already accounts for its
    // brackets, so extending it adds only the entries and their commas.
    let mut prefix_bytes = vec![0usize];
    let mut bytes = 0usize;
    for (index, entry) in entries.iter().enumerate() {
        bytes = bytes.saturating_add(serialized_json_bytes(entry)? + usize::from(index > 0));
        if bytes > max_bytes {
            break;
        }
        prefix_bytes.push(bytes);
    }

    // Keep the same search bounds as before. Completing a page can replace a
    // long nextOffset with null, so metadata size need not rise with count.
    let (mut low, mut high) = (0, source_count);
    while low < high {
        let middle = low + (high - low).div_ceil(2);
        if let Some(&bytes) = prefix_bytes.get(middle) {
            update_metadata(&mut data, middle);
            if serialized_json_bytes(&data)?.saturating_add(bytes) <= max_bytes {
                low = middle;
                continue;
            }
        }
        high = middle - 1;
    }
    update_metadata(&mut data, low);
    if serialized_json_bytes(&data)?.saturating_add(prefix_bytes[low]) > max_bytes
        || (low == 0 && source_count != 0)
    {
        anyhow::bail!(
            "Observation entry exceeds maxBytes; narrow the request or increase the byte budget"
        );
    }
    entries.truncate(low);
    if entries.capacity() > low.saturating_mul(2) {
        entries.shrink_to_fit();
    }
    data[key] = Value::Array(entries);
    Ok(data)
}

/// Git decorations can contain a second, unpaged file list larger than the
/// entire tool budget. Keep its totals, and page only the requested changes.
pub(super) fn git_status_result(mut data: Value, arguments: &Value) -> anyhow::Result<Value> {
    if let Some(object) = data.as_object_mut() {
        object.remove("history");
        object.remove("historyError");
    }
    if let Some(comparison) = data["comparedToMain"].as_object_mut() {
        if let Some(files) = comparison.remove("files") {
            comparison.insert(
                "fileCount".into(),
                json!(files.as_array().map_or(0, Vec::len)),
            );
            comparison.insert("filesOmitted".into(), json!(true));
        }
    }
    array_page(data, "files", arguments, 50, 500)
}

/// Page a retained array before applying the serialized byte budget. Entries
/// are kept whole, and nextOffset points into the same complete source array.
pub(super) fn array_page(
    mut data: Value,
    key: &str,
    arguments: &Value,
    default_limit: usize,
    maximum_limit: usize,
) -> anyhow::Result<Value> {
    let max_bytes = workspace_result_byte_limit(arguments)?;
    let start = offset(arguments, "offset")?.unwrap_or(0);
    let limit = offset(arguments, "limit")?
        .unwrap_or(default_limit)
        .clamp(1, maximum_limit);
    let entries = data
        .get_mut(key)
        .and_then(Value::as_array_mut)
        .ok_or_else(|| anyhow::anyhow!("Observation source `{key}` is not an array"))?;
    let total = entries.len();
    entries.truncate(start.saturating_add(limit));
    entries.drain(..start.min(entries.len()));
    data["offset"] = json!(start);
    data["total"] = json!(total);
    array_result(data, key, max_bytes)
}

pub(super) fn github_logs_result(
    run_id: u64,
    failed_only: bool,
    logs: String,
    arguments: &Value,
) -> anyhow::Result<Value> {
    text_result(
        json!({"runId": run_id, "failedOnly": failed_only, "logs": logs}),
        &[TextField {
            pointer: "/logs",
            window: "logsWindow",
            offset: "offset",
            tail: true,
        }],
        arguments,
    )
}

fn terminal_output_cursor_schema() -> Value {
    json!({
        "type":"object",
        "description":"Copy pane.outputCursor from the previous tail read for newly appended output only. When outputDelta is true, use the same cursor with outputOffset to page that output. Omit the cursor to inspect the full retained output.",
        "additionalProperties":false,
        "required":["generation","start","end"],
        "properties":{
            "generation":{"type":"string","description":"Copy generation from pane.outputCursor."},
            "start":{"type":"integer","minimum":0,"description":"Copy start from pane.outputCursor."},
            "end":{"type":"integer","minimum":0,"description":"Copy end from pane.outputCursor."}
        }
    })
}

pub(super) fn schema(id: CapabilityId) -> Option<(Value, Vec<&'static str>)> {
    let properties = match id {
        CapabilityId::WorkspaceContext => json!({
            "section":{"type":"string","enum":["overview","diagnostics","testFailures","visibleTabs","buffers","activeOutput"],"default":"overview","description":"Overview returns roots, revisions, signal counts and output metadata. Choose a section for its complete paged evidence."},
            "offset":{"type":"integer","minimum":0,"description":"Pass nextOffset from the previous page of this section, or 0 to start over."},
            "limit":{"type":"integer","minimum":1,"maximum":1000,"default":20,"description":"Entries on this page, default 20."},
            "stdoutOffset":offset_schema(),"stderrOffset":offset_schema(),
            "maxBytes":workspace_result_bytes_schema()
        }),
        CapabilityId::WorkspaceDiagnostics => json!({
            "offset":{"type":"integer","minimum":0,"description":"Pass nextOffset from the previous diagnostics page, or 0 to start over."},
            "limit":{"type":"integer","minimum":1,"maximum":1000,"default":20,"description":"Diagnostics on this page, default 20."},
            "maxBytes":workspace_result_bytes_schema()
        }),
        CapabilityId::GithubPullRequests => json!({
            "offset":{"type":"integer","minimum":0,"description":"Pass nextOffset from the previous page, or 0 to start over."},
            "limit":{"type":"integer","minimum":1,"maximum":50,"default":20,"description":"Pull requests on this page, default 20."},
            "maxBytes":workspace_result_bytes_schema()
        }),
        CapabilityId::GithubWorkflowRuns => json!({
            "branch":{"type":"string","description":"Limit runs to this branch name. Omit for every branch."},
            "offset":{"type":"integer","minimum":0,"description":"Pass nextOffset from the previous page, or start again at 0 when the list changes."},
            "limit":{"type":"integer","minimum":1,"maximum":50,"default":20,"description":"Runs on this page, default 20."},
            "maxBytes":workspace_result_bytes_schema()
        }),
        CapabilityId::GithubWorkflowLogs => json!({
            "runId":{"type":"integer","minimum":1,"description":"Actions run id from gyro_github_workflow_runs."},
            "failedOnly":{"type":"boolean","default":true,"description":"Read failed steps only, which is the default, or pass false for the whole run."},
            "offset":offset_schema(),
            "maxBytes":workspace_result_bytes_schema()
        }),
        CapabilityId::WorkspaceGitStatus => {
            json!({"offset":{"type":"integer","minimum":0,"description":"Pass nextOffset from the previous page of changed files, or 0 to start over."},"limit":{"type":"integer","minimum":1,"maximum":500,"default":50,"description":"Files on this page, default 50."},"maxBytes":workspace_result_bytes_schema()})
        }
        CapabilityId::WorkspaceDiff => json!({
            "path": { "type": "string", "description": "One exact workspace-relative file or folder path. Omit to diff the whole workspace, which asks the user for approval." },
            "staged": { "type": "boolean", "description": "Diff the staged index against HEAD instead of the working tree against the index." },
            "stdoutOffset": offset_schema(), "stderrOffset": offset_schema(), "maxBytes": workspace_result_bytes_schema()
        }),
        CapabilityId::WorkspaceRunTask | CapabilityId::WorkspaceRunTest => json!({
            "taskId": { "type": "string", "description": "Exact id of a discovered Workspace task, such as \"package:build\" or \"cargo:test\". An unknown id fails with the list of valid ids." },
            "maxBytes": workspace_result_bytes_schema(),
            "stdoutOffset": offset_schema(),
            "stderrOffset": offset_schema(),
            "background": {
                "type": "boolean",
                "description": "Start the task in this chat's terminal and return immediately instead of waiting for it to exit; use it for a dev server or watcher, then read output with gyro_terminal_read."
            }
        }),
        CapabilityId::WorkspaceRunCommand => json!({
            "program": {"type":"string","description":"One executable name or path, such as node. Put options and file names in args."},
            "args": {"type":"array","items":{"type":"string"},"description":"One argument per element, such as [\"--test\", \"example.test.mjs\"]."},
            "cwd": {"type":"string","description":"Directory relative to the Workspace root. Omit to run from the root."},
            "networkDestinations": {"type":"array","items":{"type":"string"},"maxItems":16,"description":"Exact public HTTPS hostnames this invocation needs"},
            "maxBytes": workspace_result_bytes_schema()
        }),
        CapabilityId::TerminalOpen => json!({
            "program": { "type": "string", "description": "Executable name or path only, such as \"npm\" or \"cargo\". It runs directly without a shell, so put arguments in args. For pipes, redirects, or && use program \"sh\" with args [\"-c\", \"...\"]." },
            "args": { "type": "array", "items": { "type": "string" }, "description": "Arguments passed to program, one per element, such as [\"run\", \"dev\"]." },
            "cwd": { "type": "string", "description": "Workspace-relative working directory. Defaults to the workspace root." },
            "yieldTimeMs": { "type": "integer", "minimum": 0, "maximum": terminal_wait::MAX_INITIAL_WAIT_MS, "default": terminal_wait::DEFAULT_INITIAL_WAIT_MS, "description": "Wait briefly for a quick command to finish and return its exit code and output in this call. Use 0 for a server or watcher. A still-running command keeps running; use gyro_terminal_wait for finite commands." },
            "maxBytes": workspace_result_bytes_schema()
        }),
        CapabilityId::TerminalWait => json!({
            "knownOutputRevision": { "type":"integer","minimum":0,"description":"Output revision already received; unchanged output is omitted." },
            "knownOutputCursor": terminal_output_cursor_schema(),
            "outputOffset": offset_schema(),
            "maxBytes": workspace_result_bytes_schema(),
            "resourceId": { "type": "string", "description": "resource.id returned when this chat started the command" },
            "timeoutMs": { "type": "integer", "minimum": 0, "maximum": 300000, "default": 60000, "description": "Maximum wait per call, up to 5 minutes. Prefer a long wait for builds. A running command keeps running; call wait again if needed." }
        }),
        CapabilityId::TerminalInput => json!({
            "text": { "type": "string", "description": "Text to type, sent verbatim. End with a newline to press Enter." },
            "key": { "type": "string", "enum": crate::terminal_capability::INPUT_KEYS, "description": "One control key, sent after text." },
            "yieldTimeMs": { "type": "integer", "minimum": 0, "maximum": terminal_wait::MAX_INITIAL_WAIT_MS, "default": terminal_wait::DEFAULT_INITIAL_WAIT_MS, "description": "Wait this long for output before returning." },
            "knownOutputRevision": { "type":"integer","minimum":0,"description":"Output revision already received; unchanged output is omitted." },
            "maxBytes": workspace_result_bytes_schema()
        }),
        CapabilityId::TerminalRead => json!({
            "knownOutputRevision": { "type":"integer","minimum":0,"description":"Output revision already received; unchanged output is omitted." },
            "knownOutputCursor": terminal_output_cursor_schema(),
            "outputOffset": offset_schema(),
            "maxBytes": workspace_result_bytes_schema()
        }),
        CapabilityId::TerminalStop => json!({
            "knownOutputRevision": { "type":"integer","minimum":0,"description":"Output revision already received; unchanged output is omitted." },
            "outputOffset": offset_schema(),
            "maxBytes": workspace_result_bytes_schema()
        }),
        CapabilityId::WorkspaceReadOutput => json!({
            "outputId":{"type":"string","description":"Optional resource.id from a command or task this chat ran. Full outputs are retained for up to 16 outputs and 16 MiB. An expired output can return its saved exit status. Omit for the active channel."},
            "offset":{"type":"integer","minimum":0,"description":"Pass nextOffset to continue the saved-output index, or use stdoutOffset or stderrOffset to read a stream."},
            "limit":{"type":"integer","minimum":1,"maximum":1000,"default":20,"description":"Index entries on this page, default 20."},
            "stdoutOffset": offset_schema(),
            "stderrOffset": offset_schema(),
            "maxBytes": workspace_result_bytes_schema()
        }),
        CapabilityId::BrowserReadPage => json!({
            "maxDepth": { "type": "integer", "minimum": 1, "maximum": 8, "description": "Levels of the accessibility tree to include, from 1 to 8, default 4." },
            "ref": { "type":"string","description":"Read one element subtree using a ref from read_page or find; use to expand omitted children." },
            "maxChars": { "type":"integer","minimum":1024,"maximum":48000,"default":6000, "description": "Character budget for the tree, default 6000, raised when the page says it was cut off." },
            "maxBytes": workspace_result_bytes_schema()
        }),
        CapabilityId::BrowserFind => json!({
            "query": { "type": "string", "description": "Visible text to find, or use selector when you already know the CSS." },
            "selector": { "type": "string", "description": "CSS selector, or use query when matching visible text." },
            "waitMs": { "type": "integer", "minimum":0, "maximum":crate::session_browser::MAX_FIND_WAIT_MS, "default":0, "description":"Wait for a visible match after the document becomes readable, using a query or selector and offset 0." },
            "offset": { "type":"integer","minimum":0, "description": "Pass nextOffset to continue matches, or 0 to start over." },
            "limit": { "type":"integer","minimum":1,"maximum":40,"default":20, "description": "Matches on this page, default 20." },
            "maxBytes": workspace_result_bytes_schema()
        }),
        CapabilityId::BrowserConsole | CapabilityId::BrowserNetwork => json!({
            "limit": { "type": "integer", "minimum": 1, "maximum": 100, "default":20, "description": "Entries on this page, default 20." },
            "offset": { "type":"integer","minimum":0, "description": "Pass nextOffset to continue, or 0 to start over." },
            "maxBytes": workspace_result_bytes_schema()
        }),
        _ => return None,
    };
    let required = match id {
        CapabilityId::GithubWorkflowLogs => vec!["runId"],
        CapabilityId::WorkspaceRunTask | CapabilityId::WorkspaceRunTest => vec!["taskId"],
        CapabilityId::TerminalOpen | CapabilityId::WorkspaceRunCommand => vec!["program"],
        CapabilityId::TerminalWait => vec!["resourceId"],
        _ => vec![],
    };
    Some((properties, required))
}

pub(super) fn page_limit(
    arguments: &Value,
    default: usize,
    maximum: usize,
) -> anyhow::Result<usize> {
    let limit = offset(arguments, "limit")?.unwrap_or(default);
    anyhow::ensure!(
        (1..=maximum).contains(&limit),
        "limit must be between 1 and {maximum}"
    );
    Ok(limit)
}

pub(super) fn browser_page_result(mut data: Value, max_bytes: usize) -> anyhow::Result<Value> {
    data = redact_json_strings(data);
    if let Some(page) = data.get_mut("page").and_then(Value::as_object_mut) {
        // These facts already occur in the observation envelope.
        for key in [
            "url",
            "title",
            "readyState",
            "viewport",
            "history",
            "framing",
            "ok",
        ] {
            page.remove(key);
        }
    }
    // The object already has another member and these field names are plain
    // ASCII. A new member adds a comma, two quotes, and a colon.
    fn set_field(
        object: &mut serde_json::Map<String, Value>,
        key: &str,
        value: Value,
        bytes: &mut usize,
    ) {
        *bytes += message_bytes(&value);
        match object.insert(key.into(), value) {
            Some(previous) => *bytes -= message_bytes(&previous),
            None => *bytes += key.len() + 4,
        }
    }
    fn prune(node: &mut Value, bytes: &mut usize) -> bool {
        let Some(object) = node.as_object_mut() else {
            return false;
        };
        let Some(children) = object.get_mut("children").and_then(Value::as_array_mut) else {
            return false;
        };
        let Some(last) = children.last_mut() else {
            return false;
        };
        if prune(last, bytes) {
            return true;
        }
        let removed = children.pop().expect("last child exists");
        *bytes -= message_bytes(&removed) + usize::from(!children.is_empty());
        let omitted = object
            .get("omittedChildren")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        set_field(
            object,
            "omittedChildren",
            json!(omitted.saturating_add(1)),
            bytes,
        );
        true
    }
    let mut bytes = serialized_json_bytes(&data)?;
    while bytes > max_bytes {
        let pruned = data
            .pointer_mut("/page/tree")
            .is_some_and(|tree| prune(tree, &mut bytes));
        if !pruned {
            anyhow::bail!("Browser page metadata exceeds maxBytes; increase the byte budget");
        }
        if data["page"]["truncated"] != true {
            let page = data["page"]
                .as_object_mut()
                .expect("tree belongs to a page object");
            set_field(page, "truncated", Value::Bool(true), &mut bytes);
        }
    }
    Ok(data)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        capability_workspace_helpers::DEFAULT_WORKSPACE_RESULT_BYTES, terminal_capability,
    };

    #[test]
    fn explicit_git_status_limit_and_invalid_page_limits_are_honored() {
        assert_eq!(page_limit(&json!({}), 50, 500).unwrap(), 50);
        assert_eq!(page_limit(&json!({"limit":500}), 50, 500).unwrap(), 500);
        for value in [json!(0), json!(501), json!("500"), json!(1.5)] {
            assert!(page_limit(&json!({"limit":value}), 50, 500).is_err());
        }
        let (_, required) = schema(CapabilityId::WorkspaceReadOutput).unwrap();
        assert!(required.is_empty());
    }

    #[test]
    fn git_status_pages_changes_without_unbounded_comparison_or_history() {
        let files = (0..120)
            .map(|index| json!({"path":format!("file-{index}.rs")}))
            .collect::<Vec<_>>();
        let source = json!({"files":files,"history":["large history".repeat(10_000)],"historyError":null,
            "comparedToMain":{"additions":42,"deletions":7,"partial":false,"files":vec![json!({"path":"long-path".repeat(100)}); 1000]}});
        let mut offset = 0;
        let mut collected = Vec::new();
        loop {
            let page = git_status_result(
                source.clone(),
                &json!({"offset":offset,"limit":75,"maxBytes":1024}),
            )
            .unwrap();
            assert!(serde_json::to_vec(&page).unwrap().len() <= 1024);
            assert!(page.get("history").is_none());
            assert_eq!(page["comparedToMain"]["fileCount"], 1000);
            assert_eq!(page["comparedToMain"]["additions"], 42);
            assert!(page["comparedToMain"].get("files").is_none());
            collected.extend(page["files"].as_array().unwrap().iter().cloned());
            let Some(next) = page["nextOffset"].as_u64() else {
                break;
            };
            assert!(next > offset);
            offset = next;
        }
        assert_eq!(collected, files);
    }

    #[test]
    fn github_rows_keep_ids_urls_and_complete_pages_under_the_byte_budget() {
        for key in ["pullRequests", "runs"] {
            let rows = (0..50).map(|index| json!({"id":index,"number":index,"title":"🦀".repeat(500),"url":format!("https://github.com/owner/repo/item/{index}")})).collect::<Vec<_>>();
            let mut source = json!({"sourceLimit":50,"sourceMayHaveMore":true});
            source[key] = json!(rows);
            let mut start = 0;
            let mut collected = Vec::new();
            loop {
                let page = array_page(
                    source.clone(),
                    key,
                    &json!({"offset":start,"maxBytes":8192}),
                    20,
                    50,
                )
                .unwrap();
                assert_eq!(page["sourceLimit"], 50);
                assert_eq!(page["sourceMayHaveMore"], true);
                assert_eq!(page["total"], 50);
                assert!(serde_json::to_vec(&page).unwrap().len() <= 8192);
                collected.extend(page[key].as_array().unwrap().iter().cloned());
                let Some(next) = page["nextOffset"].as_u64() else {
                    break;
                };
                assert!(next > start);
                start = next;
            }
            assert_eq!(collected, rows);
        }
    }

    #[test]
    fn array_budget_counts_escaped_rows_and_cursor_bytes() {
        let first = json!({"label":"Quoted \"row\"\n🧪"});
        let second = json!({"label":"Later result"});
        let source = json!({"entries":[first, second],"offset":999,"total":1002});
        let expected = json!({"entries":[first],"offset":999,"total":1002,
            "returned":1,"hasMore":true,"nextOffset":1000,"truncated":true});
        let exact = serde_json::to_vec(&expected).unwrap().len();
        assert_eq!(
            array_result(source.clone(), "entries", exact).unwrap(),
            expected
        );
        assert_eq!(
            array_result(source, "entries", exact - 1)
                .unwrap_err()
                .to_string(),
            "Observation entry exceeds maxBytes; narrow the request or increase the byte budget"
        );
    }

    #[test]
    fn github_logs_preserve_late_failures_and_retrieve_earlier_evidence() {
        let logs = format!(
            "{}FINAL FAILURE after the old summary limit",
            "compile detail\n".repeat(3000)
        );
        let tail = github_logs_result(42, true, logs.clone(), &json!({})).unwrap();
        assert_eq!(tail["runId"], 42);
        assert_eq!(tail["failedOnly"], true);
        assert!(tail["logs"]
            .as_str()
            .unwrap()
            .ends_with("FINAL FAILURE after the old summary limit"));
        assert!(tail["logsWindow"]["previousOffset"].as_u64().unwrap() > 0);
        assert!(serde_json::to_vec(&tail).unwrap().len() <= DEFAULT_WORKSPACE_RESULT_BYTES);
        let first =
            github_logs_result(42, true, logs.clone(), &json!({"offset":0,"maxBytes":1024}))
                .unwrap();
        let first_text = first["logs"].as_str().unwrap();
        assert!(logs.starts_with(first_text));
        assert_eq!(
            first["logsWindow"]["nextOffset"].as_u64().unwrap(),
            first_text.chars().count() as u64
        );
        println!(
            "GitHub logs fixture: {} -> {} serialized bytes; late failure retained",
            serde_json::to_vec(&json!({"runId":42,"failedOnly":true,"logs":logs}))
                .unwrap()
                .len(),
            serde_json::to_vec(&tail).unwrap().len()
        );
    }

    #[test]
    fn terminal_sized_logs_return_tail_and_retrievable_unicode_pages() {
        let source = format!("{}FINAL FAILURE", "🦀 escaped \"line\"\n".repeat(30_000));
        let fields = [TextField {
            pointer: "/output",
            window: "outputWindow",
            offset: "outputOffset",
            tail: true,
        }];
        let last = text_result(json!({"output":source}), &fields, &json!({})).unwrap();
        assert!(last["output"].as_str().unwrap().ends_with("FINAL FAILURE"));
        assert!(serde_json::to_vec(&last).unwrap().len() <= DEFAULT_WORKSPACE_RESULT_BYTES);
        assert!(last["outputWindow"]["previousOffset"].as_u64().unwrap() > 0);
        let source = "🦀 escaped \"line\"\n".repeat(300);
        let mut cursor = 0;
        let mut reconstructed = String::new();
        loop {
            let page = text_result(
                json!({"output":source}),
                &fields,
                &json!({"outputOffset":cursor,"maxBytes":1024}),
            )
            .unwrap();
            reconstructed.push_str(page["output"].as_str().unwrap());
            let Some(next) = page["outputWindow"]["nextOffset"].as_u64() else {
                break;
            };
            assert!(next > cursor);
            cursor = next;
        }
        assert_eq!(reconstructed, source);
    }

    #[test]
    fn text_pages_seek_to_a_late_character_offset_in_mixed_width_output() {
        let source = "aé🦀\t\n".repeat(10_000);
        let total = source.chars().count();
        let fields = [TextField {
            pointer: "/output",
            window: "outputWindow",
            offset: "outputOffset",
            tail: true,
        }];
        for requested in [total - 2_117, total - 3, total + 31] {
            let result = text_result(
                json!({"output":source}),
                &fields,
                &json!({"outputOffset":requested,"maxBytes":1024}),
            )
            .unwrap();
            let window = &result["outputWindow"];
            let start = requested.min(total);
            let count = window["returnedChars"].as_u64().unwrap() as usize;
            let expected: String = source.chars().skip(start).take(count).collect();
            assert_eq!(result["output"], expected);
            assert_eq!(window["offset"], start);
            assert_eq!(window["requestedOffset"], requested);
            assert_eq!(window["totalChars"], total);
            assert_eq!(
                window["nextOffset"],
                json!((start + count < total).then_some(start + count))
            );
            assert!(serde_json::to_vec(&result).unwrap().len() <= 1024);
        }
    }

    #[test]
    fn two_stream_output_reserves_evidence_from_both_streams() {
        let fields = [
            TextField {
                pointer: "/stdout",
                window: "stdoutWindow",
                offset: "stdoutOffset",
                tail: true,
            },
            TextField {
                pointer: "/stderr",
                window: "stderrWindow",
                offset: "stderrOffset",
                tail: true,
            },
        ];
        let data = text_result(
            json!({"stdout":"x".repeat(100_000),"stderr":"ERROR: final failure"}),
            &fields,
            &json!({}),
        )
        .unwrap();
        assert_eq!(data["stderr"], "ERROR: final failure");
        assert_eq!(data["stdoutWindow"]["truncated"], true);
        assert!(serde_json::to_vec(&data).unwrap().len() <= DEFAULT_WORKSPACE_RESULT_BYTES);
    }

    #[test]
    fn escaped_streams_keep_the_exact_tail_and_requested_head() {
        let output = "tail\t🧪\n".repeat(400);
        let errors = "é\u{0000}\"\n".repeat(400);
        let fields = [
            TextField {
                pointer: "/stdout",
                window: "stdoutWindow",
                offset: "stdoutOffset",
                tail: true,
            },
            TextField {
                pointer: "/stderr",
                window: "stderrWindow",
                offset: "stderrOffset",
                tail: true,
            },
        ];
        let tail = text_result(
            json!({"stdout":output,"stderr":errors}),
            &fields,
            &json!({"stderrOffset":993,"maxBytes":1024}),
        )
        .unwrap();
        let count = tail["stderrWindow"]["returnedChars"].as_u64().unwrap() as usize;
        let head = errors.chars().skip(993).take(count).collect::<String>();
        assert!(output.ends_with(tail["stdout"].as_str().unwrap()));
        assert_eq!(tail["stderr"], head);
        assert_eq!(tail["stderrWindow"]["nextOffset"], 993 + count);
        assert_eq!(tail["stderrWindow"]["requestedOffset"], 993);
        assert_eq!(tail["stdoutWindow"]["returnedChars"], count);
        assert!(serde_json::to_vec(&tail).unwrap().len() <= 1024);
    }

    #[test]
    fn borrowed_output_preserves_redaction_and_character_offsets() {
        let prefix = "🧪 escaped \"path\"\n".repeat(300);
        let secret = "fixture-redaction-value";
        let stdout = format!("{prefix}password={secret}\n{}", "🦀 tail\n".repeat(200));
        let output = json!({
            "exitCode": 1,
            "stdout": stdout,
            "stderr": "Final error.",
            "metadata": {"note": format!("token={secret}")}
        });
        let fields = [
            TextField {
                pointer: "/activeOutput/stdout",
                window: "stdoutWindow",
                offset: "stdoutOffset",
                tail: true,
            },
            TextField {
                pointer: "/activeOutput/stderr",
                window: "stderrWindow",
                offset: "stderrOffset",
                tail: true,
            },
        ];
        let arguments =
            json!({"maxBytes": 1024, "stdoutOffset": prefix.chars().count() + "password".len()});
        let expected = text_result(json!({"activeOutput": output}), &fields, &arguments).unwrap();
        let actual = borrowed_text_result(
            json!({"activeOutput": command_output_metadata(&output)}),
            &[
                (fields[0], output["stdout"].as_str()),
                (fields[1], output["stderr"].as_str()),
            ],
            &arguments,
        )
        .unwrap();
        assert_eq!(actual, expected);
        assert!(actual["activeOutput"]["stdout"]
            .as_str()
            .unwrap()
            .starts_with("[REDACTED]"));
        assert_eq!(
            actual["activeOutput"]["metadata"]["note"],
            "token[REDACTED]"
        );
        assert!(!actual.to_string().contains(secret));
        assert_eq!(output["stdout"], stdout);
    }

    #[test]
    fn terminal_output_pages_reconstruct_exact_text_through_api_and_mcp() {
        use gyro_core::{CapabilityResponse, CapabilityResult, GyroPaths};
        let temp = tempfile::tempdir().unwrap();
        let paths = GyroPaths::from_base_dir(temp.path().join("gyro"));
        let _scope =
            gyro_core::efficiency::spill::SessionScope::start(&paths, uuid::Uuid::new_v4());
        let source: String = (0..600)
            .map(|line| format!("check {line} 🦀 é\tFailed assertion\n"))
            .collect();
        let mut cursor = 0;
        let mut restored = String::new();
        let mut pages = 0;
        loop {
            let data = terminal_capability::bound_terminal_result(
                json!({"pane":{"output":source,"status":"failed"},"completed":true,"exitCode":1}),
                &json!({"outputOffset":cursor,"maxBytes":4800}),
            )
            .unwrap();
            assert!(serde_json::to_vec(&data).unwrap().len() <= 4800);
            let response = CapabilityResponse::completed(
                "test",
                CapabilityResult {
                    call_id: uuid::Uuid::new_v4(),
                    capability_id: CapabilityId::TerminalRead,
                    summary: "Read model terminal output".into(),
                    data: data.clone(),
                    resource: None,
                },
            );
            let api: Value = serde_json::from_str(
                &gyro_core::provider_runtime::tool_batch::model_response_text(&response).unwrap(),
            )
            .unwrap();
            let native =
                crate::capabilities::mcp_server::capability_mcp_response(&paths, response, false)
                    .unwrap();
            let native: Value =
                serde_json::from_str(native["content"][0]["text"].as_str().unwrap()).unwrap();
            assert_eq!(api["result"]["data"], data);
            assert_eq!(native["data"], data);
            assert_eq!(data["outputWindow"]["requestedOffset"], cursor);
            let text = api["result"]["data"]["pane"]["output"].as_str().unwrap();
            assert_eq!(
                text.chars().count(),
                data["outputWindow"]["returnedChars"].as_u64().unwrap() as usize
            );
            restored.push_str(text);
            pages += 1;
            let Some(next) = data["outputWindow"]["nextOffset"].as_u64() else {
                break;
            };
            assert!(next > cursor);
            cursor = next;
        }
        assert!(pages > 1);
        assert_eq!(restored, source);
    }

    #[test]
    fn browser_tree_pages_keep_refs_and_mark_expandable_omissions() {
        let children = (0..200).map(|index| json!({"ref":format!("ref_{index}"),"role":"button","name":"🦀".repeat(120)})).collect::<Vec<_>>();
        let original = json!({"url":"https://example.com","title":"Example","page":{"url":"https://example.com","title":"Example","tree":{"ref":"root","role":"main","children":children}}});
        let bounded =
            browser_page_result(original.clone(), DEFAULT_WORKSPACE_RESULT_BYTES).unwrap();
        assert_eq!(bounded["page"]["tree"]["ref"], "root");
        assert_eq!(bounded["page"]["truncated"], true);
        assert!(bounded["page"]["tree"]["omittedChildren"].as_u64().unwrap() > 0);
        assert_eq!(bounded["page"]["tree"]["children"][0]["ref"], "ref_0");
        assert!(bounded["page"].get("url").is_none());
        assert!(serde_json::to_vec(&bounded).unwrap().len() <= DEFAULT_WORKSPACE_RESULT_BYTES);
    }

    #[test]
    fn browser_tree_budget_counts_escaped_text_and_omission_digit_growth() {
        let kept = json!({"ref":"kept","name":"Quoted \"label\"\n🦀"});
        let original = json!({
            "page":{"truncated":false,"tree":{"ref":"root","children":[
                kept,
                {"ref":"expand","omittedChildren":9,"children":[
                    {"ref":"removed","name":"Long quoted \"content\"\n🦀".repeat(16)}
                ]}
            ]}}
        });
        let expected = json!({
            "page":{"truncated":true,"tree":{"ref":"root","children":[
                kept, {"ref":"expand","omittedChildren":10,"children":[]}
            ]}}
        });
        let exact_budget = serde_json::to_vec(&expected).unwrap().len();
        assert_eq!(
            browser_page_result(original.clone(), exact_budget).unwrap(),
            expected
        );
        let tighter = browser_page_result(original, exact_budget - 1).unwrap();
        assert_eq!(tighter["page"]["tree"]["children"], json!([kept]));
        assert_eq!(tighter["page"]["tree"]["omittedChildren"], 1);
        assert!(serde_json::to_vec(&tighter).unwrap().len() < exact_budget);
    }

    #[test]
    fn observation_fixture_byte_reductions_keep_retrieval_metadata() {
        let log = json!({"pane":{"output":"x".repeat(512 * 1024),"outputRevision":7,"status":"exited","exitCode":1}});
        let bounded_log =
            terminal_capability::bound_terminal_result(log.clone(), &json!({})).unwrap();
        let task =
            json!({"stdout":"x".repeat(48_000),"stderr":"y".repeat(24_000),"status":"failed"});
        let bounded_task = terminal_capability::bound_command_result(&task, &json!({})).unwrap();
        let diagnostics = json!({"entries":(0..50).map(|index|json!({"message":"x".repeat(2000),"timestamp":index})).collect::<Vec<_>>(),"total":50,"offset":0});
        let bounded_diagnostics = array_result(
            diagnostics.clone(),
            "entries",
            DEFAULT_WORKSPACE_RESULT_BYTES,
        )
        .unwrap();
        for (name, original, bounded) in [
            ("terminal", log, bounded_log),
            ("task", task, bounded_task),
            ("console", diagnostics, bounded_diagnostics),
        ] {
            let before = serde_json::to_vec(&original).unwrap().len();
            let after = serde_json::to_vec(&bounded).unwrap().len();
            println!("{name} fixture: {before} -> {after} serialized result bytes");
            assert!(after <= DEFAULT_WORKSPACE_RESULT_BYTES);
            assert!(after * 4 < before);
        }
    }
}

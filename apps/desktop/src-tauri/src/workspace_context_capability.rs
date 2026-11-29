//! Small workspace overviews and retrievable pages of live IDE evidence.
use crate::{
    capability_output_budget, capability_workspace_helpers::workspace_result_byte_limit,
    ide::debug::redact_json_strings,
};
use gyro_core::WorkspaceContextSnapshot;
use serde_json::{json, Value};

pub(super) fn result(
    context: &WorkspaceContextSnapshot,
    bound_revision: u64,
    identity: Option<Value>,
    arguments: &Value,
) -> anyhow::Result<Value> {
    let max_bytes = workspace_result_byte_limit(arguments)?;
    capability_output_budget::offset(arguments, "offset")?;
    let section = arguments.get("section").map_or(Ok("overview"), |value| {
        value
            .as_str()
            .ok_or_else(|| anyhow::anyhow!("Workspace context section must be a string"))
    })?;
    let WorkspaceContextSnapshot {
        schema,
        workspace_key,
        revision,
        captured_at,
        availability,
        unavailable_reason,
        active_path,
        active_view,
        visible_tabs,
        buffers_complete,
        selection,
        buffers,
        diagnostics,
        test_failures,
        active_output,
    } = context;

    let mut data = json!({
        "schema": schema,
        "workspaceKey": workspace_key,
        "revision": revision,
        "capturedAt": captured_at,
        "availability": availability,
        "activePath": active_path,
        "activeView": active_view,
        "buffersComplete": buffers_complete,
        "selection": selection.as_ref().map(|value| copy_except(value, &["text"])),
        "boundRevision": bound_revision,
        "stale": *revision != bound_revision,
        "section": section,
        "sectionCounts": {
            "diagnostics": diagnostics.len(),
            "testFailures": test_failures.len(),
            "visibleTabs": visible_tabs.len(),
            "buffers": buffers.len(),
            "activeOutput": active_output.as_ref().is_some_and(|value| !value.is_null()),
        },
    });
    if let Some(reason) = unavailable_reason {
        data["unavailableReason"] = json!(reason);
    }
    if let Some(identity) = identity {
        data["workspaceIdentity"] = identity;
    }

    let output = active_output.as_deref().unwrap_or(&Value::Null);
    match section {
        "diagnostics" => return project_page(data, section, diagnostics, arguments, Value::clone),
        "testFailures" => {
            return project_page(data, section, test_failures, arguments, Value::clone)
        }
        "visibleTabs" => {
            return project_page(data, section, visible_tabs, arguments, |path| json!(path));
        }
        "buffers" => {
            return project_page(data, section, buffers, arguments, |buffer| {
                copy_except(buffer, &["content"])
            });
        }
        "activeOutput" => {
            if let Some(lines) = output.get("lines").and_then(Value::as_array) {
                data["activeOutput"] = copy_except(output, &["lines"]);
                return project_page(data, "lines", lines, arguments, Value::clone);
            }
            data["activeOutput"] = capability_output_budget::command_output_metadata(output);
            return capability_output_budget::borrowed_text_result(
                data,
                &[
                    (
                        capability_output_budget::TextField {
                            pointer: "/activeOutput/stdout",
                            window: "stdoutWindow",
                            offset: "stdoutOffset",
                            tail: true,
                        },
                        output["stdout"].as_str(),
                    ),
                    (
                        capability_output_budget::TextField {
                            pointer: "/activeOutput/stderr",
                            window: "stderrWindow",
                            offset: "stderrOffset",
                            tail: true,
                        },
                        output["stderr"].as_str(),
                    ),
                ],
                arguments,
            );
        }
        "overview" => {}
        _ => anyhow::bail!("Unknown Workspace context section"),
    }
    // Compute counts from the borrowed logs. Only their retained metadata
    // needs an owned value in the overview response.
    data["activeOutput"] = copy_except(output, &["lines", "stdout", "stderr"]);
    if let Some(object) = data["activeOutput"].as_object_mut() {
        if let Some(lines) = output.get("lines") {
            object.insert(
                "totalLines".into(),
                json!(lines.as_array().map_or(0, Vec::len)),
            );
        }
        for (key, count_key) in [("stdout", "stdoutChars"), ("stderr", "stderrChars")] {
            if let Some(text) = output.get(key) {
                object.insert(
                    count_key.into(),
                    json!(text.as_str().map_or(0, |text| text.chars().count())),
                );
            }
        }
    }
    let data = redact_json_strings(data);
    anyhow::ensure!(
        serde_json::to_vec(&data)?.len() <= max_bytes,
        "Workspace context metadata exceeds maxBytes; increase the byte budget"
    );
    Ok(data)
}

fn copy_except(value: &Value, excluded: &[&str]) -> Value {
    if let Some(fields) = value.as_object() {
        Value::Object(
            fields
                .iter()
                .filter(|(key, _)| !excluded.contains(&key.as_str()))
                .map(|(key, value)| (key.clone(), value.clone()))
                .collect(),
        )
    } else {
        value.clone()
    }
}

fn project_page<T>(
    mut data: Value,
    key: &str,
    entries: &[T],
    arguments: &Value,
    project: impl Fn(&T) -> Value,
) -> anyhow::Result<Value> {
    let max_bytes = workspace_result_byte_limit(arguments)?;
    let offset = capability_output_budget::offset(arguments, "offset")?.unwrap_or(0);
    let limit = capability_output_budget::offset(arguments, "limit")?
        .unwrap_or(20)
        .clamp(1, 1000);
    let start = offset.min(entries.len());
    let end = start.saturating_add(limit).min(entries.len());
    data[key] = Value::Array(entries[start..end].iter().map(project).collect());
    data["offset"] = json!(offset);
    data["total"] = json!(entries.len());
    capability_output_budget::array_result(data, key, max_bytes)
}

pub(super) fn diagnostics(
    context: &WorkspaceContextSnapshot,
    bound_revision: u64,
    arguments: &Value,
) -> anyhow::Result<Value> {
    let mut arguments = Value::Object(arguments.as_object().cloned().unwrap_or_default());
    arguments["section"] = "diagnostics".into();
    result(context, bound_revision, None, &arguments)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::capability_workspace_helpers::DEFAULT_WORKSPACE_RESULT_BYTES;

    fn context() -> WorkspaceContextSnapshot {
        let mut context = WorkspaceContextSnapshot::empty("/workspace");
        context.revision = 12;
        context.diagnostics = (0..50).map(|index| json!({"path":"src/main.rs","message":format!("Issue {index}: {}", "🦀".repeat(500)),"line":index+1})).collect();
        context.test_failures = (0..5)
            .map(|index| json!({"id":format!("test-{index}"),"message":"Failure detail"}))
            .collect();
        context.buffers =
            vec![json!({"path":"main.rs","content":"unsaved private text","dirty":true})];
        context.active_output = Some(std::sync::Arc::new(
            json!({"taskId":"verify","status":"failed","stdout":"x".repeat(100_000),"stderr":"FINAL FAILURE"}),
        ));
        context
    }

    #[test]
    fn overview_keeps_identity_revisions_and_output_status_without_full_evidence() {
        let context = context();
        let identity = json!({"revision":7,"roots":[{"id":"root-a","path":"/workspace"},{"id":"root-b","path":"/other"}]});
        let page = result(&context, 11, Some(identity.clone()), &json!({})).unwrap();
        assert_eq!(page["workspaceIdentity"], identity);
        assert_eq!(page["revision"], 12);
        assert_eq!(page["boundRevision"], 11);
        assert_eq!(page["stale"], true);
        assert_eq!(page["sectionCounts"]["diagnostics"], 50);
        assert_eq!(page["sectionCounts"]["testFailures"], 5);
        assert_eq!(page["activeOutput"]["status"], "failed");
        assert_eq!(page["activeOutput"]["stdoutChars"], 100_000);
        assert!(page["activeOutput"].get("stdout").is_none());
        assert!(serde_json::to_vec(&page).unwrap().len() <= DEFAULT_WORKSPACE_RESULT_BYTES);
        assert_eq!(context.diagnostics.len(), 50);
        assert_eq!(
            context.active_output.as_ref().unwrap()["stdout"]
                .as_str()
                .unwrap()
                .len(),
            100_000
        );
        println!(
            "Workspace context fixture: {} -> {} serialized bytes",
            serde_json::to_vec(&context).unwrap().len(),
            serde_json::to_vec(&page).unwrap().len()
        );
    }

    #[test]
    fn context_sections_page_all_evidence_without_mutating_live_state() {
        let context = context();
        let mut collected = Vec::new();
        let mut offset = 0;
        loop {
            let page = diagnostics(
                &context,
                12,
                &json!({"offset":offset,"limit":50,"maxBytes":8192}),
            )
            .unwrap();
            assert_eq!(page["revision"], 12);
            assert_eq!(page["stale"], false);
            assert!(serde_json::to_vec(&page).unwrap().len() <= 8192);
            collected.extend(page["diagnostics"].as_array().unwrap().iter().cloned());
            let Some(next) = page["nextOffset"].as_u64() else {
                break;
            };
            assert!(next > offset);
            offset = next;
        }
        assert_eq!(collected, context.diagnostics);
        let buffers = result(&context, 12, None, &json!({"section":"buffers"})).unwrap();
        assert_eq!(buffers["buffers"][0]["path"], "main.rs");
        assert!(buffers["buffers"][0].get("content").is_none());
        assert_eq!(context.buffers[0]["content"], "unsaved private text");
        let output = result(&context, 12, None, &json!({"section":"activeOutput"})).unwrap();
        assert_eq!(output["activeOutput"]["stderr"], "FINAL FAILURE");
        assert_eq!(output["stdoutWindow"]["truncated"], true);
        assert!(output["stdoutWindow"]["previousOffset"].as_u64().unwrap() > 0);
    }

    #[test]
    fn output_channel_lines_are_all_retrievable() {
        let mut context = context();
        let lines = (0..50)
            .map(|index| format!("line-{index}"))
            .collect::<Vec<_>>();
        context.active_output = Some(std::sync::Arc::new(
            json!({"id":"channel","label":"Output","lines":lines}),
        ));
        let page = result(
            &context,
            12,
            None,
            &json!({"section":"activeOutput","offset":20,"limit":20}),
        )
        .unwrap();
        assert_eq!(page["activeOutput"]["id"], "channel");
        assert_eq!(page["lines"][0], "line-20");
        assert_eq!(page["nextOffset"], 40);
        assert_eq!(page["total"], 50);
    }
}

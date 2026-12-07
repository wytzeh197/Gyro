use crate::ide::debug::redact_json_strings;
pub(super) use gyro_core::capabilities::DEFAULT_WORKSPACE_RESULT_BYTES;
use gyro_core::{CapabilityId, WorkspaceContextSnapshot};
use std::path::Path;
pub(super) const MIN_WORKSPACE_RESULT_BYTES: usize = 1024;

pub(super) fn json_escape_extra_bytes(byte: u8) -> usize {
    match byte {
        b'"' | b'\\' | 0x08 | b'\t' | b'\n' | 0x0c | b'\r' => 1,
        0x00..=0x1f => 5,
        _ => 0,
    }
}

/// Size of a JSON string's contents, without its surrounding quotes.
pub(super) fn encoded_text_bytes(text: &str) -> usize {
    text.len() + text.bytes().map(json_escape_extra_bytes).sum::<usize>()
}

pub(super) fn workspace_result_bytes_schema() -> serde_json::Value {
    serde_json::json!({
        "type": "integer", "minimum": MIN_WORKSPACE_RESULT_BYTES,
        "maximum": gyro_core::capabilities::MAX_CAPABILITY_RESULT_BYTES,
        "default": DEFAULT_WORKSPACE_RESULT_BYTES,
        "description": "Result size cap in bytes. Raise it only when the default page is not enough; out-of-range values are clamped."
    })
}

pub(super) fn workspace_read_bytes_schema() -> serde_json::Value {
    let mut schema = workspace_result_bytes_schema();
    schema["description"] =
        "Byte cap. Set up to 16384 explicitly for a contiguous page with default efficiency."
            .into();
    schema
}

/// An existence hint only: never read or substitute another file, follow a
/// symlink, enumerate the workspace, or broaden a failed read's authority.
pub(super) fn workspace_path_recovery(workspace: &Path, path: &str) -> String {
    let mut guidance = String::from("Resolve paths from the selected workspace root, not the last file's directory. Preserve the exact path in the user's request; a bare filename names a root file. Call gyro_workspace_list with path \".\" to locate existing files. Do not create a file merely because this read failed.");
    if let Some(name) = Path::new(path).file_name().and_then(|name| name.to_str()) {
        if path != name && !gyro_core::capability_path_is_sensitive(name) {
            let root_file = workspace.join(name);
            if root_file
                .symlink_metadata()
                .is_ok_and(|metadata| metadata.file_type().is_file())
                && gyro_core::security::assert_path_inside_workspace(workspace, Path::new(name))
                    .is_ok()
            {
                guidance.push_str(&format!(" Existing file with this name at the workspace root: {name:?}. Read that exact path if it is the file requested; no alternate file was read by this failed call."));
            }
        }
    }
    guidance
}

pub(super) fn redact_workspace_capability_result(
    id: CapabilityId,
    mut data: serde_json::Value,
) -> serde_json::Value {
    if matches!(
        id,
        CapabilityId::WorkspaceRead
            | CapabilityId::WorkspaceReadRange
            | CapabilityId::WorkspaceReadEditor
    ) {
        // These modules mask content before selecting/truncating it. A second
        // generic redaction would change source columns to a shorter marker.
        let content = data
            .as_object_mut()
            .and_then(|object| object.remove("content"));
        let mut data = redact_json_strings(data);
        if let Some(content) = content {
            data["content"] = content;
        }
        data
    } else if id == CapabilityId::WorkspaceSearch {
        if let Some(matches) = data.as_array_mut() {
            for matched in matches {
                // Search previews also preserve full-source UTF-16 ranges.
                let line = matched
                    .as_object_mut()
                    .and_then(|object| object.remove("line"));
                *matched = redact_json_strings(std::mem::take(matched));
                if let Some(line) = line {
                    matched["line"] = line;
                }
            }
        }
        data
    } else {
        redact_json_strings(data)
    }
}

pub(super) fn workspace_result_byte_limit(arguments: &serde_json::Value) -> anyhow::Result<usize> {
    let Some(value) = arguments.get("maxBytes").filter(|value| !value.is_null()) else {
        return Ok(DEFAULT_WORKSPACE_RESULT_BYTES);
    };
    // This is an observation-size hint, not a file range or permission. Repair
    // integer bounds here so every provider and direct broker call behaves the
    // same way without a failed read or another model round. Keep bad types
    // correctable rather than guessing what a string or fraction means.
    if value.as_i64().is_some_and(|bytes| bytes < 0) {
        return Ok(MIN_WORKSPACE_RESULT_BYTES);
    }
    let bytes = value.as_u64().ok_or_else(|| {
        anyhow::anyhow!(
            "capability argument `maxBytes` must be an integer or null; omit it to use the default"
        )
    })?;
    Ok(bytes.clamp(
        MIN_WORKSPACE_RESULT_BYTES as u64,
        gyro_core::capabilities::MAX_CAPABILITY_RESULT_BYTES as u64,
    ) as usize)
}

/// The root a call uses when it omits rootId. That is the chat's active root,
/// or the only root. Several roots and no active one still have to be named.
pub(super) fn implied_workspace_root_id(
    identity: &gyro_core::sessions::WorkspaceIdentity,
) -> Option<&str> {
    let active = identity.active_root_id.as_str();
    if identity.root(active).is_some() {
        return Some(active);
    }
    if identity.roots.len() == 1 {
        return Some(identity.roots[0].id.as_str());
    }
    None
}

#[derive(Debug)]
pub(super) struct OutsideWorkspaceInspectionPath(String);

impl std::fmt::Display for OutsideWorkspaceInspectionPath {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "The absolute path is outside the selected Workspace root. If you meant a Workspace-relative path, retry with {:?} without the leading slash.", self.0)
    }
}

impl std::error::Error for OutsideWorkspaceInspectionPath {}

/// Treat an exact absolute inspection path as relative to the already bound
/// root. The same permission and filesystem checks still resolve the target.
pub(super) fn relative_workspace_inspection_path(
    workspace: &Path,
    id: CapabilityId,
    arguments: &serde_json::Value,
) -> anyhow::Result<Option<String>> {
    let accepts_root = matches!(
        id,
        CapabilityId::WorkspaceList | CapabilityId::WorkspaceSearch
    );
    if !accepts_root
        && !matches!(
            id,
            CapabilityId::WorkspaceRead
                | CapabilityId::WorkspaceReadRange
                | CapabilityId::WorkspaceReadEditor
        )
    {
        return Ok(None);
    }
    let Some(path) = arguments
        .get("path")
        .and_then(serde_json::Value::as_str)
        .map(Path::new)
    else {
        return Ok(None);
    };
    if !accepts_root && (path == workspace || path == Path::new(".")) {
        anyhow::bail!(
            "This path is the Workspace directory. Pass the workspace-relative path of the file you need, or call gyro_workspace_list with path \".\" to inspect the directory."
        );
    }
    if !path.is_absolute() {
        return Ok(None);
    }
    if !path.starts_with(workspace) {
        // This is a syntax hint only. Never resolve or admit the absolute path.
        if let Ok(candidate) = relative_path_in_bound_root(Path::new("/"), path, false) {
            return Err(OutsideWorkspaceInspectionPath(candidate).into());
        }
    }
    relative_path_in_bound_root(workspace, path, accepts_root).map(Some)
}

/// Derive the same relative operand from an absolute spelling of the bound
/// root. This is lexical only; callers still resolve and check file targets.
pub(super) fn relative_path_in_bound_root(
    workspace: &Path,
    path: &Path,
    accepts_root: bool,
) -> anyhow::Result<String> {
    let relative = path
        .strip_prefix(workspace)
        .map_err(|_| anyhow::anyhow!("Use a path inside the selected Workspace root"))?;
    if accepts_root && relative.as_os_str().is_empty() {
        return Ok(".".into());
    }
    let normalized = gyro_core::normalize_capability_relative_path(
        relative
            .to_str()
            .ok_or_else(|| anyhow::anyhow!("Workspace path must be UTF-8"))?,
    )?;
    anyhow::ensure!(
        Path::new(&normalized)
            .components()
            .eq(relative.components()),
        "Use the exact workspace-relative path"
    );
    Ok(normalized)
}

pub(super) fn capability_uses_workspace_root(id: CapabilityId) -> bool {
    !matches!(
        id,
        CapabilityId::WorkspaceContext
            | CapabilityId::CodeModeDiscover
            | CapabilityId::CodeModeExecute
            | CapabilityId::BrowserTargets
            | CapabilityId::BrowserSelectTarget
            | CapabilityId::BrowserCapturePreview
            | CapabilityId::BrowserPreviewClick
            | CapabilityId::BrowserMouse
            | CapabilityId::BrowserOpen
            | CapabilityId::BrowserInspect
            | CapabilityId::BrowserReload
            | CapabilityId::BrowserScreenshot
            | CapabilityId::BrowserViewport
            | CapabilityId::BrowserNavigate
            | CapabilityId::BrowserBack
            | CapabilityId::BrowserForward
            | CapabilityId::BrowserClick
            | CapabilityId::BrowserType
            | CapabilityId::BrowserScroll
            | CapabilityId::BrowserFormInput
            | CapabilityId::BrowserReadPage
            | CapabilityId::BrowserFind
            | CapabilityId::BrowserConsole
            | CapabilityId::BrowserNetwork
            | CapabilityId::WebFetch
            | CapabilityId::WebSearch
            // The folder it opens is the argument, not one of this chat's roots.
            | CapabilityId::WorkspaceOpenFolder
            // Same list for every root; it does not read a root's files.
            | CapabilityId::ToolCatalog
    )
}

pub(super) fn normalize_workspace_context_paths(
    workspace: &Path,
    context: &mut WorkspaceContextSnapshot,
) -> anyhow::Result<()> {
    let workspace = workspace.canonicalize()?;
    let normalize = |path: &str| -> anyhow::Result<String> {
        let candidate = Path::new(path);
        if candidate.is_absolute() {
            let candidate =
                gyro_core::security::assert_path_inside_workspace(&workspace, candidate)?;
            return candidate
                .strip_prefix(&workspace)
                .map(|relative| relative.to_string_lossy().replace('\\', "/"))
                .map_err(anyhow::Error::from);
        }
        gyro_core::normalize_capability_relative_path(path)
    };
    context.active_path = context.active_path.as_deref().map(&normalize).transpose()?;
    context.visible_tabs = context
        .visible_tabs
        .iter()
        .map(|path| normalize(path))
        .collect::<anyhow::Result<Vec<_>>>()?;
    let normalize_value_path = |value: &mut serde_json::Value| -> anyhow::Result<()> {
        let Some(object) = value.as_object_mut() else {
            return Ok(());
        };
        let Some(path) = object
            .get("path")
            .and_then(serde_json::Value::as_str)
            .map(str::to_string)
        else {
            return Ok(());
        };
        object.insert("path".into(), serde_json::Value::String(normalize(&path)?));
        Ok(())
    };
    if let Some(selection) = context.selection.as_mut() {
        normalize_value_path(selection)?;
    }
    for buffer in &mut context.buffers {
        normalize_value_path(buffer)?;
    }
    for diagnostic in &mut context.diagnostics {
        normalize_value_path(diagnostic)?;
    }
    for test in &mut context.test_failures {
        normalize_value_path(test)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    #[test]
    fn workspace_result_budgets_repair_optional_size_hints() {
        assert_eq!(workspace_result_byte_limit(&json!({})).unwrap(), 16 * 1024);
        for (value, expected) in [
            (Value::Null, DEFAULT_WORKSPACE_RESULT_BYTES),
            (json!(-1), 1024),
            (json!(i64::MIN), 1024),
            (json!(0), 1024),
            (json!(1023), 1024),
            (json!(1024), 1024),
            (json!(4096), 4096),
            (json!(131072), 131072),
            (json!(131073), 131072),
            (json!(u64::MAX), 131072),
        ] {
            assert_eq!(
                workspace_result_byte_limit(&json!({"maxBytes":value})).unwrap(),
                expected,
                "maxBytes={value}"
            );
        }
        for value in [json!(1.5), json!("4096"), json!(true), json!({}), json!([])] {
            assert!(workspace_result_byte_limit(&json!({"maxBytes":value})).is_err());
        }
    }

    #[test]
    fn omitted_root_id_uses_the_active_root() {
        use gyro_core::sessions::{WorkspaceIdentity, WorkspaceRootIdentity};
        use std::path::PathBuf;
        let identity = |active: &str, ids: &[&str]| WorkspaceIdentity {
            schema: WorkspaceIdentity::SCHEMA.into(),
            revision: 1,
            roots: ids
                .iter()
                .map(|id| WorkspaceRootIdentity {
                    id: (*id).into(),
                    path: PathBuf::from(format!("/{id}")),
                })
                .collect(),
            active_root_id: active.into(),
            worktree_root_id: None,
        };
        let two = identity("root-b", &["root-a", "root-b"]);
        let only = identity("root-a", &["root-a"]);
        let stale_only = identity("missing", &["root-a"]);
        let stale_two = identity("missing", &["root-a", "root-b"]);
        let none = identity("missing", &[]);
        assert_eq!(implied_workspace_root_id(&two), Some("root-b"));
        assert_eq!(implied_workspace_root_id(&only), Some("root-a"));
        assert_eq!(implied_workspace_root_id(&stale_only), Some("root-a"));
        assert_eq!(implied_workspace_root_id(&stale_two), None);
        assert_eq!(implied_workspace_root_id(&none), None);
    }
}

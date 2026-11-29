//! Model-facing file lifecycle inside the Workspace: create, rename or move,
//! and delete.
//!
//! These run through the same root-asserted helpers the Workspace explorer
//! calls, so a model cannot take a lifecycle shortcut the user interface does
//! not have. The capability class is `WorkspaceWrite`, which the broker treats
//! as Ask: Full Access in a normal run applies the change immediately, and any
//! other posture asks the user first. Plan and Council never reach the
//! filesystem, because their policy denies the class outright.
use crate::workspace_edit_capability::assert_no_unsaved_editor_changes;
use crate::{
    capabilities::access::capability_argument_string,
    state::provider_run::BoundProviderCapabilityContext,
    workspace::{
        files::assert_workspace_entry,
        paths::{
            absolute_workspace_path, apply_path_history_action, create_workspace_path_impl,
            delete_workspace_path_impl, duplicate_workspace_path_impl, emit_workspace_path_change,
            path_history_change, rename_workspace_path_impl, same_workspace_folder,
            WorkspacePathChange,
        },
        types::{
            WorkspacePathCreateRequest, WorkspacePathDeleteRequest, WorkspacePathDuplicateRequest,
            WorkspacePathRenameRequest,
        },
    },
    workspace_path_history,
};
use gyro_core::{CapabilityId, CapabilityRequest, CapabilityResourceRef};
use serde_json::{json, Value};
use std::{fs, path::Path};

const WORKSPACE_PATH_SCHEMA: &str = "gyro.workspace-path.v1";

/// Everything the arguments say, before anything touches the filesystem.
#[derive(Debug, PartialEq)]
struct LifecycleRequest {
    path: String,
    kind: Option<String>,
    destination: Option<String>,
    expected_hash: Option<String>,
}

pub(super) fn execute(
    app: &tauri::AppHandle,
    bound: &BoundProviderCapabilityContext,
    request: &CapabilityRequest,
) -> anyhow::Result<(String, Value, Option<CapabilityResourceRef>)> {
    if request.capability_id == CapabilityId::WorkspaceUndoPath {
        let Some(action) = workspace_path_history::undo_checked(|action| {
            undo_action_in_workspace(&bound.workspace, action)
        })?
        else {
            return Ok((
                "Nothing to undo".to_string(),
                json!({
                    "schema": WORKSPACE_PATH_SCHEMA,
                    "action": "none",
                    "changes": [],
                }),
                None,
            ));
        };
        let change = path_history_change(&action);
        let data = serde_json::to_value(&change)?;
        emit_workspace_path_change(app, change);
        return Ok((
            "Undid the last workspace path change".to_string(),
            json!({
                "schema": WORKSPACE_PATH_SCHEMA,
                "action": "undo",
                "change": data,
            }),
            None,
        ));
    }
    let parsed = parse_arguments(request.capability_id, &request.arguments)?;
    let path = parsed.path.clone();
    assert_no_unsaved_editor_changes(app, bound, &path)?;
    let workspace_path = bound.workspace.to_string_lossy().to_string();
    // Recorded before the branches consume their inputs: what an open editor
    // needs to follow this change, in the shape the explorer commands announce.
    let change = WorkspacePathChange {
        action: match request.capability_id {
            CapabilityId::WorkspaceCreatePath | CapabilityId::WorkspaceDuplicatePath => "created",
            CapabilityId::WorkspaceMovePath => "moved",
            CapabilityId::WorkspaceRenamePath => match parsed.destination.as_deref() {
                Some(destination) if !same_workspace_folder(&path, destination) => "moved",
                _ => "renamed",
            },
            _ => "deleted",
        },
        path: absolute_workspace_path(&workspace_path, &path),
        destination: parsed
            .destination
            .as_deref()
            .map(|destination| absolute_workspace_path(&workspace_path, destination)),
        kind: parsed.kind.clone(),
        origin: "model",
    };
    let (summary, resource_label, data) = match request.capability_id {
        CapabilityId::WorkspaceCreatePath => {
            let kind = parsed.kind.clone().unwrap_or_default();
            create_workspace_path_impl(&WorkspacePathCreateRequest {
                workspace_path,
                path: path.clone(),
                kind: kind.clone(),
            })?;
            (
                format!("Created {kind} {path}"),
                path.clone(),
                json!({ "schema": WORKSPACE_PATH_SCHEMA, "action": "create", "path": path, "kind": kind }),
            )
        }
        CapabilityId::WorkspaceMovePath | CapabilityId::WorkspaceRenamePath => {
            let destination = parsed.destination.clone().unwrap_or_default();
            assert_no_unsaved_editor_changes(app, bound, &destination)?;
            rename_workspace_path_impl(&WorkspacePathRenameRequest {
                workspace_path,
                from_path: path.clone(),
                to_path: destination.clone(),
            })?;
            (
                format!("Moved {path} to {destination}"),
                destination.clone(),
                json!({
                    "schema": WORKSPACE_PATH_SCHEMA,
                    "action": "move",
                    "path": path,
                    "destination": destination,
                    // The explorer remaps open editors on its own; this is the
                    // mapping a non-interactive caller needs to follow them.
                    "editors": [{ "from": path, "to": destination }],
                }),
            )
        }
        CapabilityId::WorkspaceDuplicatePath => {
            let stat = duplicate_workspace_path_impl(&WorkspacePathDuplicateRequest {
                workspace_path,
                path: path.clone(),
            })?;
            (
                format!("Duplicated {path} as {}", stat.path),
                stat.path.clone(),
                json!({
                    "schema": WORKSPACE_PATH_SCHEMA,
                    "action": "duplicate",
                    "path": stat.path,
                    "source": path,
                }),
            )
        }
        CapabilityId::WorkspaceDeletePath => {
            let candidate = assert_workspace_entry(&bound.workspace, &path)?;
            assert_deletable(&candidate, &path, parsed.expected_hash.as_deref())?;
            delete_workspace_path_impl(&WorkspacePathDeleteRequest {
                workspace_path,
                path: path.clone(),
                expected_hash: parsed.expected_hash.clone(),
            })?;
            (
                format!("Deleted {path}"),
                path.clone(),
                json!({ "schema": WORKSPACE_PATH_SCHEMA, "action": "delete", "path": path }),
            )
        }
        other => anyhow::bail!("workspace_path_capability does not handle {other}"),
    };
    let resource = CapabilityResourceRef {
        id: format!("workspace:{}:{resource_label}", request.context.session_id),
        kind: "file".into(),
        label: resource_label,
    };
    // A model rename or delete reaches the explorer and every open editor the
    // same way the user's own action does; nothing in the interface has to know
    // the change came from a model.
    emit_workspace_path_change(app, change);
    Ok((summary, data, Some(resource)))
}

/// The explorer has global history, but a model is authorized for its bound
/// workspace only. Validate every workspace entry an inverse can touch before
/// the shared filesystem helper runs. The recorded Trash source intentionally
/// lives outside the workspace; only its restore destination is workspace data.
fn undo_action_in_workspace(
    workspace: &Path,
    action: &workspace_path_history::PathHistoryAction,
) -> anyhow::Result<workspace_path_history::PathHistoryAction> {
    use workspace_path_history::PathHistoryAction;
    let assert_entry =
        |path: &Path| gyro_core::security::assert_entry_inside_workspace(workspace, path);
    let checked = match action {
        PathHistoryAction::Created { path } => PathHistoryAction::Created {
            path: assert_entry(path)?,
        },
        PathHistoryAction::Moved { from, to } => PathHistoryAction::Moved {
            from: assert_entry(from)?,
            to: assert_entry(to)?,
        },
        PathHistoryAction::Trashed { original, trashed } => PathHistoryAction::Trashed {
            original: assert_entry(original)?,
            trashed: trashed.clone(),
        },
    };
    apply_path_history_action(&checked)
}

/// Validate the arguments for one lifecycle call. Kept separate from the
/// filesystem work so every refusal is a plain, testable decision.
fn parse_arguments(
    capability_id: CapabilityId,
    arguments: &Value,
) -> anyhow::Result<LifecycleRequest> {
    let path = gyro_core::normalize_capability_relative_path(capability_argument_string(
        arguments, "path",
    )?)?;
    let optional_string = |name: &str| {
        arguments
            .get(name)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
    };
    let request = match capability_id {
        CapabilityId::WorkspaceCreatePath => {
            let kind = capability_argument_string(arguments, "kind")?.to_ascii_lowercase();
            if kind != "file" && kind != "directory" {
                anyhow::bail!(
                    "capability argument `kind` must be `file` or `directory`. Nothing was created. Pass kind file or directory."
                );
            }
            LifecycleRequest {
                path,
                kind: Some(kind),
                destination: None,
                expected_hash: None,
            }
        }
        CapabilityId::WorkspaceRenamePath | CapabilityId::WorkspaceMovePath => {
            let destination = gyro_core::normalize_capability_relative_path(
                capability_argument_string(arguments, "destination")?,
            )?;
            if destination == path {
                anyhow::bail!(
                    "destination must differ from path. Nothing was changed. Pass a different destination."
                );
            }
            LifecycleRequest {
                path,
                kind: None,
                destination: Some(destination),
                expected_hash: None,
            }
        }
        CapabilityId::WorkspaceDuplicatePath => LifecycleRequest {
            path,
            kind: None,
            destination: None,
            expected_hash: None,
        },
        CapabilityId::WorkspaceDeletePath => LifecycleRequest {
            path,
            kind: None,
            destination: None,
            expected_hash: optional_string("expectedHash"),
        },
        other => anyhow::bail!("workspace_path_capability does not handle {other}"),
    };
    Ok(request)
}

/// Whether this exact path may be removed. Whether a path is a file or a
/// directory is only knowable from the filesystem, so the hash requirement for
/// files is decided here rather than while parsing arguments.
fn assert_deletable(
    candidate: &Path,
    path: &str,
    expected_hash: Option<&str>,
) -> anyhow::Result<()> {
    let Ok(metadata) = fs::symlink_metadata(candidate) else {
        anyhow::bail!("{path} does not exist. Nothing was deleted.");
    };
    if metadata.is_symlink() {
        // Deleting a link removes only the link, never what it points at.
        return Ok(());
    }
    if metadata.is_dir() {
        // `remove_dir` refuses a populated directory anyway; say why in words
        // the model can act on instead of surfacing a bare OS error.
        if fs::read_dir(candidate)?.next().is_some() {
            anyhow::bail!(
                "{path} is a directory that is not empty. Nothing was deleted. Delete its entries first, then retry."
            );
        }
        return Ok(());
    }
    // A file is deleted against the hash the model last read, so a changed file
    // is never removed by a stale decision.
    if expected_hash.is_none() {
        anyhow::bail!(
            "expectedHash is required when deleting a file. Nothing was deleted. Read the file and pass its contentHash as expectedHash."
        );
    }
    Ok(())
}

/// Tool schemas live here so `lib.rs` keeps a single delegation guard instead
/// of one arm per capability.
pub(super) fn schema(id: CapabilityId) -> Option<(Value, Vec<&'static str>)> {
    let (properties, required) = match id {
        CapabilityId::WorkspaceCreatePath => (
            json!({
                "path": {
                    "type": "string",
                    "description": "Workspace-relative path to create."
                },
                "kind": {
                    "type": "string",
                    "enum": ["file", "directory"],
                    "description": "Create an empty file or a directory; missing parent directories are created too. Give a new file its content with gyro_workspace_propose_edit instead."
                }
            }),
            vec!["path", "kind"],
        ),
        CapabilityId::WorkspaceRenamePath | CapabilityId::WorkspaceMovePath => (
            json!({
                "path": { "type": "string", "description": "Existing workspace-relative path to rename or move." },
                "destination": {
                    "type": "string",
                    "description": "New workspace-relative path, including a new file name. Missing parent directories are created; an existing path is refused so nothing is overwritten."
                }
            }),
            vec!["path", "destination"],
        ),
        CapabilityId::WorkspaceDuplicatePath => (
            json!({
                "path": { "type": "string", "description": "Existing workspace-relative file or folder to duplicate beside itself." }
            }),
            vec!["path"],
        ),
        CapabilityId::WorkspaceUndoPath => (json!({}), vec![]),
        CapabilityId::WorkspaceDeletePath => (
            json!({
                "path": { "type": "string", "description": "Workspace-relative path to delete. It is moved to the Trash, so the user can still recover it; gyro_workspace_undo restores it." },
                "expectedHash": {
                    "type": "string",
                    "description": "Hash returned when the file was read. Required for a file, so a changed file is never deleted by a stale decision."
                }
            }),
            vec!["path"],
        ),
        _ => return None,
    };
    Some((properties, required))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_undo_refuses_every_entry_in_another_workspace_before_mutation() {
        use workspace_path_history::PathHistoryAction;
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let workspace = root.join("workspace");
        let other = root.join("other");
        let trash = root.join("trash");
        for dir in [&workspace, &other, &trash] {
            fs::create_dir(dir).unwrap();
        }
        fs::write(other.join("created"), "other project").unwrap();
        fs::write(other.join("moved"), "other move").unwrap();
        fs::write(workspace.join("moved"), "local move").unwrap();
        fs::write(trash.join("deleted"), "recoverable").unwrap();

        // The UI's global inverse still works across projects. This was also
        // the model's previous route; its new bound helper must refuse it.
        let global_move = PathHistoryAction::Moved {
            from: other.join("old"),
            to: other.join("moved"),
        };
        let reverse = apply_path_history_action(&global_move).unwrap();
        assert_eq!(fs::read_to_string(other.join("old")).unwrap(), "other move");
        apply_path_history_action(&reverse).unwrap();

        for action in [
            PathHistoryAction::Created {
                path: other.join("created"),
            },
            PathHistoryAction::Moved {
                from: other.join("old"),
                to: other.join("moved"),
            },
            PathHistoryAction::Moved {
                from: other.join("old"),
                to: workspace.join("moved"),
            },
            PathHistoryAction::Moved {
                from: workspace.join("old"),
                to: other.join("moved"),
            },
            PathHistoryAction::Trashed {
                original: other.join("deleted"),
                trashed: trash.join("deleted"),
            },
        ] {
            let error = undo_action_in_workspace(&workspace, &action).unwrap_err();
            assert!(error.to_string().contains("outside workspace"), "{error}");
        }
        assert_eq!(
            fs::read_to_string(other.join("created")).unwrap(),
            "other project"
        );
        assert_eq!(
            fs::read_to_string(other.join("moved")).unwrap(),
            "other move"
        );
        assert_eq!(
            fs::read_to_string(workspace.join("moved")).unwrap(),
            "local move"
        );
        assert_eq!(
            fs::read_to_string(trash.join("deleted")).unwrap(),
            "recoverable"
        );
        assert!(!other.join("old").exists());
        assert!(!workspace.join("old").exists());
        assert!(!other.join("deleted").exists());
    }

    #[test]
    fn model_undo_restores_local_moves_and_trash_with_missing_parent_folders() {
        use workspace_path_history::PathHistoryAction;
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let workspace = root.join("workspace");
        fs::create_dir(&workspace).unwrap();
        fs::write(workspace.join("renamed"), "local content").unwrap();
        let inverse = undo_action_in_workspace(
            &workspace,
            &PathHistoryAction::Moved {
                from: workspace.join("missing/original"),
                to: workspace.join("renamed"),
            },
        )
        .unwrap();
        assert_eq!(
            fs::read_to_string(workspace.join("missing/original")).unwrap(),
            "local content"
        );
        assert!(!workspace.join("renamed").exists());
        assert_eq!(
            inverse,
            PathHistoryAction::Moved {
                from: workspace.join("renamed"),
                to: workspace.join("missing/original"),
            }
        );

        let trashed = root.join("trash-copy");
        fs::write(&trashed, "restored content").unwrap();
        undo_action_in_workspace(
            &workspace,
            &PathHistoryAction::Trashed {
                original: workspace.join("new-parent/restored"),
                trashed: trashed.clone(),
            },
        )
        .unwrap();
        assert_eq!(
            fs::read_to_string(workspace.join("new-parent/restored")).unwrap(),
            "restored content"
        );
        assert!(!trashed.exists());
    }

    #[cfg(unix)]
    #[test]
    fn model_undo_refuses_retargeted_parent_and_preserves_leaf_symlinks() {
        use std::os::unix::fs::symlink;
        use workspace_path_history::PathHistoryAction;
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let workspace = root.join("workspace");
        let outside = root.join("outside");
        fs::create_dir(&workspace).unwrap();
        fs::create_dir(&outside).unwrap();
        fs::write(outside.join("entry"), "must stay outside").unwrap();
        symlink(&outside, workspace.join("parent")).unwrap();
        for action in [
            PathHistoryAction::Created {
                path: workspace.join("parent/entry"),
            },
            PathHistoryAction::Moved {
                from: workspace.join("parent/old"),
                to: outside.join("entry"),
            },
            PathHistoryAction::Trashed {
                original: workspace.join("parent/restored"),
                trashed: outside.join("entry"),
            },
        ] {
            assert!(undo_action_in_workspace(&workspace, &action).is_err());
        }
        assert_eq!(
            fs::read_to_string(outside.join("entry")).unwrap(),
            "must stay outside"
        );
        assert!(!outside.join("restored").exists());

        for (index, target) in [outside.join("entry"), outside.join("missing")]
            .into_iter()
            .enumerate()
        {
            let renamed = workspace.join(format!("renamed-{index}"));
            let original = workspace.join(format!("original-{index}"));
            symlink(&target, &renamed).unwrap();
            undo_action_in_workspace(
                &workspace,
                &PathHistoryAction::Moved {
                    from: original.clone(),
                    to: renamed.clone(),
                },
            )
            .unwrap();
            assert_eq!(fs::read_link(&original).unwrap(), target);
            assert!(fs::symlink_metadata(&renamed).is_err());
        }
        assert_eq!(
            fs::read_to_string(outside.join("entry")).unwrap(),
            "must stay outside"
        );
    }

    #[test]
    fn create_requires_a_known_kind() {
        let directory = parse_arguments(
            CapabilityId::WorkspaceCreatePath,
            &json!({ "path": "src/new", "kind": "directory" }),
        )
        .unwrap();
        assert_eq!(directory.kind.as_deref(), Some("directory"));
        let mixed_case = parse_arguments(
            CapabilityId::WorkspaceCreatePath,
            &json!({ "path": "src/new", "kind": "File" }),
        )
        .unwrap();
        assert_eq!(mixed_case.kind.as_deref(), Some("file"));

        let error = parse_arguments(
            CapabilityId::WorkspaceCreatePath,
            &json!({ "path": "src/new", "kind": "symlink" }),
        )
        .unwrap_err()
        .to_string();
        assert!(error.contains("file` or `directory"), "{error}");
        assert!(error.contains("Nothing was created"), "{error}");
    }

    #[test]
    fn paths_stay_inside_the_workspace() {
        for path in ["../escape", "/etc/passwd", "src/../../outside"] {
            let error = parse_arguments(
                CapabilityId::WorkspaceDeletePath,
                &json!({ "path": path, "expectedHash": "abc" }),
            )
            .unwrap_err()
            .to_string();
            assert!(
                error.contains("inside the current workspace"),
                "{path}: {error}"
            );
        }
    }

    #[test]
    fn rename_needs_a_different_destination() {
        let error = parse_arguments(
            CapabilityId::WorkspaceRenamePath,
            &json!({ "path": "src/a.ts", "destination": "src/a.ts" }),
        )
        .unwrap_err()
        .to_string();
        assert!(error.contains("must differ"), "{error}");
        assert!(error.contains("Nothing was changed"), "{error}");

        let moved = parse_arguments(
            CapabilityId::WorkspaceRenamePath,
            &json!({ "path": "src/a.ts", "destination": "lib/a.ts" }),
        )
        .unwrap();
        assert_eq!(moved.destination.as_deref(), Some("lib/a.ts"));
    }

    #[test]
    fn deleting_a_file_requires_the_hash_it_was_read_at() {
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join("a.ts");
        fs::write(&file, "content").unwrap();

        let error = assert_deletable(&file, "a.ts", None)
            .unwrap_err()
            .to_string();
        assert!(error.contains("expectedHash is required"), "{error}");
        assert!(error.contains("Nothing was deleted"), "{error}");
        assert!(assert_deletable(&file, "a.ts", Some("deadbeef")).is_ok());

        let missing = temp.path().join("absent.ts");
        let error = assert_deletable(&missing, "absent.ts", Some("deadbeef"))
            .unwrap_err()
            .to_string();
        assert!(error.contains("does not exist"), "{error}");
        assert!(error.contains("Nothing was deleted"), "{error}");
    }

    #[test]
    fn a_populated_directory_is_refused_with_an_actionable_message() {
        let temp = tempfile::tempdir().unwrap();
        let empty = temp.path().join("empty");
        fs::create_dir(&empty).unwrap();
        // An empty directory needs no hash: there is no file content to guard.
        assert!(assert_deletable(&empty, "empty", None).is_ok());

        let full = temp.path().join("full");
        fs::create_dir(&full).unwrap();
        fs::write(full.join("child.txt"), "content").unwrap();
        let error = assert_deletable(&full, "full", None)
            .unwrap_err()
            .to_string();
        assert!(error.contains("not empty"), "{error}");
        assert!(error.contains("Nothing was deleted"), "{error}");
    }

    #[test]
    fn schemas_require_the_arguments_each_tool_needs() {
        let (_, required) = schema(CapabilityId::WorkspaceCreatePath).unwrap();
        assert_eq!(required, vec!["path", "kind"]);
        let (_, required) = schema(CapabilityId::WorkspaceRenamePath).unwrap();
        assert_eq!(required, vec!["path", "destination"]);
        let (properties, required) = schema(CapabilityId::WorkspaceDeletePath).unwrap();
        assert!(properties["expectedHash"].is_object());
        assert_eq!(required, vec!["path"]);
        assert!(schema(CapabilityId::WorkspaceRead).is_none());
    }

    #[cfg(unix)]
    #[test]
    fn lifecycle_actions_on_a_symlink_never_touch_its_target() {
        use std::os::unix::fs::symlink;

        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let workspace_path = root.to_string_lossy().to_string();
        fs::write(root.join("AGENTS.md"), "keep").unwrap();
        fs::create_dir(root.join("docs")).unwrap();
        fs::write(root.join("docs/guide.md"), "keep").unwrap();
        symlink("AGENTS.md", root.join("CLAUDE.md")).unwrap();
        symlink("docs", root.join("docs-link")).unwrap();

        assert!(assert_deletable(&root.join("CLAUDE.md"), "CLAUDE.md", None).is_ok());
        for path in ["CLAUDE.md", "docs-link"] {
            delete_workspace_path_impl(&WorkspacePathDeleteRequest {
                workspace_path: workspace_path.clone(),
                path: path.into(),
                expected_hash: None,
            })
            .unwrap();
            assert!(fs::symlink_metadata(root.join(path)).is_err(), "{path}");
        }
        assert_eq!(fs::read_to_string(root.join("AGENTS.md")).unwrap(), "keep");
        assert_eq!(
            fs::read_to_string(root.join("docs/guide.md")).unwrap(),
            "keep"
        );

        symlink("AGENTS.md", root.join("CLAUDE.md")).unwrap();
        rename_workspace_path_impl(&WorkspacePathRenameRequest {
            workspace_path,
            from_path: "CLAUDE.md".into(),
            to_path: "RULES.md".into(),
        })
        .unwrap();
        assert!(fs::symlink_metadata(root.join("RULES.md"))
            .unwrap()
            .is_symlink());
        assert_eq!(fs::read_to_string(root.join("AGENTS.md")).unwrap(), "keep");
    }
}

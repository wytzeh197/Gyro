//! Initial workspace schema selection for native API tool loops.
use super::{
    catalog::{delegation_tool, ToolCatalog},
    prompts::{needs_surface_guide, needs_web_research_guidance, user_requests_gyro_browser},
    tool_batch,
    types::{ChatMode, ProviderChatRequest},
};
use crate::{
    efficiency::Config, CapabilityId, CapabilityResponse, CapabilityRunMode, CapabilityStatus,
};
use serde_json::Value;

pub(super) const WORKSPACE_CATALOG_EXPANDED: &str = "All permitted Gyro tool schemas are now available. Retry any deferred call using its advertised arguments and continue from the completed tool results.";
pub(super) const READ_ONLY_WORKSPACE_GUIDANCE: &str = "First call gyro_workspace_read separately for each requested path. Its required argument is path. Answer using the values from the tool results.";
const READ_ONLY_ANSWER_GUIDANCE: &str = "Answer only the requested facts from the tool results. Keep each value with its unit and give it once, in the requested format.";
pub(super) const WORKSPACE_TOOL_GUIDANCE: &str = "\nUse workspace-relative file paths without a leading slash. Copy exact paths from the user or tool results. Use gyro_workspace_edit for exact replacements. Call gyro_tool_catalog if a needed tool is missing.";
pub(super) const READ_ONLY_TOOL_GUIDANCE: &str = "\nUse workspace-relative file paths without a leading slash. Copy exact paths from the user or tool results. Call gyro_tool_catalog if a needed tool is missing.";
pub(super) const WORKSPACE_TEST_GUIDANCE: &str = "\nRun explicit test commands with gyro_workspace_run_command. Pass the executable as program and each argument in args. For commands at the workspace root use cwd \".\" or omit cwd. Use a different cwd when the request calls for that directory.";

#[derive(Clone, Copy)]
pub(super) struct Focus {
    pub read_only: bool,
    answer_guidance_sent: bool,
}

impl Focus {
    pub(super) fn select(
        catalog: &dyn ToolCatalog,
        mode: CapabilityRunMode,
        allow_delegation: bool,
        config: &Config,
        request: &ProviderChatRequest,
    ) -> Option<(Self, Vec<Value>)> {
        if !config.policies()
            || !config.focused_workspace_catalog
            || config.compact_tool_catalog
            || !explicitly_workspace_task(request)
        {
            return None;
        }
        let descriptors = catalog.descriptors(mode).collect::<Vec<_>>();
        if !descriptors
            .iter()
            .any(|descriptor| descriptor.id == CapabilityId::ToolCatalog)
        {
            return None;
        }
        let focus = Self {
            read_only: read_only_workspace_request(&request.message)
                && descriptors
                    .iter()
                    .any(|descriptor| descriptor.id == CapabilityId::WorkspaceRead),
            answer_guidance_sent: false,
        };
        let tools = tool_batch::model_tools_from_descriptors(
            catalog,
            descriptors
                .into_iter()
                .filter(|descriptor| focus.includes(descriptor.id)),
            allow_delegation,
            config,
        );
        Some((focus, tools))
    }

    fn includes(self, id: CapabilityId) -> bool {
        if self.read_only {
            focused_read_tool(id)
        } else {
            focused_workspace_tool(id)
        }
    }

    /// Put the answer-format instruction beside the first successful file
    /// evidence, once per turn. The existing next generation can still read more.
    pub(super) fn take_answer_guidance(&mut self, results: &[CapabilityResponse]) -> Option<Value> {
        if !self.read_only
            || self.answer_guidance_sent
            || results.iter().any(|response| {
                response.status != CapabilityStatus::Completed
                    || response.error.is_some()
                    || response.result.is_none()
            })
            || !results.iter().any(|response| {
                response.result.as_ref().is_some_and(|result| {
                    matches!(
                        result.capability_id,
                        CapabilityId::WorkspaceRead | CapabilityId::WorkspaceReadRange
                    )
                })
            })
        {
            return None;
        }
        self.answer_guidance_sent = true;
        Some(serde_json::json!({"role":"user", "content":READ_ONLY_ANSWER_GUIDANCE}))
    }

    /// Defer the omitted tool and later calls in the same batch, which can
    /// depend on it. The broker still decides whether a retried call may run.
    pub(super) fn defer(
        self,
        id: CapabilityId,
        deferred: &mut usize,
        catalog: &dyn ToolCatalog,
        mode: CapabilityRunMode,
        allow_delegation: bool,
    ) -> Option<&'static str> {
        if self.includes(id) && *deferred == 0 {
            return None;
        }
        let available = (allow_delegation || !delegation_tool(id))
            && catalog
                .descriptors(mode)
                .any(|descriptor| descriptor.id == id);
        if !available {
            return Some("This tool is not available in the current mode. No action was executed.");
        }
        let message = if *deferred > 0 {
            "This tool was deferred because an earlier call in this batch was deferred. No action was executed. Retry the earlier call before requesting actions that depend on it."
        } else {
            "This tool was deferred. No action was executed. The full tool catalog will be available on the next response."
        };
        *deferred += 1;
        Some(message)
    }
}

fn focused_read_tool(id: CapabilityId) -> bool {
    matches!(
        id,
        CapabilityId::WorkspaceContext
            | CapabilityId::WorkspaceList
            | CapabilityId::WorkspaceSearch
            | CapabilityId::WorkspaceRead
            | CapabilityId::WorkspaceReadRange
            | CapabilityId::ToolCatalog
    )
}

fn focused_workspace_tool(id: CapabilityId) -> bool {
    focused_read_tool(id)
        || matches!(
            id,
            CapabilityId::WorkspaceEdit
                | CapabilityId::WorkspaceRunCommand
                | CapabilityId::WorkspaceRunTask
                | CapabilityId::WorkspaceRunTest
                | CapabilityId::WorkspaceGitStatus
                | CapabilityId::WorkspaceDiff
        )
}

fn read_only_workspace_request(message: &str) -> bool {
    let message = message
        .trim()
        .trim_end_matches(['.', '!'])
        .to_ascii_lowercase();
    let message = message.strip_prefix("please ").unwrap_or(&message);
    let Some(task) = [
        "do not edit files",
        "do not edit any files",
        "do not edit anything",
        "don't edit files",
        "don't edit any files",
        "don't edit anything",
        "do not modify files",
        "do not modify any files",
    ]
    .into_iter()
    .find_map(|constraint| message.strip_suffix(constraint)) else {
        return false;
    };
    [
        "read ",
        "inspect ",
        "compare ",
        "use workspace read ",
        "use `gyro_workspace_read` ",
        "use gyro_workspace_read ",
    ]
    .into_iter()
    .any(|prefix| task.starts_with(prefix))
        && !task
            .split(|character: char| !character.is_ascii_alphanumeric())
            .any(|word| {
                matches!(
                    word,
                    "edit"
                        | "write"
                        | "replace"
                        | "fix"
                        | "create"
                        | "delete"
                        | "rename"
                        | "run"
                        | "execute"
                        | "image"
                        | "images"
                        | "screenshot"
                        | "png"
                        | "jpg"
                        | "jpeg"
                        | "webp"
                        | "svg"
                        | "link"
                        | "links"
                )
            })
}

fn explicitly_workspace_task(request: &ProviderChatRequest) -> bool {
    if request.mode != ChatMode::Normal
        || request.workspace_path.is_none()
        || !request.attachments.is_empty()
        || needs_surface_guide(&request.message)
        || needs_web_research_guidance(&request.message)
        || user_requests_gyro_browser(&request.message)
    {
        return false;
    }
    let message = request.message.to_ascii_lowercase();
    let mut workspace = false;
    let mut action = false;
    for word in message.split(|c: char| !c.is_ascii_alphanumeric() && c != '_') {
        if word.starts_with("gyro_") {
            if !CapabilityId::from_provider_tool_name(word)
                .is_some_and(|id| id != CapabilityId::ToolCatalog && focused_workspace_tool(id))
            {
                return false;
            }
            workspace = true;
            action = true;
        }
        workspace |= word == "workspace";
        action |= matches!(
            word,
            "read"
                | "inspect"
                | "edit"
                | "fix"
                | "repair"
                | "replace"
                | "test"
                | "verify"
                | "update"
        );
    }
    workspace && action
}

#[cfg(test)]
mod focused_catalog_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn answer_guidance_follows_successful_read_evidence_only_once() {
        let mut focus = Focus {
            read_only: true,
            answer_guidance_sent: false,
        };
        let call_id = uuid::Uuid::new_v4();
        let read = CapabilityResponse::completed(
            "test",
            crate::CapabilityResult {
                call_id,
                capability_id: CapabilityId::WorkspaceRead,
                summary: "Read fixture".into(),
                data: json!({"content":"const LIMIT: usize = 2048;"}),
                resource: None,
            },
        );
        let failed = CapabilityResponse::failed("test", call_id, "missing", "Read failed");
        assert_eq!(focus.take_answer_guidance(&[]), None);
        assert_eq!(focus.take_answer_guidance(&[read.clone(), failed]), None);
        assert_eq!(
            focus.take_answer_guidance(std::slice::from_ref(&read)),
            Some(json!({"role":"user", "content":READ_ONLY_ANSWER_GUIDANCE}))
        );
        assert_eq!(focus.take_answer_guidance(&[read]), None);
    }

    #[test]
    fn focused_catalog_requires_explicit_workspace_intent() {
        let mut request: ProviderChatRequest = serde_json::from_value(json!({
            "sessionId": "fixture", "providerId": "ollama", "workspacePath": "/fixture",
            "message": "Inspect src/main.mjs in the workspace"
        }))
        .unwrap();
        assert!(explicitly_workspace_task(&request));
        for (message, expected) in [
            ("Use `gyro_workspace_read` on src/main.mjs", true),
            ("Read the workspace file and open Gyro Browser", false),
            ("Edit the workspace and run `gyro_workspace_check`", false),
            ("Edit the workspace based on https://example.com", false),
            ("Edit the workspace and open App Preview", false),
            ("What was the last change?", false),
        ] {
            request.message = message.into();
            assert_eq!(explicitly_workspace_task(&request), expected, "{message}");
        }
        request.message = "Read the workspace file".into();
        request.mode = ChatMode::Plan;
        assert!(!explicitly_workspace_task(&request));
        request.mode = ChatMode::Normal;
        request.workspace_path = None;
        assert!(!explicitly_workspace_task(&request));
    }

    #[test]
    fn read_only_catalog_requires_an_explicit_inspection_and_edit_limit() {
        for (message, expected) in [
            (
                "Use workspace read tools to inspect source files. Do not edit files.",
                true,
            ),
            (
                "Please read the workspace file src/main.rs. Don't edit any files.",
                true,
            ),
            (
                "Read crates/gyro-core/src/efficiency/prefix_retention.rs in this workspace. Report the constants. Do not edit anything.",
                true,
            ),
            (
                "Read src/main.rs in the workspace. Then run the tests. Don't edit anything.",
                false,
            ),
            (
                "Read src/main.rs in the workspace. Then run the tests. Do not edit files.",
                false,
            ),
            (
                "Inspect the workspace screenshot. Do not edit files.",
                false,
            ),
            (
                "Read the workspace file and provide a link. Do not edit files.",
                false,
            ),
            (
                "Read and fix the workspace source. Do not edit files.",
                false,
            ),
            ("Read the file and report what you find.", false),
        ] {
            assert_eq!(read_only_workspace_request(message), expected, "{message}");
        }
    }
}

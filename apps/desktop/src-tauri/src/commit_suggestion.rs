//! Let a completed implementation offer a local commit through the existing
//! question card. The answer returns to the same chat and normal tool policy.
use crate::providers::chat_types::{ChatMode, ProviderChatRequest};

const COMMIT_QUESTION_EXAMPLE: &str = r#"
GYRO_QUESTIONS: {"questions":[{"question":"Should I commit these changes?","options":[{"label":"Commit changes","detail":"Create a local commit of this task's changes."},{"label":"Review first","detail":"Show the diff and proposed commit message before committing."},{"label":"Not now","detail":"Leave the changes uncommitted."}]}]}
"#;

const COMMIT_SUGGESTION_INSTRUCTION: &str = concat!(
    "After verified requested edits, confirm this task's uncommitted changes with fresh gyro_workspace_git_status and scoped diffs. ",
    "Summarize results, checks and scope. Ask 'Should I commit these changes?' with the GYRO_QUESTIONS card: Commit changes, Review first, or Not now. Do not send this ask as a decision artifact. ",
    "Skip for read-only, failed, unfinished, clean, non-Git or conflicted work and others' changes. Delegates report to their parent. ",
    "Honor prior authorization and refusals. Offer once per change. Review first shows the diff and proposed message, then waits for approval. ",
    "Not now, skipping, dismissal and silence leave changes uncommitted. Before an approved commit, recheck status and diff, preserve unrelated staged and unstaged changes, and commit only the agreed scope. ",
    "Confirm the commit. Ask if scope is unclear. Local commits need no GitHub sign-in. Push, PR, merge and release need separate authorization. ",
    "Use gyro_github_status only for a separately requested GitHub action.",
);

/// The question dock for a commit ask. A decision artifact with this title is
/// rewritten into this payload so the chat does not draw the inline card.
pub(crate) fn commit_question_payload() -> Option<serde_json::Value> {
    let json = COMMIT_QUESTION_EXAMPLE
        .trim()
        .strip_prefix("GYRO_QUESTIONS:")?
        .trim();
    serde_json::from_str(json).ok()
}

pub(super) fn guidance(
    request: &ProviderChatRequest,
    supports_tools: bool,
    resumed: bool,
) -> Option<String> {
    (supports_tools
        && request.mode == ChatMode::Normal
        && request
            .workspace_path
            .as_deref()
            .is_some_and(|path| !path.trim().is_empty()))
    .then(|| {
        if resumed {
            COMMIT_SUGGESTION_INSTRUCTION.to_string()
        } else {
            format!(
                "{COMMIT_SUGGESTION_INSTRUCTION}\n{}",
                COMMIT_QUESTION_EXAMPLE.trim()
            )
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::{
        markers::strip_hidden_control_markers,
        prompt::{provider_context_message_with_capabilities_for_turn, PromptTurn},
    };

    fn request() -> ProviderChatRequest {
        serde_json::from_value(serde_json::json!({
            "sessionId": "commit-suggestion-test",
            "providerId": "anthropic",
            "message": "Fix the search bug.",
            "workspacePath": "/tmp/project",
        }))
        .unwrap()
    }

    fn prompt(request: &ProviderChatRequest, tools: bool, resumed: bool) -> String {
        provider_context_message_with_capabilities_for_turn(
            request,
            None,
            tools,
            false,
            PromptTurn {
                resumed,
                approvals_sent_separately: false,
                standing_rules_sent_separately: false,
            },
        )
    }

    #[test]
    fn commit_suggestion_reaches_new_and_resumed_workspace_turns() {
        let mut request = request();
        for provider in ["anthropic", "openai", "google", "ollama"] {
            request.provider_id = provider.into();
            for resumed in [false, true] {
                let prompt = prompt(&request, true, resumed);
                assert_eq!(prompt.matches(COMMIT_SUGGESTION_INSTRUCTION).count(), 1);
                assert_eq!(prompt.contains(COMMIT_QUESTION_EXAMPLE.trim()), !resumed);
            }
        }
    }

    #[test]
    fn commit_suggestion_is_absent_without_mutating_workspace_tools() {
        let mut request = request();
        for resumed in [false, true] {
            for mode in [ChatMode::Plan, ChatMode::Council] {
                request.mode = mode;
                assert!(!prompt(&request, true, resumed).contains(COMMIT_SUGGESTION_INSTRUCTION));
            }
            request.mode = ChatMode::Normal;
            assert!(!prompt(&request, false, resumed).contains(COMMIT_SUGGESTION_INSTRUCTION));
            for path in [None, Some("".into()), Some("  ".into())] {
                request.workspace_path = path;
                assert!(!prompt(&request, true, resumed).contains(COMMIT_SUGGESTION_INSTRUCTION));
            }
            request.workspace_path = Some("/tmp/project".into());
        }
    }

    #[test]
    fn commit_suggestion_example_becomes_a_question_payload() {
        let marker = COMMIT_QUESTION_EXAMPLE.trim();
        let reply =
            strip_hidden_control_markers(&format!("Fixed search; checks passed.\n{marker}"));
        assert_eq!(reply.message.trim(), "Fixed search; checks passed.");
        let questions = reply.questions.unwrap();
        assert_eq!(
            questions["questions"][0]["question"],
            "Should I commit these changes?"
        );
        let options = questions["questions"][0]["options"].as_array().unwrap();
        assert_eq!(options.len(), 3);
        assert!(options.iter().all(|option| option["label"].is_string()));
        assert!(options
            .iter()
            .all(|option| option.get("recommended").is_none()));
    }
}

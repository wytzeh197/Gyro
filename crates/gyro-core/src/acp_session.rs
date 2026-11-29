//! How each ACP CLI runs a session.
//!
//! The JSON-RPC connection is shared. The session is not: model selection,
//! reopen, questions, and usage follow the CLI that was launched. A fake
//! program used in tests keeps the label's accounting, and only a real `grok`
//! binary takes Grok's process-flag session.

use crate::acp_usage::AcpProvider;
use std::ffi::OsStr;
use std::path::Path;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AcpModelSelection {
    /// Model and effort are process flags. The turn never calls
    /// `session/set_model` or `session/set_config_option`.
    ProcessFlags,
    /// `session/set_model`, with a catalog leaf translated onto the id the
    /// agent offered. `fail_closed` ends the turn when that call is rejected.
    SessionSetModel { fail_closed: bool },
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AcpModePolicy {
    /// Plan mode may send `session/set_mode` "plan". A failure stays on the turn.
    OptionalPlan,
    /// After every open, load, and parked follow-up, set "plan" or "agent".
    /// A failure ends the turn. Cursor does this. So does the real Grok binary:
    /// `grok agent stdio` ignores `--permission-mode plan`, and `session/set_mode`
    /// is how that process enters and leaves plan mode.
    ReapplyAgentOrPlan,
    /// After every open, load, and parked follow-up, set the ACP session mode
    /// that matches Gyro's chat mode and approval posture. A failure ends the
    /// turn so the agent never silently runs in the wrong access mode:
    /// - Kimi (`kimi acp`) starts in `default` regardless of `--yolo`/`--auto`
    ///   and switches via `session/set_mode` (`plan` / `default` / `auto` / `yolo`).
    /// - Antigravity (`agy acp`) switches via `session/set_mode`
    ///   (`plan` / `default` / `auto` / `auto`, with `--dangerously-skip-permissions`
    ///   for Full Access).
    PostureModes {
        ask: &'static str,
        approve_for_me: &'static str,
        full_access: &'static str,
    },
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AcpReopenPreference {
    ResumeThenLoad,
    LoadThenResume,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AcpQuestionPolicy {
    None,
    /// `cursor/ask_question` and `cursor/create_plan` end the turn as a chat handoff.
    CursorHandoff,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AcpPromptContext {
    None,
    Grok,
    OpenCode,
}

/// Decisions for one live ACP process.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct AcpTurnProfile {
    pub model: AcpModelSelection,
    pub mode: AcpModePolicy,
    pub reopen: AcpReopenPreference,
    pub questions: AcpQuestionPolicy,
    pub prompt_context: AcpPromptContext,
    pub advertise_status_line: bool,
    pub usage_probe: bool,
    pub recover_sandbox_mismatch: bool,
    pub managed_agent: bool,
}

/// Launch identity for a provider id. Argv for a posture still comes from
/// [`crate::acp_permission_args`].
pub struct AcpProviderIdentity {
    pub provider_id: &'static str,
    pub label: &'static str,
    pub program: &'static str,
    pub default_args: &'static [&'static str],
    pub auth_methods: &'static [&'static str],
    pub cursor_kind: &'static str,
    pub default_model: &'static str,
    pub runner: &'static str,
    /// Model and effort are process arguments.
    pub model_on_process: bool,
}

const IDENTITIES: &[AcpProviderIdentity] = &[
    AcpProviderIdentity {
        provider_id: "kimi",
        label: "Kimi",
        program: "kimi",
        default_args: &["acp"],
        auth_methods: &["login"],
        cursor_kind: "kimi-acp-session",
        default_model: "k3",
        runner: "kimi-acp",
        model_on_process: false,
    },
    AcpProviderIdentity {
        provider_id: "xai",
        label: "xAI",
        program: "grok",
        // --no-leader keeps Grok in ACP client mode. Model and effort are
        // appended when the turn sets them.
        default_args: &[
            "--no-auto-update",
            "--permission-mode",
            "default",
            "agent",
            "--no-leader",
            "stdio",
        ],
        auth_methods: &["xai.api_key", "cached_token"],
        cursor_kind: "xai-acp-session",
        default_model: "grok-4.7",
        runner: "grok-acp",
        model_on_process: true,
    },
    // Gemini is not in the picker. The row stays so an old session still resolves.
    AcpProviderIdentity {
        provider_id: "gemini",
        label: "Gemini",
        program: "gemini",
        default_args: &["--acp"],
        auth_methods: &["oauth-personal", "gemini-api-key", "vertex-ai", "login"],
        cursor_kind: "gemini-acp-session",
        default_model: "gemini-default",
        runner: "gemini-acp",
        model_on_process: false,
    },
    AcpProviderIdentity {
        provider_id: "cursor",
        label: "Cursor",
        program: "cursor-agent",
        default_args: &["acp"],
        auth_methods: &["cursor_login"],
        cursor_kind: "cursor-acp-session",
        default_model: "cursor-default",
        runner: "cursor-acp",
        model_on_process: false,
    },
    AcpProviderIdentity {
        provider_id: "opencode",
        label: "OpenCode",
        program: "opencode",
        default_args: &["acp"],
        auth_methods: &["opencode-login"],
        cursor_kind: "opencode-acp-session",
        default_model: "opencode-default",
        runner: "opencode-acp",
        model_on_process: false,
    },
    // Official `agy acp` with no extra flags. Auth uses whatever the server
    // advertises. Model selection is fail-closed and limited to Gemini ids
    // before this process starts.
    AcpProviderIdentity {
        provider_id: "antigravity",
        label: "Google Antigravity",
        program: "agy",
        default_args: &["acp"],
        auth_methods: &[],
        cursor_kind: "antigravity-acp-session",
        default_model: "gemini-default",
        runner: "agy-acp",
        model_on_process: false,
    },
];

pub fn provider_identity(provider_id: &str) -> Option<&'static AcpProviderIdentity> {
    IDENTITIES
        .iter()
        .find(|identity| identity.provider_id == provider_id)
}

/// The session this process should run.
///
/// The executable name wins when it is a known CLI. A test can label a fake
/// script `xAI` without that script becoming the Grok binary: status-line
/// advertisement and process-flag model selection stay on a program named `grok`.
pub fn turn_profile(label: &str, program: &OsStr) -> AcpTurnProfile {
    let file_name = Path::new(program)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("");
    let grok_binary = file_name == "grok" || file_name.starts_with("grok-");
    let kimi_binary = file_name == "kimi" || file_name.starts_with("kimi-");
    let antigravity_binary = file_name == "agy" || file_name.starts_with("agy_");
    let mut usage = AcpProvider::from_label(file_name);
    if usage == AcpProvider::Unknown {
        usage = AcpProvider::from_label(label);
    }
    let managed_agent = file_name == "opencode" || label == "OpenCode";
    let fail_closed = antigravity_binary
        || matches!(
            usage,
            AcpProvider::Kimi | AcpProvider::Gemini | AcpProvider::Cursor | AcpProvider::OpenCode
        )
        || matches!(
            label,
            "Kimi" | "Gemini" | "Google Antigravity" | "Cursor" | "OpenCode"
        );
    AcpTurnProfile {
        model: if grok_binary {
            AcpModelSelection::ProcessFlags
        } else {
            AcpModelSelection::SessionSetModel { fail_closed }
        },
        // Fake scripts keep OptionalPlan. Real CLIs apply their native ACP
        // execution/access modes after open, load, and parked follow-ups.
        mode: if usage == AcpProvider::Cursor || grok_binary {
            AcpModePolicy::ReapplyAgentOrPlan
        } else if kimi_binary {
            AcpModePolicy::PostureModes {
                ask: "default",
                approve_for_me: "auto",
                full_access: "yolo",
            }
        } else if antigravity_binary {
            AcpModePolicy::PostureModes {
                ask: "default",
                approve_for_me: "auto",
                full_access: "auto",
            }
        } else {
            AcpModePolicy::OptionalPlan
        },
        reopen: if grok_binary {
            AcpReopenPreference::LoadThenResume
        } else {
            AcpReopenPreference::ResumeThenLoad
        },
        questions: if usage == AcpProvider::Cursor {
            AcpQuestionPolicy::CursorHandoff
        } else {
            AcpQuestionPolicy::None
        },
        prompt_context: match usage {
            AcpProvider::Grok => AcpPromptContext::Grok,
            AcpProvider::OpenCode => AcpPromptContext::OpenCode,
            _ => AcpPromptContext::None,
        },
        advertise_status_line: grok_binary,
        usage_probe: usage == AcpProvider::Kimi,
        recover_sandbox_mismatch: grok_binary,
        managed_agent,
    }
}

/// Methods to try when reopening, in this CLI's order.
///
/// Advertised capabilities are the list. When the agent advertises neither,
/// both are tried before a fresh session, because some CLIs omit the flags
/// and still implement one.
pub fn reopen_methods(
    supports_resume: bool,
    supports_load: bool,
    preference: AcpReopenPreference,
) -> Vec<&'static str> {
    let order: &[&str] = match preference {
        AcpReopenPreference::LoadThenResume => &["session/load", "session/resume"],
        AcpReopenPreference::ResumeThenLoad => &["session/resume", "session/load"],
    };
    let mut methods = Vec::new();
    for method in order {
        let advertised = if *method == "session/load" {
            supports_load
        } else {
            supports_resume
        };
        if advertised {
            methods.push(*method);
        }
    }
    if methods.is_empty() {
        methods.extend(order.iter().copied());
    }
    methods
}

/// A failed reopen starts a fresh session and the caller injects the local transcript.
///
/// Method-not-found and an unsupported method mean the CLI has no such reopen.
/// A dead cursor names the session and says it is expired, unknown, or missing.
/// A bare "not found" or "unknown" does not, so a transcript that mentions those
/// words is not treated as a dead session. Grok's sandbox-profile mismatch is
/// recoverable only for the Grok binary.
pub fn reopen_failure_starts_fresh(error: &str, recover_sandbox_mismatch: bool) -> bool {
    let normalized = error.to_ascii_lowercase();
    if normalized.contains("method not found")
        || normalized.contains("method_not_found")
        || normalized.contains("\"code\":-32601")
        || normalized.contains("code\": -32601")
        || normalized.contains("-32601")
        || normalized.contains("unsupported")
    {
        return true;
    }
    if recover_sandbox_mismatch && normalized.contains("sandbox") {
        return true;
    }
    let about_session = normalized.contains("session")
        || normalized.contains("thread")
        || normalized.contains("conversation");
    let dead = normalized.contains("expired")
        || normalized.contains("unknown")
        || normalized.contains("not found");
    about_session && dead
}

/// Local transcript is sent only when this turn did not continue a vendor session.
pub fn local_history_unless_vendor_resumed<T>(
    vendor_resumed: bool,
    load: impl FnOnce() -> Option<T>,
) -> Option<T> {
    if vendor_resumed {
        None
    } else {
        load()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::OsStr;

    #[test]
    fn each_acp_cli_keeps_its_own_session() {
        let grok = turn_profile("xAI", OsStr::new("grok"));
        assert_eq!(grok.model, AcpModelSelection::ProcessFlags);
        assert!(grok.advertise_status_line);
        assert!(grok.recover_sandbox_mismatch);
        assert_eq!(grok.reopen, AcpReopenPreference::LoadThenResume);
        assert!(!grok.usage_probe);
        assert_eq!(grok.prompt_context, AcpPromptContext::Grok);
        assert_eq!(grok.questions, AcpQuestionPolicy::None);
        assert_eq!(grok.mode, AcpModePolicy::ReapplyAgentOrPlan);

        // A labeled fixture is not the Grok binary.
        let labeled = turn_profile("xAI", OsStr::new("fake-kimi-acp.sh"));
        assert_eq!(
            labeled.model,
            AcpModelSelection::SessionSetModel { fail_closed: false }
        );
        assert!(!labeled.advertise_status_line);
        assert!(!labeled.recover_sandbox_mismatch);
        assert_eq!(labeled.reopen, AcpReopenPreference::ResumeThenLoad);
        assert_eq!(labeled.mode, AcpModePolicy::OptionalPlan);

        let kimi = turn_profile("Kimi", OsStr::new("kimi"));
        assert_eq!(
            kimi.model,
            AcpModelSelection::SessionSetModel { fail_closed: true }
        );
        assert!(kimi.usage_probe);
        assert_eq!(
            kimi.mode,
            AcpModePolicy::PostureModes {
                ask: "default",
                approve_for_me: "auto",
                full_access: "yolo",
            }
        );

        let cursor = turn_profile("Cursor", OsStr::new("cursor-agent"));
        assert_eq!(cursor.mode, AcpModePolicy::ReapplyAgentOrPlan);
        assert_eq!(cursor.questions, AcpQuestionPolicy::CursorHandoff);
        assert_eq!(
            cursor.model,
            AcpModelSelection::SessionSetModel { fail_closed: true }
        );

        let opencode = turn_profile("OpenCode", OsStr::new("opencode"));
        assert!(opencode.managed_agent);
        assert_eq!(opencode.prompt_context, AcpPromptContext::OpenCode);
        assert_eq!(
            opencode.model,
            AcpModelSelection::SessionSetModel { fail_closed: true }
        );
        let identity = provider_identity("opencode").unwrap();
        assert_eq!(identity.default_args, &["acp"]);
        assert!(!identity.model_on_process);
    }

    #[test]
    fn identities_name_the_cli_gyro_launches() {
        assert!(provider_identity("xai").unwrap().model_on_process);
        assert_eq!(provider_identity("cursor").unwrap().program, "cursor-agent");
        assert_eq!(provider_identity("kimi").unwrap().default_model, "k3");
        assert!(provider_identity("gemini").is_some());
        let antigravity = provider_identity("antigravity").unwrap();
        assert_eq!(antigravity.program, "agy");
        assert_eq!(antigravity.default_args, &["acp"]);
        assert!(antigravity.auth_methods.is_empty());
        assert!(!antigravity.model_on_process);
        let profile = turn_profile("Google Antigravity", OsStr::new("agy"));
        assert_eq!(
            profile.model,
            AcpModelSelection::SessionSetModel { fail_closed: true }
        );
        assert_eq!(
            profile.mode,
            AcpModePolicy::PostureModes {
                ask: "default",
                approve_for_me: "auto",
                full_access: "auto",
            }
        );
    }

    #[test]
    fn reopen_order_follows_the_cli_and_its_advertised_methods() {
        assert_eq!(
            reopen_methods(true, true, AcpReopenPreference::LoadThenResume),
            vec!["session/load", "session/resume"]
        );
        assert_eq!(
            reopen_methods(true, false, AcpReopenPreference::LoadThenResume),
            vec!["session/resume"]
        );
        assert_eq!(
            reopen_methods(false, false, AcpReopenPreference::ResumeThenLoad),
            vec!["session/resume", "session/load"]
        );
        assert_eq!(
            reopen_methods(false, true, AcpReopenPreference::ResumeThenLoad),
            vec!["session/load"]
        );
    }

    #[test]
    fn reopen_errors_start_fresh_only_for_a_dead_session() {
        assert!(reopen_failure_starts_fresh("Method not found", false));
        assert!(reopen_failure_starts_fresh(
            r#"{"code":-32601,"message":"Method not found"}"#,
            false
        ));
        assert!(reopen_failure_starts_fresh("session not found", false));
        assert!(reopen_failure_starts_fresh("unknown session id", false));
        assert!(reopen_failure_starts_fresh(
            "this session has expired",
            false
        ));
        assert!(reopen_failure_starts_fresh("method unsupported", false));
        assert!(!reopen_failure_starts_fresh("not found", false));
        assert!(!reopen_failure_starts_fresh("unknown", false));
        assert!(!reopen_failure_starts_fresh("internal error", false));
        assert!(!reopen_failure_starts_fresh(
            "sandbox profile mismatch",
            false
        ));
        assert!(reopen_failure_starts_fresh(
            "sandbox profile mismatch",
            true
        ));
    }

    #[test]
    fn local_history_is_withheld_once_a_vendor_session_continues() {
        assert_eq!(
            local_history_unless_vendor_resumed(true, || Some("transcript")),
            None
        );
        assert_eq!(
            local_history_unless_vendor_resumed(false, || Some("transcript")),
            Some("transcript")
        );
        let mut loaded = false;
        assert_eq!(
            local_history_unless_vendor_resumed(true, || {
                loaded = true;
                Some("transcript")
            }),
            None
        );
        assert!(!loaded);
    }
}

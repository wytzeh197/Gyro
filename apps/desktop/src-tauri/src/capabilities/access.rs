use crate::{
    browser::types::{
        BrowserObservation, BrowserObservationDiagnostics, BrowserObservationEvidence,
        BrowserObservationOwner, BrowserPreviewCapture, BROWSER_OBSERVATION_FRAMING,
        BROWSER_OBSERVATION_SCHEMA_V1,
    },
    ide::types::TaskDefinitionResult,
    session_browser,
    state::{
        managers::ProviderCapabilityResourceManager,
        provider_run::{BoundProviderCapabilityContext, ModelBrowserResource},
    },
    subagent_capability,
};
use gyro_core::{
    CapabilityAccess, CapabilityClass, CapabilityId, CapabilityRunMode, GyroConfig,
    ProjectCapabilityPolicy,
};
use sha2::{Digest, Sha256};
use std::path::Path;
use tauri::Manager;
use uuid::Uuid;
pub(crate) fn capability_argument_string<'a>(
    arguments: &'a serde_json::Value,
    name: &str,
) -> anyhow::Result<&'a str> {
    arguments
        .get(name)
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| anyhow::anyhow!("capability argument `{name}` is required"))
}

pub(crate) fn capability_argument_u64(
    arguments: &serde_json::Value,
    name: &str,
) -> anyhow::Result<u64> {
    arguments
        .get(name)
        .and_then(|value| {
            value.as_u64().or_else(|| {
                // Providers that emit every argument as a string still need to
                // be able to name a run id.
                value.as_str().and_then(|value| value.trim().parse().ok())
            })
        })
        .ok_or_else(|| anyhow::anyhow!("capability argument `{name}` must be a positive number"))
}

pub(crate) fn capability_argument_usize(
    arguments: &serde_json::Value,
    name: &str,
) -> Option<usize> {
    capability_argument_u64(arguments, name)
        .ok()
        .map(|value| value.clamp(1, 50) as usize)
}

pub(crate) fn capability_argument_strings(
    arguments: &serde_json::Value,
    name: &str,
) -> anyhow::Result<Vec<String>> {
    let values = arguments
        .get(name)
        .and_then(serde_json::Value::as_array)
        .cloned()
        .unwrap_or_default();
    if values.len() > 64 {
        anyhow::bail!("capability argument `{name}` has too many values");
    }
    values
        .into_iter()
        .map(|value| {
            let value = value
                .as_str()
                .ok_or_else(|| anyhow::anyhow!("capability argument `{name}` must be text"))?;
            if value.contains('\0') || value.chars().count() > 4_096 {
                anyhow::bail!("capability argument `{name}` is invalid");
            }
            Ok(value.to_string())
        })
        .collect()
}

pub(crate) fn capability_positive_position(
    arguments: &serde_json::Value,
    name: &str,
) -> anyhow::Result<Option<u64>> {
    let Some(value) = arguments.get(name) else {
        return Ok(None);
    };
    let value = value
        .as_u64()
        .filter(|value| (1..=10_000_000).contains(value))
        .ok_or_else(|| {
            anyhow::anyhow!("capability argument `{name}` must be a positive integer")
        })?;
    Ok(Some(value))
}

pub(crate) fn capability_path_is_sensitive_in_workspace(
    workspace: &Path,
    path: &str,
) -> anyhow::Result<bool> {
    if gyro_core::capability_path_is_sensitive(path) {
        return Ok(true);
    }
    let workspace = workspace.canonicalize()?;
    let candidate = gyro_core::security::assert_path_inside_workspace(&workspace, Path::new(path))?;
    let relative = candidate.strip_prefix(&workspace)?;
    Ok(gyro_core::capability_path_is_sensitive(
        &relative.to_string_lossy(),
    ))
}

pub(crate) fn capability_mutation_touches_sensitive_path(
    workspace: &Path,
    capability_id: CapabilityId,
    arguments: &serde_json::Value,
) -> anyhow::Result<bool> {
    if !matches!(
        capability_id,
        CapabilityId::WorkspaceEdit
            | CapabilityId::WorkspaceProposeEdit
            | CapabilityId::WorkspaceCreatePath
            | CapabilityId::WorkspaceRenamePath
            | CapabilityId::WorkspaceMovePath
            | CapabilityId::WorkspaceDuplicatePath
            | CapabilityId::WorkspaceDeletePath
    ) {
        return Ok(false);
    }
    let check_field = |field: &str| -> anyhow::Result<bool> {
        let Some(raw) = arguments
            .get(field)
            .and_then(serde_json::Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
        else {
            return Ok(false);
        };
        let normalized = gyro_core::normalize_capability_relative_path(raw)?;
        capability_path_is_sensitive_in_workspace(workspace, &normalized)
    };
    if check_field("path")? {
        return Ok(true);
    }
    if matches!(
        capability_id,
        CapabilityId::WorkspaceRenamePath | CapabilityId::WorkspaceMovePath
    ) && check_field("destination")?
    {
        return Ok(true);
    }
    Ok(false)
}

pub(crate) fn effective_capability_class(
    workspace: &Path,
    capability_id: CapabilityId,
    arguments: &serde_json::Value,
) -> anyhow::Result<CapabilityClass> {
    if capability_id == CapabilityId::ResearchRun
        && subagent_capability::retrieves_existing(arguments)
    {
        return Ok(CapabilityClass::WorkspaceInspect);
    }
    if matches!(
        capability_id,
        CapabilityId::WorkspaceRead
            | CapabilityId::WorkspaceReadRange
            | CapabilityId::WorkspaceReadEditor
            | CapabilityId::CodeDefinition
            | CapabilityId::CodeReferences
            | CapabilityId::CodeHover
            | CapabilityId::CodeSymbols
            | CapabilityId::CodeFormat
            | CapabilityId::WorkspaceGitBlame
    ) {
        let path = gyro_core::normalize_capability_relative_path(capability_argument_string(
            arguments, "path",
        )?)?;
        // Classify the resolved target as well as the requested name. An
        // ordinary-looking symlink must not bypass sensitive-read approval.
        if capability_path_is_sensitive_in_workspace(workspace, &path)? {
            return Ok(CapabilityClass::WorkspaceSensitiveRead);
        }
    }
    if matches!(
        capability_id,
        CapabilityId::WorkspaceGitShow | CapabilityId::WorkspaceGitLog
    ) {
        let optional_path = arguments
            .get("path")
            .and_then(serde_json::Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(gyro_core::normalize_capability_relative_path)
            .transpose()?;
        if let Some(path) = optional_path {
            if capability_path_is_sensitive_in_workspace(workspace, &path)? {
                return Ok(CapabilityClass::WorkspaceSensitiveRead);
            }
        } else if capability_id == CapabilityId::WorkspaceGitShow {
            // Whole-commit diffs can expose committed sensitive files, matching WorkspaceDiff.
            return Ok(CapabilityClass::WorkspaceSensitiveRead);
        }
    }
    if capability_id == CapabilityId::WorkspaceDiff {
        let path = capability_git_diff_path(arguments)?;
        if path
            .as_deref()
            .map(|path| capability_path_is_sensitive_in_workspace(workspace, path))
            .transpose()?
            .unwrap_or(true)
        {
            return Ok(CapabilityClass::WorkspaceSensitiveRead);
        }
    }
    Ok(gyro_core::capability_descriptor(capability_id).class)
}

pub(crate) fn capability_uses_language_server(capability_id: CapabilityId) -> bool {
    matches!(
        capability_id,
        CapabilityId::CodeDefinition
            | CapabilityId::CodeReferences
            | CapabilityId::CodeHover
            | CapabilityId::CodeSymbols
            | CapabilityId::CodeFormat
    )
}

/// Language servers can run project build scripts and plugins, even for a
/// read-only query. Sensitive-file access adds a gate; it never replaces the
/// execution permission required to start or use the server.
pub(crate) fn capability_permission_classes(
    workspace: &Path,
    capability_id: CapabilityId,
    arguments: &serde_json::Value,
) -> anyhow::Result<Vec<CapabilityClass>> {
    let effective = effective_capability_class(workspace, capability_id, arguments)?;
    let mut classes = if capability_uses_language_server(capability_id) {
        let mut classes = vec![CapabilityClass::TerminalExecute];
        if effective == CapabilityClass::WorkspaceSensitiveRead {
            classes.push(effective);
        }
        classes
    } else {
        vec![effective]
    };
    if capability_mutation_touches_sensitive_path(workspace, capability_id, arguments)?
        && !classes.contains(&CapabilityClass::WorkspaceSensitiveRead)
    {
        classes.push(CapabilityClass::WorkspaceSensitiveRead);
    }
    Ok(classes)
}

/// Models cannot list Workspace tasks, so an unknown id names the valid ones
/// instead of leaving the model to guess again.
pub(crate) fn unknown_workspace_task_message(
    task_id: &str,
    tasks: &[TaskDefinitionResult],
    tests_only: bool,
) -> String {
    const MAX_LISTED_IDS_CHARS: usize = 2_000;
    let kind = if tests_only { "test task" } else { "task" };
    let candidates: Vec<&str> = tasks
        .iter()
        .filter(|task| !tests_only || task.group == "test")
        .map(|task| task.id.as_str())
        .collect();
    if candidates.is_empty() {
        return format!(
            "no {kind} with id \"{task_id}\"; this Workspace has no discovered {kind}s"
        );
    }
    let mut listed = String::new();
    let mut shown = 0;
    for id in &candidates {
        let separator = if listed.is_empty() { "" } else { ", " };
        if listed.len() + separator.len() + id.len() > MAX_LISTED_IDS_CHARS {
            break;
        }
        listed.push_str(separator);
        listed.push_str(id);
        shown += 1;
    }
    let more = candidates.len() - shown;
    let suffix = if more > 0 {
        format!(" (and {more} more)")
    } else {
        String::new()
    };
    format!("no {kind} with id \"{task_id}\"; available ids: {listed}{suffix}")
}

pub(crate) fn capability_git_diff_path(
    arguments: &serde_json::Value,
) -> anyhow::Result<Option<String>> {
    let path = arguments
        .get("path")
        .and_then(serde_json::Value::as_str)
        .map(gyro_core::normalize_capability_relative_path)
        .transpose()?;
    if path.as_deref().is_some_and(|path| {
        path.starts_with(':') || path.chars().any(|character| "*?[]".contains(character))
    }) {
        anyhow::bail!("workspace diff requires one exact relative path");
    }
    Ok(path)
}

pub(crate) fn require_model_browser_resource(
    app: &tauri::AppHandle,
    bound: &BoundProviderCapabilityContext,
) -> anyhow::Result<ModelBrowserResource> {
    // Prefer the live session webview; fall back to the legacy resource map.
    if let Ok(snapshot) = app
        .state::<session_browser::SessionBrowserManager>()
        .require_owned(&bound.session_id, &bound.workspace_key)
    {
        session_browser::bind_model_resource(&snapshot.resource_id).map_err(anyhow::Error::msg)?;
        let resources = app.state::<ProviderCapabilityResourceManager>();
        let mut browsers = resources
            .browsers
            .lock()
            .map_err(|_| anyhow::anyhow!("browser capability state is unavailable"))?;
        let resource =
            browsers
                .entry(bound.session_id.clone())
                .or_insert_with(|| ModelBrowserResource {
                    resource_id: snapshot.resource_id.clone(),
                    session_id: bound.session_id.clone(),
                    turn_id: bound.turn_id.clone(),
                    call_id: Uuid::new_v4(),
                    workspace_key: bound.workspace_key.clone(),
                    url: snapshot.url.clone(),
                });
        resource.url = snapshot.url.clone();
        resource.resource_id = snapshot.resource_id.clone();
        return Ok(resource.clone());
    }
    let resources = app.state::<ProviderCapabilityResourceManager>();
    let owned = resources
        .browsers
        .lock()
        .map_err(|_| anyhow::anyhow!("browser capability state is unavailable"))?
        .get(&bound.session_id)
        .cloned()
        .ok_or_else(|| anyhow::anyhow!("this chat has no open browser"))?;
    if owned.workspace_key != bound.workspace_key || owned.session_id != bound.session_id {
        anyhow::bail!("browser resource ownership changed");
    }
    Ok(owned)
}

pub(crate) fn browser_observation(
    app: &tauri::AppHandle,
    owned: &ModelBrowserResource,
    status: &serde_json::Value,
    screenshot: Option<BrowserPreviewCapture>,
    console: Vec<session_browser::BrowserConsoleEntry>,
    network: Vec<session_browser::BrowserNetworkEntry>,
) -> anyhow::Result<BrowserObservation> {
    let snapshot = app
        .state::<session_browser::SessionBrowserManager>()
        .get_snapshot(&owned.session_id)
        .map_err(anyhow::Error::msg)?
        .ok_or_else(|| anyhow::anyhow!("browser closed while observing the page"))?;
    if snapshot.resource_id != owned.resource_id {
        anyhow::bail!(
            "browser resource changed while observing the page; observe the current browser again"
        );
    }
    if !snapshot.document_committed
        || status
            .pointer("/navigation/id")
            .and_then(serde_json::Value::as_u64)
            != Some(snapshot.navigation_id)
    {
        anyhow::bail!(
            "browser document changed while observing the page; observe the current document again"
        );
    }
    let url = status
        .get("url")
        .and_then(serde_json::Value::as_str)
        .unwrap_or(&owned.url)
        .to_string();
    let title = status
        .get("title")
        .and_then(serde_json::Value::as_str)
        .unwrap_or_default()
        .to_string();
    let screenshot_captured = screenshot.is_some();
    Ok(BrowserObservation {
        schema: BROWSER_OBSERVATION_SCHEMA_V1,
        observed_at: chrono::Utc::now()
            .to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        resource_id: owned.resource_id.clone(),
        owner: BrowserObservationOwner {
            session_id: owned.session_id.clone(),
            turn_id: owned.turn_id.clone(),
            call_id: owned.call_id,
        },
        url,
        title,
        ready_state: status
            .get("readyState")
            .and_then(serde_json::Value::as_str)
            .map(str::to_string),
        visible: snapshot.visible,
        viewport: status.get("viewport").cloned(),
        history: status.get("history").cloned(),
        page: None,
        screenshot,
        diagnostics: BrowserObservationDiagnostics { console, network },
        evidence: BrowserObservationEvidence {
            structured_page: false,
            screenshot_captured,
            // A capture path lets Gyro render evidence for the user, but the
            // provider tools currently receive JSON rather than PNG bytes.
            screenshot_model_visible: false,
            visual_note: screenshot_captured.then(|| {
                "Screenshot saved for the Gyro preview; pixels were not attached to this model turn."
                    .into()
            }),
        },
        framing: BROWSER_OBSERVATION_FRAMING,
    })
}

pub(crate) fn browser_page_observation(
    app: &tauri::AppHandle,
    owned: &ModelBrowserResource,
    page: serde_json::Value,
) -> anyhow::Result<BrowserObservation> {
    let mut observation = browser_observation(app, owned, &page, None, Vec::new(), Vec::new())?;
    observation.page = Some(page);
    observation.evidence.structured_page = true;
    Ok(observation)
}

pub(crate) fn remember_model_browser_resource(
    app: &tauri::AppHandle,
    bound: &BoundProviderCapabilityContext,
    call_id: Uuid,
    snapshot: &session_browser::SessionBrowserSnapshot,
) -> anyhow::Result<()> {
    session_browser::bind_model_resource(&snapshot.resource_id).map_err(anyhow::Error::msg)?;
    let resources = app.state::<ProviderCapabilityResourceManager>();
    let mut browsers = resources
        .browsers
        .lock()
        .map_err(|_| anyhow::anyhow!("browser capability state is unavailable"))?;
    browsers.insert(
        bound.session_id.clone(),
        ModelBrowserResource {
            resource_id: snapshot.resource_id.clone(),
            session_id: bound.session_id.clone(),
            turn_id: bound.turn_id.clone(),
            call_id,
            workspace_key: bound.workspace_key.clone(),
            url: snapshot.url.clone(),
        },
    );
    Ok(())
}

pub(crate) fn browser_capability_origin_scope(
    app: &tauri::AppHandle,
    bound: &BoundProviderCapabilityContext,
) -> anyhow::Result<(String, String)> {
    if let Ok(Some(snapshot)) = app
        .state::<session_browser::SessionBrowserManager>()
        .get_snapshot(&bound.session_id)
    {
        if snapshot.workspace_key != bound.workspace_key {
            anyhow::bail!("browser resource ownership changed");
        }
        let origin = url::Url::parse(&snapshot.url)
            .map(|url| url.origin().ascii_serialization())
            .unwrap_or_else(|_| snapshot.url.clone());
        return Ok(("origin".into(), origin));
    }
    let resources = app.state::<ProviderCapabilityResourceManager>();
    let browsers = resources
        .browsers
        .lock()
        .map_err(|_| anyhow::anyhow!("browser capability state is unavailable"))?;
    let owned = browsers
        .get(&bound.session_id)
        .ok_or_else(|| anyhow::anyhow!("this chat has no open browser"))?;
    if owned.workspace_key != bound.workspace_key || owned.session_id != bound.session_id {
        anyhow::bail!("browser resource ownership changed");
    }
    let origin = url::Url::parse(&owned.url)
        .map(|url| url.origin().ascii_serialization())
        .unwrap_or_else(|_| owned.url.clone());
    Ok(("origin".into(), origin))
}

pub(crate) const MAX_WEB_SEARCH_QUERY_CHARS: usize = 512;

pub(crate) fn browser_destination_url(
    capability_id: CapabilityId,
    arguments: &serde_json::Value,
) -> anyhow::Result<url::Url> {
    if capability_id == CapabilityId::WebSearch {
        let query = capability_argument_string(arguments, "query")?;
        anyhow::ensure!(
            query.chars().count() <= MAX_WEB_SEARCH_QUERY_CHARS && !query.contains('\0'),
            "query must be at most {MAX_WEB_SEARCH_QUERY_CHARS} characters and contain no null bytes"
        );
        let mut url = url::Url::parse("https://search.brave.com/search")?;
        url.query_pairs_mut().append_pair("q", query);
        return Ok(url);
    }
    session_browser::parse_navigable_url(capability_argument_string(arguments, "url")?)
        .map_err(anyhow::Error::msg)
}

pub(crate) fn capability_grant_scope(
    capability_id: CapabilityId,
    arguments: &serde_json::Value,
) -> anyhow::Result<(String, String)> {
    match capability_id {
        CapabilityId::WorkspaceRead
        | CapabilityId::WorkspaceReadRange
        | CapabilityId::WorkspaceReadEditor
        | CapabilityId::CodeDefinition
        | CapabilityId::CodeReferences
        | CapabilityId::CodeHover
        | CapabilityId::CodeSymbols
        | CapabilityId::CodeFormat
        | CapabilityId::WorkspaceGitBlame => Ok((
            "path".into(),
            gyro_core::normalize_capability_relative_path(capability_argument_string(
                arguments, "path",
            )?)?,
        )),
        CapabilityId::WorkspaceGitShow | CapabilityId::WorkspaceGitLog => {
            if let Some(raw_path) = arguments
                .get("path")
                .and_then(serde_json::Value::as_str)
                .map(str::trim)
                .filter(|value| !value.is_empty())
            {
                Ok((
                    "path".into(),
                    gyro_core::normalize_capability_relative_path(raw_path)?,
                ))
            } else {
                let mut digest = Sha256::new();
                digest.update(serde_json::to_vec(arguments)?);
                Ok((
                    "call".into(),
                    format!("{}:{:x}", capability_id, digest.finalize()),
                ))
            }
        }
        CapabilityId::BrowserOpen
        | CapabilityId::BrowserNavigate
        | CapabilityId::WebFetch
        | CapabilityId::WebSearch => {
            let url = browser_destination_url(capability_id, arguments)?;
            Ok(("origin".into(), url.origin().ascii_serialization()))
        }
        CapabilityId::WorkspaceOpenFolder => Ok((
            "folder".into(),
            capability_argument_string(arguments, "path")?.to_string(),
        )),
        CapabilityId::TerminalOpen | CapabilityId::WorkspaceRunCommand => {
            let value = serde_json::json!({
                "program": capability_argument_string(arguments, "program")?,
                "args": capability_argument_strings(arguments, "args")?,
                "cwd": arguments.get("cwd").and_then(serde_json::Value::as_str).unwrap_or("."),
            });
            if capability_id == CapabilityId::WorkspaceRunCommand {
                let hosts = super::command_network::destinations(arguments)?;
                Ok(("command".into(), serde_json::to_string(&(value, hosts))?))
            } else {
                Ok(("command".into(), serde_json::to_string(&value)?))
            }
        }
        _ => {
            let mut digest = Sha256::new();
            digest.update(serde_json::to_vec(arguments)?);
            Ok((
                "call".into(),
                format!("{}:{:x}", capability_id, digest.finalize()),
            ))
        }
    }
}

#[cfg(test)]
#[test]
fn web_search_uses_the_search_engine_origin_and_encodes_the_query() {
    let query = "Gyro & Rust #2 ☀";
    let arguments = serde_json::json!({"query": query, "url": "https://example.com"});
    let url = browser_destination_url(CapabilityId::WebSearch, &arguments).unwrap();
    assert_eq!(url.path(), "/search");
    assert!(url.fragment().is_none());
    let mut pairs = url.query_pairs();
    let (key, value) = pairs.next().unwrap();
    assert_eq!(key, "q");
    assert_eq!(value, query);
    assert!(pairs.next().is_none());
    assert_eq!(
        capability_grant_scope(CapabilityId::WebSearch, &arguments).unwrap(),
        ("origin".into(), "https://search.brave.com".into())
    );
}

#[cfg(test)]
#[test]
fn web_search_requires_a_bounded_query_and_no_workspace_root() {
    let schema = super::mcp_server::desktop_capability_tool_schema(CapabilityId::WebSearch);
    assert_eq!(schema["required"], serde_json::json!(["query"]));
    assert_eq!(
        schema["properties"]["query"]["maxLength"],
        MAX_WEB_SEARCH_QUERY_CHARS
    );
    assert!(schema["properties"].get("rootId").is_none());

    for arguments in [
        serde_json::json!({"url": "https://example.com"}),
        serde_json::json!({"query": "  "}),
        serde_json::json!({"query": "a".repeat(MAX_WEB_SEARCH_QUERY_CHARS + 1)}),
        serde_json::json!({"query": "a\0b"}),
    ] {
        assert!(capability_grant_scope(CapabilityId::WebSearch, &arguments).is_err());
    }
}

pub(crate) fn capability_access_rank(access: CapabilityAccess) -> u8 {
    match access {
        CapabilityAccess::Deny => 0,
        CapabilityAccess::Ask => 1,
        CapabilityAccess::Allow => 2,
    }
}

pub(crate) fn narrower_capability_access(
    first: CapabilityAccess,
    second: CapabilityAccess,
) -> CapabilityAccess {
    if capability_access_rank(first) <= capability_access_rank(second) {
        first
    } else {
        second
    }
}

pub(crate) fn capability_full_access_enabled(config: &GyroConfig) -> bool {
    config.full_access && !config.require_command_approval && !config.require_file_edit_approval
}

/// Approve for Me applies in-project file changes for every provider.
/// Plan and Council never do. Ask for Approval still reviews them.
/// File edits and the recoverable path changes below share this one rule.
pub(crate) fn approve_for_me_applies_file_changes(
    config: &GyroConfig,
    mode: CapabilityRunMode,
) -> bool {
    mode == CapabilityRunMode::Normal && !config.require_file_edit_approval
}

/// `git pull --ff-only` of the current branch. Anything with another flag,
/// a refspec, or a different branch still asks.
pub(crate) enum FastForwardPull<'a> {
    /// `git pull --ff-only`, using the branch's configured upstream.
    Upstream,
    /// `git pull --ff-only <remote>`, which must be that upstream's remote.
    Remote(&'a str),
    /// `git pull --ff-only <remote> <branch>`, and `<branch>` is the current one.
    Branch { remote: &'a str, reference: &'a str },
}

/// One remote or ref name. A leading dash, a refspec, or `..` is not a name.
fn git_pull_name(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 256
        && !value.starts_with('-')
        && !value.starts_with('/')
        && !value.ends_with('/')
        && !value.ends_with('.')
        && !value.contains("..")
        && !value.contains('@')
        && !value.contains(':')
        && !value.contains('\\')
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-' | b'/'))
}

pub(crate) fn parse_fast_forward_pull<'a>(
    program: &str,
    args: &'a [String],
) -> Option<FastForwardPull<'a>> {
    if program != "git"
        || args.first().map(String::as_str) != Some("pull")
        || args.get(1).map(String::as_str) != Some("--ff-only")
        || args.len() > 4
    {
        return None;
    }
    match args.len() {
        2 => Some(FastForwardPull::Upstream),
        3 if git_pull_name(&args[2]) => Some(FastForwardPull::Remote(&args[2])),
        4 if git_pull_name(&args[2]) && git_pull_name(&args[3]) => Some(FastForwardPull::Branch {
            remote: &args[2],
            reference: &args[3],
        }),
        _ => None,
    }
}

/// The declared HTTPS hosts are exactly the configured remote's host.
pub(crate) fn fast_forward_pull_reaches_only_its_remote(
    hosts: &std::collections::BTreeSet<String>,
    remote_url: &str,
) -> bool {
    match super::command_network::git_remote_host(remote_url) {
        Some(host) => hosts.len() == 1 && hosts.contains(&host),
        None => false,
    }
}

/// Workspace mutations Approve for Me applies alongside file edits: every
/// local file and git mutation inside the project (create, rename, move,
/// duplicate, delete, undo, and local git commit). Sensitive paths still ask,
/// and a project Deny still blocks the write.
pub(crate) fn approve_for_me_covers_path_change(capability_id: CapabilityId) -> bool {
    matches!(
        capability_id,
        CapabilityId::WorkspaceCreatePath
            | CapabilityId::WorkspaceRenamePath
            | CapabilityId::WorkspaceMovePath
            | CapabilityId::WorkspaceDuplicatePath
            | CapabilityId::WorkspaceDeletePath
            | CapabilityId::WorkspaceUndoPath
            | CapabilityId::WorkspaceGitCommit
    )
}

#[cfg(test)]
#[test]
fn approve_for_me_allows_local_workspace_mutations_and_keeps_other_classes_separate() {
    let mut config = GyroConfig::default();
    config.full_access = false;
    config.require_command_approval = false;
    config.require_file_edit_approval = false;
    assert!(approve_for_me_applies_file_changes(
        &config,
        CapabilityRunMode::Normal
    ));
    for mode in [CapabilityRunMode::Plan, CapabilityRunMode::Council] {
        assert!(!approve_for_me_applies_file_changes(&config, mode));
    }
    config.require_file_edit_approval = true;
    assert!(!approve_for_me_applies_file_changes(
        &config,
        CapabilityRunMode::Normal
    ));

    for id in [
        CapabilityId::WorkspaceCreatePath,
        CapabilityId::WorkspaceRenamePath,
        CapabilityId::WorkspaceMovePath,
        CapabilityId::WorkspaceDuplicatePath,
        CapabilityId::WorkspaceDeletePath,
        CapabilityId::WorkspaceUndoPath,
        CapabilityId::WorkspaceGitCommit,
    ] {
        assert!(approve_for_me_covers_path_change(id), "{id}");
    }
    for id in [
        CapabilityId::WorkspaceOpenFolder,
        CapabilityId::WorkspaceRunCommand,
    ] {
        assert!(!approve_for_me_covers_path_change(id), "{id}");
    }
}

#[cfg(test)]
#[test]
fn fast_forward_pull_of_the_current_branch_is_the_only_routine_git_network_command() {
    let pull = |args: &[&str]| {
        args.iter()
            .map(|arg| (*arg).to_string())
            .collect::<Vec<_>>()
    };
    assert!(matches!(
        parse_fast_forward_pull("git", &pull(&["pull", "--ff-only", "origin", "v0.2.0"])),
        Some(FastForwardPull::Branch {
            remote: "origin",
            reference: "v0.2.0"
        })
    ));
    assert!(matches!(
        parse_fast_forward_pull("git", &pull(&["pull", "--ff-only"])),
        Some(FastForwardPull::Upstream)
    ));
    assert!(matches!(
        parse_fast_forward_pull(
            "git",
            &pull(&["pull", "--ff-only", "origin", "refs/heads/v0.2.0"])
        ),
        Some(FastForwardPull::Branch {
            remote: "origin",
            reference: "refs/heads/v0.2.0"
        })
    ));
    for (program, args) in [
        ("git", pull(&["pull", "origin", "v0.2.0"])),
        ("git", pull(&["pull", "--ff-only", "--rebase", "origin"])),
        (
            "git",
            pull(&["pull", "--ff-only", "origin", "v0.2.0", "--tags"]),
        ),
        ("git", pull(&["pull", "--ff-only", "origin", "main:main"])),
        (
            "git",
            pull(&["-c", "core.sshCommand=touch", "pull", "--ff-only"]),
        ),
        ("git", pull(&["pull", "--ff-only", "--upload-pack=touch"])),
        (
            "/usr/bin/git",
            pull(&["pull", "--ff-only", "origin", "v0.2.0"]),
        ),
    ] {
        assert!(
            parse_fast_forward_pull(program, &args).is_none(),
            "{args:?}"
        );
    }

    let github = std::collections::BTreeSet::from(["github.com".to_string()]);
    assert!(fast_forward_pull_reaches_only_its_remote(
        &github,
        "https://github.com/wytzeh197/Gyro.git"
    ));
    assert!(fast_forward_pull_reaches_only_its_remote(
        &github,
        "git@github.com:wytzeh197/Gyro.git"
    ));
    let extra =
        std::collections::BTreeSet::from(["github.com".to_string(), "evil.example".to_string()]);
    assert!(!fast_forward_pull_reaches_only_its_remote(
        &extra,
        "https://github.com/wytzeh197/Gyro.git"
    ));
    assert!(!fast_forward_pull_reaches_only_its_remote(
        &github,
        "https://gitlab.com/wytzeh197/Gyro.git"
    ));
}

pub(crate) fn capability_access_with_full_access(
    bound: &BoundProviderCapabilityContext,
    current: &ProjectCapabilityPolicy,
    class: CapabilityClass,
    scope_kind: &str,
    scope_value: &str,
    full_access: bool,
) -> CapabilityAccess {
    // The composer permission mode is authoritative for normal runs. Plan and
    // Council retain their read-only/advisory contract even with Full Access.
    if full_access && bound.policy.mode == CapabilityRunMode::Normal {
        return CapabilityAccess::Allow;
    }
    capability_access_for_call(bound, current, class, scope_kind, scope_value)
}

pub(crate) fn capability_access_for_call(
    bound: &BoundProviderCapabilityContext,
    current: &ProjectCapabilityPolicy,
    class: CapabilityClass,
    scope_kind: &str,
    scope_value: &str,
) -> CapabilityAccess {
    let snapshot_access = bound.policy.access_for(class);
    let mode_denies_access = bound.policy.mode == CapabilityRunMode::Council
        || (bound.policy.mode == CapabilityRunMode::Plan
            && !matches!(
                class,
                CapabilityClass::WorkspaceInspect
                    | CapabilityClass::WorkspaceSensitiveRead
                    | CapabilityClass::IdeReveal
                    | CapabilityClass::BrowserInspect
                    | CapabilityClass::GithubInspect
            ));
    let current_access = if mode_denies_access {
        CapabilityAccess::Deny
    } else {
        current.access_for(class)
    };
    let access = narrower_capability_access(snapshot_access, current_access);
    if access != CapabilityAccess::Ask {
        return access;
    }
    let snapshotted_grant = bound.policy.grants.iter().any(|grant| {
        grant.class == class && grant.scope_kind == scope_kind && grant.scope_value == scope_value
    });
    let grant_still_active = current.grants.iter().any(|grant| {
        grant.class == class && grant.scope_kind == scope_kind && grant.scope_value == scope_value
    });
    if snapshotted_grant && grant_still_active {
        CapabilityAccess::Allow
    } else {
        CapabilityAccess::Ask
    }
}

/// Recheck denials after all approval waits. Ask is valid here because each
/// required class has already passed its approval gate (including AllowOnce).
pub(crate) fn capability_denied_permission(
    bound: &BoundProviderCapabilityContext,
    current: &ProjectCapabilityPolicy,
    classes: &[CapabilityClass],
    scope_kind: &str,
    scope_value: &str,
    full_access: bool,
) -> Option<CapabilityClass> {
    classes.iter().copied().find(|class| {
        capability_access_with_full_access(
            bound,
            current,
            *class,
            scope_kind,
            scope_value,
            full_access,
        ) == CapabilityAccess::Deny
    })
}

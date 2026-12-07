//! Real loopback HTTP transport checks, with no provider credentials or paid calls.
use super::{
    catalog::ToolCatalog,
    host::{OwnedContextSections, ProviderHeartbeat, RunEvent, RunnerHost},
    types::*,
};
use crate::{CancellationToken, CapabilityId, CapabilityResponse};
use std::{
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    sync::{atomic::AtomicBool, Arc},
    time::{Duration, Instant},
};
const FOCUSED_READ_INSTRUCTIONS: &str = "Use the focused workspace read tools.";
struct NoTools;
impl ToolCatalog for NoTools {
    fn descriptors(
        &self,
        _mode: crate::CapabilityRunMode,
    ) -> Box<dyn Iterator<Item = &'static crate::CapabilityDescriptor> + '_> {
        panic!("Advisory execution must not even assemble a capability catalog")
    }
    fn schema(&self, _id: CapabilityId) -> serde_json::Value {
        panic!("No advisory tool schemas")
    }
    fn observation_byte_limit(&self, _arguments: &serde_json::Value) -> anyhow::Result<usize> {
        panic!("No advisory observations")
    }
}
struct Host<C = NoTools> {
    paths: crate::GyroPaths,
    config: crate::GyroConfig,
    catalog: C,
    cancellation: CancellationToken,
    stable_instructions: &'static str,
    workspace_reads: Option<std::sync::atomic::AtomicUsize>,
}
#[allow(unused_variables)]
impl<C: ToolCatalog> RunnerHost for Host<C> {
    fn paths(&self) -> anyhow::Result<crate::GyroPaths> {
        Ok(self.paths.clone())
    }
    fn config(&self) -> anyhow::Result<crate::GyroConfig> {
        Ok(self.config.clone())
    }
    fn tool_catalog(&self) -> &dyn super::catalog::ToolCatalog {
        &self.catalog
    }
    fn context_sections(
        &self,
        request: &ProviderChatRequest,
        tools: bool,
        images: bool,
    ) -> (String, String) {
        assert!(!request.message.is_empty());
        (self.stable_instructions.into(), request.message.clone())
    }
    fn owned_context_sections(
        &self,
        request: &ProviderChatRequest,
        tools: bool,
        images: bool,
        focused_read_only: bool,
    ) -> OwnedContextSections {
        let (stable, dynamic) = self.context_sections(request, tools, images);
        OwnedContextSections {
            stable,
            dynamic,
            focused_read_only: focused_read_only.then(|| FOCUSED_READ_INSTRUCTIONS.into()),
        }
    }
    fn model_context_window(&self, provider: &str, model: Option<&str>) -> Option<u64> {
        Some(32768)
    }
    fn allow_delegation(&self, request: &ProviderChatRequest) -> bool {
        false
    }
    fn expand_browser_images(
        &self,
        request: &ProviderChatRequest,
        supports_images: bool,
    ) -> anyhow::Result<ProviderChatRequest> {
        Ok(request.clone())
    }
    fn browser_result_image(
        &self,
        paths: &crate::GyroPaths,
        response: &CapabilityResponse,
    ) -> anyhow::Result<Option<String>> {
        panic!("Unexpected advisory host effect: browser_result_image")
    }
    fn provider_command(
        &self,
        program: &str,
        provider_id: &str,
    ) -> anyhow::Result<std::process::Command> {
        panic!("Unexpected advisory host effect: provider_command")
    }
    fn apply_session_environment(
        &self,
        command: &mut std::process::Command,
        request: &ProviderChatRequest,
    ) -> anyhow::Result<()> {
        panic!("Unexpected advisory host effect: apply_session_environment")
    }
    fn complete_generated_image(
        &self,
        request: &ProviderChatRequest,
        item: &serde_json::Value,
        sessions_dir: &std::path::Path,
    ) -> Option<ProviderActivity> {
        panic!("Unexpected advisory host effect: complete_generated_image")
    }
    fn generated_image_reply(&self, text: &str) -> String {
        panic!("Unexpected advisory host effect: generated_image_reply")
    }
    fn context_message(
        &self,
        request: &ProviderChatRequest,
        history: Option<&str>,
        turn: PromptTurn,
    ) -> String {
        panic!("Unexpected advisory host effect: context_message")
    }
    fn reasoning_efforts(&self, provider_id: &str, model_id: Option<&str>) -> Option<Vec<String>> {
        panic!("Unexpected advisory host effect: reasoning_efforts")
    }
    fn claude_capability_tools(&self, mode: super::types::ChatMode) -> String {
        panic!("Unexpected advisory host effect: claude_capability_tools")
    }
    fn cancellation(&self, session_id: &str) -> anyhow::Result<CancellationToken> {
        Ok(self.cancellation.clone())
    }
    fn emit(&self, request: &ProviderChatRequest, event: RunEvent<'_>) {}
    fn conversation_history(&self, request: &ProviderChatRequest) -> Option<String> {
        panic!("Advisory requests must never load live conversation history")
    }
    fn save_checkpoint(&self, request: &ProviderChatRequest) {
        panic!("Unexpected advisory host effect: save_checkpoint")
    }
    fn start_heartbeat(
        &self,
        request: ProviderChatRequest,
        cancellation: CancellationToken,
        stop: Arc<AtomicBool>,
    ) -> ProviderHeartbeat {
        ProviderHeartbeat::without_worker(stop)
    }
    fn invoke_capability(
        &self,
        session_id: &str,
        capability: CapabilityId,
        arguments: serde_json::Value,
    ) -> anyhow::Result<CapabilityResponse> {
        use std::sync::atomic::Ordering;
        let reads = self
            .workspace_reads
            .as_ref()
            .expect("Unexpected advisory host effect: invoke_capability");
        assert_eq!(capability, CapabilityId::WorkspaceRead);
        let count = reads.fetch_add(1, Ordering::Relaxed) + 1;
        let path = arguments["path"].as_str().unwrap();
        if std::path::Path::new(path).is_absolute() {
            let mut result = CapabilityResponse::failed(
                "test",
                uuid::Uuid::new_v4(),
                crate::efficiency::progress::OUTSIDE_WORKSPACE_INSPECTION_PATH,
                "Use the workspace-relative path latest.rs",
            );
            if count == 3 {
                result.error.as_mut().unwrap().progress_action =
                    Some(crate::efficiency::progress::Decision::Correct);
            }
            return Ok(result);
        }
        assert_eq!(path, "latest.rs");
        Ok(CapabilityResponse::completed(
            "test",
            crate::CapabilityResult {
                call_id: uuid::Uuid::new_v4(),
                capability_id: capability,
                summary: "Read latest.rs".into(),
                data: workspace_read_data(path),
                resource: None,
            },
        ))
    }
    fn execute_capabilities(
        &self,
        session_id: &str,
        calls: &[(CapabilityId, serde_json::Value)],
    ) -> anyhow::Result<Vec<CapabilityResponse>> {
        let reads = self
            .workspace_reads
            .as_ref()
            .expect("Unexpected advisory host effect: execute_capabilities");
        Ok(calls
            .iter()
            .map(|(id, args)| {
                assert_eq!(*id, CapabilityId::WorkspaceRead);
                reads.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                let path = args["path"].as_str().unwrap();
                CapabilityResponse::completed(
                    "test",
                    crate::CapabilityResult {
                        call_id: uuid::Uuid::new_v4(),
                        capability_id: *id,
                        summary: format!("Read {path}"),
                        data: workspace_read_data(path),
                        resource: None,
                    },
                )
            })
            .collect())
    }
    fn acp_mcp_servers(&self, session_id: &str) -> anyhow::Result<Vec<serde_json::Value>> {
        panic!("Unexpected advisory host effect: acp_mcp_servers")
    }
    fn acp_conversation_history(&self, session_id: &str) -> Option<String> {
        panic!("Unexpected advisory host effect: acp_conversation_history")
    }
    fn request_approval(
        &self,
        request: &ProviderChatRequest,
        kind: &str,
        details: serde_json::Value,
        transaction: Option<crate::PreparedProviderMutationTransaction>,
    ) -> anyhow::Result<ProviderApprovalDecision> {
        panic!("Unexpected advisory host effect: request_approval")
    }
    fn stop_message(&self, session_id: &str) -> String {
        panic!("Unexpected advisory host effect: stop_message")
    }
    fn stream_command(
        &self,
        command: std::process::Command,
        stdin_file: Option<&std::path::Path>,
        max_runtime: std::time::Duration,
        inactivity_timeout: std::time::Duration,
        request: &ProviderChatRequest,
        observed_session_id: &mut Option<String>,
    ) -> anyhow::Result<StreamingCommandOutput> {
        panic!("Unexpected advisory host effect: stream_command")
    }
    fn claude_mcp_config(&self, request: &ProviderChatRequest) -> anyhow::Result<String> {
        panic!("Unexpected advisory host effect: claude_mcp_config")
    }
    fn codex_mcp_args(&self, request: &ProviderChatRequest) -> anyhow::Result<Vec<String>> {
        panic!("Unexpected advisory host effect: codex_mcp_args")
    }
    fn is_cancelled(&self, session_id: &str) -> bool {
        false
    }
    fn request_native_approval(
        &self,
        request: &ProviderChatRequest,
        kind: &str,
        details: serde_json::Value,
    ) -> anyhow::Result<ProviderApprovalDecision> {
        panic!("Unexpected advisory host effect: request_native_approval")
    }
}
fn read_fixture_request(
    listener: &TcpListener,
    deadline: Instant,
) -> (TcpStream, String, serde_json::Value) {
    let mut stream = loop {
        match listener.accept() {
            Ok((stream, _)) => break stream,
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                assert!(
                    Instant::now() < deadline,
                    "adapter did not send its bounded request"
                );
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(error) => panic!("{error}"),
        }
    };
    // Accepted sockets can inherit nonblocking mode on macOS.
    stream.set_nonblocking(false).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    let mut bytes = Vec::new();
    let mut chunk = [0; 4096];
    loop {
        let count = stream.read(&mut chunk).unwrap();
        assert!(count > 0);
        bytes.extend_from_slice(&chunk[..count]);
        assert!(bytes.len() < 128 * 1024);
        let Some(end) = bytes.windows(4).position(|w| w == b"\r\n\r\n") else {
            continue;
        };
        let headers = String::from_utf8_lossy(&bytes[..end]);
        let length: usize = headers
            .lines()
            .find_map(|line| {
                line.to_ascii_lowercase()
                    .strip_prefix("content-length:")
                    .map(|value| value.trim().parse().unwrap())
            })
            .unwrap_or(0);
        if bytes.len() >= end + 4 + length {
            let body = if length == 0 {
                serde_json::Value::Null
            } else {
                serde_json::from_slice(&bytes[end + 4..end + 4 + length]).unwrap()
            };
            return (stream, headers.into_owned(), body);
        }
    }
}

fn exchange(purpose: InternalRequestPurpose, malicious: bool, ollama: bool) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    listener.set_nonblocking(true).unwrap();
    let server = std::thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(10);
        for _ in 0..if ollama { 3 } else { 1 } {
            let (mut stream, headers, body) = read_fixture_request(&listener, deadline);
            if ollama && !headers.starts_with("POST /api/chat ") {
                let response=if headers.starts_with("GET /api/tags "){serde_json::json!({"models":[{"name":"fixture"}]})}else{assert!(headers.starts_with("POST /api/show "));serde_json::json!({"capabilities":["tools"],"model_info":{"fixture.context_length":32768}})}.to_string();
                write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",response.len(),response).unwrap();
                stream.flush().unwrap();
                continue;
            }
            assert!(
                body.get("tools")
                    .is_none_or(|tools| tools.as_array().is_some_and(Vec::is_empty)),
                "advisory transport advertised tools"
            );
            assert_eq!(
                body["messages"].as_array().unwrap().len(),
                2,
                "no live history was appended"
            );
            assert_eq!(body["messages"][1]["content"], "Immutable source only");
            let message = if malicious {
                serde_json::json!({"role":"assistant","content":null,"tool_calls":[{"id":"forged","type":"function","function":{"name":"gyro_workspace_write_file","arguments":"{\"path\":\"sentinel\",\"content\":\"owned\"}"}}]})
            } else {
                serde_json::json!({"role":"assistant","content":"A bounded advisory answer"})
            };
            let mut message = message;
            if ollama && malicious {
                message["content"] = serde_json::json!("");
                message["tool_calls"][0]["function"]["arguments"] =
                    serde_json::json!({"path":"sentinel","content":"owned"});
            }
            let response = if ollama {
                serde_json::json!({"model":"fixture","message":message,"done":true,"done_reason":"stop","prompt_eval_count":10,"eval_count":5}).to_string()
            } else {
                serde_json::json!({"choices":[{"message":message,"finish_reason":if malicious{"tool_calls"}else{"stop"}}],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}).to_string()
            };
            write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",response.len(),response).unwrap();
            stream.flush().unwrap();
        }
    });
    let temp = tempfile::tempdir().unwrap();
    let paths = crate::GyroPaths::from_base_dir(temp.path().join("private"));
    paths.ensure().unwrap();
    assert!(!crate::provider_supports_api_key("advisory-fixture"));
    let mut config = crate::GyroConfig::default();
    config.model_providers = vec![crate::ModelProviderConfig {
        id: if ollama {
            "ollama".into()
        } else {
            "advisory-fixture".into()
        },
        display_name: "Advisory fixture".into(),
        base_url: Some(if ollama {
            format!("http://{address}")
        } else {
            format!("http://{address}/v1")
        }),
        api_key_ref: String::new(),
        enabled: true,
        default_model_id: None,
        kind: Some(crate::OPENAI_COMPATIBLE_KIND.into()),
        model_ids: vec!["fixture".into()],
    }];
    let host = Host {
        paths,
        config,
        catalog: NoTools,
        cancellation: CancellationToken::default(),
        stable_instructions: "",
        workspace_reads: None,
    };
    let mut request:ProviderChatRequest=serde_json::from_value(serde_json::json!({"sessionId":"fixture","providerId":"advisory-fixture","modelId":"fixture","message":"Immutable source only","mode":"council"})).unwrap();
    if ollama {
        request.provider_id = "ollama".into();
    }
    request.internal_purpose = Some(purpose);
    let output = if ollama {
        super::runners::ollama::run_ollama_chat(&host, &request)
    } else {
        super::runners::openai_compatible::run_openai_compatible_chat(&host, &request)
    };
    server.join().unwrap();
    if malicious {
        assert!(output
            .unwrap_err()
            .to_string()
            .to_lowercase()
            .contains("tool"));
    } else {
        assert_eq!(output.unwrap().response, "A bounded advisory answer");
    }
    assert!(!temp.path().join("sentinel").exists());
}
#[test]
fn review_transport_withholds_tools_and_rejects_provider_forged_tool_calls() {
    exchange(InternalRequestPurpose::CodeReview, false, false);
    exchange(InternalRequestPurpose::CodeReview, true, false);
}
#[test]
fn extraction_transport_withholds_tools_and_rejects_provider_forged_tool_calls() {
    exchange(InternalRequestPurpose::WorkflowExtraction, false, false);
    exchange(InternalRequestPurpose::WorkflowExtraction, true, false);
}

#[test]
fn ollama_review_transport_withholds_tools_even_when_model_advertises_tool_support() {
    exchange(InternalRequestPurpose::CodeReview, false, true);
    exchange(InternalRequestPurpose::CodeReview, true, true);
}
#[test]
fn ollama_extraction_transport_withholds_tools_even_when_model_advertises_tool_support() {
    exchange(InternalRequestPurpose::WorkflowExtraction, false, true);
    exchange(InternalRequestPurpose::WorkflowExtraction, true, true);
}

#[test]
fn browser_trace_transport_withholds_tools_and_rejects_forged_calls() {
    for ollama in [false, true] {
        exchange(InternalRequestPurpose::BrowserTrace, false, ollama);
        exchange(InternalRequestPurpose::BrowserTrace, true, ollama);
    }
}

struct ReadOnlyCatalog(&'static [CapabilityId]);
impl ToolCatalog for ReadOnlyCatalog {
    fn descriptors(
        &self,
        _mode: crate::CapabilityRunMode,
    ) -> Box<dyn Iterator<Item = &'static crate::CapabilityDescriptor> + '_> {
        Box::new(self.0.iter().copied().map(crate::capability_descriptor))
    }
    fn schema(&self, _id: CapabilityId) -> serde_json::Value {
        serde_json::json!({"type": "object", "properties": {"path": {"type": "string"}}})
    }
    fn observation_byte_limit(&self, _arguments: &serde_json::Value) -> anyhow::Result<usize> {
        unreachable!("the fixture issues no tool calls")
    }
}

#[test]
fn requested_verification_distinguishes_baseline_tests_from_later_tests() {
    use crate::CapabilityResult;
    use serde_json::json;

    let temp = tempfile::tempdir().unwrap();
    let host = Host {
        paths: crate::GyroPaths::from_base_dir(temp.path().join("private")),
        config: crate::GyroConfig::default(),
        catalog: NoTools,
        cancellation: CancellationToken::default(),
        stable_instructions: "",
        workspace_reads: None,
    };
    let edit = (CapabilityId::WorkspaceEdit, json!({"rootId":"app"}));
    let test = (CapabilityId::WorkspaceRunTest, json!({"rootId":"app"}));
    let independent_test = (CapabilityId::WorkspaceRunTest, json!({"rootId":"other"}));
    let result = |id, data| {
        CapabilityResponse::completed(
            "fixture",
            CapabilityResult {
                call_id: uuid::Uuid::new_v4(),
                capability_id: id,
                summary: "Observed test or edit".into(),
                data,
                resource: None,
            },
        )
    };
    for (calls, should_review) in [
        ([test.clone(), edit.clone()], true),
        ([edit.clone(), test.clone()], false),
        ([edit.clone(), independent_test], true),
    ] {
        let mut results = calls
            .iter()
            .map(|(id, _)| {
                result(
                    *id,
                    if *id == CapabilityId::WorkspaceEdit {
                        json!({"status":"pending","applied":false})
                    } else {
                        json!({"status":"done","exitCode":0})
                    },
                )
            })
            .collect::<Vec<_>>();
        let mut available = true;
        let reminded = super::tool_batch::review_before_requested_test(
            &host,
            "fixture",
            &calls,
            &mut results,
            &mut available,
        )
        .unwrap();
        assert_eq!(!available, should_review);
        assert!(
            !reminded,
            "a host without a review decision keeps the edit pending"
        );
    }
}

#[test]
fn ollama_expands_focused_catalog_without_dispatching_an_omitted_call() {
    use super::prompts::CHAT_LINK_REPLY_INSTRUCTION;
    use serde_json::json;
    use std::sync::atomic::{AtomicUsize, Ordering};

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    listener.set_nonblocking(true).unwrap();
    let server = std::thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(10);
        let completion = |message| json!({"message": message, "done": true, "done_reason":"stop"});
        let routes = [
            ("GET /api/tags ", json!({"models":[{"name":"fixture"}]})),
            (
                "POST /api/show ",
                json!({"capabilities":["tools"],"model_info":{"fixture.context_length":8192}}),
            ),
            (
                "POST /api/chat ",
                completion(json!({"role":"assistant","content":"","tool_calls":[
                    {"function":{"name":"gyro_workspace_read","arguments":{"path":"latest.rs"}}},
                    {"function":{"name":"gyro_workspace_run_command","arguments":{}}},
                    {"function":{"name":"gyro_workspace_read","arguments":{"path":"earlier.rs"}}},
                ]})),
            ),
            (
                "POST /api/chat ",
                completion(json!({"role":"assistant","content":"Read verified."})),
            ),
        ];
        routes.map(|(route, response)| {
            let (mut stream, headers, request) = read_fixture_request(&listener, deadline);
            assert!(headers.starts_with(route));
            let body = response.to_string();
            write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body).unwrap();
            request
        })
    });
    let temp = tempfile::tempdir().unwrap();
    let paths = crate::GyroPaths::from_base_dir(temp.path().join("private"));
    paths.ensure().unwrap();
    let mut config = crate::GyroConfig::default();
    config.efficiency.experimental = true;
    config.efficiency.focused_workspace_catalog = true;
    config.model_providers = vec![crate::ModelProviderConfig {
        id: "ollama".into(),
        display_name: "Ollama fixture".into(),
        base_url: Some(format!("http://{address}/api")),
        api_key_ref: String::new(),
        enabled: true,
        default_model_id: None,
        kind: None,
        model_ids: vec!["fixture".into()],
    }];
    let host = Host {
        paths,
        config,
        catalog: ReadOnlyCatalog(&[
            CapabilityId::WorkspaceRead,
            CapabilityId::WorkspaceRunCommand,
            CapabilityId::ToolCatalog,
        ]),
        cancellation: CancellationToken::default(),
        stable_instructions: CHAT_LINK_REPLY_INSTRUCTION,
        workspace_reads: Some(AtomicUsize::new(0)),
    };
    let request = serde_json::from_value(json!({
        "sessionId":uuid::Uuid::new_v4(), "providerId":"ollama", "modelId":"fixture",
        "workspacePath":temp.path(), "message":"Read latest.rs in the workspace. Do not edit files."
    }))
    .unwrap();
    let output = super::runners::ollama::run_ollama_chat(&host, &request).unwrap();
    let [_, _, first, second] = server.join().unwrap();
    assert_eq!(first["tools"].as_array().unwrap().len(), 2);
    assert_eq!(second["tools"].as_array().unwrap().len(), 3);
    let retained = second["tools"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|tool| tool["function"]["name"] != "gyro_workspace_run_command")
        .cloned()
        .collect::<Vec<_>>();
    assert_eq!(first["tools"].as_array().unwrap(), &retained);
    assert!(!first["messages"][0]["content"]
        .as_str()
        .unwrap()
        .contains(CHAT_LINK_REPLY_INSTRUCTION));
    assert!(first["messages"][0]["content"]
        .as_str()
        .unwrap()
        .contains(FOCUSED_READ_INSTRUCTIONS));
    assert!(second["messages"][0]["content"]
        .as_str()
        .unwrap()
        .contains(CHAT_LINK_REPLY_INSTRUCTION));
    assert!(!second["messages"][0]["content"]
        .as_str()
        .unwrap()
        .contains(FOCUSED_READ_INSTRUCTIONS));
    let replies = second["messages"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|message| message["role"] == "tool")
        .collect::<Vec<_>>();
    assert_eq!(replies.len(), 3);
    assert_eq!(replies[0]["tool_name"], "gyro_workspace_read");
    assert_eq!(replies[1]["tool_name"], "gyro_workspace_run_command");
    assert!(replies[1]["content"].as_str().unwrap().contains("deferred"));
    assert!(replies[2]["content"]
        .as_str()
        .unwrap()
        .contains("earlier call"));
    assert_eq!(host.workspace_reads.unwrap().load(Ordering::Relaxed), 1);
    assert_eq!(output.response, "Read verified.");
}

#[test]
fn structured_fallback_keeps_workspace_instructions_and_bounds_output_recovery() {
    use serde_json::json;
    const WORKSPACE_INSTRUCTIONS: &str = "Keep every change inside the selected fixture directory.";
    const PARTIAL: &str = r#"{"type":"final","content":"Unfinished"#;
    const FINAL: &str = r#"{"type":"final","content":"Tests passed."}"#;
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    listener.set_nonblocking(true).unwrap();
    let server = std::thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(10);
        let mut requests = Vec::new();
        for (status, body) in [
            (
                "400 Bad Request",
                json!({"error":{"message":"tools are not supported"}}),
            ),
            ("200 OK", fixture_completion(PARTIAL, "length")),
            ("200 OK", fixture_completion(FINAL, "stop")),
            ("200 OK", fixture_completion(FINAL, "length")),
            ("200 OK", fixture_completion(PARTIAL, "length")),
            ("200 OK", fixture_completion(PARTIAL, "length")),
        ] {
            let (mut stream, headers, request) = read_fixture_request(&listener, deadline);
            assert!(headers.starts_with("POST /v1/chat/completions "));
            let body = body.to_string();
            write!(stream, "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
            requests.push(request);
        }
        requests
    });
    let temp = tempfile::tempdir().unwrap();
    let paths = crate::GyroPaths::from_base_dir(temp.path().join("private"));
    paths.ensure().unwrap();
    let config = crate::GyroConfig {
        model_providers: vec![crate::ModelProviderConfig {
            id: "structured-fallback-fixture".into(),
            display_name: "Structured fallback fixture".into(),
            base_url: Some(format!("http://{address}/v1")),
            api_key_ref: String::new(),
            enabled: true,
            default_model_id: None,
            kind: Some(crate::OPENAI_COMPATIBLE_KIND.into()),
            model_ids: vec!["fixture".into()],
        }],
        ..crate::GyroConfig::default()
    };
    let host = Host {
        paths,
        config,
        catalog: ReadOnlyCatalog(&[CapabilityId::WorkspaceList]),
        cancellation: CancellationToken::default(),
        stable_instructions: WORKSPACE_INSTRUCTIONS,
        workspace_reads: None,
    };
    let request: ProviderChatRequest = serde_json::from_value(json!({
        "sessionId": "fixture", "providerId": "structured-fallback-fixture",
        "modelId": "fixture", "message": "Report the test outcome.", "mode": "normal"
    }))
    .unwrap();
    for _ in 0..2 {
        let output =
            super::runners::openai_compatible::run_openai_compatible_chat(&host, &request).unwrap();
        assert_eq!(output.response, "Tests passed.");
        assert!(!output.answer_cut_off);
    }
    let error =
        super::runners::openai_compatible::run_openai_compatible_chat(&host, &request).unwrap_err();
    assert!(error.to_string().contains("after one retry"));
    let requests = server.join().unwrap();
    assert_eq!(requests[0]["tools"].as_array().unwrap().len(), 1);
    for request in &requests[1..] {
        assert!(request.get("tools").is_none());
        assert!(request["messages"][0]["content"]
            .as_str()
            .unwrap()
            .ends_with(WORKSPACE_INSTRUCTIONS));
    }
    let recovery = requests[2]["messages"].as_array().unwrap();
    assert_eq!(recovery.len(), 3);
    assert!(recovery[2]["content"]
        .as_str()
        .unwrap()
        .contains("exactly one complete JSON object"));
    assert_eq!(requests[3]["messages"].as_array().unwrap().len(), 2);
}

fn fixture_completion(content: &str, finish_reason: &str) -> serde_json::Value {
    serde_json::json!({
        "choices": [{"message": {"role": "assistant", "content": content}, "finish_reason": finish_reason}],
        "usage": {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15}
    })
}

#[test]
fn openai_plan_finishes_at_a_closed_fence_unless_the_provider_reports_a_limit() {
    use serde_json::json;

    let plan = concat!(
        "Verify the parser still accepts the previous messages, and run the new regression check.\n\n",
        "~~~~text\nparser verification\n~~~~\n",
        "GYRO_TASKS: {\"tasks\":[{\"title\":\"Verify parser\",\"prompt\":\"Run the regression check\"}]}"
    );
    let continuation = "\nThe remaining verification step is complete.";
    for (finish_reason, expected_sends) in [("stop", 1), ("length", 2)] {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        listener.set_nonblocking(true).unwrap();
        let server = std::thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(5);
            let responses = [(plan, finish_reason), (continuation, "stop")];
            for (index, (text, reason)) in responses.into_iter().take(expected_sends).enumerate() {
                let (mut stream, headers, request) = read_fixture_request(&listener, deadline);
                assert!(headers.starts_with("POST /v1/chat/completions "));
                if index == 1 {
                    assert_eq!(request["messages"][2]["content"], plan);
                    assert_eq!(
                        request["messages"][3]["content"],
                        crate::kimi_acp::ACP_OUTPUT_LIMIT_CONTINUATION
                    );
                }
                let body = fixture_completion(text, reason).to_string();
                write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body).unwrap();
            }
        });
        let temp = tempfile::tempdir().unwrap();
        let mut config = crate::GyroConfig::default();
        config.model_providers.push(crate::ModelProviderConfig {
            id: "plan-fence-fixture".into(),
            display_name: "Plan fence fixture".into(),
            base_url: Some(format!("http://{address}/v1")),
            api_key_ref: String::new(),
            enabled: true,
            default_model_id: None,
            kind: Some(crate::OPENAI_COMPATIBLE_KIND.into()),
            model_ids: vec!["fixture".into()],
        });
        let host = Host {
            paths: crate::GyroPaths::from_base_dir(temp.path().join("private")),
            config,
            catalog: ReadOnlyCatalog(&[]),
            cancellation: CancellationToken::default(),
            stable_instructions: "Plan the change.",
            workspace_reads: None,
        };
        let request = serde_json::from_value(json!({
            "sessionId":uuid::Uuid::new_v4(), "providerId":"plan-fence-fixture", "modelId":"fixture",
            "message":"Plan the parser change and verification.", "mode":"plan"
        })).unwrap();
        let _observation = crate::provider_observation::Scope::start();
        let output = super::runners::openai_compatible::run_openai_compatible_chat(&host, &request);
        server.join().unwrap();
        let output = output.unwrap();
        assert_eq!(
            output.response,
            if expected_sends == 1 {
                plan.into()
            } else {
                format!("{plan}{continuation}")
            }
        );
        assert!(!output.answer_cut_off);
        let observed = crate::provider_observation::snapshot().unwrap();
        assert_eq!(observed.completed as usize, expected_sends);
        assert_eq!(observed.requests as usize, expected_sends);
        assert_eq!(
            observed.tokens.unwrap().total_tokens,
            15 * expected_sends as u64
        );
    }
}

#[test]
fn openai_native_workspace_focus_defers_omitted_calls_before_expanding() {
    use serde_json::json;
    use std::sync::atomic::{AtomicUsize, Ordering};

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    listener.set_nonblocking(true).unwrap();
    let server = std::thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(10);
        let mut first = fixture_completion("", "tool_calls");
        first["choices"][0]["message"]["tool_calls"] = json!([
            {"id":"read", "type":"function", "function":{"name":"gyro_workspace_read", "arguments":"{\"path\":\"latest.rs\"}"}},
            {"id":"omitted", "type":"function", "function":{"name":"gyro_workspace_run_command", "arguments":"{}"}},
            {"id":"dependent", "type":"function", "function":{"name":"gyro_workspace_read", "arguments":"{\"path\":\"earlier.rs\"}"}}
        ]);
        [first, fixture_completion("Read verified.", "stop")].map(|response| {
            let (mut stream, headers, request) = read_fixture_request(&listener, deadline);
            assert!(headers.starts_with("POST /v1/chat/completions "));
            let body = response.to_string();
            write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body).unwrap();
            request
        })
    });
    let temp = tempfile::tempdir().unwrap();
    let paths = crate::GyroPaths::from_base_dir(temp.path().join("private"));
    paths.ensure().unwrap();
    let mut config = crate::GyroConfig::default();
    config.efficiency.experimental = true;
    config.efficiency.focused_workspace_catalog = true;
    config.model_providers = vec![crate::ModelProviderConfig {
        id: "focus-fixture".into(),
        display_name: "Focus fixture".into(),
        base_url: Some(format!("http://{address}/v1")),
        api_key_ref: String::new(),
        enabled: true,
        default_model_id: None,
        kind: Some(crate::OPENAI_COMPATIBLE_KIND.into()),
        model_ids: vec!["fixture".into()],
    }];
    let host = Host {
        paths,
        config,
        catalog: ReadOnlyCatalog(&[
            CapabilityId::WorkspaceRead,
            CapabilityId::WorkspaceRunCommand,
            CapabilityId::ToolCatalog,
        ]),
        cancellation: CancellationToken::default(),
        stable_instructions: "Workspace fixture rules.",
        workspace_reads: Some(AtomicUsize::new(0)),
    };
    let request = serde_json::from_value(json!({
        "sessionId":uuid::Uuid::new_v4(), "providerId":"focus-fixture", "modelId":"fixture",
        "workspacePath":temp.path(), "message":"Read latest.rs in the workspace. Do not edit files."
    }))
    .unwrap();
    let output =
        super::runners::openai_compatible::run_openai_compatible_chat(&host, &request).unwrap();
    let [first, second] = server.join().unwrap();
    assert_eq!(first["tools"].as_array().unwrap().len(), 2);
    assert_eq!(second["tools"].as_array().unwrap().len(), 3);
    assert!(first["messages"][0]["content"]
        .as_str()
        .unwrap()
        .contains(FOCUSED_READ_INSTRUCTIONS));
    assert!(!first["messages"][0]["content"]
        .as_str()
        .unwrap()
        .contains("Workspace fixture rules."));
    assert!(second["messages"][0]["content"]
        .as_str()
        .unwrap()
        .contains("Workspace fixture rules."));
    let replies = second["messages"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|message| message["role"] == "tool")
        .collect::<Vec<_>>();
    assert_eq!(replies.len(), 3);
    assert_eq!(replies[0]["tool_call_id"], "read");
    assert!(replies[0]["content"]
        .as_str()
        .unwrap()
        .contains("Read latest.rs"));
    assert_eq!(replies[1]["tool_call_id"], "omitted");
    assert!(replies[1]["content"].as_str().unwrap().contains("deferred"));
    assert_eq!(replies[2]["tool_call_id"], "dependent");
    assert!(replies[2]["content"]
        .as_str()
        .unwrap()
        .contains("earlier call"));
    assert_eq!(host.workspace_reads.unwrap().load(Ordering::Relaxed), 1);
    assert_eq!(output.response, "Read verified.");
}

#[test]
fn structured_tool_bridges_stop_only_the_unchanged_retry_after_a_path_correction() {
    use serde_json::json;
    use std::sync::atomic::{AtomicUsize, Ordering};

    for (ollama, recovers) in [(false, false), (false, true), (true, false), (true, true)] {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        listener.set_nonblocking(true).unwrap();
        let server = std::thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(10);
            let exchange = |route: &str, response: serde_json::Value| {
                let (mut stream, headers, request) = read_fixture_request(&listener, deadline);
                assert!(headers.starts_with(route), "{headers}");
                let body = response.to_string();
                write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
                request
            };
            if ollama {
                exchange("GET /api/tags ", json!({"models":[{"name":"fixture"}]}));
                exchange(
                    "POST /api/show ",
                    json!({"capabilities":["completion"],"model_info":{"fixture.context_length":8192}}),
                );
            }
            let generate = |action: serde_json::Value| {
                let content = action.to_string();
                let wire = if ollama {
                    json!({"message":{"role":"assistant","content":content},"done":true,"done_reason":"stop","prompt_eval_count":10,"eval_count":5})
                } else {
                    fixture_completion(&content, "stop")
                };
                let route = if ollama {
                    "POST /api/chat "
                } else {
                    "POST /v1/chat/completions "
                };
                exchange(route, wire)
            };
            for index in 0..4 {
                let path = if index == 3 && recovers {
                    "latest.rs"
                } else {
                    "/outside/latest.rs"
                };
                let request = generate(
                    json!({"type":"tool","name":"gyro_workspace_read","arguments":{"path":path}}),
                );
                if index == 3 {
                    let correction = request["messages"].as_array().unwrap().last().unwrap()
                        ["content"]
                        .as_str()
                        .unwrap();
                    assert!(correction.contains("workspace-relative path latest.rs"));
                    assert!(correction.contains(r#""progressAction":"correct""#));
                }
            }
            if recovers {
                let request = generate(json!({"type":"final","content":"Read verified."}));
                let messages = request["messages"].as_array().unwrap();
                let evidence = messages[messages.len() - 2]["content"].as_str().unwrap();
                assert!(evidence.contains("Read latest.rs"));
                assert!(evidence.contains("assert_eq!(REQUIRED, 17);"));
                assert!(messages.last().unwrap()["content"]
                    .as_str()
                    .unwrap()
                    .contains("tool budget is exhausted"));
            }
        });
        let temp = tempfile::tempdir().unwrap();
        let paths = crate::GyroPaths::from_base_dir(temp.path().join("private"));
        paths.ensure().unwrap();
        let provider_id = if ollama {
            "ollama"
        } else {
            "structured-path-fixture"
        };
        let endpoint = format!("http://{address}/{}", if ollama { "api" } else { "v1" });
        if !ollama {
            crate::openai_compatible::remember_openai_compat_native_tool_rejection(
                &endpoint, "fixture", "",
            )
            .unwrap();
        }
        let mut config = crate::GyroConfig::default();
        config.efficiency.repeated_work_detection = true;
        config.usage_guard.max_tool_rounds = 4;
        config.model_providers = vec![crate::ModelProviderConfig {
            id: provider_id.into(),
            display_name: "Structured path fixture".into(),
            base_url: Some(endpoint),
            api_key_ref: String::new(),
            enabled: true,
            default_model_id: None,
            kind: (!ollama).then(|| crate::OPENAI_COMPATIBLE_KIND.into()),
            model_ids: vec!["fixture".into()],
        }];
        let host = Host {
            paths,
            config,
            catalog: ReadOnlyCatalog(&[CapabilityId::WorkspaceRead]),
            cancellation: CancellationToken::default(),
            stable_instructions: "",
            workspace_reads: Some(AtomicUsize::new(0)),
        };
        let request = serde_json::from_value(json!({
            "sessionId":uuid::Uuid::new_v4(), "providerId":provider_id, "modelId":"fixture",
            "workspacePath":temp.path(), "message":"Read latest.rs in the workspace."
        }))
        .unwrap();
        let _scope = crate::provider_observation::Scope::start();
        let output = if ollama {
            super::runners::ollama::run_ollama_chat(&host, &request)
        } else {
            super::runners::openai_compatible::run_openai_compatible_chat(&host, &request)
        };
        server.join().unwrap();
        if recovers {
            let output = output.unwrap();
            assert_eq!(output.response, "Read verified.");
            assert!(output.paused_at_tool_budget);
        } else {
            assert!(output
                .unwrap_err()
                .to_string()
                .contains("after a workspace path correction"));
        }
        assert_eq!(host.workspace_reads.unwrap().load(Ordering::Relaxed), 4);
        let observation = crate::provider_observation::snapshot().unwrap();
        assert_eq!(observation.requests, if recovers { 5 } else { 4 });
    }
}

#[test]
fn high_context_pressure_preserves_the_wire_prefix_when_the_experiment_is_enabled() {
    use crate::efficiency::cache_plan::appended_only;
    use serde_json::{json, Value};

    for stable_prefix in [false, true] {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        listener.set_nonblocking(true).unwrap();
        let server = std::thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(10);
            let mut requests = Vec::new();
            for (content, finish, input) in [
                ("Checks ", "length", 25_000),
                ("passed", "length", 26_000),
                (" today.", "stop", 26_500),
            ] {
                let (mut stream, _, request) = read_fixture_request(&listener, deadline);
                let mut reply = fixture_completion(content, finish);
                reply["usage"]["prompt_tokens"] = json!(input);
                reply["usage"]["total_tokens"] = json!(input + 5);
                let body = reply.to_string();
                write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
                requests.push(request);
            }
            requests
        });
        let temp = tempfile::tempdir().unwrap();
        let paths = crate::GyroPaths::from_base_dir(temp.path().join("private"));
        paths.ensure().unwrap();
        let mut config = crate::GyroConfig::default();
        config.efficiency.enabled = true;
        config.efficiency.stable_api_prefix = stable_prefix;
        config.model_providers = vec![crate::ModelProviderConfig {
            id: "prefix-fixture".into(),
            display_name: "Prefix fixture".into(),
            base_url: Some(format!("http://{address}/v1")),
            api_key_ref: String::new(),
            enabled: true,
            default_model_id: None,
            kind: Some(crate::OPENAI_COMPATIBLE_KIND.into()),
            model_ids: vec!["fixture".into()],
        }];
        let host = Host {
            paths,
            config,
            catalog: ReadOnlyCatalog(&[CapabilityId::WorkspaceList]),
            cancellation: CancellationToken::default(),
            stable_instructions: "Report the outcome accurately.",
            workspace_reads: None,
        };
        let request = serde_json::from_value(json!({
            "sessionId": "fixture", "providerId": "prefix-fixture", "modelId": "fixture",
            "message": "Report the test outcome.", "mode": "normal"
        }))
        .unwrap();
        let _scope = crate::provider_observation::Scope::start();
        let output =
            super::runners::openai_compatible::run_openai_compatible_chat(&host, &request).unwrap();
        let requests = server.join().unwrap();
        assert_eq!(output.response, "Checks passed today.");
        assert_eq!(requests.len(), 3);
        assert_eq!(requests[1]["tools"], requests[2]["tools"]);
        let messages = |index: usize| requests[index]["messages"].as_array().unwrap().as_slice();
        assert!(appended_only(messages(0), messages(1)));
        assert_eq!(appended_only(messages(1), messages(2)), stable_prefix);
        assert_eq!(
            messages(2)
                .iter()
                .filter(|message: &&Value| super::context::is_context_checkpoint(message))
                .count(),
            1
        );
        let reuse = crate::provider_observation::snapshot()
            .unwrap()
            .context_attribution
            .efficiency_events
            .map_or(0, |events| events.confirmed_prefix_reuses);
        assert_eq!(reuse, if stable_prefix { 2 } else { 0 });
    }
}

fn workspace_read_data(path: &str) -> serde_json::Value {
    let text = match path {
        "earlier.rs" => "pub const REQUIRED: u32 = 17;\n".repeat(110),
        "pressure-receipt.rs" => "WORKSPACE_REGION=amber-falcon".into(),
        "pressure-older.rs" => "fn inspect_older() { inspect(); }\n".repeat(225),
        "pressure-newest.rs" => "fn inspect_newest() { inspect(); }\n".repeat(225),
        _ => "assert_eq!(REQUIRED, 17);".to_owned(),
    };
    serde_json::json!({"path": path, "content": text})
}

#[test]
fn estimated_pressure_preserves_earlier_evidence_on_both_owned_transports() {
    use serde_json::{json, Value};
    use std::sync::atomic::AtomicUsize;

    for ollama in [false, true] {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        listener.set_nonblocking(true).unwrap();
        let server = std::thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(10);
            let send = |mut stream: TcpStream, response: Value| {
                let body = response.to_string();
                write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
            };
            if ollama {
                let (stream, headers, _) = read_fixture_request(&listener, deadline);
                assert!(headers.starts_with("GET /api/tags "));
                send(stream, json!({"models":[{"name":"fixture"}]}));
                let (stream, headers, _) = read_fixture_request(&listener, deadline);
                assert!(headers.starts_with("POST /api/show "));
                send(
                    stream,
                    json!({"capabilities":["tools"],"model_info":{"fixture.context_length":32768}}),
                );
            }
            let calls = [
                "pressure-receipt.rs",
                "pressure-older.rs",
                "pressure-newest.rs",
            ];
            (0..4)
                .map(|index| {
                    let (stream, _, request) = read_fixture_request(&listener, deadline);
                    let reply = if let Some(path) = calls.get(index) {
                        let args = json!({"path": path});
                        if ollama {
                            json!({"model":"fixture","done":true,"done_reason":"stop",
                            "prompt_eval_count":32,"eval_count":8,
                            "message":{"role":"assistant","content":"","tool_calls":[{
                                "function":{"name":"gyro_workspace_read","arguments":args}
                            }]}})
                        } else {
                            let mut response = fixture_completion("", "tool_calls");
                            response["choices"][0]["message"]["tool_calls"] = json!([{
                                "id":format!("call-{index}"),"type":"function","function":{
                                    "name":"gyro_workspace_read","arguments":args.to_string(),
                                },
                            }]);
                            response
                        }
                    } else if ollama {
                        json!({"model":"fixture","done":true,"done_reason":"stop",
                            "message":{"role":"assistant","content":"amber-falcon"},
                            "prompt_eval_count":32,"eval_count":8})
                    } else {
                        fixture_completion("amber-falcon", "stop")
                    };
                    send(stream, reply);
                    request
                })
                .collect::<Vec<_>>()
        });
        let temp = tempfile::tempdir().unwrap();
        let paths = crate::GyroPaths::from_base_dir(temp.path().join("private"));
        paths.ensure().unwrap();
        let session = uuid::Uuid::new_v4();
        let _spill = crate::efficiency::spill::SessionScope::start(&paths, session);
        let mut config = crate::GyroConfig::default();
        config.usage_guard.auto_compact_percent = 12;
        let provider_id = if ollama { "ollama" } else { "pressure-fixture" };
        config.model_providers = vec![crate::ModelProviderConfig {
            id: provider_id.into(),
            display_name: "Replay sizing fixture".into(),
            base_url: Some(format!(
                "http://{address}/{}",
                if ollama { "api" } else { "v1" }
            )),
            api_key_ref: String::new(),
            enabled: true,
            default_model_id: None,
            kind: (!ollama).then(|| crate::OPENAI_COMPATIBLE_KIND.into()),
            model_ids: vec!["fixture".into()],
        }];
        let host = Host {
            paths,
            config,
            catalog: ReadOnlyCatalog(&[CapabilityId::WorkspaceRead]),
            cancellation: CancellationToken::default(),
            stable_instructions: "Preserve observed receipts.",
            workspace_reads: Some(AtomicUsize::new(0)),
        };
        let request = serde_json::from_value(json!({
            "sessionId":session,"providerId":provider_id,"modelId":"fixture",
            "message":"Which region did the receipt report?","mode":"normal", "workspacePath":temp.path(),
        })).unwrap();
        let result = if ollama {
            super::runners::ollama::run_ollama_chat(&host, &request)
        } else {
            super::runners::openai_compatible::run_openai_compatible_chat(&host, &request)
        };
        assert_eq!(result.unwrap().response, "amber-falcon");
        let requests = server.join().unwrap();
        let outbound = requests[3]["messages"].as_array().unwrap();
        let wire = requests[3]["messages"].to_string();
        assert!(wire.contains("WORKSPACE_REGION=amber-falcon"));
        assert!(wire.contains("spill://"));
        assert!(!wire.contains("[gyro.compact]"));

        // The previous request still carried the large reply inline. Add the
        // newest exchange back to show what the old replay estimate inspected.
        let mut unprepared = requests[2]["messages"].as_array().unwrap().clone();
        let latest = outbound
            .iter()
            .rposition(|message| message["role"] == "assistant")
            .unwrap();
        unprepared.extend_from_slice(&outbound[latest..]);
        assert!(super::context::auto_compact_messages(
            &mut unprepared,
            Some(32),
            Some(8),
            Some(32768),
            12,
        )
        .is_some());
        assert!(!serde_json::to_string(&unprepared)
            .unwrap()
            .contains("WORKSPACE_REGION=amber-falcon"));
    }
}

#[test]
fn explicit_context_overflow_retries_once_with_recoverable_reads() {
    use serde_json::{json, Value};
    use std::sync::atomic::{AtomicUsize, Ordering};

    for ollama in [false, true] {
        for (percent, explicit_overflow, repeat_overflow, retry, compact) in [
            (80, true, false, true, false),
            (80, true, false, true, true),
            (80, true, true, true, false),
            (80, false, false, false, false),
            (0, true, false, false, false),
        ] {
            let tool_name = if compact {
                "gyro_tool_invoke"
            } else {
                "gyro_workspace_read"
            };
            let grows_first = ollama && retry && !repeat_overflow && !compact;
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let address = listener.local_addr().unwrap();
            listener.set_nonblocking(true).unwrap();
            let server = std::thread::spawn(move || {
                let deadline = Instant::now() + Duration::from_secs(10);
                let send = |mut stream: TcpStream, status, response: Value| {
                    let body = response.to_string();
                    write!(stream, "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
                };
                if ollama {
                    let (stream, headers, _) = read_fixture_request(&listener, deadline);
                    assert!(headers.starts_with("GET /api/tags "));
                    send(stream, "200 OK", json!({"models":[{"name":"fixture"}]}));
                    let (stream, headers, _) = read_fixture_request(&listener, deadline);
                    assert!(headers.starts_with("POST /api/show "));
                    send(
                        stream,
                        "200 OK",
                        json!({"capabilities":["tools"],"model_info":{"fixture.context_length":8192}}),
                    );
                }
                let ollama_completion = |message| {
                    json!({"model":"fixture","message":message,
                    "done":true,"done_reason":"stop","prompt_eval_count":10,"eval_count":5})
                };
                let call = |path: &str, id: &str| {
                    let read = json!({"path": path});
                    let arguments = if compact {
                        json!({"name":"gyro_workspace_read","arguments":read})
                    } else {
                        read
                    };
                    if ollama {
                        return ollama_completion(
                            json!({"role":"assistant","content":"","tool_calls":[{
                                "function":{"name":tool_name,"arguments":arguments}
                            }]}),
                        );
                    }
                    let mut reply = fixture_completion("", "tool_calls");
                    reply["choices"][0]["message"]["tool_calls"] = json!([{
                        "id": id, "type": "function", "function": {
                            "name": tool_name, "arguments": arguments.to_string()
                        }
                    }]);
                    reply
                };
                let rejected = if ollama {
                    let error_type = if explicit_overflow {
                        "exceed_context_size_error"
                    } else {
                        "invalid_parameter"
                    };
                    let prompt_tokens = if grows_first { 5271 } else { 8192 };
                    json!({"error":json!({"error":{"type":error_type,"n_prompt_tokens":prompt_tokens,"n_ctx":4096}}).to_string()})
                } else {
                    let code = if explicit_overflow {
                        "context_length_exceeded"
                    } else {
                        "invalid_parameter"
                    };
                    json!({"error": {"code": code, "message": "Context window exceeded"}})
                };
                let mut steps = vec![
                    ("200 OK", call("earlier.rs", "old")),
                    ("200 OK", call("latest.rs", "new")),
                    ("400 Bad Request", rejected.clone()),
                ];
                if grows_first {
                    steps.push(("400 Bad Request", rejected.clone()));
                }
                if retry {
                    steps.push(if repeat_overflow {
                        ("400 Bad Request", rejected)
                    } else if ollama {
                        (
                            "200 OK",
                            ollama_completion(
                                json!({"role":"assistant","content":"The assertion agrees."}),
                            ),
                        )
                    } else {
                        (
                            "200 OK",
                            fixture_completion("The assertion agrees.", "stop"),
                        )
                    });
                }
                steps
                    .into_iter()
                    .map(|(status, response)| {
                        let (stream, headers, request) = read_fixture_request(&listener, deadline);
                        let route = if ollama {
                            "POST /api/chat "
                        } else {
                            "POST /v1/chat/completions "
                        };
                        assert!(headers.starts_with(route));
                        send(stream, status, response);
                        request
                    })
                    .collect::<Vec<_>>()
            });
            let temp = tempfile::tempdir().unwrap();
            let paths = crate::GyroPaths::from_base_dir(temp.path().join("private"));
            paths.ensure().unwrap();
            let session = uuid::Uuid::new_v4();
            let _spill = crate::efficiency::spill::SessionScope::start(&paths, session);
            let mut config = crate::GyroConfig::default();
            config.usage_guard.auto_compact_percent = percent;
            config.efficiency.enabled = true;
            config.efficiency.experimental = compact;
            config.efficiency.compact_tool_catalog = compact;
            let provider_id = if ollama { "ollama" } else { "overflow-fixture" };
            config.model_providers = vec![crate::ModelProviderConfig {
                id: provider_id.into(),
                display_name: "Context overflow fixture".into(),
                base_url: Some(format!(
                    "http://{address}/{}",
                    if ollama { "api" } else { "v1" }
                )),
                api_key_ref: String::new(),
                enabled: true,
                default_model_id: None,
                kind: (!ollama).then(|| crate::OPENAI_COMPATIBLE_KIND.into()),
                model_ids: vec!["fixture".into()],
            }];
            let host = Host {
                paths,
                config,
                catalog: ReadOnlyCatalog(if compact {
                    &[CapabilityId::WorkspaceRead, CapabilityId::ToolCatalog]
                } else {
                    &[CapabilityId::WorkspaceRead]
                }),
                cancellation: CancellationToken::default(),
                stable_instructions: "Preserve observed assertions.",
                workspace_reads: Some(AtomicUsize::new(0)),
            };
            let request = serde_json::from_value(json!({
                "sessionId": session, "providerId": provider_id, "modelId": "fixture",
                "message": "Compare the assertion with the source.", "mode": "normal"
            }))
            .unwrap();
            let _observation = crate::provider_observation::Scope::start();
            let result = if ollama {
                super::runners::ollama::run_ollama_chat(&host, &request)
            } else {
                super::runners::openai_compatible::run_openai_compatible_chat(&host, &request)
            };
            let observed = crate::provider_observation::snapshot().unwrap();
            let requests = server.join().unwrap_or_else(|_| {
                panic!("Missing fixture request: ollama={ollama}, compact={compact}, percent={percent}, overflow={explicit_overflow}, repeat={repeat_overflow}, sends={}, error={:?}", observed.requests, result.as_ref().err())
            });
            assert_eq!(observed.requests as usize, requests.len());
            assert_eq!(observed.retries, u32::from(retry) + u32::from(grows_first));
            assert_eq!(
                observed.rejected,
                1 + u32::from(repeat_overflow) + u32::from(grows_first)
            );
            assert_eq!(host.workspace_reads.unwrap().load(Ordering::Relaxed), 2);
            if retry && !repeat_overflow {
                assert_eq!(result.unwrap().response, "The assertion agrees.");
            } else if ollama && explicit_overflow {
                assert!(result
                    .unwrap_err()
                    .is::<crate::ollama::OllamaContextOverflow>());
            } else if ollama {
                assert_eq!(result.unwrap_err().to_string(), "Ollama returned HTTP 400");
            } else {
                assert_eq!(
                    result.unwrap_err().to_string(),
                    "provider returned HTTP 400: Context window exceeded"
                );
            }
            if retry {
                let rejected_request = &requests[2 + usize::from(grows_first)];
                let retried_request = requests.last().unwrap();
                if grows_first {
                    assert_eq!(requests[2]["options"]["num_ctx"], 4096);
                    assert_eq!(rejected_request["options"]["num_ctx"], 8192);
                    assert_eq!(requests[2]["messages"], rejected_request["messages"]);
                    assert_eq!(rejected_request["options"], retried_request["options"]);
                }
                let rejected = rejected_request["messages"].as_array().unwrap();
                let resent = retried_request["messages"].as_array().unwrap();
                assert_eq!(&rejected[..3], &resent[..3]);
                assert_eq!(&rejected[4..], &resent[4..]);
                assert_eq!(rejected_request["tools"], retried_request["tools"]);
                let echoed = &resent[2]["tool_calls"][0]["function"];
                assert_eq!(echoed["name"], tool_name);
                let read = json!({"path":"earlier.rs"});
                let original = if compact {
                    json!({"name":"gyro_workspace_read","arguments":read})
                } else {
                    read
                };
                if ollama {
                    assert_eq!(echoed["arguments"], original);
                    assert_eq!(resent[3]["tool_name"], tool_name);
                } else {
                    assert_eq!(
                        echoed["arguments"].as_str(),
                        Some(original.to_string().as_str())
                    );
                    assert_eq!(resent[3]["tool_call_id"], "old");
                }
                assert!(
                    resent[3]["content"].as_str().unwrap().len() + 1_000
                        < rejected[3]["content"].as_str().unwrap().len()
                );
                let slim: Value =
                    serde_json::from_str(resent[3]["content"].as_str().unwrap()).unwrap();
                let address = slim["result"]["data"]["spill"].as_str().unwrap();
                let recovered = crate::efficiency::spill::read_scoped_window(address, 0, 16_384)
                    .unwrap()
                    .unwrap();
                assert!(!recovered.truncated());
                assert_eq!(
                    serde_json::from_str::<Value>(&recovered.text).unwrap(),
                    workspace_read_data("earlier.rs")
                );
            }
        }
    }
}

#[test]
#[ignore = "explicit opt-in live local Ollama probe; no paid endpoint"]
fn live_local_review_probe() {
    use crate::code_reviews::*;
    let Ok(model) = std::env::var("GYRO_LIVE_OLLAMA_MODEL") else {
        return;
    };
    assert!(
        !model.contains("cloud"),
        "Cloud model aliases are outside this local probe"
    );
    let temp = tempfile::tempdir().unwrap().keep();
    let paths = crate::GyroPaths::from_base_dir(temp.as_path().join("private"));
    paths.ensure().unwrap();
    let original = "fn add(a: i32, b: i32) -> i32 {\n    a + b\n}\n";
    let modified = "fn add(a: i32, b: i32) -> i32 {\n    a - b\n}\n";
    let snapshot=build_snapshot(SnapshotInput{source_session_id:uuid::Uuid::new_v4(),source_turn_id:None,root_id:"fixture".into(),root_key:temp.as_path().to_string_lossy().into_owned(),scope:ReviewScope::Uncommitted,base_oid:None,head_oid:None,request:"The add function must add both operands. The test add(2, 1) must return 3. Review the change for concrete correctness faults.".into(),context:String::new(),memory_receipt:None,selected_paths:vec![],previous_review_id:None,previous_findings:vec![],files:vec![CapturedReviewFile{path:"src/add.rs".into(),original_path:None,original:Some(original.into()),modified:Some(modified.into()),original_hash:Some(crate::mutations::content_hash(original.as_bytes())),modified_hash:Some(crate::mutations::content_hash(modified.as_bytes())),original_mode:Some("100644".into()),modified_mode:Some("100644".into()),status:"modified".into(),staged:false}],exclusions:vec![],witness_before:"fixture".into(),witness_after:"fixture".into()}).unwrap();
    let input = pack_review_input(&snapshot, 48 * 1024).unwrap();
    let mut config = crate::GyroConfig::default();
    config.model_providers = vec![crate::ModelProviderConfig {
        id: "ollama".into(),
        display_name: "Local Ollama probe".into(),
        base_url: Some("http://127.0.0.1:11434".into()),
        api_key_ref: String::new(),
        enabled: true,
        default_model_id: None,
        kind: None,
        model_ids: vec![model.clone()],
    }];
    let cancellation = CancellationToken::default();
    let host = Host {
        paths,
        config,
        catalog: NoTools,
        cancellation: cancellation.clone(),
        stable_instructions: "",
        workspace_reads: None,
    };
    let (send, receive) = std::sync::mpsc::channel();
    let timer = std::thread::spawn(move || {
        if receive.recv_timeout(Duration::from_secs(45)).is_err() {
            cancellation.cancel();
        }
    });
    let mut request:ProviderChatRequest=serde_json::from_value(serde_json::json!({"sessionId":"fixture","providerId":"ollama","modelId":model,"message":input,"mode":"council"})).unwrap();
    request.internal_purpose = Some(InternalRequestPurpose::CodeReview);
    let output = super::runners::ollama::run_ollama_chat(&host, &request);
    let _ = send.send(());
    timer.join().unwrap();
    let output = output.unwrap();
    let artifact = temp.join("live-review-output.txt");
    std::fs::write(&artifact, &output.response).unwrap();
    println!("Local synthetic review output: {}", artifact.display());
    assert!(!output.answer_cut_off && !output.paused_at_tool_budget);
    let result = parse_review_result(uuid::Uuid::new_v4(), &snapshot, &output.response).unwrap();
    assert!(
        !result.findings.is_empty(),
        "the synthetic arithmetic regression was not found"
    );
    assert!(result
        .findings
        .iter()
        .any(|finding| finding.path == "src/add.rs"
            && finding.side == ReviewSide::Modified
            && finding.line_start <= 2
            && finding.line_end >= 2));
}

#[test]
fn openai_empty_reply_is_re_asked_a_bounded_number_of_times() {
    use serde_json::json;
    for (replies, answer) in [(vec!["", "Done."], Some("Done.")), (vec!["", "", ""], None)] {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        listener.set_nonblocking(true).unwrap();
        let sends = replies.len();
        let server = std::thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(5);
            let mut requests = Vec::new();
            for text in replies {
                let (mut stream, _, request) = read_fixture_request(&listener, deadline);
                let body = fixture_completion(text, "stop").to_string();
                write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body).unwrap();
                requests.push(request);
            }
            requests
        });
        let temp = tempfile::tempdir().unwrap();
        let mut config = crate::GyroConfig::default();
        config.model_providers.push(crate::ModelProviderConfig {
            id: "empty-reply-fixture".into(),
            display_name: "Empty reply fixture".into(),
            base_url: Some(format!("http://{address}/v1")),
            api_key_ref: String::new(),
            enabled: true,
            default_model_id: None,
            kind: Some(crate::OPENAI_COMPATIBLE_KIND.into()),
            model_ids: vec!["fixture".into()],
        });
        let host = Host {
            paths: crate::GyroPaths::from_base_dir(temp.path().join("private")),
            config,
            catalog: ReadOnlyCatalog(&[]),
            cancellation: CancellationToken::default(),
            stable_instructions: "",
            workspace_reads: None,
        };
        let request = serde_json::from_value(json!({
            "sessionId":uuid::Uuid::new_v4(), "providerId":"empty-reply-fixture", "modelId":"fixture",
            "message":"Finish the task.", "mode":"normal"
        }))
        .unwrap();
        let output = super::runners::openai_compatible::run_openai_compatible_chat(&host, &request);
        let requests = server.join().unwrap();
        assert_eq!(requests.len(), sends);
        let last = requests[1]["messages"]
            .as_array()
            .unwrap()
            .last()
            .unwrap()
            .clone();
        assert_eq!(
            last["content"],
            super::runners::openai_compatible::EMPTY_REPLY_CONTINUATION
        );
        match answer {
            Some(answer) => assert_eq!(output.unwrap().response, answer),
            None => assert!(output
                .unwrap_err()
                .to_string()
                .contains("without a text response")),
        }
    }
}

#[test]
fn ollama_empty_reply_is_re_asked_a_bounded_number_of_times() {
    use serde_json::json;
    for (replies, answer) in [(vec!["", "Done."], Some("Done.")), (vec!["", "", ""], None)] {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        listener.set_nonblocking(true).unwrap();
        let sends = replies.len();
        let server = std::thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(10);
            let mut routes = vec![
                ("GET /api/tags ", json!({"models":[{"name":"fixture"}]})),
                (
                    "POST /api/show ",
                    json!({"capabilities":["tools"],"model_info":{"fixture.context_length":8192}}),
                ),
            ];
            for text in replies {
                routes.push((
                    "POST /api/chat ",
                    json!({"message":{"role":"assistant","content":text},"done":true,"done_reason":"stop"}),
                ));
            }
            let mut chats = Vec::new();
            for (route, response) in routes {
                let (mut stream, headers, request) = read_fixture_request(&listener, deadline);
                assert!(headers.starts_with(route), "{headers}");
                let body = response.to_string();
                write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body).unwrap();
                if route == "POST /api/chat " {
                    chats.push(request);
                }
            }
            chats
        });
        let temp = tempfile::tempdir().unwrap();
        let paths = crate::GyroPaths::from_base_dir(temp.path().join("private"));
        paths.ensure().unwrap();
        let mut config = crate::GyroConfig::default();
        config.model_providers = vec![crate::ModelProviderConfig {
            id: "ollama".into(),
            display_name: "Ollama fixture".into(),
            base_url: Some(format!("http://{address}/api")),
            api_key_ref: String::new(),
            enabled: true,
            default_model_id: None,
            kind: None,
            model_ids: vec!["fixture".into()],
        }];
        let host = Host {
            paths,
            config,
            catalog: ReadOnlyCatalog(&[]),
            cancellation: CancellationToken::default(),
            stable_instructions: "",
            workspace_reads: None,
        };
        let request = serde_json::from_value(json!({
            "sessionId":uuid::Uuid::new_v4(), "providerId":"ollama", "modelId":"fixture",
            "message":"Finish the task.", "mode":"normal"
        }))
        .unwrap();
        let output = super::runners::ollama::run_ollama_chat(&host, &request);
        let chats = server.join().unwrap();
        assert_eq!(chats.len(), sends);
        let last = chats[1]["messages"]
            .as_array()
            .unwrap()
            .last()
            .unwrap()
            .clone();
        assert_eq!(
            last["content"],
            super::runners::openai_compatible::EMPTY_REPLY_CONTINUATION
        );
        match answer {
            Some(answer) => assert_eq!(output.unwrap().response, answer),
            None => assert!(output
                .unwrap_err()
                .to_string()
                .contains("without a text response")),
        }
    }
}

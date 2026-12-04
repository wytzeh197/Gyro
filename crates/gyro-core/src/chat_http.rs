//! Cancellable, pooled generation transport behind the synchronous adapters.
//! Dropping a pending request/body releases it; no detached blocking readers
//! survive Stop. Short health probes continue to use the existing ureq client.
use crate::CancellationToken;
use bytes::{Buf, Bytes};
use serde::Serialize;
use serde_json::{value::RawValue, Value};
use std::{
    cell::OnceCell,
    collections::BTreeMap,
    future::Future,
    io::{self, BufRead, Read},
    sync::OnceLock,
    time::Duration,
};
use url::Url;

const MAX_RETAINED_RETRY_BODY_BYTES: usize = 4 * 1024 * 1024;
const MAX_PREPARED_TOOL_BYTES: usize = 128 * 1024;

/// An owned runner builds a new catalog whenever its available tools change.
/// The definitions and their cached measurements have the same lifetime.
#[derive(Default)]
pub(crate) struct PreparedToolCatalog {
    definitions: Vec<Value>,
    wire: OnceCell<(Option<Box<RawValue>>, u64)>,
    content_size: OnceCell<(usize, bool)>,
}

impl PreparedToolCatalog {
    pub(crate) fn new(definitions: Vec<Value>) -> Self {
        Self {
            definitions,
            ..Self::default()
        }
    }

    pub(crate) fn values(&self) -> &[Value] {
        &self.definitions
    }

    fn wire(&self) -> &(Option<Box<RawValue>>, u64) {
        self.wire.get_or_init(|| {
            let encoded = serde_json::value::to_raw_value(&self.definitions)
                .expect("serialize tool definitions");
            let text = encoded.get();
            let chars = if text.is_ascii() {
                text.len()
            } else {
                text.chars().count()
            } as u64;
            (
                (text.len() <= MAX_PREPARED_TOOL_BYTES).then_some(encoded),
                chars,
            )
        })
    }

    pub(crate) fn schema_chars(&self) -> u64 {
        if self.definitions.is_empty() {
            2
        } else {
            self.wire().1
        }
    }

    pub(crate) fn content_size(&self) -> (usize, bool) {
        *self
            .content_size
            .get_or_init(|| crate::provider_observation::array_elements_size(&self.definitions))
    }
}

impl Serialize for PreparedToolCatalog {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        if !self.definitions.is_empty() {
            if let Some(encoded) = self.wire().0.as_ref() {
                return encoded.serialize(serializer);
            }
        }
        self.definitions.serialize(serializer)
    }
}

pub(crate) trait ChatTools: Serialize {
    fn values(&self) -> &[Value];

    fn prepared(&self) -> Option<&PreparedToolCatalog> {
        None
    }
}

impl ChatTools for Vec<Value> {
    fn values(&self) -> &[Value] {
        self
    }
}

impl ChatTools for &PreparedToolCatalog {
    fn values(&self) -> &[Value] {
        PreparedToolCatalog::values(self)
    }

    fn prepared(&self) -> Option<&PreparedToolCatalog> {
        Some(self)
    }
}

#[derive(Serialize)]
#[serde(untagged)]
pub(crate) enum ChatField<'a> {
    Array(&'a [Value]),
    /// Same messages, with the instruction breakpoint applied at serialization.
    MarkedInstructions(crate::efficiency::cache_plan::MarkedInstructions<'a>),
    PreparedTools(&'a PreparedToolCatalog),
    Value(Value),
}

/// Borrow the message and schema arrays through serialization. The small
/// envelope keeps the same sorted keys as the previous JSON object.
#[derive(Serialize)]
#[serde(transparent)]
pub(crate) struct ChatPayload<'a> {
    pub(crate) fields: BTreeMap<&'static str, ChatField<'a>>,
}

impl<'a> ChatPayload<'a> {
    pub(crate) fn new(messages: &'a [Value], tools: Option<ChatField<'a>>) -> Self {
        let mut fields = BTreeMap::from([("messages", ChatField::Array(messages))]);
        if let Some(tools) = tools {
            fields.insert("tools", tools);
        }
        Self { fields }
    }

    pub(crate) fn with_tools(messages: &'a [Value], tools: Option<&'a impl ChatTools>) -> Self {
        Self::new(
            messages,
            tools.map(|tools| match tools.prepared() {
                Some(prepared) => ChatField::PreparedTools(prepared),
                None => ChatField::Array(tools.values()),
            }),
        )
    }

    pub(crate) fn insert(&mut self, key: &'static str, value: Value) {
        self.fields.insert(key, ChatField::Value(value));
    }

    pub(crate) fn array(&self, key: &str) -> Option<&'a [Value]> {
        match self.fields.get(key) {
            Some(ChatField::Array(values)) => Some(*values),
            Some(ChatField::MarkedInstructions(
                crate::efficiency::cache_plan::MarkedInstructions(values),
            )) => Some(*values),
            Some(ChatField::PreparedTools(prepared)) => Some(PreparedToolCatalog::values(prepared)),
            _ => None,
        }
    }

    pub(crate) fn prepared_tools(&self) -> Option<&'a PreparedToolCatalog> {
        match self.fields.get("tools") {
            Some(ChatField::PreparedTools(prepared)) => Some(*prepared),
            _ => None,
        }
    }
}

#[cfg(test)]
#[test]
fn a_replacement_or_oversized_catalog_serializes_its_own_definitions() {
    for description in [
        "Descriptions with 🦀 and \"quotes\"".repeat(3),
        "x".repeat(MAX_PREPARED_TOOL_BYTES),
    ] {
        let definitions = vec![serde_json::json!({"name":"fixture","description":description})];
        let expected = serde_json::to_string(&definitions).unwrap();
        let catalog = PreparedToolCatalog::new(definitions);
        assert_eq!(serde_json::to_string(&catalog).unwrap(), expected);
        assert_eq!(catalog.schema_chars(), expected.chars().count() as u64);
        assert_eq!(
            catalog.wire().0.is_some(),
            expected.len() <= MAX_PREPARED_TOOL_BYTES
        );
        assert_eq!(serde_json::to_string(&catalog).unwrap(), expected);
    }
}

/// A single HTTP exchange can reuse its encoded request across retries. The
/// transport owns the body until response headers arrive, and only small
/// bodies are shared into the retry wait.
pub(crate) struct ChatPost<'a> {
    url: &'a Url,
    key: &'a str,
    payload: ChatPayload<'a>,
    idle: Duration,
    local: bool,
    retry_request: Option<reqwest::Request>,
}

impl<'a> ChatPost<'a> {
    pub(crate) fn new(
        url: &'a Url,
        key: &'a str,
        payload: ChatPayload<'a>,
        idle: Duration,
        local: bool,
    ) -> Self {
        Self {
            url,
            key,
            payload,
            idle,
            local,
            retry_request: None,
        }
    }

    pub(crate) fn payload(&self) -> &ChatPayload<'a> {
        &self.payload
    }

    pub(crate) fn remove_field(&mut self, key: &str) {
        if self.payload.fields.remove(key).is_some() {
            self.retry_request = None;
        }
    }

    pub(crate) fn send(
        &mut self,
        cancellation: &CancellationToken,
    ) -> Result<Response, ureq::Error> {
        let client = client(self.local);
        let request = self.request(client);
        let result = send(
            async move { client.execute(request?).await },
            cancellation,
            self.idle,
        );
        if result.is_ok() {
            self.retry_request = None;
        }
        result
    }

    fn request(&mut self, client: &reqwest::Client) -> reqwest::Result<reqwest::Request> {
        if let Some(request) = self
            .retry_request
            .as_ref()
            .and_then(reqwest::Request::try_clone)
        {
            return Ok(request);
        }
        let request = post_builder(client, self.url, self.key)
            .json(&self.payload)
            .build()?;
        if request
            .body()
            .and_then(reqwest::Body::as_bytes)
            .is_some_and(|body| body.len() <= MAX_RETAINED_RETRY_BODY_BYTES)
        {
            // A reqwest JSON body is backed by shared serialized bytes.
            self.retry_request = request.try_clone();
        }
        Ok(request)
    }
}

fn runtime() -> &'static tokio::runtime::Runtime {
    static RUNTIME: OnceLock<tokio::runtime::Runtime> = OnceLock::new();
    RUNTIME.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(1)
            .enable_all()
            .thread_name("gyro-provider-http")
            .build()
            .expect("provider HTTP runtime")
    })
}
fn client(local: bool) -> &'static reqwest::Client {
    static LOCAL: OnceLock<reqwest::Client> = OnceLock::new();
    static REMOTE: OnceLock<reqwest::Client> = OnceLock::new();
    if local { &LOCAL } else { &REMOTE }.get_or_init(|| {
        let _entered = runtime().enter();
        let _ = rustls::crypto::ring::default_provider().install_default();
        let builder = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(if local { 5 } else { 15 }))
            .pool_max_idle_per_host(4);
        let builder = if local { builder.no_proxy() } else { builder };
        builder.build().expect("provider HTTP client")
    })
}
fn wait<T>(
    cancellation: &CancellationToken,
    idle: Duration,
    future: impl Future<Output = Result<T, reqwest::Error>>,
) -> io::Result<T> {
    runtime().block_on(async {
        if cancellation.is_cancelled() { return Err(cancelled()); }
        tokio::pin!(future);
        let deadline = tokio::time::sleep(idle);
        tokio::pin!(deadline);
        tokio::select! {
            biased;
            _ = cancellation.wait_cancelled() => Err(cancelled()),
            result = &mut future => result.map_err(|error|
                io::Error::new(if error.is_timeout() { io::ErrorKind::TimedOut } else { io::ErrorKind::ConnectionAborted }, error.without_url())),
            _ = &mut deadline => Err(io::Error::new(io::ErrorKind::TimedOut, "provider stream idle timeout")),
        }
    })
}
fn cancelled() -> io::Error {
    io::Error::new(io::ErrorKind::Interrupted, "Provider chat cancelled")
}

pub(crate) struct Response {
    response: reqwest::Response,
    cancellation: CancellationToken,
    idle: Duration,
}
impl Response {
    pub(crate) fn status(&self) -> u16 {
        self.response.status().as_u16()
    }
    pub(crate) fn header(&self, name: &str) -> Option<&str> {
        self.response.headers().get(name)?.to_str().ok()
    }
    pub(crate) fn content_type(&self) -> &str {
        self.header("content-type").unwrap_or("")
    }
    pub(crate) fn get_url(&self) -> &str {
        self.response.url().as_str()
    }
    pub(crate) fn into_reader(self) -> Reader {
        Reader {
            response: self,
            pending: Bytes::new(),
            eof: false,
        }
    }
}
pub(crate) struct Reader {
    response: Response,
    pending: Bytes,
    eof: bool,
}
impl BufRead for Reader {
    fn fill_buf(&mut self) -> io::Result<&[u8]> {
        // Read::read_to_string retries Interrupted automatically. Cancellation
        // must use a terminal error here so buffered error bodies also stop.
        if self.response.cancellation.is_cancelled() {
            return Err(io::Error::new(
                io::ErrorKind::ConnectionAborted,
                "Provider chat cancelled",
            ));
        }
        while self.pending.is_empty() && !self.eof {
            let chunk = wait(
                &self.response.cancellation,
                self.response.idle,
                self.response.response.chunk(),
            )
            .map_err(|error| {
                if self.response.cancellation.is_cancelled() {
                    io::Error::new(io::ErrorKind::ConnectionAborted, "Provider chat cancelled")
                } else {
                    error
                }
            })?;
            if let Some(chunk) = chunk {
                self.pending = chunk;
            } else {
                self.eof = true;
            }
        }
        // reqwest already owns these bytes. Let line readers borrow its
        // chunk rather than copying it into a separate transport buffer.
        Ok(&self.pending)
    }

    fn consume(&mut self, amount: usize) {
        if amount >= self.pending.len() {
            self.pending = Bytes::new();
        } else {
            self.pending.advance(amount);
        }
    }
}

impl Read for Reader {
    fn read(&mut self, output: &mut [u8]) -> io::Result<usize> {
        if output.is_empty() {
            return Ok(0);
        }
        let available = self.fill_buf()?;
        let count = output.len().min(available.len());
        output[..count].copy_from_slice(&available[..count]);
        self.consume(count);
        Ok(count)
    }
}

#[cfg(test)]
fn post(
    url: &url::Url,
    key: &str,
    payload: &impl Serialize,
    cancellation: &CancellationToken,
    idle: Duration,
    local: bool,
) -> Result<Response, ureq::Error> {
    post_inner(url, key, payload, cancellation, idle, local, None)
}

pub(crate) fn post_with_deadline(
    url: &url::Url,
    payload: &Value,
    cancellation: &CancellationToken,
    deadline: Duration,
) -> Result<Response, ureq::Error> {
    post_inner(
        url,
        "",
        payload,
        cancellation,
        deadline,
        true,
        Some(deadline),
    )
}

pub(crate) fn get(
    url: &url::Url,
    cancellation: &CancellationToken,
    deadline: Duration,
) -> Result<Response, ureq::Error> {
    let request = client(true)
        .get(url.as_str())
        .header("Accept", "application/json")
        .header("Accept-Encoding", "identity")
        .header("User-Agent", concat!("gyro/", env!("CARGO_PKG_VERSION")))
        .timeout(deadline);
    send(async move { request.send().await }, cancellation, deadline)
}

fn post_builder(client: &reqwest::Client, url: &Url, key: &str) -> reqwest::RequestBuilder {
    let mut request = client
        .post(url.as_str())
        .header("Accept", "text/event-stream")
        .header("Accept-Encoding", "identity")
        .header("User-Agent", concat!("gyro/", env!("CARGO_PKG_VERSION")));
    if !key.is_empty() {
        request = request.bearer_auth(key);
    }
    request
}

fn post_inner(
    url: &Url,
    key: &str,
    payload: &impl Serialize,
    cancellation: &CancellationToken,
    idle: Duration,
    local: bool,
    deadline: Option<Duration>,
) -> Result<Response, ureq::Error> {
    let mut request = post_builder(client(local), url, key).json(payload);
    if let Some(deadline) = deadline {
        request = request.timeout(deadline);
    }
    send(async move { request.send().await }, cancellation, idle)
}

fn send(
    response: impl Future<Output = Result<reqwest::Response, reqwest::Error>>,
    cancellation: &CancellationToken,
    idle: Duration,
) -> Result<Response, ureq::Error> {
    // A total reqwest timeout creates Tokio timers when send is constructed.
    // Construct it inside the shared runtime, including discovery requests.
    let response = wait(cancellation, idle, response)?;
    let mut response = Response {
        response,
        cancellation: cancellation.clone(),
        idle,
    };
    if response.status() >= 400 {
        let status = response.status();
        let retry_after = response.header("retry-after").map(str::to_owned);
        let mut body = Vec::new();
        // The status is authoritative even if its explanatory body is broken.
        // Bound the entire error-body read so a quiet/dripping error cannot
        // consume the generation idle budget or turn a 401 into a retryable IO error.
        let body_result = wait(cancellation, idle.min(Duration::from_secs(5)), async {
            while body.len() < 8192 {
                let Some(chunk) = response.response.chunk().await? else {
                    break;
                };
                let take = chunk.len().min(8192 - body.len());
                body.extend_from_slice(&chunk[..take]);
            }
            Ok(())
        });
        if cancellation.is_cancelled() {
            return Err(body_result.err().unwrap_or_else(cancelled).into());
        }
        let body = String::from_utf8_lossy(&body);
        // Preserve the bounded provider error and Retry-After for the existing
        // retry/classification contract without holding a network response open.
        let header = retry_after.map_or(String::new(), |value| format!("Retry-After: {value}\r\n"));
        let wire = format!(
            "HTTP/1.1 {status} Provider Error\r\n{header}Content-Length: {}\r\n\r\n{body}",
            body.len()
        );
        return Err(ureq::Error::Status(
            status,
            wire.parse()
                .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?,
        ));
    }
    Ok(response)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{BufRead, BufReader, Write},
        net::TcpListener,
        sync::mpsc,
        time::Instant,
    };

    #[test]
    fn reader_preserves_bytes_with_and_without_buffering_a_chunk_tail() {
        for capacity in [31, 128 * 1024] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let url =
                Url::parse(&format!("http://{}/chat", listener.local_addr().unwrap())).unwrap();
            let body = "SSE data: 水🦀\n\n".repeat(4_000).into_bytes();
            let expected = body.clone();
            let server = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(3)))
                    .unwrap();
                let mut reader = BufReader::new(&mut stream);
                for line in (&mut reader).lines() {
                    if line.unwrap().is_empty() {
                        break;
                    }
                }
                write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                )
                .unwrap();
                stream.write_all(&body).unwrap();
            });
            let mut reader = get(&url, &CancellationToken::default(), Duration::from_secs(3))
                .unwrap()
                .into_reader();
            let mut actual = Vec::new();
            let mut buffer = vec![0; capacity];
            assert_eq!(reader.read(&mut []).unwrap(), 0);
            loop {
                let count = reader.read(&mut buffer).unwrap();
                if count == 0 {
                    break;
                }
                if capacity >= expected.len() {
                    assert!(
                        reader.pending.is_empty(),
                        "the caller consumed the full chunk"
                    );
                }
                actual.extend_from_slice(&buffer[..count]);
            }
            assert_eq!(actual, expected);
            assert!(reader.pending.is_empty());
            assert!(reader.eof);
            server.join().unwrap();
        }
    }

    #[test]
    fn direct_reader_preserves_split_utf8_and_stops_with_pending_bytes() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = Url::parse(&format!("http://{}/chat", listener.local_addr().unwrap())).unwrap();
        let first = "data: {\"text\":\"水🦀\"}\r\n";
        let split = first.find('水').unwrap() + 1;
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            for line in BufReader::new(&mut stream).lines() {
                if line.unwrap().is_empty() {
                    break;
                }
            }
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n"
            )
            .unwrap();
            for chunk in [
                &first.as_bytes()[..split],
                &first.as_bytes()[split..],
                b"data: another event\n",
            ] {
                write!(stream, "{:x}\r\n", chunk.len()).unwrap();
                stream.write_all(chunk).unwrap();
                stream.write_all(b"\r\n").unwrap();
            }
            stream.write_all(b"0\r\n\r\n").unwrap();
        });
        let cancellation = CancellationToken::default();
        let mut reader = get(&url, &cancellation, Duration::from_secs(3))
            .unwrap()
            .into_reader();
        let mut line = String::new();
        let mut remaining = first.len();
        let count =
            crate::provider_retry::read_chat_line(&mut reader, &mut line, &mut remaining).unwrap();
        assert_eq!(count, first.len());
        assert_eq!(line, first);
        assert_eq!(remaining, 0);
        assert!(
            crate::provider_retry::read_chat_line(&mut reader, &mut line, &mut remaining)
                .unwrap_err()
                .to_string()
                .contains("size limit")
        );
        assert!(!reader.fill_buf().unwrap().is_empty());
        cancellation.cancel();
        assert_eq!(
            reader.fill_buf().unwrap_err().kind(),
            io::ErrorKind::ConnectionAborted
        );
        server.join().unwrap();
    }

    #[test]
    fn retry_body_is_shared_until_the_envelope_changes_and_bounded_by_size() {
        let url = Url::parse("http://127.0.0.1:11434/api/chat").unwrap();
        let client = client(true);
        let messages = [serde_json::json!({"role":"user","content":"fixture"})];
        let mut payload = ChatPayload::new(&messages, None);
        payload.insert("stream_options", serde_json::json!({"include_usage":true}));
        let mut post = ChatPost::new(&url, "", payload, Duration::from_secs(1), true);
        let first = post.request(client).unwrap();
        let retry = post.request(client).unwrap();
        let first_bytes = first.body().unwrap().as_bytes().unwrap();
        let retry_bytes = retry.body().unwrap().as_bytes().unwrap();
        assert!(std::ptr::eq(first_bytes, retry_bytes));

        post.remove_field("stream_options");
        let fallback = post.request(client).unwrap();
        let fallback_bytes = fallback.body().unwrap().as_bytes().unwrap();
        let mut expected: Value = serde_json::from_slice(first_bytes).unwrap();
        expected.as_object_mut().unwrap().remove("stream_options");
        assert_eq!(
            serde_json::from_slice::<Value>(fallback_bytes).unwrap(),
            expected
        );

        let large_messages = [
            serde_json::json!({"role":"user","content":"x".repeat(MAX_RETAINED_RETRY_BODY_BYTES)}),
        ];
        let mut large = ChatPost::new(
            &url,
            "",
            ChatPayload::new(&large_messages, None),
            Duration::from_secs(1),
            true,
        );
        let request = large.request(client).unwrap();
        assert!(request.body().unwrap().as_bytes().unwrap().len() > MAX_RETAINED_RETRY_BODY_BYTES);
        assert!(large.retry_request.is_none());
    }

    #[test]
    fn broken_or_silent_error_bodies_preserve_status_and_retry_guidance() {
        for (status, quiet) in [(401, false), (429, true)] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let url = url::Url::parse(&format!("http://{}/chat", listener.local_addr().unwrap()))
                .unwrap();
            let (release, wait_release) = mpsc::channel();
            let server = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(3)))
                    .unwrap();
                let mut reader = BufReader::new(&mut stream);
                let mut line = String::new();
                let mut length = 0;
                loop {
                    line.clear();
                    assert!(reader.read_line(&mut line).unwrap() > 0);
                    if line == "\r\n" {
                        break;
                    }
                    if let Some(value) = line.to_lowercase().strip_prefix("content-length:") {
                        length = value.trim().parse().unwrap();
                    }
                }
                reader.read_exact(&mut vec![0; length]).unwrap();
                write!(stream, "HTTP/1.1 {status} Error\r\nRetry-After: 60\r\nContent-Length: 100\r\n\r\nrejected").unwrap();
                if quiet {
                    wait_release.recv_timeout(Duration::from_secs(3)).unwrap();
                }
            });
            let start = Instant::now();
            let result = post(
                &url,
                "",
                &serde_json::json!({}),
                &CancellationToken::default(),
                Duration::from_millis(100),
                true,
            );
            if quiet {
                release.send(()).unwrap();
            }
            server.join().unwrap();
            assert!(start.elapsed() < Duration::from_secs(1));
            let Err(ureq::Error::Status(actual, response)) = result else {
                panic!("a damaged error body must not hide its HTTP status");
            };
            assert_eq!(actual, status);
            assert_eq!(response.header("retry-after"), Some("60"));
            assert_eq!(response.into_string().unwrap(), "rejected");
        }
    }
    #[test]
    fn stop_closes_a_silent_request_and_a_silent_body() {
        for status in [None, Some(200), Some(401)] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let url = url::Url::parse(&format!("http://{}/chat", listener.local_addr().unwrap()))
                .unwrap();
            let (ready_tx, ready_rx) = mpsc::channel();
            let server = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(3)))
                    .unwrap();
                let mut reader = BufReader::new(&mut stream);
                let mut line = String::new();
                let mut length = 0;
                loop {
                    line.clear();
                    reader.read_line(&mut line).unwrap();
                    if line == "\r\n" {
                        break;
                    }
                    if let Some(value) = line.to_lowercase().strip_prefix("content-length:") {
                        length = value.trim().parse().unwrap();
                    }
                }
                reader.read_exact(&mut vec![0; length]).unwrap();
                if let Some(status) = status {
                    write!(
                        stream,
                        "HTTP/1.1 {status} Response\r\nContent-Length: 100\r\n\r\n"
                    )
                    .unwrap();
                }
                ready_tx.send(()).unwrap();
                let closed = stream.read(&mut [0]);
                assert!(
                    matches!(closed, Ok(0))
                        || closed.is_err_and(|e| matches!(
                            e.kind(),
                            io::ErrorKind::ConnectionReset | io::ErrorKind::ConnectionAborted
                        ))
                );
            });
            let cancellation = CancellationToken::default();
            let worker_token = cancellation.clone();
            let (body_tx, body_rx) = mpsc::channel();
            let worker = std::thread::spawn(move || -> anyhow::Result<()> {
                let response = post(
                    &url,
                    "",
                    &serde_json::json!({}),
                    &worker_token,
                    Duration::from_secs(60),
                    true,
                )?;
                body_tx.send(()).unwrap();
                response.into_reader().read_to_string(&mut String::new())?;
                Ok(())
            });
            ready_rx.recv_timeout(Duration::from_secs(3)).unwrap();
            if status == Some(200) {
                body_rx.recv_timeout(Duration::from_secs(3)).unwrap();
            }
            let start = Instant::now();
            cancellation.cancel();
            assert!(worker.join().unwrap().is_err());
            assert!(start.elapsed() < Duration::from_secs(1));
            server.join().unwrap();
        }
    }
}

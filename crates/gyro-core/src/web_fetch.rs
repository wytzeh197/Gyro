//! Bounded, redacted HTTPS fetch for the model-facing `gyro_web_fetch` tool.
//!
//! This is the shared HTTPS stack the provider adapters use: the same `ureq`
//! agent shape and the same retry wrapper in `provider_retry`. It exists so a
//! model can read a URL without a webview, and it is deliberately narrow — GET
//! only, text-ish content types only, a hard byte ceiling, secret redaction,
//! and a bounded redirect chain whose final URL is always reported.
#[path = "web_fetch_document.rs"]
pub mod document;

use crate::security::redact_secrets;
use anyhow::{anyhow, Result};
use std::io::Read;
use std::net::{Ipv4Addr, Ipv6Addr};
use std::sync::OnceLock;
use std::time::Duration;
use url::Url;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
/// Redirects remain on the approved origin unless the caller's policy callback
/// explicitly authorizes the destination before its request is sent.
const MAX_REDIRECTS: u32 = 5;
/// Absolute ceiling for one fetch. The capability asks for less than this.
pub const MAX_WEB_FETCH_BYTES: usize = 512 * 1024;

#[derive(Clone, Debug, PartialEq)]
pub struct WebFetchPage {
    pub status: u16,
    pub requested_url: String,
    pub final_url: String,
    pub content_type: Option<String>,
    /// Bytes of body kept, before redaction.
    pub bytes: usize,
    pub truncated: bool,
    pub text: String,
}

/// Fetch a text-like document. The caller has already decided that this URL is
/// one the user allows; this function still refuses any scheme but http(s).
pub fn fetch_text(url: &Url, max_bytes: usize) -> Result<WebFetchPage> {
    fetch_text_with_redirect_policy(url, max_bytes, |_| Ok(false))
}

/// The broker may authorize a different origin before any request reaches it.
/// The default entry point remains confined to the initially approved origin.
pub fn fetch_text_with_redirect_policy(
    url: &Url,
    max_bytes: usize,
    mut allow_redirect: impl FnMut(&Url) -> Result<bool>,
) -> Result<WebFetchPage> {
    validate_fetch_url(url)?;
    let max_bytes = max_bytes.clamp(1, MAX_WEB_FETCH_BYTES);
    let agent = fetch_agent();
    let mut current_url = url.clone();
    let mut redirects = 0;
    let response = loop {
        let response =
            crate::provider_retry::http_response(&crate::CancellationToken::default(), || {
                agent.get(current_url.as_str()).call()
            })
            .map_err(http_error)?;
        if !matches!(response.status(), 301 | 302 | 303 | 307 | 308) {
            break response;
        }
        if redirects >= MAX_REDIRECTS {
            return Err(anyhow!("web fetch exceeded the redirect limit"));
        }
        let location = response
            .header("location")
            .ok_or_else(|| anyhow!("web fetch redirect did not include a Location header"))?;
        let next_url = current_url
            .join(location)
            .map_err(|_| anyhow!("web fetch redirect has an invalid destination"))?;
        validate_fetch_url(&next_url)?;
        if next_url.origin() != url.origin() && !allow_redirect(&next_url)? {
            return Err(anyhow!(
                "web fetch redirect leaves the approved origin; request {} separately",
                redact_secrets(next_url.as_str())
            ));
        }
        current_url = next_url;
        redirects += 1;
    };
    let status = response.status();
    let final_url = response.get_url().to_string();
    let content_type = response
        .header("content-type")
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    if let Some(value) = content_type.as_deref() {
        if !content_type_is_text(value) {
            return Err(anyhow!(
                "{final_url} returned {value}; gyro_web_fetch only reads text, JSON, XML, or JavaScript"
            ));
        }
    }
    // Read one byte past the ceiling so truncation is reported, not guessed.
    let mut bytes = Vec::with_capacity(max_bytes.min(64 * 1024));
    response
        .into_reader()
        .take(max_bytes as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| anyhow!("could not read the response body: {error}"))?;
    let truncated = bytes.len() > max_bytes;
    bytes.truncate(max_bytes);
    let kept = bytes.len();
    let text = redact_secrets(&String::from_utf8_lossy(&bytes));
    Ok(WebFetchPage {
        status,
        requested_url: url.to_string(),
        final_url,
        content_type,
        bytes: kept,
        truncated,
        text,
    })
}

pub(crate) fn fetch_agent() -> ureq::Agent {
    static AGENT: OnceLock<ureq::Agent> = OnceLock::new();
    AGENT
        .get_or_init(|| {
            ureq::AgentBuilder::new()
                .timeout_connect(CONNECT_TIMEOUT)
                .timeout_read(REQUEST_TIMEOUT)
                .timeout_write(REQUEST_TIMEOUT)
                .timeout(REQUEST_TIMEOUT)
                .redirects(0)
                .build()
        })
        .clone()
}

fn validate_fetch_url(url: &Url) -> Result<()> {
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return Err(anyhow!("web fetch needs an http or https URL"));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(anyhow!("web fetch refuses credential-bearing URLs"));
    }
    if !fetch_host_is_allowed(url) {
        let host = url.host_str().unwrap_or("that host");
        return Err(anyhow!(
            "web fetch refuses private or metadata hosts ({})",
            redact_secrets(host)
        ));
    }
    Ok(())
}

/// Loopback stays available for local tools. Link-local, carrier-grade NAT,
/// private ranges, and metadata names do not: a model-supplied URL must not
/// read cloud credentials or an internal admin page.
fn fetch_host_is_allowed(url: &Url) -> bool {
    match url.host() {
        Some(url::Host::Ipv4(address)) => ipv4_is_allowed(address),
        Some(url::Host::Ipv6(address)) => ipv6_is_allowed(address),
        Some(url::Host::Domain(domain)) => domain_is_allowed(domain),
        None => false,
    }
}

fn ipv4_is_allowed(address: Ipv4Addr) -> bool {
    address.is_loopback() || ipv4_is_public(address)
}

fn ipv4_is_public(address: Ipv4Addr) -> bool {
    !matches!(
        address.octets(),
        [0 | 10 | 127 | 224..=255, ..]
            | [100, 64..=127, ..]
            | [169, 254, ..]
            | [172, 16..=31, ..]
            | [192, 0 | 168, ..]
            | [192, 88, 99, _]
            | [198, 18 | 19, ..]
            | [198, 51, 100, _]
            | [203, 0, 113, _]
    )
}

fn ipv6_is_allowed(address: Ipv6Addr) -> bool {
    if let Some(mapped) = address.to_ipv4_mapped() {
        return ipv4_is_allowed(mapped);
    }
    if address.is_loopback() {
        return true;
    }
    let octets = address.octets();
    let unique_local = (octets[0] & 0xfe) == 0xfc;
    let link_local = octets[0] == 0xfe && (octets[1] & 0xc0) == 0x80;
    let site_local = octets[0] == 0xfe && (octets[1] & 0xc0) == 0xc0;
    let documentation =
        octets[0] == 0x20 && octets[1] == 0x01 && octets[2] == 0x0d && octets[3] == 0xb8;
    !unique_local
        && !link_local
        && !site_local
        && !documentation
        && !address.is_unspecified()
        && !address.is_multicast()
}

fn domain_is_allowed(host: &str) -> bool {
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    if host == "localhost" || host.ends_with(".localhost") {
        return true;
    }
    if host.ends_with(".local")
        || host.ends_with(".internal")
        || host == "metadata"
        || host.bytes().all(|byte| byte.is_ascii_digit())
        || (host.starts_with("0x") && host[2..].bytes().all(|byte| byte.is_ascii_hexdigit()))
    {
        return false;
    }
    true
}

fn content_type_is_text(value: &str) -> bool {
    let essence = value
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    essence.starts_with("text/")
        || essence == "application/json"
        || essence == "application/x-ndjson"
        || essence == "application/xml"
        || essence == "application/javascript"
        || essence == "application/x-javascript"
        || essence.ends_with("+json")
        || essence.ends_with("+xml")
}

fn http_error(error: ureq::Error) -> anyhow::Error {
    match error {
        ureq::Error::Status(status, response) => {
            let location = response
                .header("location")
                .map(|value| format!(" (redirect to {value})"))
                .unwrap_or_default();
            anyhow!("the server returned HTTP {status}{location}")
        }
        ureq::Error::Transport(error) => anyhow!("could not reach the server: {error}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::net::TcpListener;

    /// Serve one canned response, then stop. Enough to exercise the client
    /// without a network dependency in the test suite.
    fn serve_once(response: Vec<u8>) -> (Url, std::thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let handle = std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut request = [0u8; 2048];
                let _ = stream.read(&mut request);
                let _ = stream.write_all(&response);
                let _ = stream.flush();
            }
        });
        (
            Url::parse(&format!("http://{address}/page")).unwrap(),
            handle,
        )
    }

    fn text_response(content_type: &str, body: &str) -> Vec<u8> {
        format!(
            "HTTP/1.1 200 OK\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
        .into_bytes()
    }

    #[test]
    fn fetch_returns_redacted_text_and_reports_the_final_url() {
        let (url, server) = serve_once(text_response(
            "text/plain; charset=utf-8",
            "hello OPENAI_API_KEY=sk-abcdefghijklmnopqrstuvwxyz123456",
        ));
        let page = fetch_text(&url, MAX_WEB_FETCH_BYTES).unwrap();
        server.join().unwrap();
        assert_eq!(page.status, 200);
        assert_eq!(page.requested_url, url.to_string());
        assert_eq!(page.final_url, url.to_string());
        assert_eq!(
            page.content_type.as_deref(),
            Some("text/plain; charset=utf-8")
        );
        assert!(page.text.contains("hello"), "{}", page.text);
        assert!(page.text.contains("[REDACTED]"), "{}", page.text);
        assert!(!page.text.contains("sk-abcdefghijklmnopqrstuvwxyz123456"));
        assert!(!page.truncated);
    }

    #[test]
    fn fetch_truncates_a_body_past_the_ceiling_and_says_so() {
        let body = "a".repeat(500);
        let (url, server) = serve_once(text_response("text/plain", &body));
        let page = fetch_text(&url, 64).unwrap();
        server.join().unwrap();
        assert_eq!(page.bytes, 64);
        assert!(page.truncated);
        assert_eq!(page.text.chars().count(), 64);
    }

    #[test]
    fn fetch_refuses_a_binary_content_type() {
        let (url, server) = serve_once(text_response("application/pdf", "%PDF-1.7"));
        let error = fetch_text(&url, MAX_WEB_FETCH_BYTES)
            .unwrap_err()
            .to_string();
        server.join().unwrap();
        assert!(error.contains("only reads text"), "{error}");
    }

    #[test]
    fn fetch_refuses_a_non_http_scheme_before_any_request() {
        let url = Url::parse("file:///etc/passwd").unwrap();
        let error = fetch_text(&url, MAX_WEB_FETCH_BYTES)
            .unwrap_err()
            .to_string();
        assert!(error.contains("http or https"), "{error}");
    }

    #[test]
    fn fetch_follows_relative_redirects_on_the_approved_origin() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = Url::parse(&format!("http://{}/page", listener.local_addr().unwrap())).unwrap();
        let server = std::thread::spawn(move || {
            for (path, response) in [
                ("/page", b"HTTP/1.1 302 Found\r\nLocation: /final\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_vec()),
                ("/final", text_response("text/plain", "final page")),
            ] {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(3)))
                    .unwrap();
                let mut request = [0u8; 2048];
                let count = stream.read(&mut request).unwrap();
                assert!(String::from_utf8_lossy(&request[..count]).starts_with(&format!("GET {path} ")));
                stream.write_all(&response).unwrap();
            }
        });
        let result = fetch_text(&url, MAX_WEB_FETCH_BYTES);
        server.join().unwrap();
        let page = result.unwrap();
        assert_eq!(page.text, "final page");
        assert_eq!(page.requested_url, url.as_str());
        assert_eq!(page.final_url, url.join("/final").unwrap().as_str());
    }

    #[test]
    fn fetch_never_requests_a_redirect_to_an_unapproved_origin() {
        let target = TcpListener::bind("127.0.0.1:0").unwrap();
        target.set_nonblocking(true).unwrap();
        let destination = format!("http://{}/private", target.local_addr().unwrap());
        let response = format!(
            "HTTP/1.1 302 Found\r\nLocation: {destination}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        );
        let (url, server) = serve_once(response.into_bytes());
        let error = fetch_text(&url, MAX_WEB_FETCH_BYTES)
            .unwrap_err()
            .to_string();
        server.join().unwrap();
        assert!(error.contains("leaves the approved origin"), "{error}");
        assert!(
            error.contains(&destination),
            "destination path must be available for a separately approved request: {error}"
        );
        assert_eq!(
            target.accept().unwrap_err().kind(),
            std::io::ErrorKind::WouldBlock
        );
    }

    #[test]
    fn fetch_follows_a_cross_origin_redirect_only_after_authorization() {
        let (destination, target) = serve_once(text_response("text/plain", "authorized page"));
        let (url, server) = serve_once(format!(
            "HTTP/1.1 302 Found\r\nLocation: {destination}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        ).into_bytes());
        let mut checked = Vec::new();
        let page = fetch_text_with_redirect_policy(&url, MAX_WEB_FETCH_BYTES, |next| {
            checked.push(next.clone());
            Ok(next == &destination)
        })
        .unwrap();
        server.join().unwrap();
        target.join().unwrap();
        assert_eq!(checked, vec![destination.clone()]);
        assert_eq!(page.requested_url, url.as_str());
        assert_eq!(page.final_url, destination.as_str());
        assert_eq!(page.text, "authorized page");
    }

    #[test]
    fn redirect_policy_failure_never_contacts_the_destination() {
        let target = TcpListener::bind("127.0.0.1:0").unwrap();
        target.set_nonblocking(true).unwrap();
        let destination = format!("http://{}/private", target.local_addr().unwrap());
        let (url, server) = serve_once(format!(
            "HTTP/1.1 302 Found\r\nLocation: {destination}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        ).into_bytes());
        let error = fetch_text_with_redirect_policy(&url, MAX_WEB_FETCH_BYTES, |_| {
            anyhow::bail!("policy unavailable")
        })
        .unwrap_err();
        server.join().unwrap();
        assert!(error.to_string().contains("policy unavailable"));
        assert_eq!(
            target.accept().unwrap_err().kind(),
            std::io::ErrorKind::WouldBlock
        );
    }

    #[test]
    fn cross_origin_redirect_handoff_redacts_query_secrets() {
        let destination = [
            "https://vendor.example/new-release?api",
            "_key=",
            "private-value-1234567890",
        ]
        .concat();
        let response = format!(
            "HTTP/1.1 302 Found\r\nLocation: {destination}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        );
        let (url, server) = serve_once(response.into_bytes());
        let error = fetch_text(&url, MAX_WEB_FETCH_BYTES)
            .unwrap_err()
            .to_string();
        server.join().unwrap();
        assert!(
            error.contains("https://vendor.example/new-release"),
            "{error}"
        );
        assert!(!error.contains("private-value-1234567890"), "{error}");
    }

    #[test]
    fn fetch_refuses_credentials_in_initial_and_redirect_urls() {
        let url = Url::parse("http://user:private-value@127.0.0.1:1/page").unwrap();
        let error = fetch_text(&url, MAX_WEB_FETCH_BYTES)
            .unwrap_err()
            .to_string();
        assert!(error.contains("credential-bearing"), "{error}");
        assert!(!error.contains("private-value"));

        let response = b"HTTP/1.1 302 Found\r\nLocation: http://user:private-value@example.com/page\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_vec();
        let (url, server) = serve_once(response);
        let error = fetch_text(&url, MAX_WEB_FETCH_BYTES)
            .unwrap_err()
            .to_string();
        server.join().unwrap();
        assert!(error.contains("credential-bearing"), "{error}");
        assert!(!error.contains("private-value"));
    }

    #[test]
    fn fetch_bounds_redirect_loops() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = Url::parse(&format!("http://{}/page", listener.local_addr().unwrap())).unwrap();
        let server = std::thread::spawn(move || {
            for _ in 0..=MAX_REDIRECTS {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(3)))
                    .unwrap();
                let mut request = [0u8; 2048];
                stream.read(&mut request).unwrap();
                stream.write_all(b"HTTP/1.1 302 Found\r\nLocation: /page\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap();
            }
        });
        let error = fetch_text(&url, MAX_WEB_FETCH_BYTES)
            .unwrap_err()
            .to_string();
        server.join().unwrap();
        assert!(error.contains("redirect limit"), "{error}");
    }

    #[test]
    fn fetch_allows_public_and_loopback_hosts_and_refuses_private_ones() {
        for raw in [
            "https://93.184.216.34/doc",
            "https://1.1.1.1/",
            "http://127.0.0.1:9/",
            // Decimal spelling of 127.0.0.1. The URL parser resolves it before the check.
            "http://2130706433/",
            "http://localhost:11434/",
            "http://[::1]/",
        ] {
            assert!(fetch_host_is_allowed(&Url::parse(raw).unwrap()), "{raw}");
        }
        for raw in [
            "http://169.254.169.254/latest/meta-data/",
            "http://10.1.2.3/",
            "http://192.168.1.1/",
            "http://172.16.0.5/",
            "http://100.64.0.1/",
            "http://0.0.0.0/",
            "http://192.0.2.1/",
            "http://203.0.113.9/",
            "http://metadata.google.internal/computeMetadata/v1/",
            // Decimal and hex spellings of 169.254.169.254.
            "http://2852039166/",
            "http://0xA9FEA9FE/",
            "http://printer.local/",
            "http://[fe80::1]/",
            "http://[fd00::1]/",
        ] {
            assert!(!fetch_host_is_allowed(&Url::parse(raw).unwrap()), "{raw}");
        }
    }

    #[test]
    fn fetch_refuses_a_metadata_redirect_without_dialing_it() {
        let response = b"HTTP/1.1 302 Found\r\nLocation: http://169.254.169.254/latest/meta-data/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_vec();
        let (url, server) = serve_once(response);
        let started = std::time::Instant::now();
        let error = fetch_text(&url, MAX_WEB_FETCH_BYTES)
            .unwrap_err()
            .to_string();
        let elapsed = started.elapsed();
        server.join().unwrap();
        assert!(error.contains("private or metadata"), "{error}");
        assert!(
            elapsed < Duration::from_secs(1),
            "metadata redirect took {elapsed:?}"
        );
    }

    #[test]
    fn text_content_types_are_recognised_by_essence() {
        for value in [
            "text/html",
            "text/html; charset=UTF-8",
            "application/json",
            "application/ld+json",
            "application/atom+xml",
            "application/javascript",
        ] {
            assert!(content_type_is_text(value), "{value}");
        }
        for value in [
            "application/pdf",
            "image/png",
            "application/octet-stream",
            "font/woff2",
        ] {
            assert!(!content_type_is_text(value), "{value}");
        }
    }
}

//! Local before/after timings for the backend upgrade. Not part of CI.
//!
//! cargo test --release -p gyro-core --lib bench_backend -- --ignored --nocapture --test-threads=1
use crate::openai_compatible::{build_receipt_client, receipt_client};
use crate::security::{redact_secrets, redact_secrets_preserving_positions};
use crate::web_fetch::fetch_agent;
use crate::{open_private_database, GyroPaths, SessionOrigin, SessionStore};
use std::io::{Read, Write};
use std::net::TcpListener;
use std::time::{Duration, Instant};

#[test]
#[ignore = "local timing probe"]
fn bench_backend_redaction() {
    let clean = "The quick brown fox jumps over the lazy dog. ".repeat(6_000);
    let source = "let token_count = 4;\nfn render_frame() {}\n".repeat(4_000);
    let mut secret = clean.clone();
    secret.push_str("\nOPENAI_API_KEY=sk-abcdefghijklmnopqrstuvwxyz123456\n");
    report("redact clean text", 40, || {
        let _ = redact_secrets(&clean);
    });
    report("redact source mentioning token", 40, || {
        let _ = redact_secrets(&source);
    });
    report("redact buffer with one secret", 40, || {
        let _ = redact_secrets(&secret);
    });
    report("position mask clean text", 20, || {
        let _ = redact_secrets_preserving_positions(&clean);
    });
    assert!(redact_secrets(&secret).contains("[REDACTED]"));
    assert!(!redact_secrets(&clean).contains("[REDACTED]"));
}

#[test]
#[ignore = "local timing probe"]
fn bench_backend_web_fetch() {
    let body = "ok";
    let response = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: keep-alive\r\n\r\n{body}",
        body.len()
    );
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let requests = 40usize;
    let expected = (8 + requests) * 2;
    let server = std::thread::spawn(move || {
        let mut handled = 0usize;
        while handled < expected {
            let Ok((mut stream, _)) = listener.accept() else {
                break;
            };
            stream
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            loop {
                let mut buffer = [0u8; 2048];
                let count = match stream.read(&mut buffer) {
                    Ok(0) | Err(_) => break,
                    Ok(count) => count,
                };
                if !buffer[..count].windows(3).any(|window| window == b"GET") {
                    continue;
                }
                if stream.write_all(response.as_bytes()).is_err() {
                    break;
                }
                handled += 1;
                if handled >= expected {
                    break;
                }
            }
        }
    });
    let url = format!("http://{address}/page");
    report("web fetch, new agent each request", requests, || {
        let agent = ureq::AgentBuilder::new()
            .timeout_connect(Duration::from_secs(2))
            .timeout_read(Duration::from_secs(2))
            .timeout(Duration::from_secs(2))
            .redirects(0)
            .build();
        let response = agent.get(&url).call().unwrap();
        let _ = response.into_string().unwrap();
    });
    report("web fetch, shared agent", requests, || {
        let response = fetch_agent().get(&url).call().unwrap();
        let _ = response.into_string().unwrap();
    });
    server.join().unwrap();

    let started = Instant::now();
    let error = crate::fetch_text(
        &url::Url::parse("http://169.254.169.254/latest/meta-data/").unwrap(),
        1024,
    )
    .unwrap_err()
    .to_string();
    let refused = started.elapsed();
    println!(
        "{:<48} {:>8.1} µs  ({error})",
        "metadata address refused before dial",
        micros(refused)
    );
    assert!(refused < Duration::from_millis(50), "{refused:?}");
}

#[test]
#[ignore = "local timing probe"]
fn bench_backend_store_open() {
    let iterations = 150usize;
    let temp = tempfile::tempdir().unwrap();
    let paths = GyroPaths::from_base_dir(temp.path().join("gyro"));
    let workspace = temp.path().join("project");
    std::fs::create_dir(&workspace).unwrap();
    let session_id = {
        let store = SessionStore::open(paths.clone()).unwrap();
        let mut last = None;
        for index in 0..120 {
            let session = store
                .create_session(&workspace, SessionOrigin::Desktop, format!("chat {index}"))
                .unwrap();
            last = Some(session.id);
        }
        last.unwrap()
    };
    std::thread::sleep(Duration::from_millis(2100));
    report("SessionStore::open + get_session", iterations, || {
        SessionStore::open(paths.clone())
            .unwrap()
            .get_session(session_id)
            .unwrap();
    });
    let conn = open_private_database(&paths.database_path).unwrap();
    report(
        "schema stamp query on an open connection",
        iterations,
        || {
            conn.query_row(
            "select schema_version, user_version from pragma_schema_version, pragma_user_version",
            [],
            |row| row.get::<_, i64>(0),
        )
        .unwrap();
        },
    );
}

#[test]
#[ignore = "local timing probe"]
fn bench_backend_receipt_and_cloud_scan() {
    report("receipt client built every call", 20, || {
        build_receipt_client(false).unwrap();
    });
    let _ = receipt_client(false);
    report("receipt client cached", 200, || {
        receipt_client(false).unwrap();
    });

    let pattern = r#"(?i)\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|aws[_-]?secret[_-]?access[_-]?key|secret[_-]?key|private[_-]?key|secret|token|password|authorization)["']?\s*[=:]\s*["']?[^\s"']{4,}|\bbearer\s+\S+"#;
    let paths = r#"(?:/(?:tmp|var|opt|etc|Volumes|Applications|Library|private|Users|home)/|~[/\\]|[A-Za-z]:\\+(?:Users|Windows|Program Files)\\+)[^\s"'<>]*"#;
    let sample = "Finished the workspace check. No credentials were printed. See the summary.";
    report("cloud scan compiles both regexes", 200, || {
        let assignment = regex::Regex::new(pattern).unwrap();
        let local_paths = regex::Regex::new(paths).unwrap();
        assert!(!assignment.is_match(sample));
        let _ = local_paths.replace_all(sample, "[local path removed]");
    });
    let _ = crate::cloud_connection::v2::selection::credential_assignment();
    let _ = crate::cloud_connection::v2::selection::local_path_pattern();
    report("cloud scan uses compiled regexes", 2_000, || {
        let assignment = crate::cloud_connection::v2::selection::credential_assignment();
        let local_paths = crate::cloud_connection::v2::selection::local_path_pattern();
        assert!(!assignment.is_match(sample));
        let _ = local_paths.replace_all(sample, "[local path removed]");
    });
}

fn report(label: &str, iterations: usize, mut run: impl FnMut()) {
    for _ in 0..8 {
        run();
    }
    let mut samples = Vec::with_capacity(iterations);
    for _ in 0..iterations {
        let started = Instant::now();
        run();
        samples.push(started.elapsed());
    }
    samples.sort();
    let mean = samples.iter().copied().sum::<Duration>() / iterations as u32;
    println!(
        "{label:<48} mean {:>8.1} µs  p50 {:>8.1} µs  p95 {:>8.1} µs",
        micros(mean),
        micros(samples[iterations / 2]),
        micros(samples[iterations * 95 / 100]),
    );
}

fn micros(duration: Duration) -> f64 {
    duration.as_secs_f64() * 1e6
}

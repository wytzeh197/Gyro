// Compiled by native-runner.py against each checkout's own native test host.
include!("host.rs");

fn main() {
    let directory = PathBuf::from(std::env::args_os().nth(1).expect("fixture directory"));
    let sample = PathBuf::from(std::env::args_os().nth(2).expect("empty sample directory"));
    let start = std::sync::Barrier::new(10);
    let started = std::time::Instant::now();
    std::thread::scope(|threads| {
        let mut runs = Vec::new();
        for index in 0..10 {
            let workspace = sample.join(format!("w-{index}"));
            let auth = sample.join(format!("auth-{index}"));
            std::fs::create_dir_all(&workspace).unwrap();
            std::fs::create_dir_all(&auth).unwrap();
            let host = Host {
                program: directory.join("fake-codex"),
                paths: GyroPaths::from_base_dir(sample.join(format!("gyro-{index}"))),
                codex_source: auth,
            };
            let start = &start;
            runs.push(threads.spawn(move || {
                let mut request = request(&workspace, "fixture");
                request.session_id = format!("bench-session-{index}");
                start.wait();
                let output = run_openai_codex_app_server_chat(
                    &host,
                    &request,
                    None,
                    &mut ProviderRunAttempt::default(),
                )
                .unwrap();
                assert_eq!(output.response, "done");
                assert!(output
                    .activities
                    .iter()
                    .any(|activity| activity.kind == "command"));
                discard_warm_codex(&request.session_id);
            }));
        }
        for run in runs {
            run.join().unwrap();
        }
    });

    let mut usage: libc::rusage = unsafe { std::mem::zeroed() };
    assert_eq!(unsafe { libc::getrusage(libc::RUSAGE_SELF, &mut usage) }, 0);
    let millis =
        |value: libc::timeval| value.tv_sec as f64 * 1000.0 + value.tv_usec as f64 / 1000.0;
    println!(
        "{}",
        serde_json::json!({
            "cpuMs": millis(usage.ru_utime) + millis(usage.ru_stime),
            "wallMs": started.elapsed().as_secs_f64() * 1000.0,
            "peakRssMiB": usage.ru_maxrss as f64 / 1048576.0, // macOS returns bytes
        })
    );
}

use super::*;
use std::process::Command;

struct Fixture {
    _temp: tempfile::TempDir,
    root: PathBuf,
}

fn run_git(root: &Path, args: &[&str]) {
    let output = Command::new("git")
        .arg("-C")
        .arg(root)
        .args(["-c", "user.name=t", "-c", "user.email=t@example.com"])
        .args(["-c", "commit.gpgsign=false"])
        .args(args)
        .output()
        .unwrap();
    assert!(output.status.success(), "git {args:?}: {output:?}");
}

fn fixture(files: &[(&str, &str)]) -> Fixture {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    run_git(&root, &["init", "-q", "-b", "main"]);
    for (path, content) in files {
        let path = root.join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, content).unwrap();
    }
    run_git(&root, &["add", "-A"]);
    run_git(&root, &["commit", "-q", "--allow-empty", "-m", "base"]);
    Fixture { _temp: temp, root }
}

/// A turn whose baseline has finished reading, as it has before a model replies.
fn start(session: &str, root: &Path) -> (TurnScope, Baseline) {
    let mut scope = TurnScope::start(session, root).unwrap();
    let baseline = scope.baseline.take().unwrap().join().unwrap().unwrap();
    (scope, baseline)
}

fn changed(scope: &TurnScope, baseline: &Baseline) -> Vec<(String, Option<u64>, Option<u64>)> {
    changed_files(&scope.tracker, baseline)
        .into_iter()
        .map(|file| {
            (
                file["path"].as_str().unwrap().to_string(),
                file["additions"].as_u64(),
                file["deletions"].as_u64(),
            )
        })
        .collect()
}

fn session() -> String {
    Uuid::new_v4().to_string()
}

#[test]
fn a_script_edit_lists_only_what_this_turn_changed() {
    let repo = fixture(&[("a.txt", "1\n2\n"), ("b.txt", "1\n"), ("gone.txt", "1\n")]);
    // Dirty before the turn: one is edited again, one is left alone.
    fs::write(repo.root.join("a.txt"), "1\n2\nuser\n").unwrap();
    fs::write(repo.root.join("b.txt"), "user\n").unwrap();
    let id = session();
    let (scope, baseline) = start(&id, &repo.root);
    command_seen(&id, "c", "python3 /tmp/edit.py", false);
    fs::write(repo.root.join("a.txt"), "1\n2\nuser\nagent\n").unwrap();
    fs::write(repo.root.join("new file.txt"), "x\ny\n").unwrap();
    fs::remove_file(repo.root.join("gone.txt")).unwrap();
    fs::write(repo.root.join("image.bin"), [0, 1, 2]).unwrap();
    command_finished(&id, "c");
    assert_eq!(
        changed(&scope, &baseline),
        vec![
            ("a.txt".into(), Some(1), Some(0)),
            ("gone.txt".into(), Some(0), Some(1)),
            ("image.bin".into(), None, None),
            ("new file.txt".into(), Some(2), Some(0)),
        ]
    );
}

#[test]
fn large_text_files_keep_their_line_counts() {
    let line = "a line of a large stylesheet\n";
    let large = line.repeat(700 * 1024 / line.len());
    let repo = fixture(&[("clean.css", &large), ("dirty.css", &large)]);
    let dirty = format!("user\n{large}");
    fs::write(repo.root.join("dirty.css"), &dirty).unwrap();
    let id = session();
    let (scope, baseline) = start(&id, &repo.root);
    command_seen(&id, "c", "python3 /tmp/edit.py", false);
    fs::write(repo.root.join("clean.css"), format!("{large}one\ntwo\n")).unwrap();
    fs::write(
        repo.root.join("dirty.css"),
        dirty.replacen("user\n", "agent\n", 1),
    )
    .unwrap();
    fs::write(repo.root.join("new.css"), &large).unwrap();
    let lines = large.lines().count() as u64;
    assert_eq!(
        changed(&scope, &baseline),
        vec![
            ("clean.css".into(), Some(2), Some(0)),
            ("dirty.css".into(), Some(1), Some(1)),
            ("new.css".into(), Some(lines), Some(0)),
        ]
    );
}

#[test]
fn a_large_diff_past_its_deadline_stays_unknown() {
    let large = "x\n".repeat(MAX_IN_PROCESS_DIFF_BYTES);
    assert_eq!(
        git_line_counts(large.as_bytes(), b"y\n", Instant::now()),
        None
    );
}

#[test]
fn binary_content_is_not_kept_in_the_snapshot() {
    let Content::Present { bytes, .. } = present(vec![0, 1, 2]) else {
        panic!("binary content is present");
    };
    assert!(bytes.is_none());
}

#[test]
fn an_edit_put_back_before_the_reply_is_not_a_change() {
    let repo = fixture(&[("a.css", "54px\n")]);
    let id = session();
    let (scope, baseline) = start(&id, &repo.root);
    command_seen(&id, "c", "sed -i '' s/54/55/ a.css", false);
    fs::write(repo.root.join("a.css"), "55px\n").unwrap();
    fs::write(repo.root.join("a.css"), "54px\n").unwrap();
    assert!(changed(&scope, &baseline).is_empty());
}

#[test]
fn reading_a_file_another_chat_writes_attributes_nothing() {
    let repo = fixture(&[("shared.css", "before\n")]);
    let (reader_id, writer_id) = (session(), session());
    let (reader, reader_base) = start(&reader_id, &repo.root);
    let (writer, writer_base) = start(&writer_id, &repo.root);
    command_seen(&reader_id, "r", "cat shared.css", false);
    // Not a known reader, but it names nothing that changed.
    command_seen(&reader_id, "t", "pnpm test", false);
    command_seen(
        &writer_id,
        "w",
        "perl -pi -e s/before/after/ shared.css",
        false,
    );
    fs::write(repo.root.join("shared.css"), "after\n").unwrap();
    assert!(changed(&reader, &reader_base).is_empty());
    assert_eq!(
        changed(&writer, &writer_base),
        vec![("shared.css".into(), Some(1), Some(1))]
    );
}

#[test]
fn reported_and_editor_writes_are_not_command_edits() {
    let repo = fixture(&[("tool.rs", "1\n"), ("user.rs", "1\n"), ("other.rs", "1\n")]);
    let (id, other) = (session(), session());
    let (scope, baseline) = start(&id, &repo.root);
    let (_other, _) = start(&other, &repo.root);
    command_seen(&id, "c", "node fix.mjs tool.rs user.rs other.rs", false);
    for path in ["tool.rs", "user.rs", "other.rs"] {
        fs::write(repo.root.join(path), "2\n").unwrap();
    }
    path_written(&id, repo.root.join("tool.rs").to_str().unwrap());
    path_written(&other, "other.rs");
    editor_saved(&repo.root.join("user.rs"));
    assert!(changed(&scope, &baseline).is_empty());
}

#[test]
fn a_write_after_the_command_finished_belongs_to_someone_else() {
    let repo = fixture(&[("a.txt", "1\n")]);
    let id = session();
    let (scope, baseline) = start(&id, &repo.root);
    let long_ago = SystemTime::now() - Duration::from_secs(60);
    scope.tracker.observed().commands.push(ObservedCommand {
        id: "c".into(),
        text: "pnpm build".into(),
        started: long_ago,
        finished: Some(long_ago + Duration::from_secs(5)),
    });
    fs::write(repo.root.join("a.txt"), "2\n").unwrap();
    assert!(changed(&scope, &baseline).is_empty());
}

#[test]
fn edits_the_turn_committed_are_kept_and_a_branch_switch_is_not() {
    let repo = fixture(&[("a.txt", "1\n")]);
    run_git(&repo.root, &["switch", "-q", "-c", "other"]);
    fs::write(repo.root.join("a.txt"), "other\n").unwrap();
    run_git(&repo.root, &["commit", "-qam", "other"]);
    run_git(&repo.root, &["switch", "-q", "main"]);

    let id = session();
    let (scope, baseline) = start(&id, &repo.root);
    command_seen(&id, "c", "git switch other", false);
    run_git(&repo.root, &["switch", "-q", "other"]);
    assert!(changed(&scope, &baseline).is_empty());
    run_git(&repo.root, &["switch", "-q", "main"]);

    let (scope, baseline) = start(&id, &repo.root);
    command_seen(&id, "c", "sh fix.sh && git commit -am fix", false);
    fs::write(repo.root.join("a.txt"), "1\n2\n").unwrap();
    run_git(&repo.root, &["commit", "-qam", "fix"]);
    assert_eq!(
        changed(&scope, &baseline),
        vec![("a.txt".into(), Some(1), Some(0))]
    );
}

#[test]
fn a_subfolder_workspace_uses_its_own_paths() {
    let repo = fixture(&[("app/a.txt", "1\n"), ("root.txt", "1\n")]);
    let id = session();
    let (scope, baseline) = start(&id, &repo.root.join("app"));
    command_seen(&id, "c", "sh fix.sh", false);
    fs::write(repo.root.join("app/a.txt"), "2\n").unwrap();
    fs::write(repo.root.join("root.txt"), "2\n").unwrap();
    assert_eq!(
        changed(&scope, &baseline),
        vec![("a.txt".into(), Some(1), Some(1))]
    );
}

#[test]
fn only_plain_readers_are_ruled_out_as_writers() {
    for reader in [
        "cat a.txt",
        "cd /x; git status --short | head -5",
        "rg foo src 2>/dev/null && sed -n 1,20p a.txt",
        "/usr/bin/grep -n x a.txt 2>&1",
    ] {
        assert!(!command_can_write(reader), "{reader}");
    }
    for writer in [
        "cat > a.txt <<'E'",
        "python3 /tmp/e.py",
        "sed -i '' s/a/b/ a.txt",
        "sed -n -i s/a/b/ a.txt",
        "git apply fix.patch",
        "git diff --output=a.txt",
        "echo $(node fix.mjs)",
        "rg -l x | xargs perl -pi -e s/x/y/",
    ] {
        assert!(command_can_write(writer), "{writer}");
    }
}

#[test]
fn names_match_whole_file_names() {
    let root = Path::new("/w");
    assert!(command_names("fix /w/src/app.ts", root, "src/app.ts"));
    assert!(command_names("cd src; fix 'app.ts'", root, "src/app.ts"));
    assert!(!command_names("fix myapp.ts", root, "src/app.ts"));
    assert!(!command_names("fix app.ts.snap", root, "src/app.ts"));
}

#[test]
fn claude_commands_close_on_their_tool_result() {
    let repo = fixture(&[]);
    let id = session();
    let (scope, _) = start(&id, &repo.root);
    let activity = gyro_core::provider_runtime::types::ProviderActivity {
        id: "toolu_1".into(),
        kind: "command".into(),
        label: "Ran command".into(),
        detail: Some("python3 fix.py".into()),
        note: None,
        file_counts: None,
        status: "done".into(),
    };
    observe_activity(&id, "anthropic", &activity);
    assert!(scope.tracker.observed().commands[0].finished.is_none());
    observe_tool_results(
        &id,
        &serde_json::json!({"type": "user", "message": {"content": [
            {"type": "tool_result", "tool_use_id": "toolu_1", "content": "ok"}
        ]}}),
    );
    assert!(scope.tracker.observed().commands[0].finished.is_some());
}

#[test]
fn the_receipt_is_saved_on_the_turn_and_tracking_ends() {
    let repo = fixture(&[("a.txt", "1\n")]);
    let data = tempfile::tempdir().unwrap();
    let store = SessionStore::open(gyro_core::GyroPaths::from_base_dir(
        data.path().join("Gyro"),
    ))
    .unwrap();
    let chat = store
        .create_session(&repo.root, gyro_core::SessionOrigin::Desktop, "edits")
        .unwrap();
    let (id, turn) = (chat.id.to_string(), Uuid::new_v4());
    let (mut scope, baseline) = start(&id, &repo.root);
    scope.baseline = Some(std::thread::spawn(move || Some(baseline)));
    command_seen(&id, "c", "python3 fix.py", false);
    fs::write(repo.root.join("a.txt"), "2\n").unwrap();
    let event = scope.record(&store, chat.id, turn).unwrap();
    assert_eq!(event.turn_id, Some(turn));
    assert_eq!(event.payload["schema"], COMMAND_EDITS_SCHEMA);
    assert_eq!(event.payload["fileChanges"][0]["path"], "a.txt");
    let saved = store.read_recent_events(chat.id, 10).unwrap();
    assert!(saved.iter().any(|saved| saved.id == event.id));
    assert!(tracker_for(&id).is_none());
}

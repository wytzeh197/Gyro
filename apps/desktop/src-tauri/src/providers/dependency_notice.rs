//! One line under a turn that added a dependency, so a new package never slips
//! in unnoticed. Deterministic: the tracked `package.json` and `Cargo.toml`
//! files are read before and after the run and their dependency names compared.
use crate::git::{commands::git_command, read as git_read};
use gyro_core::{SessionEvent, SessionEventKind, SessionStore};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
    thread::JoinHandle,
    time::{Duration, Instant},
};
use uuid::Uuid;

pub(crate) const DEPENDENCY_NOTICE_KIND: &str = "dependency-notice";
const MAX_MANIFESTS: usize = 200;
const MAX_MANIFEST_BYTES: u64 = 512 * 1024;

type Manifests = BTreeMap<String, BTreeSet<String>>;

pub(crate) struct ManifestScope {
    root: PathBuf,
    before: JoinHandle<Option<(Vec<String>, Manifests)>>,
}

impl ManifestScope {
    /// Read off-thread so it never delays the first token.
    pub(crate) fn start(workspace: &Path) -> Option<Self> {
        let root = workspace.canonicalize().ok()?;
        let read_root = root.clone();
        let before = std::thread::Builder::new()
            .name("gyro-dependency-notice".into())
            .spawn(move || {
                let paths = tracked_manifests(&read_root)?;
                let deps = read_manifests(&read_root, &paths);
                Some((paths, deps))
            })
            .ok()?;
        Some(Self { root, before })
    }

    /// Call once, when the provider has stopped.
    pub(crate) fn record(
        self,
        store: &SessionStore,
        session: Uuid,
        turn: Uuid,
        others_may_have_written: impl Fn(&str) -> bool,
    ) -> Option<SessionEvent> {
        let (paths, before) = self.before.join().ok()??;
        let (added, shared) = added_dependencies(
            &before,
            &read_manifests(&self.root, &paths),
            others_may_have_written,
        );
        let message = notice_message(&added, shared)?;
        store
            .append_event_with_turn_id(
                session,
                SessionEventKind::SystemEvent,
                message,
                serde_json::json!({ "kind": DEPENDENCY_NOTICE_KIND, "turnId": turn, "added": added, "shared": shared }),
                Some(turn),
            )
            .map_err(|error| eprintln!("Could not save the dependency notice: {error}"))
            .ok()
    }
}

// shortcut: only manifests git already tracks; a brand-new package's manifest is not checked.
fn tracked_manifests(root: &Path) -> Option<Vec<String>> {
    let mut command = git_command();
    command
        .arg("-C")
        .arg(root)
        .args(["ls-files", "-z", "--", "*package.json", "*Cargo.toml"]);
    let output = git_read::run(&command, Instant::now() + Duration::from_secs(2), 1 << 20).ok()?;
    if !output.succeeded() || output.stdout_truncated {
        return None;
    }
    Some(
        output
            .stdout
            .split('\0')
            .filter(|path| {
                path.rsplit('/')
                    .next()
                    .is_some_and(|name| name == "package.json" || name == "Cargo.toml")
            })
            .take(MAX_MANIFESTS)
            .map(str::to_string)
            .collect(),
    )
}

fn read_manifests(root: &Path, paths: &[String]) -> Manifests {
    paths
        .iter()
        .filter_map(|path| {
            let full = root.join(path);
            if std::fs::metadata(&full).ok()?.len() > MAX_MANIFEST_BYTES {
                return None;
            }
            let text = std::fs::read_to_string(full).ok()?;
            let deps = if path.ends_with("package.json") {
                package_json_dependencies(&text)?
            } else {
                cargo_toml_dependencies(&text)
            };
            Some((path.clone(), deps))
        })
        .collect()
}

/// Names new in a manifest that was readable both times; an unreadable or
/// half-written file reports nothing rather than everything. `shared` is true
/// when someone besides this turn may have written a manifest that gained one.
fn added_dependencies(
    before: &Manifests,
    after: &Manifests,
    others_may_have_written: impl Fn(&str) -> bool,
) -> (Vec<String>, bool) {
    let mut added = BTreeSet::new();
    let mut shared = false;
    for (path, deps) in after {
        if let Some(old) = before.get(path) {
            let mut new = deps.difference(old).peekable();
            shared |= new.peek().is_some() && others_may_have_written(path);
            added.extend(new.cloned());
        }
    }
    (added.into_iter().collect(), shared)
}

fn notice_message(added: &[String], shared: bool) -> Option<String> {
    let names = match added {
        [] => return None,
        [one] => format!("dependency: {one}"),
        many => format!("dependencies: {}", many.join(", ")),
    };
    // The working tree is shared: when another chat or the editor was also at
    // work, say what changed without claiming this turn did it.
    Some(if shared {
        format!("New {names} (another chat or the editor was also editing)")
    } else {
        format!("Added {names}")
    })
}

fn package_json_dependencies(text: &str) -> Option<BTreeSet<String>> {
    let value: serde_json::Value = serde_json::from_str(text).ok()?;
    Some(
        [
            "dependencies",
            "devDependencies",
            "peerDependencies",
            "optionalDependencies",
        ]
        .iter()
        .filter_map(|section| value.get(section)?.as_object())
        .flat_map(|deps| deps.keys().cloned())
        .collect(),
    )
}

// shortcut: line-based TOML reading covers the usual `name = ...` and
// `[dependencies.name]` forms; use a TOML parser if multi-line inline tables show up.
fn cargo_toml_dependencies(text: &str) -> BTreeSet<String> {
    let mut deps = BTreeSet::new();
    let mut in_deps = false;
    for line in text.lines().map(str::trim) {
        if let Some(header) = line
            .strip_prefix('[')
            .and_then(|rest| rest.split(']').next())
        {
            let header = header.trim_matches(['[', ']']).trim();
            let (table, name) = match header.rsplit_once('.') {
                Some((table, name)) if is_dependency_table(table) => (table, Some(name)),
                _ => (header, None),
            };
            in_deps = name.is_none() && is_dependency_table(table);
            if let Some(name) = name {
                deps.insert(name.trim_matches('"').to_string());
            }
            continue;
        }
        if in_deps {
            if let Some((name, _)) = line.split_once('=') {
                // `serde.workspace = true` names serde.
                let name = name
                    .split('.')
                    .next()
                    .unwrap_or_default()
                    .trim()
                    .trim_matches('"');
                if !name.is_empty() && !name.starts_with('#') {
                    deps.insert(name.to_string());
                }
            }
        }
    }
    deps
}

fn is_dependency_table(table: &str) -> bool {
    let last = table.rsplit('.').next().unwrap_or(table);
    matches!(
        last,
        "dependencies" | "dev-dependencies" | "build-dependencies"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cargo_toml_reads_every_dependency_form() {
        let deps = cargo_toml_dependencies(
            r#"
[package]
name = "app"
version = "1.0"

[dependencies]
serde = "1"
tokio = { version = "1", features = ["full"] }
uuid.workspace = true
# comment = "1"

[target.'cfg(unix)'.dependencies]
libc = "0.2"

[dev-dependencies.tempfile]
version = "3"

[workspace.dependencies]
anyhow = "1"

[features]
default = []
"#,
        );
        let names: Vec<_> = deps.iter().map(String::as_str).collect();
        assert_eq!(
            names,
            ["anyhow", "libc", "serde", "tempfile", "tokio", "uuid"]
        );
    }

    #[test]
    fn only_names_new_in_a_manifest_readable_both_times_are_reported() {
        let manifest = |names: &[&str]| {
            names
                .iter()
                .map(|name| name.to_string())
                .collect::<BTreeSet<_>>()
        };
        let before = Manifests::from([
            ("package.json".into(), manifest(&["react"])),
            ("Cargo.toml".into(), manifest(&["serde"])),
        ]);
        let after = Manifests::from([
            ("package.json".into(), manifest(&["react", "zod"])),
            // A manifest unreadable before the turn says nothing about what it added.
            ("crates/new/Cargo.toml".into(), manifest(&["rand"])),
        ]);
        let (added, shared) = added_dependencies(&before, &after, |_| false);
        assert_eq!(
            (added.as_slice(), shared),
            (["zod".to_string()].as_slice(), false)
        );
        assert_eq!(
            notice_message(&added, false).as_deref(),
            Some("Added dependency: zod")
        );
        assert_eq!(notice_message(&[], false), None);

        // Another writer on the manifest that gained a name softens the claim;
        // one on an untouched manifest does not.
        assert!(added_dependencies(&before, &after, |path| path == "package.json").1);
        assert!(!added_dependencies(&before, &after, |path| path == "Cargo.toml").1);
        assert_eq!(
            notice_message(&["a".into(), "b".into()], true).as_deref(),
            Some("New dependencies: a, b (another chat or the editor was also editing)")
        );

        let package = package_json_dependencies(
            r#"{"dependencies":{"a":"1"},"devDependencies":{"b":"1"},"scripts":{"c":"x"}}"#,
        )
        .unwrap();
        assert_eq!(package.into_iter().collect::<Vec<_>>(), ["a", "b"]);
    }
}

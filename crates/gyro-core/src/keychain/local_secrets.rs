//! Credential file, its seal, and the cross-process store lock.
//!
//! This file is the durable credential store on every platform. On macOS it is
//! sealed by [`super::vault`] instead of being copied into Keychain items, so a
//! rebuilt or re-signed binary reads it without an interaction prompt. A legacy
//! plaintext file (`version: 1`) is still read, and is re-sealed on the next
//! write or migration.

use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use super::vault;

const FILE_NAME: &str = "secrets.json";
const LOCK_NAME: &str = "secrets.lock";
const LEGACY_STORE_VERSION: u32 = 1;
#[allow(dead_code)]
const MAX_ACCOUNT_BYTES: usize = 4096;
#[allow(dead_code)]
const MAX_SECRET_BYTES: usize = 1024 * 1024;

#[derive(Debug, Default)]
struct Store {
    entries: BTreeMap<String, String>,
    /// Set when the file still needs sealing, so a legacy plaintext file is
    /// written back as a vault record even when no entry changed.
    rewrite: bool,
    /// The file was still in the plaintext format, so it has never been sealed
    /// or mirrored. Only such a file is migrated.
    legacy: bool,
}

/// A stored record this Mac cannot open. Reported once, with a remedy, instead
/// of failing forever: the bytes are set aside and the store starts empty.
const SEALED_ELSEWHERE: &str = "saved credentials were sealed for a different Mac, so they cannot be read here. Re-enter the key once in Settings > Providers; Gyro's encrypted store keeps it readable after every later build.";

/// The file is not a record any build can read, so nothing is lost by moving it
/// aside and starting again.
const DAMAGED: &str = "Gyro cannot read the saved credentials file because it is damaged. Re-enter the key once in Settings > Providers; the damaged copy is kept beside it.";

#[derive(Debug)]
struct UnreadableStore(&'static str);

impl std::fmt::Display for UnreadableStore {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(self.0)
    }
}

impl std::error::Error for UnreadableStore {}

/// The pre-vault plaintext format. Read-only: writes go through the vault.
#[derive(Debug, Serialize, Deserialize)]
struct LegacyStore {
    version: u32,
    entries: BTreeMap<String, String>,
}

#[allow(dead_code)]
pub(super) fn get(account: &str) -> Result<Option<String>> {
    get_at(&data_dir()?, account)
}

#[allow(dead_code)]
fn get_at(dir: &Path, account: &str) -> Result<Option<String>> {
    with_store(dir, false, |store| Ok(store.entries.get(account).cloned()))
}

#[allow(dead_code)]
pub(super) fn set(account: &str, value: &str) -> Result<()> {
    set_at(&data_dir()?, account, value)
}

#[allow(dead_code)]
fn set_at(dir: &Path, account: &str, value: &str) -> Result<()> {
    validate(account, value)?;
    with_store(dir, true, |store| {
        store.entries.insert(account.to_string(), value.to_string());
        Ok(())
    })
}

/// Re-seal saved credentials in place and mirror each entry into the hardened
/// tier. Entries stay in the vault: the vault is the durable store, so nothing
/// is emptied here.
#[cfg_attr(test, allow(dead_code))]
pub(super) fn migrate_to_vault(mirror: impl Fn(&str, &str) -> Result<()>) -> Result<()> {
    migrate_to_vault_at(&data_dir()?, mirror)
}

fn migrate_to_vault_at(dir: &Path, mirror: impl Fn(&str, &str) -> Result<()>) -> Result<()> {
    // Do not create or rewrite the store on every ordinary startup/read.
    if !dir.join(FILE_NAME).exists() {
        return Ok(());
    }
    with_store(dir, true, |store| {
        // Only a plaintext file has never been sealed or mirrored. Re-running
        // this against a sealed store would rewrite every credential and every
        // Keychain mirror on each launch for no benefit.
        if !store.legacy {
            return Ok(());
        }
        for (account, value) in &store.entries {
            mirror(account, value)?;
        }
        // `read_store` already asked for the rewrite, so the sealed form is
        // written back even when the entries themselves are unchanged.
        Ok(())
    })
}

/// Where a resolved identity came from. Only `Generated` is a new key; the
/// other two are the key that existing peers already paired with.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Origin {
    Stored,
    Recovered,
    Generated,
}

/// Read the stored value without a lock-held helper call; otherwise run
/// `recover` outside the lock (it can take seconds), then insert once under
/// the cross-process lock. A `recover` error returns before anything is
/// generated, and a concurrent caller's insert wins over ours.
pub(super) fn resolve(
    account: &str,
    recover: impl FnOnce() -> Result<Option<String>>,
    generate: impl FnOnce() -> String,
) -> Result<(String, Origin)> {
    resolve_at(&data_dir()?, account, recover, generate)
}

fn resolve_at(
    dir: &Path,
    account: &str,
    recover: impl FnOnce() -> Result<Option<String>>,
    generate: impl FnOnce() -> String,
) -> Result<(String, Origin)> {
    if let Some(value) = get_at(dir, account)? {
        return Ok((value, Origin::Stored));
    }
    let recovered = recover()?;
    let mut origin = Origin::Recovered;
    let (value, inserted) = get_or_insert_at(dir, account, || {
        Ok(recovered.unwrap_or_else(|| {
            origin = Origin::Generated;
            generate()
        }))
    })?;
    Ok((value, if inserted { origin } else { Origin::Stored }))
}

#[allow(dead_code)]
fn get_or_insert_at(
    dir: &Path,
    account: &str,
    create: impl FnOnce() -> Result<String>,
) -> Result<(String, bool)> {
    with_store(dir, true, |store| {
        if let Some(value) = store.entries.get(account) {
            return Ok((value.clone(), false));
        }
        let value = create()?;
        validate(account, &value)?;
        store.entries.insert(account.into(), value.clone());
        Ok((value, true))
    })
}

#[allow(dead_code)]
pub(super) fn delete(account: &str) -> Result<()> {
    let dir = data_dir()?;
    with_store(&dir, true, |store| {
        store.entries.remove(account);
        Ok(())
    })
}

#[allow(dead_code)]
fn data_dir() -> Result<PathBuf> {
    Ok(crate::paths::GyroPaths::for_current_user()?.base_dir)
}

#[allow(dead_code)]
pub(super) fn validate(account: &str, value: &str) -> Result<()> {
    if account.is_empty()
        || account.len() > MAX_ACCOUNT_BYTES
        || account.contains('\0')
        || value.is_empty()
        || value.len() > MAX_SECRET_BYTES
        || value.contains('\0')
    {
        bail!("invalid saved credential");
    }
    Ok(())
}

fn with_store<T>(
    dir: &Path,
    write_back: bool,
    body: impl FnOnce(&mut Store) -> Result<T>,
) -> Result<T> {
    let path = dir.join(FILE_NAME);
    if !write_back
        && matches!(
            fs::symlink_metadata(&path),
            Err(ref error) if error.kind() == std::io::ErrorKind::NotFound
        )
    {
        return body(&mut Store::default());
    }
    crate::paths::ensure_private_directory(dir)?;
    let lock_path = dir.join(LOCK_NAME);
    let lock = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .open(&lock_path)
        .with_context(|| format!("open {}", lock_path.display()))?;
    crate::paths::secure_private_file(&lock_path)?;
    lock_exclusive(&lock)?;
    let path = dir.join(FILE_NAME);
    let mut store = match read_store(&path) {
        Ok(store) => store,
        // A sealed file this Mac cannot open would otherwise make every later
        // read and write fail forever. Keep the bytes beside the store instead
        // of overwriting them, so they are still there if the machine that
        // wrote them turns up, and carry on with an empty store.
        Err(error) if write_back && error.downcast_ref::<UnreadableStore>().is_some() => {
            let aside = path.with_file_name(format!("{FILE_NAME}.unreadable"));
            if let Err(move_error) = fs::rename(&path, &aside) {
                return Err(error.context(format!("set aside {move_error}")));
            }
            eprintln!(
                "gyro: saved credentials could not be read; kept as {}",
                aside.display()
            );
            Store::default()
        }
        Err(error) => return Err(error),
    };
    let previous = store.entries.clone();
    let result = body(&mut store)?;
    if write_back && (store.entries != previous || store.rewrite) {
        write_store(&path, &store)?;
    }
    Ok(result)
}

fn read_store(path: &Path) -> Result<Store> {
    match fs::symlink_metadata(path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(Store::default());
        }
        Err(error) => {
            return Err(error).with_context(|| format!("inspect {}", path.display()));
        }
        Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_file() => {
            bail!("saved secrets on this Mac could not be read");
        }
        Ok(_) => {}
    }
    crate::paths::secure_private_file(path)?;
    let bytes = fs::read(path).with_context(|| format!("read {}", path.display()))?;
    if bytes.is_empty() {
        return Ok(Store::default());
    }
    match vault::open(&bytes)? {
        vault::Opened::Sealed(entries) => {
            return Ok(Store {
                entries,
                rewrite: false,
                legacy: false,
            });
        }
        vault::Opened::NotSealed => {}
        // A read never moves the file; `with_store` sets it aside on the first
        // write, and this reports it once with the remedy.
        vault::Opened::Foreign => {
            return Err(anyhow::Error::new(UnreadableStore(SEALED_ELSEWHERE)))
        }
    }
    // Not a vault record. A file from a newer build is refused and left where it
    // is, because that build may still read it; anything else is damage no
    // version can open, so it is set aside instead of wedging every later write.
    let document = serde_json::from_slice::<serde_json::Value>(&bytes)
        .map_err(|_| anyhow::Error::new(UnreadableStore(DAMAGED)))?;
    let version = document.get("version").and_then(serde_json::Value::as_u64);
    if version != Some(LEGACY_STORE_VERSION as u64) {
        if version.is_some() {
            bail!("saved secrets on this Mac could not be read");
        }
        return Err(anyhow::Error::new(UnreadableStore(DAMAGED)));
    }
    let legacy: LegacyStore =
        serde_json::from_slice(&bytes).map_err(|_| anyhow::Error::new(UnreadableStore(DAMAGED)))?;
    Ok(Store {
        entries: legacy.entries,
        // A plaintext file has never been sealed or mirrored, so the migration
        // pass runs once and writes the sealed form back.
        rewrite: true,
        legacy: true,
    })
}

fn write_store(path: &Path, store: &Store) -> Result<()> {
    let parent = path.parent().context("secrets directory")?;
    let temporary = parent.join(format!("{FILE_NAME}.tmp"));
    let _ = fs::remove_file(&temporary);
    let mut file = create_private(&temporary)?;
    let bytes = match vault::seal(&store.entries)? {
        Some(bytes) => bytes,
        // This platform has no machine binding at all: keep the documented
        // plaintext format rather than making saved credentials unreadable.
        None => serde_json::to_vec(&LegacyStore {
            version: LEGACY_STORE_VERSION,
            entries: store.entries.clone(),
        })
        .context("encode saved secrets")?,
    };
    file.write_all(&bytes)
        .with_context(|| format!("write {}", temporary.display()))?;
    file.sync_all()
        .with_context(|| format!("flush {}", temporary.display()))?;
    drop(file);
    fs::rename(&temporary, path).with_context(|| format!("replace {}", path.display()))?;
    // Make the rename durable: a crash straight after a save must not leave the
    // previous file behind and silently drop the key that was just entered.
    #[cfg(unix)]
    if let Ok(directory) = File::open(parent) {
        let _ = directory.sync_all();
    }
    crate::paths::secure_private_file(path)?;
    Ok(())
}

fn create_private(path: &Path) -> Result<File> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options
        .open(path)
        .with_context(|| format!("create {}", path.display()))
}

fn lock_exclusive(file: &File) -> Result<()> {
    #[cfg(unix)]
    {
        use std::os::fd::AsRawFd;
        loop {
            if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX) } == 0 {
                break;
            }
            let error = std::io::Error::last_os_error();
            if error.kind() != std::io::ErrorKind::Interrupted {
                bail!("could not lock saved secrets");
            }
        }
    }
    #[cfg(not(unix))]
    {
        let _ = file;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migration_seals_a_plaintext_store_once_and_never_again() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(
            dir.path().join(FILE_NAME),
            br#"{"version":1,"entries":{"provider:deepseek":"plaintext-secret"}}"#,
        )
        .unwrap();
        let mirrored = std::cell::Cell::new(0);
        migrate_to_vault_at(dir.path(), |_, _| {
            mirrored.set(mirrored.get() + 1);
            Ok(())
        })
        .unwrap();
        assert_eq!(mirrored.get(), 1);
        let sealed = fs::read(dir.path().join(FILE_NAME)).unwrap();
        assert!(!String::from_utf8_lossy(&sealed).contains("plaintext-secret"));

        // A sealed store is already migrated. A later launch must not rewrite it
        // or touch every Keychain mirror again.
        migrate_to_vault_at(dir.path(), |_, _| {
            mirrored.set(mirrored.get() + 1);
            Ok(())
        })
        .unwrap();
        assert_eq!(mirrored.get(), 1);
        assert_eq!(
            get_at(dir.path(), "provider:deepseek").unwrap().as_deref(),
            Some("plaintext-secret")
        );
    }

    #[test]
    fn a_store_sealed_for_another_mac_is_set_aside_instead_of_blocking_writes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE_NAME);
        let foreign = vault::seal_for_test(
            &BTreeMap::from([("provider:deepseek".to_string(), "lost-secret".to_string())]),
            b"another-mac",
        )
        .unwrap();
        fs::write(&path, &foreign).unwrap();

        // A read names the one remedy and leaves the bytes where they are.
        let error = get_at(dir.path(), "provider:deepseek").unwrap_err();
        assert!(error.to_string().contains("sealed for a different Mac"));
        assert!(!error.to_string().contains("lost-secret"));
        assert_eq!(fs::read(&path).unwrap(), foreign);

        // A write keeps the unreadable bytes and succeeds, so neither a restore
        // nor a clone can wedge the app out of saving a key ever again.
        set_at(dir.path(), "provider:mistral", "new-secret").unwrap();
        assert_eq!(
            fs::read(dir.path().join(format!("{FILE_NAME}.unreadable"))).unwrap(),
            foreign
        );
        assert!(!String::from_utf8_lossy(&fs::read(&path).unwrap()).contains("new-secret"));
        assert_eq!(
            get_at(dir.path(), "provider:mistral").unwrap().as_deref(),
            Some("new-secret")
        );
    }

    #[test]
    fn a_damaged_store_is_set_aside_but_a_newer_format_is_left_alone() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE_NAME);

        // A truncated file cannot be read by any build, so it must not be able
        // to block saves for the rest of the install's life.
        fs::write(&path, b"{\"version\":1,\"entr").unwrap();
        set_at(dir.path(), "provider:mistral", "new-secret").unwrap();
        assert!(dir.path().join(format!("{FILE_NAME}.unreadable")).exists());
        assert_eq!(
            get_at(dir.path(), "provider:mistral").unwrap().as_deref(),
            Some("new-secret")
        );

        // A file from a newer build may still be readable by that build, so it
        // fails loudly and keeps its bytes instead of being overwritten.
        let future = br#"{"version":7,"sealed":"opaque"}"#;
        fs::write(&path, future).unwrap();
        assert!(set_at(dir.path(), "provider:mistral", "other-secret").is_err());
        assert_eq!(fs::read(&path).unwrap(), future);
    }

    #[test]
    fn identity_creation_is_atomic_and_failed_migration_does_not_replace_it() {
        let dir = tempfile::tempdir().unwrap();
        assert!(get_or_insert_at(dir.path(), "identity", || anyhow::bail!(
            "legacy key locked"
        ))
        .is_err());
        assert!(!dir.path().join(FILE_NAME).exists());
        assert_eq!(
            get_or_insert_at(dir.path(), "identity", || Ok("original".into())).unwrap(),
            ("original".to_string(), true)
        );
        // A second resolve reads the stored value instead of creating another
        // one, which is what keeps a device identity stable across launches.
        assert_eq!(
            get_or_insert_at(dir.path(), "identity", || panic!("must preserve identity")).unwrap(),
            ("original".to_string(), false)
        );
    }

    #[test]
    fn only_a_generated_identity_counts_as_new() {
        let dir = tempfile::tempdir().unwrap();
        // A copy recovered from the Keychain is the key peers paired with.
        assert_eq!(
            resolve_at(dir.path(), "a", || Ok(Some("legacy".into())), || panic!()).unwrap(),
            ("legacy".to_string(), Origin::Recovered)
        );
        assert_eq!(
            resolve_at(dir.path(), "a", || panic!(), || panic!()).unwrap(),
            ("legacy".to_string(), Origin::Stored)
        );
        // A failed (not refused) read never generates a replacement.
        assert!(resolve_at(dir.path(), "b", || anyhow::bail!("timeout"), || panic!()).is_err());
        assert_eq!(
            resolve_at(dir.path(), "b", || Ok(None), || "fresh".into()).unwrap(),
            ("fresh".to_string(), Origin::Generated)
        );
    }

    #[test]
    fn saved_keys_stay_in_a_private_file_and_survive_a_second_write() {
        let dir = tempfile::tempdir().unwrap();
        with_store(dir.path(), true, |store| {
            store
                .entries
                .insert("provider:deepseek".into(), "first-secret".into());
            Ok(())
        })
        .unwrap();
        with_store(dir.path(), true, |store| {
            store
                .entries
                .insert("provider:mistral".into(), "second-secret".into());
            Ok(())
        })
        .unwrap();

        let path = dir.path().join(FILE_NAME);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let file_mode = fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(file_mode & 0o777, 0o600);
            let directory_mode = fs::metadata(dir.path()).unwrap().permissions().mode();
            assert_eq!(directory_mode & 0o777, 0o700);
        }
        let stored = with_store(dir.path(), false, |store| Ok(store.entries.clone())).unwrap();
        assert_eq!(
            stored.get("provider:deepseek").map(String::as_str),
            Some("first-secret")
        );
        assert_eq!(
            stored.get("provider:mistral").map(String::as_str),
            Some("second-secret")
        );
    }

    #[test]
    fn a_removed_key_leaves_the_others_in_place() {
        let dir = tempfile::tempdir().unwrap();
        with_store(dir.path(), true, |store| {
            store.entries.insert("keep".into(), "stay".into());
            store.entries.insert("drop".into(), "go".into());
            Ok(())
        })
        .unwrap();
        with_store(dir.path(), true, |store| {
            store.entries.remove("drop");
            Ok(())
        })
        .unwrap();
        let stored = with_store(dir.path(), false, |store| Ok(store.entries.clone())).unwrap();
        assert_eq!(stored.get("keep").map(String::as_str), Some("stay"));
        assert!(!stored.contains_key("drop"));
    }

    #[test]
    fn unreadable_or_linked_files_do_not_echo_their_contents() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE_NAME);
        fs::write(&path, b"secret-fixture-not-json").unwrap();
        let error = with_store(dir.path(), false, |_| Ok(())).unwrap_err();
        assert!(!error.to_string().contains("secret-fixture"));

        let linked = tempfile::tempdir().unwrap();
        let outside = linked.path().join("outside");
        fs::write(&outside, "outside-secret").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside, linked.path().join(FILE_NAME)).unwrap();
        #[cfg(unix)]
        {
            let error = with_store(linked.path(), true, |store| {
                store.entries.insert("a".into(), "b".into());
                Ok(())
            })
            .unwrap_err();
            assert!(!error.to_string().contains("outside-secret"));
            assert_eq!(fs::read_to_string(&outside).unwrap(), "outside-secret");
        }

        let versioned = tempfile::tempdir().unwrap();
        fs::write(
            versioned.path().join(FILE_NAME),
            br#"{"version":2,"entries":{"a":"hidden-secret"}}"#,
        )
        .unwrap();
        let error = with_store(versioned.path(), false, |_| Ok(())).unwrap_err();
        assert!(!error.to_string().contains("hidden-secret"));
    }
}

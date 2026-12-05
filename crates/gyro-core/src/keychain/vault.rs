//! Owner-encrypted credential vault (storage tier B).
//!
//! File-based Keychain items written with `SecKeychainAddGenericPassword` carry
//! an ACL that names the creating app by path *and* by code-signature hash.
//! Gyro's local installs are ad-hoc signed (`tauri.conf.json`
//! `signingIdentity: "-"`, `scripts/install-local-app.mjs`), so every rebuild
//! produces a new hash: the running binary is no longer on the item's ACL and
//! macOS asks for the login password. "Always Allow" repairs one build only.
//!
//! The vault removes that coupling entirely. Credentials live in the ordinary
//! private Gyro data directory as one AES-256-GCM record whose key is derived
//! from this Mac's hardware UUID plus a per-install salt stored with the
//! ciphertext. Nothing in the seal depends on the code signature, so a rebuilt
//! or re-signed binary opens the same file and never prompts.
//!
//! What this protects is the *file*: a copy taken off the machine (backup,
//! sync folder, accidental commit) cannot be opened without that Mac's
//! hardware UUID. Code already running as the same user can read both the file
//! and the hardware UUID, so this tier is not a boundary against local
//! malware; [`super::dp`] adds the Keychain ACL boundary for identity-signed
//! builds.
//!
//! When the hardware UUID is unavailable (non-Apple platforms, or a failed
//! `gethostuuid`), [`seal`] reports "no vault" and the caller keeps writing the
//! legacy plaintext format, so no existing installation loses a working key.

use aes_gcm::aead::{Aead, Payload};
use aes_gcm::{Aes256Gcm, KeyInit, Nonce};
use anyhow::{anyhow, Result};
use base64::Engine;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

/// On-disk format version for the encrypted record.
pub(super) const VERSION: u32 = 2;

const ALGORITHM: &str = "aes-256-gcm-hwuuid-v1";
const KEY_DOMAIN: &[u8] = b"gyro.credential-vault.v1";
const AAD: &[u8] = b"gyro.credential-vault.v1";
const SALT_BYTES: usize = 32;
const NONCE_BYTES: usize = 12;
/// The one message every failure path may emit: never secret bytes, never the
/// underlying AEAD or JSON error.
pub(super) const UNREADABLE: &str = "saved secrets on this Mac could not be read";

#[derive(Serialize, Deserialize)]
struct Sealed {
    version: u32,
    algorithm: String,
    salt: String,
    nonce: String,
    ciphertext: String,
}

#[derive(Serialize, Deserialize)]
struct Plain {
    entries: BTreeMap<String, String>,
}

/// Seal `entries` for this Mac, or `Ok(None)` on a platform that has no machine
/// binding at all, where the caller keeps the documented plaintext format.
///
/// A missing identifier is a *failure* on macOS, never a fallback: writing the
/// plaintext format there would put provider keys on disk in the clear.
pub(super) fn seal(entries: &BTreeMap<String, String>) -> Result<Option<Vec<u8>>> {
    #[cfg(target_os = "macos")]
    {
        let machine = machine_identifier()?;
        let mut salt = [0u8; SALT_BYTES];
        rand::thread_rng().fill_bytes(&mut salt);
        seal_with(entries, &machine, &salt).map(Some)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = entries;
        Ok(None)
    }
}

/// What a saved credential file turned out to be.
pub(super) enum Opened {
    /// Not a sealed record: a legacy plaintext store, or an empty file.
    NotSealed,
    /// A sealed record this Mac's key opens.
    Sealed(BTreeMap<String, String>),
    /// A sealed record this Mac cannot open. Nothing retries successfully: the
    /// key is bound to the machine that wrote it, so this is a restore, a
    /// clone, or damage.
    Foreign,
}

/// Decode a vault record. `Opened::NotSealed` means the caller should parse the
/// legacy plaintext format instead.
pub(super) fn open(bytes: &[u8]) -> Result<Opened> {
    let Ok(sealed) = serde_json::from_slice::<Sealed>(bytes) else {
        return Ok(Opened::NotSealed);
    };
    if sealed.version != VERSION || sealed.algorithm != ALGORITHM {
        return Ok(Opened::NotSealed);
    }
    // An unavailable identifier is transient, so it must not look like a foreign
    // record: the caller sets a foreign record aside, and would then discard a
    // store this Mac can still open.
    let machine = machine_identifier().map_err(|_| anyhow!(UNREADABLE))?;
    match open_with(&sealed, &machine) {
        Ok(entries) => Ok(Opened::Sealed(entries)),
        Err(_) => Ok(Opened::Foreign),
    }
}

/// Seal under an arbitrary machine key so a test can build the record another
/// Mac would have written.
#[cfg(test)]
pub(super) fn seal_for_test(entries: &BTreeMap<String, String>, machine: &[u8]) -> Result<Vec<u8>> {
    seal_with(entries, machine, &[7u8; SALT_BYTES])
}

fn seal_with(entries: &BTreeMap<String, String>, machine: &[u8], salt: &[u8]) -> Result<Vec<u8>> {
    let mut nonce = [0u8; NONCE_BYTES];
    rand::thread_rng().fill_bytes(&mut nonce);
    let plaintext = serde_json::to_vec(&Plain {
        entries: entries.clone(),
    })
    .map_err(|_| anyhow!("encode saved secrets"))?;
    let key = derive_key(machine, salt);
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| anyhow!(UNREADABLE))?;
    let ciphertext = cipher
        .encrypt(
            Nonce::from_slice(&nonce),
            Payload {
                msg: &plaintext,
                aad: AAD,
            },
        )
        .map_err(|_| anyhow!("encode saved secrets"))?;
    let engine = base64::engine::general_purpose::STANDARD;
    serde_json::to_vec(&Sealed {
        version: VERSION,
        algorithm: ALGORITHM.to_string(),
        salt: engine.encode(salt),
        nonce: engine.encode(nonce),
        ciphertext: engine.encode(ciphertext),
    })
    .map_err(|_| anyhow!("encode saved secrets"))
}

fn open_with(sealed: &Sealed, machine: &[u8]) -> Result<BTreeMap<String, String>> {
    let engine = base64::engine::general_purpose::STANDARD;
    let decode = |field: &str| engine.decode(field).map_err(|_| anyhow!(UNREADABLE));
    let salt = decode(&sealed.salt)?;
    let nonce = decode(&sealed.nonce)?;
    let ciphertext = decode(&sealed.ciphertext)?;
    if salt.len() != SALT_BYTES || nonce.len() != NONCE_BYTES {
        return Err(anyhow!(UNREADABLE));
    }
    let key = derive_key(machine, &salt);
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| anyhow!(UNREADABLE))?;
    let plaintext = cipher
        .decrypt(
            Nonce::from_slice(&nonce),
            Payload {
                msg: &ciphertext,
                aad: AAD,
            },
        )
        .map_err(|_| anyhow!(UNREADABLE))?;
    let plain: Plain = serde_json::from_slice(&plaintext).map_err(|_| anyhow!(UNREADABLE))?;
    Ok(plain.entries)
}

fn derive_key(machine: &[u8], salt: &[u8]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(KEY_DOMAIN);
    hasher.update((machine.len() as u64).to_be_bytes());
    hasher.update(machine);
    hasher.update(salt);
    hasher.finalize().into()
}

/// This Mac's hardware UUID. Stable across rebuilds, re-signing and Keychain
/// resets, and readable without any prompt or entitlement.
#[cfg(target_os = "macos")]
fn machine_identifier() -> Result<[u8; 16]> {
    let mut identifier = [0u8; 16];
    let wait = libc::timespec {
        tv_sec: 0,
        tv_nsec: 0,
    };
    for _ in 0..4 {
        let status = unsafe { libc::gethostuuid(identifier.as_mut_ptr(), &wait) };
        if status == 0 {
            return Ok(identifier);
        }
        if std::io::Error::last_os_error().kind() != std::io::ErrorKind::WouldBlock {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    Err(anyhow!("this Mac's hardware identifier is unavailable"))
}

#[cfg(not(target_os = "macos"))]
fn machine_identifier() -> Result<[u8; 16]> {
    Err(anyhow!("the encrypted credential vault requires macOS"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entries() -> BTreeMap<String, String> {
        BTreeMap::from([
            ("provider:deepseek".to_string(), "sk-first".to_string()),
            (
                "remote-device:dev.gyro.desktop".to_string(),
                "identity-secret".to_string(),
            ),
        ])
    }

    fn parsed(bytes: &[u8]) -> Sealed {
        serde_json::from_slice(bytes).unwrap()
    }

    #[test]
    fn sealed_bytes_round_trip_and_hide_every_value() {
        let bytes = seal_with(&entries(), b"machine-a", &[9u8; SALT_BYTES]).unwrap();
        let text = String::from_utf8(bytes.clone()).unwrap();
        assert!(!text.contains("sk-first"));
        assert!(!text.contains("identity-secret"));
        assert_eq!(open_with(&parsed(&bytes), b"machine-a").unwrap(), entries());
    }

    #[test]
    fn a_copy_from_another_machine_or_a_new_salt_cannot_be_opened() {
        let bytes = seal_with(&entries(), b"machine-a", &[1u8; SALT_BYTES]).unwrap();
        let sealed = parsed(&bytes);
        let error = open_with(&sealed, b"machine-b").unwrap_err();
        assert_eq!(error.to_string(), UNREADABLE);

        let mut other_salt = sealed.salt.clone();
        other_salt.push('A');
        let resealed = Sealed {
            salt: other_salt,
            ..parsed(&bytes)
        };
        assert!(open_with(&resealed, b"machine-a").is_err());
    }

    #[test]
    fn tampered_ciphertext_and_foreign_payloads_are_refused() {
        let bytes = seal_with(&entries(), b"machine-a", &[2u8; SALT_BYTES]).unwrap();
        let mut sealed = parsed(&bytes);
        sealed.ciphertext = base64::engine::general_purpose::STANDARD.encode([0u8; 48]);
        assert!(open_with(&sealed, b"machine-a").is_err());

        // A legacy plaintext store must be reported as "not a vault" so the
        // caller can still migrate it instead of erroring out.
        let legacy = br#"{"version":1,"entries":{"provider:deepseek":"sk-first"}}"#;
        assert!(matches!(open(legacy).unwrap(), Opened::NotSealed));
        let foreign = br#"{"version":9,"entries":{}}"#;
        assert!(matches!(open(foreign).unwrap(), Opened::NotSealed));
    }

    #[test]
    fn a_record_from_another_machine_is_reported_as_foreign() {
        let bytes = seal_for_test(&entries(), b"another-mac").unwrap();
        // A restore or a clone leaves exactly this: a record the local machine
        // identifier cannot open.
        match open(&bytes) {
            Ok(Opened::Foreign) => {}
            // A host with no readable identifier cannot classify the record, so
            // it must refuse instead of calling it foreign and setting it aside.
            Err(error) => assert_eq!(error.to_string(), UNREADABLE),
            Ok(_) => panic!("a record from another machine was treated as readable"),
        }
    }
}

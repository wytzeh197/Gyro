use anyhow::{Context, Result};

const SERVICE_NAME: &str = "Gyro";

/// Keychain/vault account for this Mac's remote-access device identity.
const REMOTE_IDENTITY_ACCOUNT: &str = "remote-device:dev.gyro.desktop";

/// A file-based Keychain item's ACL names the build that created it. Once that
/// build is replaced, the item is refused; this text names the cause and the fix
/// instead of asking the person to unlock a Mac that is already unlocked. The
/// reliability layer matches it, so keep the wording stable.
#[cfg_attr(test, allow(dead_code))]
const LEGACY_LOCKED_DETAIL: &str = "Gyro cannot read the saved credential: macOS Keychain locked it to a previous Gyro build. Re-enter the key once in Settings > Providers; Gyro's encrypted store keeps it readable after every later build.";

/// Re-seal saved credentials and mirror them into the hardened tier. Nothing is
/// removed, and no file-Keychain write happens any more, so upgrading cannot
/// create an ACL that a later build has to prompt for.
pub fn migrate_legacy_credentials() -> Result<()> {
    #[cfg(all(target_os = "macos", not(test)))]
    {
        #[cfg(debug_assertions)]
        if empty_fixture_store() {
            return Ok(());
        }
        local_secrets::migrate_to_vault(|account, value| {
            // Tier A is best effort: the vault is authoritative, so a build that
            // cannot use the data-protection Keychain still boots cleanly.
            let _ = dp::set(account, value);
            Ok(())
        })?;
    }
    Ok(())
}

pub fn set_api_key(account: &str, value: &str) -> Result<()> {
    // Unit tests must not write the user's credential file.
    #[cfg(test)]
    {
        let _ = (account, value);
        return Ok(());
    }
    #[cfg(not(test))]
    {
        #[cfg(target_os = "macos")]
        {
            local_secrets::set(account, value).context("store credential")?;
            // Never a prompt, and never a failure: tier A only adds the Keychain
            // ACL boundary for identity-signed builds.
            let _ = dp::set(account, value);
            macos_read::forget(account);
            Ok(())
        }
        #[cfg(not(target_os = "macos"))]
        local_secrets::set(account, value).context("store credential on this Mac")
    }
}

pub fn get_api_key(account: &str) -> Result<Option<String>> {
    // Explicit debug fixtures use an empty credential store only with an
    // isolated temporary HOME. Normal app/benchmark runs keep real credentials.
    #[cfg(debug_assertions)]
    if empty_fixture_store() {
        return Ok(None);
    }
    // Unit fixtures must not consume the user's credentials. Binary/native
    // integration tests exercise the actual reader protocol separately.
    #[cfg(test)]
    {
        let _ = account;
        return Ok(None);
    }
    #[cfg(not(test))]
    {
        #[cfg(target_os = "macos")]
        {
            if let Some(value) = local_secrets::get(account).context("read saved credential")? {
                return Ok(Some(value));
            }
            // Tier A copy: readable only by an identity-signed build, so this is
            // a recovery path and cannot prompt. A tier A error is not worth
            // failing a send over, because the vault and the legacy item below
            // can still resolve the key.
            if let Some(value) = dp::get(account).ok().flatten() {
                // The value is in hand: a failed copy must not fail the read.
                let _ = local_secrets::set(account, &value);
                return Ok(Some(value));
            }
            return match macos_read::get(account) {
                Ok(Some(value)) => {
                    // Keep the recovered copy without making the send depend on
                    // the write succeeding.
                    let _ = local_secrets::set(account, &value);
                    let _ = dp::set(account, &value);
                    Ok(Some(value))
                }
                Ok(None) => Ok(None),
                // A legacy file-keychain item can be refused after re-signing.
                // Name the cause once instead of failing every later send with
                // an "unlock your Mac" instruction that cannot help.
                Err(error) if macos_read::access_needs_user_interaction(&error) => {
                    Err(anyhow::anyhow!(LEGACY_LOCKED_DETAIL))
                }
                Err(error) => Err(error),
            };
        }
        #[cfg(not(target_os = "macos"))]
        local_secrets::get(account).context("read credential on this Mac")
    }
}

#[cfg(debug_assertions)]
fn empty_fixture_store() -> bool {
    if std::env::var("GYRO_TEST_EMPTY_KEYCHAIN").as_deref() != Ok("1") {
        return false;
    }
    let Some(home) = std::env::var_os("HOME") else {
        return false;
    };
    let Ok(home) = std::path::PathBuf::from(home).canonicalize() else {
        return false;
    };
    let Ok(temp) = std::env::temp_dir().canonicalize() else {
        return false;
    };
    fixture_home_is_temporary(&home, &temp)
}

#[cfg(debug_assertions)]
fn fixture_home_is_temporary(home: &std::path::Path, temp: &std::path::Path) -> bool {
    (home != temp && home.starts_with(temp))
        || (home != std::path::Path::new("/private/tmp") && home.starts_with("/private/tmp"))
}

#[cfg(all(test, debug_assertions))]
mod fixture_tests {
    use super::fixture_home_is_temporary;
    use std::path::Path;

    #[test]
    fn empty_fixture_credentials_require_an_isolated_temporary_home() {
        let temp = Path::new("/private/var/folders/fixture/T");
        assert!(fixture_home_is_temporary(&temp.join("fixture/home"), temp));
        assert!(fixture_home_is_temporary(
            Path::new("/private/tmp/fixture/home"),
            temp
        ));
        assert!(!fixture_home_is_temporary(
            Path::new("/Users/fixture"),
            temp
        ));
        assert!(!fixture_home_is_temporary(temp, temp));
        assert!(!fixture_home_is_temporary(Path::new("/private/tmp"), temp));
    }
}

fn get_api_key_direct(account: &str) -> Result<Option<String>> {
    match keyring::Entry::new(SERVICE_NAME, account)
        .context("open macOS keychain entry")?
        .get_password()
    {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => Err(error).context("read provider API key from keychain"),
    }
}

#[cfg(all(target_os = "macos", not(test)))]
mod dp;
mod local_secrets;
#[cfg(target_os = "macos")]
pub(crate) mod macos_read;
mod vault;

/// Called before CLI/Tauri startup. The isolated reader has private pipes and
/// cannot change the parent application's Keychain interaction policy.
pub fn run_read_helper() -> Option<i32> {
    #[cfg(target_os = "macos")]
    return crate::cloud_connection::supabase::store::macos::run_helper()
        .or_else(macos_read::run_helper);
    #[cfg(not(target_os = "macos"))]
    None
}

pub fn delete_api_key(account: &str) -> Result<()> {
    #[cfg(test)]
    {
        let _ = account;
        return Ok(());
    }
    #[cfg(not(test))]
    {
        #[cfg(target_os = "macos")]
        {
            local_secrets::delete(account).context("delete saved credential")?;
            let _ = dp::delete(account);
            match keyring::Entry::new(SERVICE_NAME, account) {
                Ok(entry) => match entry.delete_credential() {
                    Ok(()) | Err(keyring::Error::NoEntry) => {}
                    Err(error) => return Err(error).context("delete legacy Keychain credential"),
                },
                Err(error) => return Err(error).context("open legacy Keychain entry"),
            }
            macos_read::forget(account);
            Ok(())
        }
        #[cfg(not(target_os = "macos"))]
        local_secrets::delete(account).context("delete credential on this Mac")
    }
}

/// A resolved device identity plus whether this call created it. A created
/// identity is new to this Mac, so every pairing made with the previous one is
/// dead; callers need that fact to stop listing peers that can never reconnect.
pub struct DeviceIdentity {
    pub secret: [u8; 32],
    pub created: bool,
}

/// Resolve this Mac's remote identity without ever showing a macOS prompt. A
/// copy macOS refuses reads as absent, so a new identity is created and
/// `created` tells the caller its old pairings are dead.
pub fn remote_device_identity(generate: impl FnOnce() -> [u8; 32]) -> Result<DeviceIdentity> {
    use base64::Engine;
    const ACCOUNT: &str = REMOTE_IDENTITY_ACCOUNT;
    fn decode(value: &str) -> Result<[u8; 32]> {
        use base64::Engine;
        base64::engine::general_purpose::STANDARD
            .decode(value)
            .context("invalid saved remote device identity")?
            .try_into()
            .map_err(|_| anyhow::anyhow!("invalid saved remote device identity"))
    }
    let (encoded, origin) = local_secrets::resolve(
        ACCOUNT,
        || {
            // Legacy copies, newest tier first. None of these can prompt.
            #[cfg(all(target_os = "macos", not(test)))]
            {
                if let Some(value) = dp::get(ACCOUNT)? {
                    return Ok(Some(value));
                }
                if let Some(value) = macos_read::get_remote_device_identity()? {
                    return Ok(Some(value));
                }
                return macos_read::remote_identity();
            }
            #[allow(unreachable_code)]
            Ok(None)
        },
        || base64::engine::general_purpose::STANDARD.encode(generate()),
    )?;
    // Mirror only on the launch that first stored it, not every launch.
    #[cfg(all(target_os = "macos", not(test)))]
    if origin != local_secrets::Origin::Stored {
        let _ = dp::set(ACCOUNT, &encoded);
        macos_read::forget(ACCOUNT);
    }
    Ok(DeviceIdentity {
        secret: decode(&encoded)?,
        created: origin == local_secrets::Origin::Generated,
    })
}

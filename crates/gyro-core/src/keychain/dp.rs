//! Data-protection Keychain copy (storage tier A).
//!
//! Items written with `kSecUseDataProtectionKeychain` are scoped to the app's
//! keychain access group instead of an ACL that records the creating binary's
//! path and code-signature hash. That identity comes from the signature itself,
//! so it survives a rebuild as long as the build is signed with the same
//! identity: a Developer ID, or the local `Gyro Dev` certificate created by
//! `scripts/setup-dev-signing.sh`.
//!
//! Ad-hoc builds (`signingIdentity: "-"`) have no application identifier, so
//! the Security framework refuses these calls with `errSecMissingEntitlement`.
//! Every function here then degrades to "unavailable" instead of failing: the
//! encrypted vault in [`super::vault`] stays authoritative, and this tier only
//! ever adds the Keychain ACL boundary for identity-signed builds. No call here
//! can open an interaction prompt: a data-protection item either resolves for
//! the app's own access group or returns an error.

use anyhow::{anyhow, Result};
use security_framework::passwords::{
    delete_generic_password_options, generic_password, set_generic_password_options,
    PasswordOptions,
};

/// Distinct from the legacy `Gyro` service so an old file-keychain item is
/// never resolved by a data-protection query.
const SERVICE: &str = "Gyro.credentials";

const ERR_SEC_ITEM_NOT_FOUND: i32 = -25300;
const ERR_SEC_INTERACTION_NOT_ALLOWED: i32 = -25308;
const ERR_SEC_AUTH_FAILED: i32 = -25293;
const ERR_SEC_MISSING_ENTITLEMENT: i32 = -34018;

fn options(account: &str) -> PasswordOptions {
    let mut options = PasswordOptions::new_generic_password(SERVICE, account);
    options.use_protected_keychain();
    options.set_label("Gyro credential");
    options
}

/// The build cannot reach the data-protection Keychain. Treated as "this tier
/// is unavailable", never as a hard failure.
fn unavailable(code: i32) -> bool {
    matches!(
        code,
        ERR_SEC_MISSING_ENTITLEMENT | ERR_SEC_AUTH_FAILED | ERR_SEC_INTERACTION_NOT_ALLOWED
    )
}

pub(super) fn get(account: &str) -> Result<Option<String>> {
    match generic_password(options(account)) {
        Ok(bytes) => match String::from_utf8(bytes) {
            Ok(value) if !value.is_empty() => Ok(Some(value)),
            _ => Ok(None),
        },
        Err(error) if error.code() == ERR_SEC_ITEM_NOT_FOUND || unavailable(error.code()) => {
            Ok(None)
        }
        Err(error) => Err(anyhow!(
            "read credential from the data protection keychain: {error:?}"
        )),
    }
}

pub(super) fn set(account: &str, value: &str) -> Result<()> {
    match set_generic_password_options(value.as_bytes(), options(account)) {
        Ok(()) => Ok(()),
        Err(error) if unavailable(error.code()) => Ok(()),
        Err(error) => Err(anyhow!(
            "save credential in the data protection keychain: {error:?}"
        )),
    }
}

pub(super) fn delete(account: &str) -> Result<()> {
    match delete_generic_password_options(options(account)) {
        Ok(()) => Ok(()),
        Err(error) if error.code() == ERR_SEC_ITEM_NOT_FOUND || unavailable(error.code()) => Ok(()),
        Err(error) => Err(anyhow!(
            "delete credential from the data protection keychain: {error:?}"
        )),
    }
}

# Credential storage

How Gyro stores the provider API keys and the remote-access device identity it
saves on a Mac, and why it no longer depends on the code signature of the build
that wrote them.

## The problem this replaces

Gyro used to keep these values as generic passwords in the *file-based* login
Keychain (`SecKeychainAddGenericPassword` through `keyring`). Those items carry
an ACL that names the creating application by path **and** by code-signature
hash. Local app bundles are ad-hoc signed (`"signingIdentity": "-"` in
`apps/desktop/src-tauri/tauri.conf.json`, re-signed by
`scripts/install-local-app.mjs`), and an ad-hoc designated requirement is just
the code directory hash. Every rebuild therefore produces a binary that is not on
the item's ACL: macOS asks for the login password, `Always Allow` patches the ACL
for that one build, and the next build asks again.

The application cannot suppress that prompt. Continuing to use a file-keychain
item means continuing to be asked.

## Tier B: the sealed vault (default on every build)

`crates/gyro-core/src/keychain/vault.rs`

- Credentials live in one record in `secrets.json` in the private Gyro data
  directory (0700 directory, 0600 file).
- The record is AES-256-GCM with a random 96-bit nonce and a per-install 32-byte
  salt stored beside the ciphertext.
- The key is `SHA-256(domain || hardware UUID || salt)`, where the hardware UUID
  comes from `gethostuuid(2)`. Nothing in that derivation involves the code
  signature, so a rebuilt, re-signed, or replaced binary reads the same file
  without any interaction.
- The additional authenticated data is a fixed domain string, and the recorded
  `version`/`algorithm` are checked before any decryption. A record from another
  Mac, a downgraded record, or a truncated file fails closed instead of being
  misread as an empty store.

What it protects: the file itself. A copy taken off the machine — a backup, a
synced folder, a stray commit — cannot be opened without that Mac's hardware
UUID. What it does not protect: code already running as the same user on that
Mac, which can read both the file and the hardware UUID. Tier A is what adds a
real boundary there.

## Tier A: data-protection Keychain copy (signed builds)

`crates/gyro-core/src/keychain/dp.rs`

- Writes the same values as generic passwords with
  `kSecUseDataProtectionKeychain` set (`PasswordOptions::use_protected_keychain`),
  under the service `Gyro.credentials`.
- Data-protection items are scoped by keychain access group, which derives from
  the signing identity, not from the code directory hash. A build signed with
  the same Developer ID — or the local `Gyro Dev` certificate from
  `scripts/setup-dev-signing.sh` — keeps access across rebuilds with no prompt.
- Ad-hoc builds have no application identifier, so the Security framework
  refuses with `errSecMissingEntitlement` (`-34018`). `dp` maps that, plus
  `errSecAuthFailed` and `errSecInteractionNotAllowed`, to "tier unavailable":
  every call degrades to a no-op or an absent value. Tier A can never fail a
  save, cannot prompt, and cannot block a send.

## Read and write order

| Operation | Order |
| --- | --- |
| `set_api_key` | vault (authoritative) → tier A best effort → drop the legacy read cache |
| `get_api_key` | vault → tier A → legacy file keychain (read-once migration into the vault) |
| `delete_api_key` | vault → tier A → legacy file keychain |
| device identity | vault → tier A → legacy readers, and only then a generated identity |
| device identity reset | vault write first, then drop the tier A and file-keychain copies; the legacy readers are never consulted, so a reset succeeds on a Mac whose old copy macOS refuses |
| startup migration | re-seal a plaintext `version: 1` file once and mirror its entries into tier A; skipped for an already-sealed store |

The legacy file-keychain read is still attempted when the vault has no entry, so
an installation upgrading from an older build keeps its key without re-entry —
provided that build's ACL still trusts the running binary. If it does not, the
read is refused, no value is written anywhere, `generate` never runs for the
device identity, and the error names the cause: the credential is "locked to a
previous Gyro build" and needs to be entered once in Settings > Providers. That
message is the only remaining prompt-adjacent path, and it disappears after the
first save.

## Migration rules

- A plaintext `version: 1` store is still read; the startup migration mirrors it
  into tier A once and re-seals it in place. Nothing is deleted before the
  sealed file is durably on disk (temp file, `fsync`, rename, directory
  `fsync`), and a store that is already sealed is never re-sealed or re-mirrored
  on a later launch.
- A sealed store this Mac cannot open (restored from another Mac, cloned VM,
  damaged or tampered file) is reported once with the remedy. The first write
  then moves the unreadable bytes to `secrets.json.unreadable` and starts an
  empty store, so a restore can never wedge credential storage: saving a key and
  rotating the device identity keep working. The old bytes are preserved rather
  than overwritten, in case the machine that wrote them returns. A file that is
  not valid JSON is treated the same way; a file carrying a *newer* format
  version is refused and left untouched, because a build that understands it may
  still exist.
- An unavailable machine identifier fails the *write* on macOS instead of
  silently falling back to the plaintext format; the caller sees `this Mac's
  hardware identifier is unavailable`. Only platforms with no binding at all
  keep the documented plaintext format.
- `migrate_legacy_credentials` is maintenance, not a gate: the desktop shell
  logs a failure and keeps warming, and the next credential write repairs the
  store.
- The cross-process lock (`secrets.lock`) still serializes every read-modify-write
  across the app, the CLI, and the helper process.

## Verifying a build

```bash
# The store must not contain a readable key after a save.
strings ~/Library/Application\ Support/Gyro/secrets.json | grep -c sk- || true

# Vault, migration, and lock behaviour.
cargo test -p gyro-core --lib keychain::
```

## Known gap

`crates/gyro-core/src/cloud_connection/supabase/store/macos.rs` still stores
Cloud session tokens in the file-based Keychain under the `Gyro` service and is
exposed to the same per-build ACL problem. The vault is the intended home for
those values too; that move is separate work because the store has its own
reconnect and error semantics.

# Privacy

Gyro is local-first and does not require a Gyro account.

## Local data

- Sessions, workspace settings, logs, and app state are stored on the Mac.
- Provider CLI logins stay in provider-owned storage. API keys saved in Gyro
  are stored in `secrets.json` under the local Gyro data directory, with a 0700
  directory and 0600 file on macOS. The file is sealed with AES-256-GCM using a
  key derived from this Mac's hardware UUID and a per-install salt, so a copy of
  the file cannot be opened on another machine, and Gyro reads it without asking
  for Keychain approval on every rebuild. Optional Cloud refresh tokens use a
  separate macOS Keychain store.
- Gyro metadata is not written into user repositories unless the user chooses
  an action that does so.

## Gyro Cloud staging

Cloud is not enabled in the public v0.1.1 release. In staging builds where it is enabled, Gyro Cloud requires sign-in and uploads chats you choose to back up. Your name, email, and password go to the account service when you sign up; Gyro does not keep your password on the device. The app compresses and encrypts chat text and titles before transfer. The service stores account and transfer metadata, including backup sizes and upload times. Your recovery code unlocks chats on another device. Removing a cloud copy leaves the local original and any downloaded history on the device.

## Model providers

Configured coding agents and model providers receive the prompts, selected
files, tool context, and other content needed for the user's request. The
provider's own privacy terms apply. Gyro does not operate a proxy service for
that traffic.

## Telemetry and website

App telemetry is off by default. The public website has no analytics,
advertising cookies, tracking pixels, account gate, remote fonts, or remote
images. Cloudflare serves the website, and GitHub serves release downloads.
Both providers may process ordinary request metadata under their own policies.

## Deletion

Sessions can be deleted inside Gyro. Removing Gyro.app uninstalls the app;
deleting `~/Library/Application Support/Gyro` also removes local sessions and
settings. Data already sent to a provider must be handled through that
provider.

The public-facing notice is available at
<https://usegyro.io/privacy/>.

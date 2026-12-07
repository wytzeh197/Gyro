# Chat permissions

A new installation starts in **Ask for Approval**. Choose the default access mode
for new chats in **Settings → Permissions** (**Ask for Approval**, **Approve for
Me**, or **Full Access** with confirmation). Switching mode in a chat's composer
overrides permissions for that chat only without changing the saved default. The
composer shows the permissions for the selected provider and workspace. Plan,
Council, Goal, and unattended runs retain their own limits.

| Mode | Behavior |
| --- | --- |
| Ask for Approval | Review commands and edits before they run on every provider. |
| Approve for Me | Routine work runs without prompts; riskier actions still ask. What counts as routine depends on the provider (see below). |
| Full Access | Broader file, command, and network access without the usual approvals. Can be set as the default for new ordinary chats in **Settings → Permissions** (with confirmation), or granted per chat from the composer until Gyro quits (changing the workspace or provider ends a per-chat grant). |

Approve for Me by provider:

| Provider | What runs without prompts | What still asks |
| --- | --- | --- |
| Codex | Commands and edits in the `workspace-write` sandbox (with network access) plus routine callbacks | Sensitive files, writes outside the workspace, pushes/publishes, and system/destructive commands |
| Claude | Claude's `auto` mode plus routine in-workspace/non-sensitive read callbacks | Sensitive files, writes outside the workspace, pushes/publishes, and system/destructive commands |
| Grok | `auto` mode in the workspace sandbox plus routine callbacks | Sensitive files, writes outside the workspace, pushes/publishes, and system/destructive commands |
| Kimi | Kimi's `auto` ACP mode plus routine callbacks | Sensitive files, writes outside the workspace, pushes/publishes, and system/destructive commands |
| Gemini | Edits (`auto_edit`) inside `--sandbox` plus routine callbacks | Sensitive files, writes outside the workspace, pushes/publishes, and system/destructive commands |
| Cursor | Tools inside Cursor's sandbox (`--sandbox enabled`) plus routine callbacks | Sensitive files, writes outside the workspace, pushes/publishes, and system/destructive commands |
| Antigravity | Antigravity's `auto` ACP mode inside `--sandbox` plus routine callbacks | Sensitive files, writes outside the workspace, pushes/publishes, and system/destructive commands |
| OpenCode | Project edits, reads (never `.env`), web fetch/search, and routine shell commands | Sensitive files, writes outside the workspace, pushes/publishes, and system/destructive commands |
| Ollama, DeepSeek, Mistral, OpenRouter, MiniMax, custom | In-project file and local Git ops, opening folders, bounded and declared HTTPS commands, tasks, tests, terminals, web fetch, and browser/preview checks | Sensitive files, live editor buffers, GitHub writes, pushes/publishes, and system/destructive commands |

On every provider, Approve for Me applies Gyro's own local workspace mutations
immediately: file edits, create, rename, move, duplicate, delete, undo, local
Git commits, and opening workspace folders. Sensitive paths (`.env*`,
credentials, `.git/`), live unsaved editor buffers, and GitHub writes still ask.
A project deny still blocks the action. Plan and Council do not apply writes.
Ask for Approval still reviews them.

Under Approve for Me, declared HTTPS workspace commands (such as package
installs and `git fetch`/`pull`) run without prompts unless the command hits
Approve for Me's high-risk list (`git push`, `gh` writes, package publishing,
`sudo`/system changes, destructive commands outside the workspace, or sensitive
files). Ask for Approval still asks for every command. Full Access runs commands
unrestricted with direct network access and no prompt. Other Gyro tools follow
the project's capability policy.

Per-chat composer overrides and per-chat Full Access grants are held in memory.
When Full Access is granted only for one chat (not as the saved default), queued
submissions and recovered turns re-enter under the regular saved default.

Changing the mode during an ordinary response updates Gyro tools in that response
and in its active sub-agents. Gyro rechecks waiting tool approvals against the
new mode. Allowing an action by switching modes leaves saved project grants
untouched. A confirmed Full Access grant also applies to delegated work.

Provider CLIs take their native permissions at launch. If a stricter mode
requires narrower native permissions, Gyro stops the affected response. The
next response starts with the selected permissions. Revoking Full Access also
stops model terminals running under that grant.

## Workspace commands

Bounded commands can write in the selected workspace and private scratch
storage. A foreground command can request exact public HTTPS hostnames on port
443. Gyro shows the command, workspace, and destinations before starting it.
Approval opens the destinations for one invocation. Public IPv4 resolution is
required. Model terminals can host loopback preview servers. Their outbound
access stays blocked in bounded mode.

Provider sign-in and model traffic follow their own policies. In ordinary chats,
**Approve for Me** lets the agent open, search, read, fetch, and interact with
sites in Gyro Browser, `gyro_web_fetch`, and native app previews without a site
prompt or a saved site grant. A project deny still blocks the action. **Ask for
Approval** uses the project's site permissions.
**Allow for this chat**
remembers a site in the current chat until Gyro quits. **Allow for project**
covers the next matching action in the same response and saves the site across chats. Open **Settings → Permissions → Saved sites**
from a project to revoke a saved site and clear its remembered access in that
project's chats. See the [execution boundary matrix](agent-execution-boundaries.md)
for route details and acceptance.

## Stop and recover

Stop remains available while you draft a follow-up. The queue pauses when you
stop the active response. **Resume** uses a saved provider conversation when
available. **Retry** reattempts an interrupted send that can safely be retried.

**Changes from this turn** survives a stopped or failed run. **Undo recorded
edit** restores files from a guarded Gyro edit transaction when the current
files still match and the editor has no unsaved changes. Provider-reported
changes may be available for review with no undo data. Undo data is stored
locally and removed when its chat is deleted.

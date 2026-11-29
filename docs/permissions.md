# Chat permissions

A new installation starts in **Ask for Approval**. The approval preference applies
to ordinary chat turns. The composer shows the permissions for the selected
provider and workspace. Plan, Council, and unattended runs retain their own
limits.

| Mode | Behavior |
| --- | --- |
| Ask for Approval | Review commands and edits before they run on every provider. |
| Approve for Me | Routine work runs without prompts; riskier actions still ask. What counts as routine depends on the provider (see below). |
| Full Access | Explicitly grant broader file and network access to a saved chat until Gyro quits. Changing the workspace or provider ends the grant. New chats begin with the regular approval preference. |

Approve for Me by provider:

| Provider | What runs without prompts | What still asks |
| --- | --- | --- |
| Codex | Commands and edits in the `workspace-write` sandbox | Edits outside the project ask; commands that leave the sandbox are blocked |
| Claude | Claude's `auto` permission mode | Anything outside auto mode |
| Grok | `auto` mode in the workspace sandbox | Anything Grok escalates |
| Kimi | Kimi's `auto` ACP mode (safe operations) | Anything Kimi escalates |
| Gemini | Edits (`auto_edit`) inside `--sandbox`; Gyro approves Gemini's other tool requests | Nothing native; Gyro tools follow project policy |
| Cursor | Tools inside Cursor's sandbox (`--sandbox enabled`) | Anything that needs to run outside the sandbox |
| Antigravity | Antigravity's `auto` ACP mode inside `--sandbox` (edits and safe commands) | Irreversible actions Antigravity escalates |
| OpenCode | Edits and reads in the project, plus `git status`, `git diff`, `git log`, `ls`, `pwd` | Other shell commands, web fetch and search, and paths outside the project; `.env` files are never read |
| Ollama, DeepSeek, Mistral, OpenRouter, custom | Bounded workspace commands, tasks, tests, terminals, and in-project file edits through Gyro | HTTPS commands, deletes, undo, and Git commits |

On every provider, Approve for Me applies Gyro's own in-project file edits
immediately: replacing a file, replacing text inside one, and the recoverable
path changes that stay inside the project (create, rename, move, duplicate).
Delete, undo, and Git commit still ask. A project deny still blocks the write.
Plan and Council do not apply these edits. Ask for Approval still reviews them.

Under Ask for Approval and Approve for Me, HTTPS commands still need
one-invocation approval. Approve for Me makes one exception:
`git pull --ff-only` of the current branch from its configured remote, and only
to that remote's host. Ask for Approval still asks for that pull. Full Access
runs commands unrestricted with direct network access and no prompt. Other Gyro
tools follow the project's capability policy.

Upgrading from a configuration with global Full Access restores **Ask for
Approval**. The chat grant is held in memory. Queued submissions and recovered
turns re-enter under the regular permissions.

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
**Approve for Me** lets the agent open, search, read, and interact with sites in
Gyro Browser without a site prompt or a saved site grant. A project deny still
blocks the action. **Ask for Approval** uses the project's site permissions.
Standalone web fetch and native app previews keep their own approval checks.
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

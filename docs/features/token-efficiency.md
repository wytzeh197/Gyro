# Token efficiency

Gyro reports what it controls and what it can observe separately. Native CLI
history and internal loops remain provider-owned. API runners own their messages
and Gyro tools. Subscription allowance is not represented as a monetary token
bucket.

## Harness upgrade qualification

The opt-in upgrade gives Gyro tool users precise recovery instructions for
stale edits, running commands, and failed checks. It can also put bounded,
exact checkpoint references into an owned API compaction note or a fresh
Codex or Claude launch when a native thread cannot reopen. Successful native
resumes use the provider thread. Older file and check references require
revalidation.

The existing `stableApiPrefix` switch and the new `toolRecoveryFeedback` and
`checkpointRecovery` switches are independent. All three default to off.
An entry in `efficiency.harnessRoutes`, keyed by provider ID, overrides the
three switches for that route. Removing the entry restores the global
settings. Set each switch to false in the entry to roll back that route.

Run the offline checks and prepare separate specifications for each route.
The preparation command prints the output directory.

```sh
node scripts/check-efficiency-harness.mjs
node scripts/prepare-efficiency-harness.mjs
```

The frozen cohort contains 24 scenarios drawn from six historical Gyro changes
across four source revisions. It includes small edits, paired multi-file
repairs, read-only diagnoses, and interrupted sessions. Offline tests check historical failures,
reference repairs, and incorrect answers. The native interruption cases reopen
the local transcript on purpose. The owned API long-session cases use a
6,144-token harness window to exercise compaction. Both variants receive the
same stress conditions.

Prepared specs have zero execution budgets. After approval, make bounded live
copies with a DeepSeek API key configured, an immutable applicable API tariff,
and pinned Codex and Claude CLI versions and logins for the native runs. Start
with the smoke specs, run the prefix and independent development comparisons,
then set `candidatePolicies` to the options being evaluated on each route.

```sh
node ../Gyro-internal/scripts/simulations/benchmark-efficiency.mjs --spec /path/to/approved-spec.json
node scripts/prepare-efficiency-harness.mjs --result /path/to/deepseek-run --result /path/to/codex-run --result /path/to/claude-run
```

Native reports count submitted turns and observed Gyro tool requests.
Provider-internal generation totals and subscription dollar costs stay
unknown. The coordinated gate requires complete 48-pair cohorts, at least a
five-point gain in verified completion on each route, positive fresh and
resumed results, and positive paired task-resampling intervals. The gain must
also stay positive when removing every scenario that uses any one source
revision. This checks whether the result depends on related cases from a single
revision. The gate also requires no critical or scope regression and at most
10% p95 slowdown.
DeepSeek additionally needs complete priced usage and at least 20% lower API
spend per verified task. Selected checkpoint and prefix behavior must be
observed. The coordinated report records eligibility without changing defaults.

## Focused workspace tool catalog

Set `efficiency.enabled`, `efficiency.experimental`, and
`efficiency.focusedWorkspaceCatalog` to `true` to try the focused catalog on
native-tool Ollama and OpenAI-compatible routes. Gyro initially supplies the
workspace tools and `gyro_tool_catalog` when a normal chat explicitly requests
workspace work.
Catalog discovery expands the schemas for the rest of the turn. If the model
requests an omitted, permitted tool, Gyro defers the action until the model
reissues the call with the full catalog available. Actions later in the same
batch wait too, so they can run in order. The broker reviews each fresh call
under the current approvals.

If an exact-replacement call omits `path`, Gyro can name the file when the user
named it and an earlier read in the same batch confirmed it. On Ollama, a
repeated omission restores the full schemas for the next tool round. If the
user requested a test and the model stops after receiving
the confirmed path, Gyro can use one remaining tool round to offer the full
schemas. The model submits a new edit under the current approvals.

Use the `focused-workspace-catalog` benchmark variant alongside `baseline`.
The `compactToolCatalog` option takes precedence if both controls are enabled.

## Require a test receipt in a benchmark

For a task that asks the agent to run a specific test, add
`requiredVerificationCommands` to its task entry. Each command supplies
`program`, `args`, and an optional workspace-relative `cwd` that defaults to `.`.

```json
"requiredVerificationCommands": [
  { "program": "node", "args": ["--test", "sum.test.mjs"] }
]
```

The task passes only when its independent verifier succeeds and Gyro has a
successful foreground receipt for each declared command. The fixture files and
allowed change paths must have matching contents before and after the command
and at the end of the trial. The report records the independent verdict and the
required command outcomes, including missing or stale evidence. Setup turns and
standalone native comparisons cannot supply these receipts.
Paired comparisons require the same declared verification commands in both trials.

## Provider-path audit and upgrades (2026-11-11)

This audit covers Gyro's six executable adapter families at source and local-test
level. It does not measure a live account's subscription allowance.

| Path | Evidence and boundary |
| --- | --- |
| OpenAI-compatible API, including custom endpoints | Shared host capability dispatch and model-result serializer; bounded tool loops, request usage and cumulative turn usage remain separate. |
| Ollama native tools and JSON compatibility | Same shared result serializer; tool recovery is bounded and local history is explicitly assembled. |
| Codex | Gyro tools enter the desktop broker through MCP. Successful resumes reuse the provider thread; full local history is only for fresh/recovery starts. |
| Claude | Same MCP tool boundary and fresh/resumed distinction. Native tool schemas and provider-owned history remain outside Gyro result compaction. |
| ACP (Grok, Kimi, Gemini) | Gyro MCP tools use the same broker. ACP receives fresh and resumed prompt forms and chooses after determining whether the cursor can reopen. |
| Antigravity | Fresh/resumed prompts avoid replaying history on a successful resume. Its native command stream is not the Gyro terminal-result path. |

Confirmed fixes and checks:

- Terminal replies omit the repeated command and pane presentation fields before
  applying their byte budget. The backing terminal keeps the original snapshot.
  Exit codes, ownership, output revisions and retrieval offsets stay available.
  The long-command regression fixture shrank from 48,374 to 404 serialized bytes;
  that is a synthetic payload measurement, not an overall token-saving estimate.
- Nested terminal logs use recoverable previews on both API and MCP paths.
- Fresh reads retain up to 8 KiB by default. A 6.5 KB source fixture now arrives
  whole through both serializers; a 26 KB fixture still produces a bounded preview.
  This trades a larger first observation for fewer forced recovery calls.
- Explicit reads of saved spill evidence are already paged and now bypass
  re-spilling. Previously an 8.8 KB recovery window lost its middle while its
  offsets still advanced across the omitted bytes. Regression tests reproduce
  that failure and check exact content and offsets through both serializers for
  read, range-read and editor-read capabilities.
- Existing resumed-prompt reduction is preserved. The workspace regression now
  checks its concise path, verified-file and edit-scope guards instead of requiring
  the opening guide verbatim.
- Tool catalog constraints, permission enforcement, bounded retry recovery,
  history handoffs, cache/usage accounting and compaction are covered by the
  existing Rust suites and focused frontend state checks. Experimental catalog,
  repeated-work and API-prefix policies remain opt-in.

These source changes require a rebuilt application. Provider-native tools,
reasoning effort, provider-owned histories and subscription-limit calculations
are not claimed as fixed or measured by this audit. A live before/after comparison
must use the same model, effort, task, account, starting history and cache conditions,
and report task correctness as well as usage.

### Local validation

- Latest full desktop library run: 1,009 passed, 12 ignored.
- Latest full core library run: 1,085 passed, 4 ignored, one failure in
  `project_memory::selection_tests::compact_context_preserves_unicode_and_whole_entries_at_the_budget_boundary`.
  The project-memory files changed concurrently during the audit and were not
  edited by this task. This prevents a clean whole-workspace test claim.
- An earlier ACP two-second timing assertion failed under full concurrency and
  passed in isolation; it passed in the later four-thread core run.
- Standalone CLI: `cargo check -p gyro-cli` passed.
- Five focused Node checks passed: turn tokens, context compaction, usage ledger,
  live model context (11 providers / 40 model entries), and chat-history efficiency.
- Rust formatting and scoped Git whitespace checks passed.
- No live provider generations or subscription-allowance benchmark were run.
  No running application was replaced.

## Current behavior

Usage Limits contains an Efficiency group. Numeric attribution and immutable API
price snapshots are available without generation calls. Routine and Deep are
explicit profiles and apply only when the model supports the selected effort
and no effort was already supplied. Standard preserves current behavior.
Parallel agents require an explicit task request or the explicit setting;
reasoning effort alone no longer authorizes delegation. Explicit opt-outs win.

Experimental context policies are **off by default** until the paired pilot
qualifies them. Turning off Context efficiency disables those policies. Internal
summary isolation has its own rollback, described below. Existing usage guards,
approval policy, token-budget meanings, and the auto-compaction threshold remain
independent.

The experimental compact tool catalog is independently off by default. On
owned API and local-model requests it keeps common tools directly callable and
exposes the remaining tools through the catalog and its dispatcher. The
dispatcher validates the selected tool and its full argument schema and uses
the same capability broker and approval policy. This switch does not change
native CLI tool catalogs; `compactCliCatalog` below is the separate switch for
them. On Ollama, a compact reply containing only a printed tool call can trigger
one retry with the full catalog. Native tool calls still drive execution.
Compare discovery, retries and cache behavior before enabling it.

- Structured evidence parses Cargo tests/compiler JSON, Node TAP, TypeScript
  diagnostics, and ESLint JSON. Exact failures and exit codes are preserved;
  partial or unrecognized output retains the raw paged view. Earlier output IDs
  identify individual executions; eviction and source truncation stay visible.
- Direct OpenAI-compatible requests can separate vetted stable instructions from
  changing context and order tool definitions consistently. Untrusted source,
  history, user messages, and task records remain outside the system prompt.
  Cache options are confined to the official OpenAI endpoint, based on the
  [documented Chat Completions controls](https://developers.openai.com/api/docs/guides/prompt-caching).
  On GPT-5.6 and later, an opening request marks the instruction text and leaves
  the user message out of the cache write, because those models bill a cache
  write at 1.25× input. A tool round keeps that same instruction marker and
  uses implicit caching so the appended transcript can be read back. The
  instruction text itself is unchanged. OpenRouter's `anthropic/` routes get the
  [documented automatic cache marker](https://openrouter.ai/docs/guides/best-practices/prompt-caching).
  That marker has only offline test coverage so far; it has not been sent to a
  live OpenRouter route, and a rejected marker would fail the request.
  Generic gateways are never assumed to support them. Native histories are not
  rewritten. Claude CLI launches set `FORCE_PROMPT_CACHING_5M=1`, because the
  default one-hour cache write costs 2x input against 1.25x for five minutes.
  The cache-assembly experiment also retains tool definitions when a tool-round
  limit requests a final checkpoint, using `tool_choice: "none"` on documented
  OpenAI and DeepSeek HTTPS routes. Execution remains disabled by the local
  round guard. Other endpoints keep omitting tools; this adds no probe or model
  call. Compare actual cache usage and total cost before promoting the policy.
- Task checkpoints preserve exact user-message provenance, the latest agent
  response, objective, live plan, file hashes, observed outcomes, and separately
  labeled agent assertions. They use versioned JSONL events and a rebuildable
  SQLite index. In-flight evidence accumulates locally; checkpoints persist at
  completed/stopped turns, compaction, and explicit checkpoint updates.
- `gyro_task_checkpoint` reads/updates assertions and pages exact retained chat
  history. `gyro_workspace_outline` ranks bounded file outlines using explicit
  paths, observed search and symbol signals, references, and test paths. Normal
  search, range reads, and language-server tools expand the evidence. File and
  buffer identities are revalidated; older summaries are not authoritative.
- OpenAI-compatible and Ollama runners, for every model id they serve, replace
  a tool result older than the newest exchange once it is at least 2 KB.
  Catalog pages stay, because dropping a schema makes the next call load it
  again. The live request keeps the call id, status, summary, and file or
  window identity, and points at the spilled copy instead of asking for the
  same read again. Pixels
  from an earlier screenshot are dropped; the newest image and the user's
  attachments stay. The transcript is unchanged. Auto-compact remains the
  window backstop. Resumed Codex, Claude, and ACP threads keep their own
  history and their own compaction.
- Before a new OpenAI-compatible or Ollama turn, a high reading from the last
  request can include temporary tool results. Gyro keeps the bounded transcript
  intact when it fits within the retained tail budget and stays below the
  compaction threshold at a conservative estimate of one token per character.
  Explicit `/compact` requests and compaction within a tool loop still run.
- Duplicate reads fold only inside the newest exchange. A later read no longer
  rewrites a message that was already sent, because that rewrite misses the
  provider's cached prefix for everything after it. If a spill fails, the older
  full copy stays in the request.
- `/compact` reports what it actually did. A resumed Codex thread compacts
  inside its own session, which is a model summary of the earlier conversation.
  Every other provider is rewritten locally: the checkpoint either keeps the
  history whole because nothing needed dropping, or replaces the middle turns
  with a one-line digest each. The activity row and the transcript card say
  "condensed" or "kept" for those, never "summarized".
- Three consecutive identical Gyro tool calls with unchanged state/results
  produce a correction notice. Six pause the turn with a checkpoint. Polling and
  waits are exempt; native internal loops are not claimed as visible.
- Phase routes target enabled, configured models. Applying a route is an explicit
  user action while the chat is idle. Current effort must be supported by the
  target. A checkpoint transfers state, stale target bindings are cleared while unchanged native sessions continue, and
  escalation is limited to once per task. There is no background model switching.

The context popover exposes numeric context categories, coverage, estimated API
cost, task receipt totals, and checkpoint details. Unknown usage/prices remain
unknown. Completion and independently verified success are different states.
Gyro bundles list rates for the API-billed providers it configures, so a
metered call has a number before anyone opens Settings; snapshots stay
immutable, a user snapshot with a later effective date wins, and selection
matches provider and model ids after trimming casing and a `custom:`/`models/`
prefix. Corrections use the original snapshot with corrected counts.
Reasoning is an output subset; cache reads/writes are input subsets.

Spend is reported per window from the snapshot stored with each call: the chat's
usage meter shows this chat and the provider's rolling 30 days, and the Settings
usage panel adds spend to the measured windows. A call with no snapshot — every
subscription call, and any metered call Gyro could not cover — is counted as
unpriced instead of being costed at zero, and a provider that bills through a
plan never shows dollars at all.

Owned-runner receipts include bounded generation-attempt and validated tool-request
class counts; a request may be denied or stopped before execution. These counts
do not retain arguments, paths, or result text. Native providers' internal
model and tool loops are unavailable to this accounting. Version 2 retirement
accounting records bytes newly removed by a request rewrite once, not tokens,
replay savings, or money. Earlier receipts and native paths remain unknown, not
zero; mixed-task aggregates report partial coverage. Token budgets act on
observed usage, may overshoot while a request is in flight, and are not invoice
or hard currency limits.

## Standalone token-efficiency controls (2026-11-08)

Internal change summaries, context summaries and title repairs receive only their
purpose-specific instructions and input. `fullContextInternalRequests: true`
restores their preceding full-chat behavior. Ordinary chat context is preserved.

The following controls keep the selected model and reasoning effort:

- `freshReadInlineBytes`: zero now selects an 8 KiB inline window for fresh
  workspace reads. An explicit read budget of up to 16 KiB keeps that fresh
  page contiguous when using the default policy. A positive
  `freshReadInlineBytes` value sets the inline window within 4–16 KiB. With Context
  efficiency disabled, the legacy ~2.2 KB preview remains. Search and command
  output retain their existing limits. Spill persistence and recovery remain
  required before text is omitted.
- `repeatedWorkDetection`: runs repeated-work detection without enabling the
  other experimental policies. Existing wait/poll exemptions still apply.
- `stableApiPrefix`: native-tool OpenAI-compatible and Ollama requests retire older
  evidence at bounded checkpoints rather than every generation. Checkpoints
  occur after eight preparations, 64 KiB of request growth, or a change to the
  previous request's prefix. Sustained context pressure keeps one stable model
  advisory while the live meter continues to report exact counts. Qualification
  uses `confirmedPrefixReuses`, which requires two completed requests with the
  same preceding messages and tool settings. Provider-reported cache reads are
  measured separately. The switch applies to the owned API loop. HTTPS routes
  with a documented prompt cache do this without the switch, because rewriting
  an earlier tool result makes the provider miss the cache and bill the whole
  transcript again. The model still sees that evidence. Ollama, unknown
  gateways, and a harness route with `stableApiPrefix: false` keep the
  per-round retirement. Context efficiency has to be enabled, which it is by default.

These controls require `enabled`. Repeated-work detection and the manual stable
API prefix switch remain opt-in. The fresh-read
default was increased on 2026-11-11 to avoid fragmenting ordinary source reads;
this is a bounded payload policy, not a measured provider-cost reduction.
Existing nonzero read-window overrides are preserved. Zero stays omitted from
saved configuration, preserving compatibility with older builds.

The paired harness includes `fresh-read-4k`, `fresh-read-8k`, `fresh-read-16k`,
`repeated-work` and `stable-api-prefix`. Read-size and prefix variants are
measured separately from `combined`. Summary isolation stays identical across
variants: these fixtures do not invoke background change summaries. Its prompt
reduction is checked with request-capture tests, rather than an unexercised live
variant.

Each CLI-launched pilot writes `run-manifest.json` beside its results: checkout
revision, tracked/untracked build-input hashes, spec and executable hashes, and
runtime versions. A build-input change during the build stops the run before
any generations. `--skip-build` explicitly records unverified build provenance.
The task fixtures retain their own immutable snapshots. A report passing its
quality gate still requires review before defaults change.

## Stable-context comparison preparation (2026-11-15)

`node scripts/prepare-efficiency-prefix-pilot.mjs` creates reviewable smoke and
paired specs in a new temporary directory, plus a hashed preparation manifest.
It uses the existing frozen repository fixtures. `--output NEW_DIRECTORY`
chooses a destination and refuses an existing directory. Preparation makes no
model calls and leaves providers/prices empty and execution budgets at zero;
the real benchmark entry point rejects these templates until configured.

The smoke spec is two task runs: one retry-repair task, one repetition, fresh
sessions, baseline versus `stable-api-prefix`. It checks integration and receipts,
not savings or whether enough tool rounds occurred to exercise retention. The
paired spec uses all three frozen repository tasks, three repetitions and both
session conditions: 36 task runs and 114 user prompts per selected provider.
Those counts exclude tool-loop generations and retries and are not call budgets.
Select an owned API route with native tool support; this policy does not apply
to native CLI providers, Ollama or the JSON compatibility path.

Reports now include paired correctness outcomes, a fixed failure breakdown, and
provider-reported input, uncached input, cache read/write, output and reasoning
totals. Failed attempts remain included. Incomplete cohorts do not receive a
success-rate delta. Unknown token buckets remain unknown; JSON reports also
include observed subtotals and known-run coverage. Cache tokens are subsets of
input and reasoning is a subset of output, so neither is counted twice. These
diagnostics do not change the existing qualification gates or establish a
statistically significant quality improvement.

`pnpm test:efficiency-pilot` includes diagnostics and preparation regression checks.
No runtime efficiency default changed as part of this reporting work.

## Pilot and quality gate

`docs/performance/efficiency-pilot.json` contains forty synthetic task fixtures:
eight each for routine edits, unfamiliar-code fixes, multi-file features,
debugging, and longer sessions. Each has a source snapshot, exact instructions,
allowed change paths, an independent verifier, and a reference solution kept
outside the agent's workspace. These are a pilot foundation, not a substitute
for production task evaluation.

Run the offline fixture and report checks:

```sh
node scripts/check-efficiency-pilot.mjs
```

For live evaluation, copy the pilot manifest, choose provider/model/effort values,
and set positive `executionBudget.maxCalls` and `maxObservedTokens`. API providers
also require immutable prices and a positive `maxCostMicros`. Per-turn ceilings
are held constant across variants (`maxTokensPerTurn`, default 20,000); a run
without enough remaining budget is recorded as a budget stop. The template has
zero limits and no providers, so it cannot accidentally start generations.
The template includes `compact-tool-catalog`, `tight-evidence`, `batch-reads` and
`compact-cli-catalog` variants; `combined` does not turn on the last three, so
each is measured on its own first. A separate, explicitly
configured spec can opt into `routine-profile` with provider effort left empty;
that comparison requires recorded Gyro-requested low effort for the variant
and null/default effort for the baseline. A requested effort does not establish
that a provider honored it.

```sh
node ../Gyro-internal/scripts/simulations/benchmark-efficiency.mjs --spec /absolute/path/to/bounded-spec.json
```

The harness runs isolated stores/workspaces, three paired repetitions per
variant by default, and reverses variant order on alternating repetitions. It
counts setup turns, failed attempts, retries, and supporting calls. Fresh/resumed
session conditions are distinct from observed cache reads; neither establishes a
controlled cold/warm cache. Unknown spend stops further generations. Observed
limits can be exceeded by an in-flight request; provider-side caps are required
for a hard monetary ceiling.

Optional native comparators require reviewed provider CLI argv and an explicit
equivalence description. Multi-turn native comparisons are not inferred; missing
native usage is reported separately and stops additional spending.

JSON and Markdown reports retain failed attempts, unavailable providers, budget
stops, correctness, cache coverage, costs, and p95 time. They qualify an API
variant only with a complete paired cohort, no observed verified-task regression,
at most 10% p95 slowdown, and at least 20% lower cost per verified task. Unknown
cost cannot qualify a savings claim. The gate also requires the exact configured
cohort, complete provider receipts, comparable requested effort, bounded retries,
and a single immutable price snapshot. Reports do not automatically promote
settings or establish production-wide quality equivalence.

Numeric timing traces also record local checkpoint, parser, request-assembly,
retrieval, progress, and cache-control overhead when diagnostics are enabled.
Total task time includes optimization overhead.

No live pilot, production savings claim, model training, learned compression,
or inference-hosting service is included in the offline implementation. Learned
retrieval/compression remain candidates after simpler policies demonstrate value.

## Evidence recovery and catalog continuity (2026-10-31)

Two additional independent experimental switches default to false:
`recoverableEvidence` stores the complete omitted result data as historical JSON,
including nested output and every stream; `retainToolCatalog` carries deduplicated
discovered schemas across whole-exchange compaction. Both require Context
efficiency and Efficiency experiments. Existing model and effort choices remain
unchanged. The paired harness includes `recoverable-evidence` and
`catalog-retention` variants before `combined`; no default promotion is automatic.

Evidence replacement checks persistence first. Failure keeps the original data.
Existing retirement also retains a complete JSON copy behind its preview, rather
than losing secondary fields or suggesting that a mutation be repeated. Copies
may be evicted; the reader reports absence explicitly. Spill results identify
historical evidence, and callers must revalidate live state before editing.
Concurrent writes use independent temporary files before atomic replacement.
Retired text previews use a field address into that same snapshot. Read the
address quoted in the preview for text offsets, or use the `spill` address to
page through the complete JSON result.

Retained schemas use the existing 128 KiB capability-result ceiling, including
appendix framing. In compact-tool mode, overflow or discovery failure restores
the normal catalog and direct-call guidance for the rest of the turn. The schema
appendix never splits a tool call/result pair. JSON compatibility mode continues
to use its existing paged discovery protocol; it cannot switch to native tools
when the model does not support them.

Experimental repeated-work detection recognizes unchanged sequences of one to
four calls. It gives a correction after three complete repetitions and pauses
after six; a two-call loop therefore warns after six calls and pauses after
twelve. Arguments, workspace state and outcomes must match at every position.
The detector retains at most 24 fingerprints and does not count the rotating
phases of the same loop as new corrections. Exact terminal wait/read, workspace
output-read and agent wait/report capabilities clear the history; changed
arguments, state or outcomes break the matching sequence. A resumed turn starts
a fresh detector. No length-based task cutoff or extra model call is added.

Owned receipts expose numeric `efficiencyEvents`: catalog discoveries,
rediscoveries after compaction, catalog fallbacks, spill recoveries/failures, and
repeated-call notices/pauses. A recovery counts one paged read, not a whole file.
Task totals include coverage, and benchmark records carry cumulative task event
counts. No arguments, paths, schema text or result text are retained in these
counters. Legacy/native counts remain unavailable rather than invented zeros.

## Provider cost experiments (2026-11-02)

Three more independent switches default to false and need Context efficiency and
Efficiency experiments. A switch that is off is not written to the config, because
`deny_unknown_fields` makes an older build reject the key. Turning one on writes
it, so an older build sharing that config then refuses to load it.

- `tightEvidence` applies to OpenAI-compatible and Ollama runners. It drops the
  preview from a retired tool result and keeps its identity, window, failure state
  and a pointer to the complete spilled copy. A failed spill keeps the original.
  Offline simulation shows no loss at any tested result size, where today's
  preview loses money on 3-5 KB results on cached routes. The simulation assumes
  no extra re-reads, which only a live run can check.
- `batchReads` adds system guidance on the same runners to send independent known
  reads together. It does not apply in compatibility mode or Council. Existing
  guidance already asks for batching and DeepSeek still measured 1.39 calls per
  generation, so wording may not change behavior.
- `compactCliCatalog` serves the short tool list and the `gyro_tool_invoke`
  dispatcher to Claude, Codex, xAI and Kimi chat runs. In the Normal list that is
  47.6 KB reduced to 14.6 KB. Gemini, Cursor and OpenCode keep the full list until
  their approval handling has been read, and Antigravity has no Gyro tools. Panes
  keep the full list. Older prompt text can still name a tool directly, and the
  CLI refuses that name in this mode, so the model recovers through the guidance.
  ACP rows may show the CLI's own title for a dispatched call. Discovery adds
  rounds, so short turns that need deferred tools can cost more.

Live evaluation remains pending. Before a paid pilot, supply immutable prices and
explicit finite spending limits. Run the unchanged model/effort paired cohorts,
then add frozen repository tasks for an unfamiliar bug, a multi-file change with
verification, and a long session that forces evidence recovery and compaction.
Use exact snapshot IDs, independent verifiers, the same permissions, and three
paired repetitions. Include failed work and recovery calls. The existing 20%
cost-per-verified-task and 10% p95 latency gates remain in force; passing fixture
checks or reducing schema bytes does not establish live savings.

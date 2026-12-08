# Model output performance plan

**Branch:** `perf/model-output-performance`
**Boundary:** provider event to rendered activity (`docs/performance-contract.md`)
**Baseline entry:** `docs/performance/2026-12-04-chat-stream-fidelity/`
**Priority:** quality of outcome. A faster answer that dropped, duplicated or
reordered text is a worse answer.

## What the current instrument says

`pnpm test:chat-stream-fidelity` (offline, virtual clock, real ordering code):

| scenario    | drops | dupes | gaps | lost chars | max hold | median hold |
| ----------- | ----- | ----- | ---- | ---------- | -------- | ----------- |
| dense text  | 1%    | 1%    | 8    | 48/48      | 54ms     | 30ms        |
| tool-sparse | 1%    | 1%    | 1    | 6/6        | 500ms    | 500ms       |
| mixed turns | 2%    | 1%    | 9    | 54/54      | 135ms    | 75ms        |
| clean       | 0%    | 1%    | 0    | 0/0        | 0ms      | 0ms         |

`lost chars` are the text of frames that were dropped and never re-sent; text that
did arrive was neither lost, duplicated nor reordered. The number that matters for
*performance* is `max hold`: a missing sequence freezes the visible transcript for
up to `PROVIDER_STREAM_GAP_WAIT_MS` (500ms, `provider-stream-events.ts:18`) before
the gap is flushed.

## Fixed on this branch

1. **Block mark without text** — `upsertStreamingAssistantEvent` recorded a
   timeline segment and a reorder for a delta the capped message never took.
2. **Surrogate split at the cap** — `truncateChatResponse` cut a UTF-16 pair,
   painting a replacement glyph where the answer was truncated.
3. **Unregistered guard** — `check-provider-stream-fidelity.mjs` was missing from
   `scripts/verification-map.json`, so `check-guard-registry.mjs` failed; both
   `test:launch-regressions` and `test:reliability` run that guard, so `pnpm test`
   failed outright. Registered as `behavioral`.
4. **Stale duplicate files** — thirteen `* 2.rs` / `* 2.ts` / `* 2.tsx` Finder
   copies of already-newer sources were sitting untracked in `apps/`, `crates/` and
   `packages/ui/`; removed.

## Known issues, not fixed here

- `scripts/check-workbench-ui.mjs` reports 10 failures in this checkout (menu-bar
  popover rows, shared shell surfaces, stream version-drift contract,
  expired-sign-in resend, provider connect, slash-command compaction, permission
  modes, approval questions, composer context usage). They are pre-existing: the
  assertions look for symbols such as `stream_contract_failure` and
  `STREAM_CONTRACT_MARKER` that exist nowhere in this tree, and none of them
  touch the provider-event path changed here.
- `pnpm` is unusable offline in this environment (corepack wants to fetch 11.7.0)
  and `react-dom` is not installed, so `pnpm check`, `pnpm test` and
  `check-chat-hardening.mjs` could not run end to end. The changed module was
  typechecked in isolation with a scoped `tsc --noEmit`: no errors in the file.

## Plan

### Phase 1 — prove the boundary is not regressing (now)

- Keep the fidelity guard in CI reachability (`test:reliability`, already wired)
  and keep it green.
- Run the full `pnpm check` / `pnpm test` in a networked environment; triage the 10
  workbench-ui failures there, separately from this branch.

**Exit:** `check-guard-registry`, ordering, native-retry and fidelity guards pass in
CI; no new workbench-ui failure versus `scripts/workbench-smoke-baseline.json`.

### Phase 2 — cut the 500ms gap freeze (highest user-visible win)

One dropped frame costs a full 500ms of frozen text in sparse streams, because the
wait is a single constant regardless of what the gap interrupts.

- Measure first: add "gap immediately before a tool activity" and "gap inside a
  word" scenarios to the harness, so a shorter wait can be judged against the cost
  of a mis-ordered flush.
- Then, if the data supports it, make the wait adaptive (short when the sequence
  is contiguous-adjacent, longer when a tool boundary is in flight), keeping the
  invariant that text is never reordered.

**Exit:** `max hold` on tool-sparse drops well below 500ms with zero order
violations, plus a new before/after entry under `docs/performance/`.

### Phase 3 — measure the neighbouring boundaries that decide "the model feels fast"

The contract lists boundaries the chat path can move without touching a provider:
send to visible provider activity, rendered activity, and restart/resume.

- Send to first visible activity: reuse the virtual-clock harness on the
  optimistic-event path so submit-to-first-paint is a number, not an assumption.
- Per-turn context overhead: `scripts/check-composer-context-usage.mjs` already
  asserts the surface; measure what a turn adds rather than asserting it exists.

**Exit:** two more `docs/performance/` entries, each with a measured before/after
under the same boundary discipline as the fidelity entry.

### Phase 4 — keep it honest

- Every claim added to `docs/performance/` states what was not measured (live
  provider turn, release build, real IPC drop rate).
- Re-run the fidelity harness whenever `provider-stream-events.ts` or
  `provider-stream-dispatcher.ts` changes; it is cheap and offline.

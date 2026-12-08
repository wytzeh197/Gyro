# Model output fidelity at the provider-event boundary

**Boundary** — _Provider event to rendered activity: latency, duplicates, and
missing sequence gaps_ (`docs/performance-contract.md`).

**Branch priority** — quality of outcome. The transport deliberately trades a
lost IPC frame for liveness; the ordering layer already documents that choice.
What it did not have was an instrument: nothing recorded what the trade costs,
and two paths altered text the client had already received. Both are fixed here,
and the cost is now a measured number instead of a comment.

This is an offline boundary measurement. No live provider turn was run for this
entry; the harness drives the real ordering, gap-flush, and delta-application
code from `apps/desktop/src/provider-stream-events.ts` and the real timer logic
from `provider-stream-dispatcher.ts` on a virtual clock, so the run is
reproducible and free.

## The instrument

`scripts/check-provider-stream-fidelity.mjs` (`pnpm test:chat-stream-fidelity`).

For each scenario it schedules a provider stream, drops a seeded fraction of
frames the way a lost IPC message would, replays duplicates of another seeded
fraction, and pushes everything through `createProviderStreamDispatcher` — the
same object the app uses, so the 500 ms gap timer and the pending-buffer bound
are exercised rather than modelled. Delivered deltas are then folded with
`applyProviderChatStreamDeltas`, and the rendered message is compared with the
text that was actually delivered.

It asserts what must never happen:

- a frame is never rendered twice (duplicates are dropped by sequence),
- delivered frames are never rendered out of order,
- no text that arrived is lost: `lostChars` always equals the characters of the
  frames that never arrived, never more,
- a held frame never paints later than the configured gap wait,
- with no drops, the rendered message equals the sent message exactly.

## Measured

Run on 2026-12-04, checkout `798c1ab` (branch `perf/model-output-performance`),
Node 24.11.0, deterministic seeds.

| Scenario    | Drops | Dupes | Gaps | Lost chars | Max hold | Median hold |
| ----------- | ----- | ----- | ---- | ---------- | -------- | ----------- |
| dense text  | 1%    | 1%    | 8    | 48 of 48   | 54 ms    | 30 ms       |
| tool-sparse | 1%    | 1%    | 1    | 6 of 6     | 500 ms   | 500 ms      |
| mixed turns | 2%    | 1%    | 9    | 54 of 54   | 135 ms   | 75 ms       |
| clean       | 0%    | 1%    | 0    | 0 of 0     | 0 ms     | 0 ms        |

Raw run: [`measurements.json`](measurements.json).

Two things this settles:

1. **Duplicates and coalescing are already sound.** 1–2% duplicated frames
   rendered zero duplicate text in every scenario, and the clean run reproduces
   the sent text character for character.
2. **Loss is bounded by the frame, not amplified.** In every scenario the
   characters missing from the rendered answer are exactly the characters of the
   frames that never arrived. The ordering layer does not drop a neighbour while
   recovering a gap.

What it also shows is the shape of the remaining stall: a dense stream recovers a
lost frame in 30–54 ms, while a tool-sparse turn pays the full 500 ms — the rail
sits still while the backend keeps working. That is the next candidate, not part
of this change.

## Fixed

Both defects produced wrong output from data the client already had.

**A cap cut could split a character.** `truncateChatResponse` sliced at
`MAX_CHAT_RESPONSE_CHARS` UTF-16 units, so a cut landing between the halves of a
surrogate pair left a lone high surrogate in the message and the rail drew a
replacement glyph where the answer was cut. The cut now backs off one unit when
it would land inside a pair, so the message ends on a whole character.

**A block mark could claim text that was never appended.** Once a message reached
the response cap, `appendChatResponseDelta` correctly stopped accepting text —
but `upsertStreamingAssistantEvent` still recorded a segment at the offset after
the block separator, and moved the event behind the activity it "trailed". The
payload then described a block the message did not contain, so the timeline
sliced text at an offset past the end, and every later delta was measured
against a seam nothing landed at. The block is now recorded only when its text
actually landed. Normal blocks are unchanged: on a message under the cap the
appended text always differs, so `blockOpened` equals `startsBlock`.

## Verification

```sh
node --experimental-strip-types scripts/check-provider-stream-fidelity.mjs
node --experimental-strip-types scripts/check-provider-stream-ordering.mjs
pnpm test:chat-stream-fidelity
pnpm --filter @gyro-dev/desktop typecheck
```

## Not claimed

Nothing here was measured on a live provider turn or in a release build. The
scenarios are shaped to the observed event rhythm (dense token deltas, sparse
tool turns, mixed), not sampled from a recording, so the absolute hold times are
a model of the timer, not of a specific vendor. The frame-drop behaviour of a
real Tauri IPC channel is not measured by this harness; it is injected.

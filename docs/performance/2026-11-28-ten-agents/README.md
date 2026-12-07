# Gyro desktop performance on 28 November 2026

Measured on an Apple M1 Mac with 8 GiB of unified memory running macOS 27.2.1. The original desktop admitted four provider turns. The ten-chat baseline uses the source from the working checkout at the start of the task with only that limit raised to ten. The candidate includes the performance changes. Both used production-built frontend bundles, debug Rust desktop binaries and the default resource-stage configuration. Binary and frontend hashes are in the comparison files.

## Ten agents streaming

| Measurement | Before | After | Change |
| --- | ---: | ---: | ---: |
| App CPU, 100% equals one core | 79.5% | 58.1% | -26.9% |
| GPU time in the sample | 210 ms | 184 ms | -12.3% |
| Median physical footprint | 454 MiB | 425 MiB | -6.4% |
| Peak sampled physical footprint | 539 MiB | 524 MiB | -2.7% |
| First visible reply after the fixture sends text | 116 ms | 26 ms | -77.6% |
| Frame interval, p95 | 24.5 ms | 21.0 ms | -14.3% |
| Composer input to presentation opportunity, p95 | 32.5 ms | 31.0 ms | -4.6% |

8 windows, 80 completed turns, 38,880 verified reply chunks and 568 measured composer edits. Every scoring window had ten overlapping native HTTP streams, ten working sidebar indicators, and one selected transcript. Continuous sidebar rotations fell from ten to one. The largest single footprint sample across all windows was 561 → 531 MiB. Host memory pressure at the recorded sampling boundaries was normal. The ten-agent series recorded 0 focus interruptions.

CPU, GPU time, median RAM, first-reply latency and p95 frame interval improved in each of the four pairs. Peak RAM rose from 492 to 522 MiB in the first pair. Typing p95 improved in two pairs and tied in two. The slowest individual edit rose from 35 to 54 ms in one pair, while the slowest edit across the whole series fell from 69 to 54 ms.

## One agent streaming

| Measurement | Before | After | Change |
| --- | ---: | ---: | ---: |
| App CPU, 100% equals one core | 56.4% | 35.9% | -36.3% |
| GPU time in the sample | 170 ms | 143 ms | -15.9% |
| Median physical footprint | 378 MiB | 354 MiB | -6.2% |
| Peak sampled physical footprint | 405 MiB | 384 MiB | -5.2% |
| First visible reply after the fixture sends text | 118 ms | 111 ms | -5.7% |
| Frame interval, p95 | 22.0 ms | 20.0 ms | -9.1% |
| Composer input to presentation opportunity, p95 | 33.0 ms | 30.0 ms | -9.1% |

2 windows, 2 completed turns, 972 verified reply chunks and 142 measured composer edits. The largest single footprint sample was 405 → 384 MiB. These numbers come from one complete matched pair and are directional. Host memory pressure changed from normal to warning during the baseline window and stayed normal during the optimized window. The harness discarded 3 single-chat attempts after focus interruptions. The second pair had a successful optimized window, but its baseline retry timed out without a completion receipt. The unpaired window and earlier incomplete series are excluded from the table.

## How the native measurement works

The harness opens a fresh incognito Gyro window with its own SQLite store and Git project. It seeds 80 messages in the selected conversation, starts every turn through the workbench Send button and uses Gyro’s Ollama runner against a loopback server. The server waits until every agent has connected, then delivers the same numbered chunks at 35 ms intervals per chat. Every completed reply must match every chunk in order in the native session store. The separate server generates text deterministically, so the resource numbers cover Gyro and its helpers and exclude model inference, network speed and hosted provider capacity.

Each pair reverses the previous pair’s order. The resource sampler starts while all responses are streaming. It samples at 250 ms intervals for 12 seconds in the ten-agent test and 12 seconds in the single-agent test. CPU uses process-responsibility deltas. Memory is the sum of the macOS physical-footprint counters for Gyro and attributed helpers, including WebKit. GPU time comes from the app’s macOS resource coalition. The system can bill display composition separately to WindowServer. Short-lived helpers can fall between samples.

The tables use the median of the per-window values. Peak memory is the median of the window maxima. First visible reply is the interval from the first write for the selected chat to a WebKit frame following an on-screen glyph-range check. Typing measures a text insertion in the focused composer through two animation frames. Frame intervals come from consecutive animation-frame callbacks. These are presentation timing proxies. The first-reply measurement begins after model output exists and excludes model generation time.

## Implementation changes

- The desktop now admits ten concurrent provider turns. Existing per-chat reservations still prevent starting a second turn in the same chat.
- The selected chat can display its first concurrent reply chunk immediately. Background streams batch independently. Settled messages reuse their rendered content and the workbench shares one native stream subscription for chat and model context.
- The sidebar keeps every running chat marked and continuously animates the selected one. Menu previews use a bounded text excerpt. The full reply stays in the transcript.
- Native requests share immutable workspace context, the Codex runner avoids copying each JSON frame, and the heartbeat thread wakes when due or when the turn ends.

## Other workloads

- Six paired optimized Rust runs of ten simultaneous Codex provider turns reduced median runner CPU time from 416.75 to 344.45 ms, elapsed time from 322.21 to 306.34 ms and peak runner RSS from 16.13 to 15.41 MiB. Each turn exchanged 5,251 protocol frames with a local provider stand-in. [Runner results](native-runner-results.json)
- A ten-chat frontend replay reduced median JavaScript CPU time for 240 sidebar and menu updates from 173.1 to 27.5 ms. Menu submissions fell from 240 to 8. In a separate 4,000-event replay, retained JavaScript history heap fell from 2.88 to 1.02 MiB after garbage collection. [Replay results](frontend-replay.json)
- Sharing an immutable editor snapshot across request copies saved 4.64 MiB of live allocations in a ten-request fixture. A representative native 15-byte text delta shrank from 572 to 343 serialized bytes. [Allocation and serialization fixtures](native-runner-results.json)

## Verification

The production frontend build, desktop TypeScript check, native debug build, release-profile compile check and workbench smoke passed. Native tests covered shared context, stream serialization and provider admission including the app-wide ceiling, slot renewal, cancellation and cleanup. Focused frontend tests covered stream ordering, model context, approvals, questions and menu state. Four rendered streaming fixtures produced byte-for-byte identical geometry reports before and after. The existing layout contract flags the same ten composer-width, alignment and corner-radius expectations in both builds.

## Reproduction and evidence

The native test requires an available foreground macOS desktop and local port 1420. Build each checkout with `cargo build -p gyro-desktop --bin gyro-desktop` and `pnpm --filter @gyro-dev/desktop build`, then run this command from the candidate checkout. The baseline must admit the requested number of agents.

```sh
python3 scripts/benchmark-mac-concurrent.py --label cap-only \
  --dist /path/to/baseline/apps/desktop/dist --binary /path/to/baseline/target/debug/gyro-desktop \
  --compare-dist apps/desktop/dist --compare-binary target/debug/gyro-desktop \
  --agents 10 --rounds 4 --seconds 12
```

Use `--agents 1 --rounds 2 --seconds 12` for the single-chat comparison. The frontend-only workload runs with `node --expose-gc scripts/benchmark-chat-updates.mjs`. The Rust runner comparison accepts two source trees via `native-runner.py --before PATH --after PATH`.

[Ten-agent summaries](native-ten-comparison.json) · [Ten-agent raw samples](native-ten-samples.json.gz) · [Single-agent summaries](native-one-comparison.json) · [Single-agent raw samples](native-one-samples.json.gz)

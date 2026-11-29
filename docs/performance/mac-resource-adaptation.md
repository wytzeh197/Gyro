# Adaptive Mac resource use

The desktop app reads physical memory and active processor count once when a stage is enabled. A process-wide macOS observer publishes changes in memory pressure, Low Power Mode, and thermal state to the main webview. The snapshot and scheduling decisions stay on the device.

## Local comparison

Launch the same Gyro binary with `GYRO_MAC_OPTIMIZATIONS` set to a comma-separated selection of `workspace`, `render`, `memory`, and `energy`. Use `all` to exercise their interaction. An empty value selects the baseline. Release defaults are empty until the hardware gates below pass.

| Stage | Behavior |
| --- | --- |
| Workspace | At most two routine root reads on Macs with up to 8 GiB and four above that, bounded by processor count. Memory pressure or serious thermal state reduces the limit to one. A selected-root refresh can bypass this limit. |
| Render | At normal memory pressure, the visible turn receives its first text immediately. After a frame delay above 50 ms, subsequent chat text batches at 160 ms and terminal writes can accumulate for 80 ms. New output uses standard scheduling at warning, critical or unknown pressure. |
| Memory | At warning pressure, remove the oldest half of eligible Git and branch snapshots. At critical pressure, remove all eligible entries. Open workspace roots stay protected. Hidden, settled transcript views can discard their derived turn indexes. |
| Energy | Reuse one timer for routine work. In Low Power Mode or serious thermal state, double optional intervals and align deadlines. Fallback file polling and language diagnostics keep their original visible deadlines. Hidden windows suspend these routine timers. |

Resource limits tighten on notification. Each signal returns to a less restrictive state after 30 stable seconds. Rendering samples the next frame while output is active and makes no periodic idle measurements.

## Release gates

Run `node scripts/check-mac-resources.mjs` for deterministic replay of workspace, streaming, cache and timer decisions. The output reports simultaneous reads, UI update batches, serialized bytes in a fixture cache and timer callbacks. The native Git eviction test exercises access order and protection of open roots.

For each stage, compare the same build with an empty stage selection and with that stage alone. Use one 8 GiB Mac and one higher-memory Mac. Replay the same multi-root workspace, large diff, terminal output and chat events in both configurations. Include a focused and a hidden window, a watcher failure, and a return to the active workspace.

| Measurement | Acceptance |
| --- | --- |
| Peak concurrent routine reads across 12 roots | At least 25% lower |
| Paints during a backlogged stream | At least 20% fewer, with identical output and event order |
| Retained inactive cache bytes under memory pressure | At least 20% lower |
| Idle macOS wakeups in Low Power Mode | At least 20% fewer |
| p95 typing latency, first visible text and visible file-edit latency | Each within 10% of baseline or faster |

After building the desktop frontend and the native debug binary, run `python3 scripts/benchmark-mac-idle.py` with Low Power Mode enabled. This harness opens two disposable app bundles via Launch Services, verifies that each workbench mounted, hides each app, and samples the native process and its WebKit helpers. Use `--simulate-low-power` for a policy comparison without changing system settings. Keep port 1420 available for Gyro's debug frontend.

Use the existing frontend turn timings for first visible output, and `scripts/measure-native-resources.py` for macOS process counters. Record hardware, power state, process attribution and sample duration with each result. A zero-wakeup baseline cannot establish a percentage improvement. Keep timing instrumentation consistent between runs. Exercise native Codex and Claude sessions separately from deterministic replay. Advance the default stage selection only after its measurements pass.

## Replaying foreground latency

Build a debug backend with `cargo build -p gyro-desktop --bin gyro-desktop`. With the project's Node dependencies installed, run `python3 scripts/benchmark-mac-latency.py --prepare 2b02bfdc`. This builds two production frontend bundles from separate source snapshots with the same installed dependencies. Pass the printed directory to `python3 scripts/benchmark-mac-latency.py --builds <directory>`. Keep port 1420 available and the disposable window in focus. A debug backend with an embedded frontend cannot run this comparison.

Each round opens fresh native workbenches for the committed frontend, the working frontend with all stages off, and that same frontend with only render enabled. All three use one pinned backend binary. The order rotates across three rounds. Each workbench restores an 80-message chat, discards two warmup samples per interaction, then records 20 samples per interaction.

- **Composer input** starts when WebKit inserts one character during a stream. The probe checks the focused textarea's value and waits for a paint opportunity. Hardware keyboard dispatch is outside the measured interval.
- **First reply text** starts when the test listener receives the first synthetic provider delta over the native event bridge. The probe checks the text range in the visible transcript and verifies the complete ordered response for every turn.
- **External file edit** starts just before a loopback request writes a unique line in the disposable workspace. The probe checks the new text in the visible Monaco editor and requires a native watcher notification for each edit.

The timing ends at the animation frame following the first frame that contains the expected update. The replay writes individual samples, pooled nearest-rank p95, maximums and comparisons to its printed evidence directory. It exits unsuccessfully when any p95 exceeds its comparison value by more than 10%. The committed frontend comparison includes other uncommitted desktop changes present in the working snapshot. The off-to-render comparison isolates the stage.

## Initial verification on 27 November 2026

On an 8 GiB Apple Silicon Mac with eight available processors, deterministic replay reduced peak root reads from 12 to 2 and UI text updates from 39 to 24 for the same 600 deltas. Serialized inactive branch-cache data fell from 18,243 to 9,123 bytes at warning pressure. Three routine timers produced 16 callbacks over two simulated minutes in the baseline and five with the energy stage enabled.

In a separate native comparison, two hidden, disposable desktop apps ran for 60 seconds each with simulated Low Power Mode. macOS attributed 6 package idle wakeups and 773 interrupt wakeups to the baseline app and its helpers, versus 43 and 1,250 with the energy stage enabled. The web renderer and GPU helper accounted for most of the difference. This pair failed the energy gate. Battery consumption and the higher-memory hardware cohort still need verification.

The Intel and Apple Silicon desktop binaries built. Native Codex fresh and resumed checks returned the expected answer. Claude Code returned HTTP 401 for its stored sign-in.

## Foreground measurements on 27 November 2026

On the 8 GiB Apple Silicon Mac running macOS 27.2.1, the first comparison produced the following timings. Each cell gives p95 and the worst observed time in milliseconds across 60 samples.

| Foreground interaction | Committed frontend at `2b02bfdc` | Current, stages off | Current, render only |
| --- | ---: | ---: | ---: |
| Composer input during a stream | 33 / 50 | 34 / 65 | 51 / 68 |
| First reply text visible | 146 / 165 | 156 / 162 | 109 / 179 |
| External edit visible in Monaco | 348 / 406 | 349 / 374 | 348 / 394 |

All three p95 measurements with stages off met the 10% budget against the committed frontend. Enabling render increased p95 composer input by 50% over stages off, exceeding the budget despite a 30% improvement in p95 first text. The third render run began with a memory pressure warning. The control configurations did not expose pressure readings in this first comparison. One committed-frontend launch failed during startup and was repeated before collecting its samples.

The full comparison was repeated with the same frontend bundles, backend binary and workload. This time the harness also sampled system memory pressure before launching and after measuring every configuration. The second comparison produced these p95 and worst times in milliseconds.

| Foreground interaction | Committed frontend at `2b02bfdc` | Current, stages off | Current, render only |
| --- | ---: | ---: | ---: |
| Composer input during a stream | 31 / 33 | 32 / 34 | 33 / 44 |
| First reply text visible | 131 / 150 | 135 / 144 | 71 / 96 |
| External edit visible in Monaco | 333 / 346 | 332 / 340 | 333 / 344 |

All nine p95 comparisons passed on the repeat. All three render runs in that comparison started and finished at normal memory pressure. These observations leave the cause of the earlier typing slowdown unresolved. Render stays opt-in pending a foreground comparison at matched warning pressure and testing on a higher-memory Mac. Both experiments used the shared frontend provider event path. They measure Gyro's local presentation latency with replayed events.

## Pairing typing samples by macOS memory pressure

Use `--matched-pressure warning` with the latency replay to compare render off and on in the same working frontend. Each round reverses the previous round's order. The probe restores the same conversation and replays the same text while typing. An optional `--load-mib` holds a fixed pageable working set in a separate process after both warmup turns. The pressure observer runs independently of that allocation. The helper reserves 4 GiB of disk headroom for swap, requires room for the requested allocation above that reserve before starting, and releases its working set on low disk headroom, unknown or critical pressure, or completion. The installed app and its data are outside the replay.

The benchmark reads the host pressure level at each turn boundary and every 20 ms during the stream. Each scored turn can wait up to one second for the requested pressure before replay starts. An identical turn index must stay at the requested pressure in both windows of the same round. A level change, an unknown reading or a sampling gap above 80 ms excludes that pair. The report gives a p95 verdict only after 60 matched pairs, including at least 20 in each run order. In this mode `--rounds` is an upper limit. After each pair of opposite-order rounds, reaching the pressure coverage target ends the replay regardless of measured latency. It retains the receipt for every measured turn and the accepted indices in `matched-pressure.json`.

### Matched observations on the 8 GiB Mac

The same native backend and production frontend used in the earlier comparison replayed identical turn indices. The table shows p95 and the worst observed time in milliseconds. The normal and warning rows came from separate workloads.

| Host pressure | Turn pairs | Interaction | Stages off | Render only |
| --- | ---: | --- | ---: | ---: |
| Normal, 1 GiB added load | 109 | Composer input | 33 / 34 | 33 / 57 |
| Normal, 1 GiB added load | 109 | First reply text | 126 / 131 | 76 / 118 |
| Warning, 2 GiB added load | 33 | Composer input | 34 / 35 | 51 / 63 |
| Warning, 2 GiB added load | 33 | First reply text | 145 / 153 | 137 / 156 |

The 1 GiB experiment yielded 42 normal-pressure pairs with stages off first and 67 with render first. Both p95 measurements met the budget for that workload. Only two pairs in this experiment stayed at warning pressure.

The 2 GiB experiment completed three rounds before available disk space fell to 3.1 GiB and the load was stopped. All 33 qualifying warning-pressure pairs came from rounds that ran stages off first. They showed 50% higher p95 typing latency with render enabled. Coverage was insufficient for a warning-pressure verdict. A startup failure was retried before measurement, and the incomplete fourth round contributed no samples.

During these measurements the pressure observer shared a Python interpreter with the load generator. Turns with observation gaps above 80 ms were excluded. The harness now isolates the load generator in a separate process and stops it on low disk headroom. That revision received local checks. A native rerun still needs adequate swap headroom. Adaptive rendering stays opt-in.

Following these measurements, the opt-in render stage requires a normal pressure reading for adaptive chat and terminal scheduling. A pressure warning clears the frame-delay estimate. The existing recovery timer waits 30 seconds after a warning clears before allowing adaptive scheduling again. Deterministic replay checks the fallback against standard chat batching.

### Replaying the warning fallback without added memory load

To exercise the policy transition in a disposable native window, add `--simulate-warning` to both the frontend preparation and the replay. During replay use `--matched-pressure normal` with zero added load. After two warmup turns, the probe sends a warning through Gyro's resource event channel and verifies the frontend's effective scheduling policy. Each window records the policy before and after the warning. The summary records the independently observed host pressure and labels the simulated app warning. Real host warning pressure has a separate release gate.

On 27 November, two native replays on the 8 GiB Apple Silicon Mac used the same pinned backend and zero added memory load. Each row compares the same frontend snapshot with the render stage off and on. Both interactions use replayed provider events.

| App condition | Matched pairs (off first / render first) | p95 typing, off → on | p95 first visible reply, off → on |
| --- | ---: | ---: | ---: |
| Normal memory pressure | 72 (36 / 36) | 33 → 33 ms | 134 → 67 ms |
| Simulated app warning, normal host pressure | 110 (72 / 38) | 33 → 32 ms | 129 → 131 ms |

Both comparisons met the 10% p95 budget. In every render-enabled warning window, the probe observed adaptive scheduling switch off after the warning. One window failed to focus before the first warmup turn and was relaunched with the same probe. The report includes all completed rounds and excludes turns that failed the host pressure matching criteria. A matched native comparison under sustained real warning pressure and a higher-memory Mac comparison remain open.

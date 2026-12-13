# Fewer requests and smaller tool schema: measurement plan

Status: specs prepared, no paid runs, no default changes. Extends
[model-efficiency-roadmap-2026-11-15.md](model-efficiency-roadmap-2026-11-15.md);
the roadmap's gate and metric are unchanged.

## Why these two levers

Local usage since 2026-10 (DeepSeek, the only route with prices and per-request
attribution, 53 turns with attribution, so directional):

- Cached input reads are 73% of cost, uncached 19%, output 8%. Prefix caching works
  (about 97% cached); cost comes from re-reading context on every request.
- Median turn makes 31 requests; turns with 30+ requests hold 90% of requests.
  Only 1.28 tool calls per request. 62% of tool calls are reads or searches.
- Tool schema is about 17k tokens per request, about 26% of context.
- Ranged reads: 14.7% fully contained in an earlier read in the same turn, 8.8%
  partly overlap, 16.2% of lines read were already seen. Hash-based unchanged reuse
  is used on about 5% of OpenAI/Codex reads and almost never elsewhere.

## Quality is the hard gate

A variant is only a candidate if it passes all of these on the tested route, per
task family, before any pooled average:

1. Roadmap gate: at least 20% lower cost per verified task, no observed matched-task
   correctness regression, at most 10% p95 slowdown, complete comparable accounting.
   With three repetitions, "no observed regression" can miss rare failures; it is a
   pilot gate, not proof of equal quality.
2. Independent verification decides success (test receipts / checker), never the
   model's own claim. Failed and budget-stopped runs stay in the cost numerator.
3. No per-task regression: a task that passed in baseline and fails in the variant
   is reported by name and blocks promotion until explained. Averages cannot hide it.
4. Guardrails that must not worsen: scope violations, constraint violations,
   recovery calls, edit-failure rounds, and human-visible final answer completeness.
5. Held-out tasks (real recent Gyro tasks not used to design the variant) must show
   equal or better correct completion. Same quality for less cost is a cost win,
   not a "better results" claim.
6. Stop rule: if any guardrail worsens in a smoke run, stop that variant; do not
   spend the full cohort on it.

## Variants

Existing benchmark variants (see token-efficiency.md): `baseline`, `batch-reads`,
`tight-evidence`, `compact-tool-catalog`, `catalog-retention`, `focused-workspace-catalog`
and `fresh-read-4k`/`8k`/`16k`. Use them as they are first, and measure each alone.
`combined` is not a shortcut here: it turns on `compact-tool-catalog`,
`catalog-retention` and five other policies, but not `batch-reads`, `tight-evidence`,
`focused-workspace-catalog` or `compact-cli-catalog`
(`apps/desktop/src-tauri/src/efficiency_benchmark.rs`, `apply_efficiency_variant`).

| Order | Variant | Lever | Extra quality metric |
|---|---|---|---|
| 0 | `baseline` | reference | none |
| 1 | `batch-reads` | fewer requests | requests per turn, read calls per task, missed-context edits |
| 2 | `compact-tool-catalog` | smaller schema | discovery calls, catalog rediscoveries and fallbacks, deferred-then-reissued calls |
| 2b | `catalog-retention` | keeps discovered schemas, so compact catalog rediscovers less | same as 2; read 2 and 2b together |
| 3 | `batch-reads-compact-catalog` | interaction of 1 and 2 | only if 1 and 2 each passed quality; cost is judged here |
| later | auto unchanged-read reuse, range merging | fewer bytes per read | needs a new variant; not in the benchmark yet |

Skip `tight-evidence` until 1 and 2 are read: the audit warned that trimming the
8 KiB fresh-read window can force recovery reads and raise cost. If read size is
tested later, use the `fresh-read-4k`/`8k`/`16k` variants, which change only that
window.

### Expected ceiling for the schema lever

Input (cached and uncached) is about 92% of DeepSeek cost and the schema is about
26% of input, so even removing the whole schema saves at most about 24% of cost.
`compact-tool-catalog` removes only part of it and adds discovery calls, so it is
unlikely to reach 20% on its own. Judge variant 2 on quality and schema tokens saved
per verified task; apply the 20% cost gate to variant 1 and to variant 3.

### Replay of recorded turns (2026-12-09, no model calls)

Read-only replay of 189 recorded DeepSeek turns (180 with call logs, all on
`deepseek-flash`, not `deepseek-v4-pro`). Requests were rebuilt from call
timestamps: calls under 50 ms apart count as one request. On turns that record
`generationAttempts` the rebuilt count matches it to within 3%.

| Measure | DeepSeek | OpenAI | xAI | Anthropic |
| --- | --- | --- | --- | --- |
| Requests if every run of read-only requests became one | −41% | −21% | −54% | −26% |
| Tool schema share of sent bytes | 28% | not recorded | not recorded | not recorded |
| Calls to tools outside the compact inline set | 12% | 17% | 8% | 49% |
| Input served from cache | 97% | 98% | 96% | 98% |

- Batch reads clears the 20% gate on paper with room to spare. This is a loose
  upper bound: many consecutive reads depend on the previous result and cannot be
  merged, and the variant is only a prompt nudge. It is still worth the paid run.
- Compact catalog: the 28% schema share is the most it can save, before discovery
  calls. On DeepSeek 12% of calls would need a catalog lookup first, so the
  extra-request cost is small there. Anthropic sessions would need one for half of
  their calls; do not extend the variant to Anthropic without its own run.
- Rerun with `node scripts/efficiency-replay-estimate.mjs <provider>`. It reads the
  local Gyro database read-only and writes nothing.

### Local dry run (2026-12-09, Ollama qwen3:0.6b, free)

The smoke spec ran through the Gyro-internal runner on local Ollama three times.
Build, manifest, the task fixture, the session, tool calls, the results file and
the report all worked. No baseline finished: one run was killed by a signal, one
hit the 180 s timeout, and one was cancelled at 281 s with no reason recorded.

The finding that matters for the paid run: a cancelled turn leaves its usage
estimated, and the runner then stops every later generation (`budget-stop`). One
slow task ends the whole matrix. Half of the recorded DeepSeek turns ran longer
than 180 s, so the reduction specs now use `timeoutSeconds: 600`. The local
cancel at 281 s is not explained yet; check the first DeepSeek smoke record for
the same `timeout-or-cancelled` failure before running the larger plans.

## Cohort and conditions

- One owned API route first (DeepSeek, where the attribution exists), fixed model,
  effort, task set, starting history, account and cache state across variants.
  Effort stays as selected; do not mix in effort changes.
- Development: the three frozen repository tasks, fresh and resumed conditions,
  three paired repetitions (36 task runs per variant pair).
- Cohort: the 24-scenario cohort, both conditions, one repetition. The benchmark
  only allows `harness-candidate` on the official held-out run, so this cohort runs
  as a development check, not as the held-out gate. It also skips the reopen and
  compaction stress the held-out run applies, so long-session risk is under-tested.
- Add 10 to 15 held-out long tasks (30+ requests in baseline) from real sessions,
  because the savings live in long turns and short synthetic tasks understate both
  the gain and the risk. Not built yet: each needs a frozen source revision, a
  prompt and an independent verifier, as in `scripts/efficiency-holdout.mjs`.
- Smoke first (a few tasks, one repetition) to validate receipts and catch quality
  drops cheaply; then the full cohort.
- Pin prices and set finite call, token and currency budgets before any run. Budgets
  and provider keys are the user's decision; the checked-in templates stay at zero.
- `node scripts/prepare-efficiency-reduction.mjs` writes the smoke, development and
  cohort specs with zero budgets and no prices. Copy one, fill in prices and budgets,
  then run it with `benchmark-efficiency.mjs --spec`.

## Decisions the data should make

- Does `batch-reads` cut requests per turn by at least 20% at equal verified success?
- Does `compact-tool-catalog` (with or without `catalog-retention`) cut schema tokens
  without raising discovery overhead enough to erase the saving (net requests and
  cost, not schema size alone)?
- Does `batch-reads-compact-catalog` reach the 20% gate where neither does alone?
- Do the wins hold on held-out long tasks, not just the frozen cohort?
- Which task families lose? Keep rollback per variant and per route.

## Not covered

- Codex, xAI and Claude routes have no per-request metadata locally; repeat the
  evaluation per route before any claim beyond DeepSeek.
- Effort tuning saves mostly wall time (output is about 8% of DeepSeek cost) and
  has no quality data; excluded here.
- Three repetitions are pilot evidence, not a production p95 or equivalence claim.

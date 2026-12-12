// Prepare zero-budget specs for docs/features/request-and-schema-reduction-plan-2026-12-09.md.
// Never builds or calls a model: copy a spec, add prices and budgets, then run it.
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { holdoutTasks } from "./efficiency-holdout.mjs";
import {
  describePlan,
  prefixPilotPlans,
} from "./prepare-efficiency-prefix-pilot.mjs";

const deepseek = { id: "deepseek", model: "deepseek-v4-pro", effort: "high" };
const modelFacing = (tasks) =>
  tasks.map(({ referenceSolution: _referenceSolution, ...task }) => task);

export function reductionPlans() {
  const { smoke, paired } = prefixPilotPlans();
  const route = (spec, variants, extra = {}) => ({
    ...spec,
    providers: [deepseek],
    tasks: modelFacing(spec.tasks),
    variants,
    // A timeout leaves usage estimated, which stops every later generation in the run.
    timeoutSeconds: 600,
    ...extra,
  });
  return {
    smoke: route(smoke, ["baseline", "batch-reads", "compact-tool-catalog"]),
    development: route(paired, [
      "baseline",
      "batch-reads",
      "compact-tool-catalog",
      "catalog-retention",
    ]),
    // Run only after batch-reads and compact-tool-catalog each passed quality alone.
    interaction: route(paired, ["baseline", "batch-reads-compact-catalog"]),
    // The benchmark reserves heldOut for harness-candidate, so this is a development check.
    cohort: route(paired, ["baseline", "batch-reads", "compact-tool-catalog"], {
      tasks: modelFacing(holdoutTasks()),
      trials: 1,
    }),
  };
}

async function prepare(output) {
  const directory = output
    ? resolve(output)
    : await mkdtemp(join(tmpdir(), "gyro-reduction-"));
  if (output) await mkdir(directory); // Refuse an existing directory instead of overwriting a spec.
  const plans = reductionPlans();
  for (const [name, spec] of Object.entries(plans)) {
    await writeFile(
      join(directory, name + ".json"),
      JSON.stringify(spec, null, 2) + "\n",
      { flag: "wx", mode: 0o600 },
    );
  }
  const manifest = {
    status: "awaiting-prices-and-budget",
    generationCalls: 0,
    plans: Object.fromEntries(
      Object.entries(plans).map(([name, spec]) => [name, describePlan(spec)]),
    ),
  };
  await writeFile(
    join(directory, "preparation.json"),
    JSON.stringify(manifest, null, 2) + "\n",
    { flag: "wx", mode: 0o600 },
  );
  return { directory, ...manifest };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const { values } = parseArgs({ options: { output: { type: "string" } } });
  console.log(JSON.stringify(await prepare(values.output), null, 2));
}

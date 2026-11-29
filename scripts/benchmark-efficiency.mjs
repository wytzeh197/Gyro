// Public refusal gate. The live runner lives in Gyro-internal.
// This file stays so GitHub CI can prove an unbounded spec never starts a run.
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    spec: { type: "string" },
    "skip-build": { type: "boolean", default: false },
  },
});
if (!values.spec) {
  console.log(
    "Usage: node scripts/benchmark-efficiency.mjs --spec BOUNDED_SPEC_JSON [--skip-build]\nThe live runner is Gyro-internal/scripts/simulations/benchmark-efficiency.mjs. Copy docs/performance/efficiency-pilot.json, select providers, and set a finite executionBudget.",
  );
  process.exit(0);
}
const spec = JSON.parse(await readFile(values.spec, "utf8"));
if (
  spec.schema !== "gyro.efficiency-benchmark.v2" ||
  !spec.providers?.length ||
  !Number.isSafeInteger(spec.executionBudget?.maxCalls) ||
  spec.executionBudget.maxCalls <= 0 ||
  !Number.isSafeInteger(spec.executionBudget?.maxObservedTokens) ||
  spec.executionBudget.maxObservedTokens <= 0
) {
  throw new Error(
    "Provide selected providers and explicit finite execution limits",
  );
}
const runner = resolve(
  process.env.GYRO_INTERNAL ??
    resolve(dirname(fileURLToPath(import.meta.url)), "../../Gyro-internal"),
  "scripts/simulations/benchmark-efficiency.mjs",
);
if (!existsSync(runner)) {
  console.error(
    "simulation runner lives in Gyro-internal: scripts/simulations/benchmark-efficiency.mjs",
  );
  process.exit(2);
}
const child = spawn(process.execPath, [runner, ...process.argv.slice(2)], {
  stdio: "inherit",
});
child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exit(code ?? 1);
});

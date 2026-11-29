// Public resume gate. The live runner lives in Gyro-internal.
// GitHub CI checks the refusal paths here and never starts a provider.
import { readFile, realpath, lstat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { readBenchmarkLayout } from "./provider-benchmark-layout.mjs";

const { values } = parseArgs({
  options: {
    spec: { type: "string" },
    resume: { type: "string" },
    "skip-build": { type: "boolean", default: false },
  },
});
if (!values.spec) {
  console.log(
    "Usage: node scripts/benchmark-providers.mjs --spec SPEC_JSON [--resume TEMP_ROOT] [--skip-build]\nThe live runner is Gyro-internal/scripts/simulations/benchmark-providers.mjs. It uses CLI sign-ins, API preset credentials, or local Ollama and may be billable. It never changes the normal Gyro store.",
  );
  process.exit(0);
}
const spec = JSON.parse(await readFile(resolve(values.spec), "utf8"));
if (
  !Array.isArray(spec.providers) ||
  spec.providers.length < 1 ||
  spec.providers.length > 3 ||
  !Number.isInteger(spec.trials) ||
  spec.trials < 1 ||
  spec.trials > 5 ||
  !Number.isInteger(spec.timeoutSeconds) ||
  spec.timeoutSeconds < 10 ||
  spec.timeoutSeconds > 300 ||
  (spec.reviewFixtureEdits !== undefined &&
    typeof spec.reviewFixtureEdits !== "boolean") ||
  (spec.requireFileEditApproval !== undefined &&
    typeof spec.requireFileEditApproval !== "boolean") ||
  (spec.requireFileEditApproval === true && spec.reviewFixtureEdits !== true) ||
  (spec.tasks !== undefined &&
    (!Array.isArray(spec.tasks) ||
      spec.tasks.length < 1 ||
      spec.tasks.length > 4 ||
      new Set(spec.tasks).size !== spec.tasks.length ||
      spec.tasks.some(
        (task) => !["readme", "code", "follow-up", "no-tool"].includes(task),
      )))
) {
  throw new Error("Invalid bounded benchmark spec");
}
if (values.resume) {
  const root = await realpath(values.resume);
  const temp = await realpath(tmpdir());
  if (!root.startsWith(temp + "/") && !root.startsWith("/private/tmp/")) {
    throw new Error("Use a disposable temporary directory");
  }
  const specPath = join(root, "spec.json");
  const metadata = await lstat(specPath);
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    throw new Error("Resume spec must be a regular file");
  }
  const previous = JSON.parse(await readFile(specPath, "utf8"));
  const canonical = (value) =>
    Array.isArray(value)
      ? value.map(canonical)
      : value && typeof value === "object"
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [key, canonical(value[key])]),
          )
        : value;
  const normalize = (value) =>
    canonical({
      ...value,
      tasks: value.tasks ?? ["readme", "code", "follow-up"],
      reviewFixtureEdits: value.reviewFixtureEdits ?? false,
      requireFileEditApproval: value.requireFileEditApproval ?? false,
    });
  if (JSON.stringify(normalize(previous)) !== JSON.stringify(normalize(spec))) {
    throw new Error(
      "Resume requires the original benchmark spec; changing cohorts would mix incomparable results",
    );
  }
  const layout = await readBenchmarkLayout(root);
  if (spec.reviewFixtureEdits && !layout) {
    throw new Error(
      "Fixture review requires the isolated data/workspaces layout; start a fresh run",
    );
  }
}
const runner = resolve(
  process.env.GYRO_INTERNAL ??
    resolve(dirname(fileURLToPath(import.meta.url)), "../../Gyro-internal"),
  "scripts/simulations/benchmark-providers.mjs",
);
if (!existsSync(runner)) {
  console.error(
    "simulation runner lives in Gyro-internal: scripts/simulations/benchmark-providers.mjs",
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

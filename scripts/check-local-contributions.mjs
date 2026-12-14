import assert from "node:assert/strict";
import { parsedLocalIdeContribution } from "../packages/ui/src/local-contribution.ts";
import {
  createInitialWorkbenchState,
  sanitizeStoredIdeState,
  workbenchReducer,
} from "../packages/ui/src/workbench-state.ts";

const initial = createInitialWorkbenchState();
const [core] = initial.ide.contributions;
const raw = {
  id: "local.search",
  label: "Search",
  source: "core",
  enabled: true,
  permissions: ["commands", "views"],
  views: ["search"],
  commands: [{ id: "open", label: "Open search", viewId: "search" }],
  script: "ignored",
};
const local = parsedLocalIdeContribution(raw, "search.gyro-extension");
assert.equal(local.source, "local");
assert.equal(local.enabled, false);
assert.equal(local.commands[0].category, "view");
assert.equal("script" in local, false);
assert.deepEqual(
  parsedLocalIdeContribution({ id: "ab", label: "Example" }).views,
  [],
);
for (const bad of [
  null,
  [],
  {},
  { ...raw, label: " " },
  { ...raw, id: core.id.toUpperCase() },
  { ...raw, views: ["invalid"] },
  { ...raw, permissions: ["shell"] },
  { ...raw, commands: {} },
  { ...raw, commands: [{}] },
  { ...raw, commands: [...raw.commands, ...raw.commands] },
  { ...raw, commands: [{ ...raw.commands[0], viewId: "invalid" }] },
]) {
  assert.throws(() => parsedLocalIdeContribution(bad, "bad.json"));
}

const install = (state, contribution) =>
  workbenchReducer(state, { type: "ide-register-contribution", contribution });
const toggle = (state, id, enabled) =>
  workbenchReducer(state, {
    type: "ide-set-contribution-enabled",
    id,
    enabled,
  });
const remove = (state, id) =>
  workbenchReducer(state, { type: "ide-remove-contribution", id });
assert.equal(install(initial, { ...local, id: core.id }), initial);
assert.equal(install(initial, { ...local, source: "core" }), initial);
assert.deepEqual(toggle(initial, core.id, false).ide.contributions, [core]);
assert.deepEqual(remove(initial, core.id).ide.contributions, [core]);
const installed = install(initial, { ...local, enabled: true });
assert.deepEqual(installed.ide.contributions, [core, local]);
const enabled = toggle(installed, local.id, true);
assert.deepEqual(install(enabled, local).ide.contributions, [core, local]);

for (const restoreOnLaunch of [false, true]) {
  const saved = JSON.parse(JSON.stringify(enabled.ide));
  saved.layout.restoreOnLaunch = restoreOnLaunch;
  saved.contributions.unshift(
    null,
    { ...local, id: core.id },
    { ...raw, id: "fake-core" },
  );
  saved.contributions.push(
    { ...local, label: "Duplicate" },
    { ...local, id: "invalid", views: ["invalid"] },
    { ...local, id: "disabled", enabled: "true", script: "ignored" },
  );
  const restored = sanitizeStoredIdeState(saved, initial.ide);
  assert.deepEqual(restored.contributions, [
    core,
    { ...local, enabled: true },
    { ...local, id: "disabled" },
  ]);
}
const pins = {
  "*": ["browser", "local:local.search"],
  "/project": ["local:local.search"],
  "/other": ["local:other", "browser"],
};
const pinned = workbenchReducer(enabled, {
  type: "set-settings-preferences",
  patch: { plugins: { installed: ["browser"], disabled: [], pins } },
});
const removed = remove(pinned, local.id);
assert.deepEqual(removed.ide.contributions, [core]);
assert.deepEqual(removed.preferences.plugins, {
  installed: ["browser"],
  disabled: [],
  pins: {
    "*": ["browser"],
    "/project": [],
    "/other": ["local:other", "browser"],
  },
});
assert.deepEqual(pinned.preferences.plugins.pins["/project"], [
  "local:local.search",
]);
console.log(
  "Local manifest, core protection, and contribution recovery checks passed.",
);

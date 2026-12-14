import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parsedLocalIdeContribution } from "../packages/ui/src/local-contribution.ts";
import {
  normalizePlugins,
  pluginCatalog,
  pluginPins,
  setPluginPins,
  updatePlugin,
} from "../packages/ui/src/plugin-catalog.ts";

const empty = { installed: [], disabled: [], pins: {} };
const sample = new URL(
  "../docs/examples/workspace-navigator.gyro-extension",
  import.meta.url,
);
const localSample = parsedLocalIdeContribution(
  JSON.parse(readFileSync(sample, "utf8")),
);
const navigator = pluginCatalog(empty, [localSample]).at(-1);
assert.equal(navigator.enabled, false);
assert.deepEqual(
  navigator.actions.map((action) => action.view),
  ["explorer", "search", "source-control"],
);
for (const raw of [
  null,
  undefined,
  true,
  [],
  { installed: "files", pins: 1 },
]) {
  assert.deepEqual(normalizePlugins(raw), empty);
}
const normalized = normalizePlugins({
  installed: ["files", "files", "unknown", "local:notes", null, "git"],
  disabled: ["files", "terminal", "files", "__proto__"],
  pins: {
    "*": ["files", "unknown", "local:notes", "git", "git", "local:../bad"],
    "/repo": ["local:gyro-core-ide", 12, "git"],
    ["/" + "x".repeat(4096)]: ["git"],
    ["/bad\0path"]: ["git"],
    ["__proto__"]: ["git"],
    constructor: ["files"],
  },
});
assert.deepEqual(normalized, {
  installed: ["files", "git"],
  disabled: ["files"],
  pins: { "*": ["files", "local:notes", "git"], "/repo": ["git"] },
});
const many = Array.from({ length: 250 }, (_, n) => "local:id" + n);
const bounded = normalizePlugins({
  pins: Object.fromEntries([
    ["*", many],
    ...many.map((id) => ["/" + id, [id]]),
  ]),
});
assert.equal(pluginPins(bounded).length, 100);
assert.equal(Object.keys(bounded.pins).length, 201);

const initial = pluginCatalog(empty, []);
assert.deepEqual(
  initial.map((plugin) => plugin.id),
  [
    "browser",
    "memory",
    "review",
    "files",
    "terminal",
    "canvas",
    "git",
    "run-test",
  ],
);
assert(initial.every(({ installed, enabled }) => !installed && !enabled));
assert.deepEqual(initial.at(-1).actions, [
  { label: "Open Run & Test", view: "run-test" },
]);
assert.deepEqual(updatePlugin(empty, "unknown", "install"), empty);
assert.deepEqual(updatePlugin(empty, "browser", "enable"), empty);
const installed = updatePlugin(normalized, "browser", "install");
const global = setPluginPins(installed, undefined, [
  "browser",
  "git",
  "browser",
  "local:notes",
]);
assert.deepEqual(pluginPins(global, "/repo"), ["git"]);
assert.deepEqual(pluginPins(global, "/other"), [
  "browser",
  "git",
  "local:notes",
]);
const custom = setPluginPins(global, "/repo", ["local:notes", "browser"]);
assert.deepEqual(pluginPins(setPluginPins(custom, "/repo", []), "/repo"), []);
const disabled = updatePlugin(custom, "browser", "disable");
assert.deepEqual(pluginPins(disabled, "/repo"), ["local:notes", "browser"]);
assert.equal(pluginCatalog(disabled, [])[0].enabled, false);
assert.deepEqual(updatePlugin(disabled, "browser", "enable"), custom);
const removed = updatePlugin(
  updatePlugin(disabled, "browser", "remove"),
  "local:notes",
  "remove",
);
assert.deepEqual(removed, {
  ...normalized,
  pins: { "*": ["git"], "/repo": [] },
});
assert.deepEqual(empty, normalizePlugins());

const local = {
  id: "notes",
  source: "local",
  label: "Notes",
  publisher: "Local",
  version: "1",
  enabled: false,
  permissions: ["views", "commands"],
  views: ["explorer", "settings", "constructor", "explorer"],
  commands: [
    { id: "run-workspace-test", label: "Run tests", viewId: "search" },
    { id: "open-browser-panel", label: "Open browser" },
    { id: "other", label: "Forbidden", viewId: "settings" },
  ],
};
const plugins = pluginCatalog(empty, [
  { ...local, source: "core" },
  local,
  local,
]);
assert.equal(plugins.length, initial.length + 1);
assert.equal(plugins.at(-1).id, "local:notes");
assert.equal(plugins.at(-1).installed, true);
assert.equal(plugins.at(-1).enabled, false);
const actions = (permissions) =>
  pluginCatalog(empty, [{ ...local, permissions, enabled: true }]).at(-1)
    .actions;
assert.deepEqual(actions(["views"]), [
  { label: "Open Explorer", view: "explorer" },
]);
assert.deepEqual(actions(["commands"]), [
  { label: "Open Search", view: "search" },
]);
assert.deepEqual(actions(["tasks", "debug"]), []);
console.log("Plugin lifecycle, scoped pinning and local action checks passed.");

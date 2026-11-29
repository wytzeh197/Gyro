import { readFileSync } from "./read-product-source.mjs";
import { readRepoSource } from "./read-repo-source.mjs";
import assert from "node:assert/strict";

import { runInNewContext } from "node:vm";
import ts from "typescript";

// Exercise the actual hooks with controlled slow RPCs. This tests scheduling
// behavior without relying on wall-clock timing or a particular laptop.
const source = readRepoSource(
  new URL("../apps/desktop/src/App.tsx", import.meta.url),
  "utf8",
);
function hook(name, next, context) {
  const start = source.indexOf(`  const ${name} = useCallback`);
  const end = source.indexOf(`  const ${next} = useCallback`, start);
  assert.ok(start > 0 && end > start);
  const js = ts.transpileModule(
    `${source.slice(start, end)}\nglobalThis.result = ${name};`,
    {
      compilerOptions: { target: ts.ScriptTarget.ES2022 },
    },
  ).outputText;
  const sandbox = {
    useCallback: (fn) => fn,
    isTauriRuntime: () => true,
    ...context,
  };
  runInNewContext(js, sandbox);
  return sandbox.result;
}
const flush = () => new Promise((resolve) => setImmediate(resolve));
{
  const root = "/workspace/a";
  const pendingTrees = [];
  const version = { current: 0 };
  const document = { visibilityState: "visible", hasFocus: () => true };
  let poll;
  let writes = 0;
  const treeSource = readFileSync(new URL("../apps/desktop/src/resource-workspace.ts", import.meta.url), "utf8");
  const policy = await import("../apps/desktop/src/mac-resource-policy.ts");
  const exports = {};
  runInNewContext(ts.transpileModule(treeSource, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText, { exports, document, require: () => ({
    afterInitialMacObservation: run => run(),
    backgroundReads: policy.createBackgroundReads(() => 2),
    routineRefresh: fn => { poll = fn; return () => {}; },
    onWorkbenchReturn: () => () => {},
  }) });
  const cleanup = exports.watchWorkspaceTrees({
    roots: [root], priorities: { current: [root] }, version, mode: "event",
    refreshSelected: {}, apply: () => { writes++; },
    read: (workspacePath, knownGeneration) =>
      new Promise(resolve => pendingTrees.push({ resolve, args: { workspacePath, knownGeneration } })),
  });
  assert.equal(pendingTrees.at(-1).args.knownGeneration, undefined);
  pendingTrees.shift().resolve({ generation: 1, files: [] });
  await flush();
  poll();
  poll();
  assert.equal(pendingTrees.length, 1);
  assert.equal(pendingTrees.at(-1).args.knownGeneration, 1);
  pendingTrees.shift().resolve(null);
  await flush();
  assert.equal(writes, 1);

  version.current++;
  poll();
  assert.equal(pendingTrees.at(-1).args.knownGeneration, undefined);
  version.current++;
  pendingTrees.shift().resolve({ generation: 2, files: [] });
  await flush();
  assert.equal(writes, 1, "a watcher update must supersede an older poll");
  document.visibilityState = "hidden";
  poll();
  assert.equal(pendingTrees.length, 0);
  document.visibilityState = "visible";
  poll();
  cleanup();
  pendingTrees.shift().resolve({ generation: 3, files: [] });
  await flush();
  assert.equal(writes, 1, "a cleaned-up workspace cannot accept a late poll");
  console.log("Workspace reconciliation passed: unchanged, invalidation, overlap, visibility and cleanup.");
}
let pending = [];
const events = [];
const refresh = hook("refreshIdeSourceControl", "refreshWorkspaceBranches", {
  noteJourneyGitStatus: () => {},
  ideSourceControlRootRef: { current: undefined },
  ideSourceControlInFlightRef: { current: new Set() },
  ideSourceControlQueuedRef: { current: new Set() },
  ideSourceControlPromiseRef: { current: new Map() },
  workspacePreparationRunRef: { current: "startup-test" },
  setWorkspacePreparation: () => {},
  dispatchWorkbench: (event) => events.push(event),
  invoke: (_command, args) =>
    new Promise((resolve, reject) => pending.push({ resolve, reject, args })),
});
for (let i = 0; i < 100; i++) refresh("/workspace/a");
assert.equal(
  pending.length,
  1,
  "refresh bursts must have only one Git RPC in flight",
);
pending.shift().resolve({ branch: "first" });
await flush();
assert.equal(
  pending.length,
  1,
  "a burst queues exactly one follow-up to catch mutations",
);
pending.shift().resolve({ branch: "fresh" });
await flush();
assert.equal(pending.length, 0);
assert.equal(events.at(-1).sourceControl.branch, "fresh");
refresh("/workspace/a");
refresh("/workspace/b");
pending.shift().resolve({ branch: "stale" });
await flush();
assert.equal(
  events.at(-1).sourceControl.branch,
  "fresh",
  "previous workspace results stay hidden",
);
pending.shift().reject(new Error("unavailable"));
await flush();
refresh("/workspace/b");
assert.equal(pending.length, 1, "failed RPCs release the in-flight guard");
pending.shift().resolve({ branch: "recovered" });
await flush();
refresh("/workspace/b");
const eventCountBeforeNoWorkspace = events.length;
refresh(undefined);
pending.shift().resolve({ branch: "late previous workspace" });
await flush();
assert.equal(
  events.length,
  eventCountBeforeNoWorkspace,
  "switching to no workspace rejects a late Git result and its queued follow-up",
);
assert.equal(pending.length, 0);

let config;
let configLoaded = false;
let configError = true;
let finishDiscovery;
const refreshConfig = hook("refreshConfig", "selectDestination", {
  configRefreshGenerationRef: { current: 0 },
  setConfig: (value) => {
    config = typeof value === "function" ? value(config) : value;
  },
  setConfigLoaded: (value) => {
    configLoaded = value;
  },
  setConfigError: (value) => {
    configError = value;
  },
  setActiveProfileId: () => {},
  providersForConfig: (value) => value.modelProviders,
  withCouncilConfig: (value) => value,
  applyProviderCapabilityManifest: () => {},
  restoreModelCatalog: () => {},
  invoke: (command) => {
    if (command === "load_config") {
      return Promise.resolve({
        commandProfiles: [{ id: "shell" }],
        modelProviders: [{ id: "ollama", baseUrl: null, enabled: true }],
        preference: "original",
      });
    }
    if (command === "list_provider_capability_support") {
      return Promise.resolve([]);
    }
    return new Promise((resolve) => {
      finishDiscovery = resolve;
    });
  },
});
await refreshConfig();
assert.equal(
  configLoaded,
  true,
  "startup marks config ready before optional discovery",
);
assert.equal(
  configError,
  false,
  "successful config reads clear the recovery state",
);
assert.equal(
  config.preference,
  "original",
  "workspace config loads before slow local discovery",
);
config = { ...config, preference: "edited while loading" };
finishDiscovery({
  baseUrl: "http://localhost:11434/api",
  models: [{ id: "test:small", displayName: "Test", supportsTools: false }],
});
await flush();
assert.equal(
  config.preference,
  "edited while loading",
  "discovery must preserve newer preferences",
);
assert.equal(config.modelProviders[0].selectedModelId, "test:small");
await refreshConfig();
const olderDiscovery = finishDiscovery;
await refreshConfig();
const newerDiscovery = finishDiscovery;
newerDiscovery({
  baseUrl: "http://localhost:11434/api",
  models: [{ id: "new-model", displayName: "New", supportsTools: false }],
});
await flush();
olderDiscovery({
  baseUrl: "http://localhost:11434/api",
  models: [{ id: "old-model", displayName: "Old", supportsTools: false }],
});
await flush();
assert.equal(
  config.modelProviders[0].selectedModelId,
  "new-model",
  "Late discovery must not replace the newest provider model catalog",
);

// Refreshes can overlap after focus, provider changes, and recovery. A slow
// earlier success or error must never replace the newer acknowledged state.
for (const olderFails of [false, true]) {
  const loads = [];
  let current;
  let loaded = false;
  let failed = true;
  const refresh = hook("refreshConfig", "selectDestination", {
    configRefreshGenerationRef: { current: 0 },
    setConfig: (value) => {
      current = typeof value === "function" ? value(current) : value;
    },
    setConfigLoaded: (value) => {
      loaded = value;
    },
    setConfigError: (value) => {
      failed = value;
    },
    setActiveProfileId() {},
    providersForConfig: (value) => value.modelProviders,
    withCouncilConfig: (value) => value,
    applyProviderCapabilityManifest() {},
    restoreModelCatalog() {},
    invoke: (command) =>
      command === "load_config"
        ? new Promise((resolve, reject) => loads.push({ resolve, reject }))
        : Promise.resolve([]),
  });
  const older = refresh();
  const newer = refresh();
  loads[1].resolve({
    preference: "newer",
    commandProfiles: [],
    modelProviders: [],
  });
  await newer;
  if (olderFails) loads[0].reject(Error("late read failure"));
  else
    loads[0].resolve({
      preference: "older",
      commandProfiles: [],
      modelProviders: [],
    });
  await older;
  assert.equal(
    current.preference,
    "newer",
    "Late config reads must not roll back newer preferences",
  );
  assert.equal(
    loaded,
    true,
    "Late failures must not hide a successfully loaded app",
  );
  assert.equal(
    failed,
    false,
    "Late failures must not reopen configuration recovery",
  );
}
console.log(
  "Startup performance checks passed: bounded Git refresh bursts, stale-workspace suppression, failure recovery, nonblocking discovery, and config/catalog refresh ordering.",
);

const selectionStart = source.indexOf(
  '      if (action.startsWith("select-provider-model:"))',
);
const selectionEnd = source.indexOf(
  '      if (action.startsWith("select-provider-effort:"))',
  selectionStart,
);
assert.ok(selectionStart > 0 && selectionEnd > selectionStart);
for (const modelId of ["qwen3:0.6b", "namespace/model:tag", "gpt-5.6-sol"]) {
  let selected;
  runInNewContext(
    `(() => { ${source.slice(selectionStart, selectionEnd)} })()`,
    {
      action: `select-provider-model:ollama:${modelId}`,
      isProviderId: (id) => id === "ollama",
      selectProviderModel: (provider, model) => {
        selected = [provider, model];
      },
    },
  );
  assert.deepEqual(
    selected,
    ["ollama", modelId],
    "model menu actions preserve tags and namespaces",
  );
}
console.log(
  "Local-model menu checks passed: tags and namespaces reach provider selection intact.",
);

const listing = {};
const compileModule = (path) =>
  ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
    },
  }).outputText;
runInNewContext(compileModule("../apps/desktop/src/session-listing.ts"), {
  exports: listing,
});
const scope = {};
runInNewContext(compileModule("../apps/desktop/src/source-control-scope.ts"), {
  exports: scope,
  require: (id) => (id === "react" ? { useMemo: (fn) => fn() } : listing),
});
const snapshot = {
  available: true,
  workspacePath: "/workspace/a",
  files: [{ path: "changed.ts" }],
};
assert.equal(
  scope.sourceControlForWorkspace(snapshot, "/workspace/a/"),
  snapshot,
);
for (const root of [
  undefined,
  "",
  "/workspace/b",
  "/workspace/a/subfolder",
  "/workspace/ab",
]) {
  assert.equal(
    scope.sourceControlForWorkspace(snapshot, root),
    undefined,
    "snapshots cannot supply a different root or no-workspace chat",
  );
}
assert.equal(
  scope.sourceControlForWorkspace(
    { ...snapshot, workspacePath: undefined },
    "/workspace/a",
  ),
  undefined,
);
assert.equal(
  scope.sourceControlForWorkspace(
    { ...snapshot, workspacePath: 42 },
    "/workspace/a",
  ),
  undefined,
);
const ide = { sourceControl: snapshot, tabs: ["keep-editor-state"] };
assert.equal(
  scope.sourceControlForWorkspace(
    { ...snapshot, workspacePath: "/workspace/a " },
    "/workspace/a",
  ),
  undefined,
  "whitespace in a real directory name cannot alias a different workspace",
);
assert.equal(
  scope.useScopedIdeState(ide, "/workspace/a"),
  ide,
  "matching snapshots retain render identity",
);
const unownedIde = scope.useScopedIdeState(ide, "/workspace/b");
assert.equal(unownedIde.tabs, ide.tabs);
assert.equal(unownedIde.sourceControl.available, false);
assert.equal(unownedIde.sourceControl.files.length, 0);
assert.ok(
  !source.includes("ide={workbench.ide}"),
  "all IDE surfaces consume scoped data",
);
assert.ok(
  !source.includes("workbench.ide.sourceControl.files"),
  "action and baseline inputs consume scoped data",
);
assert.ok(
  /sourceControlForWorkspace\(\s*workbench\.ide\.sourceControl,\s*pane\.workspacePath,?\s*\)/.test(
    source,
  ),
  "each tiled pane validates its own workspace rather than the focused pane",
);
console.log(
  "Git snapshot ownership passed: no workspace, other roots, subfolders, malformed legacy state, pane wiring and stable matching renders.",
);

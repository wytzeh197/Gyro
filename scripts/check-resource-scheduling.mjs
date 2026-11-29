// Execute shipped hooks with controlled visibility, immutable config updates,
// and cached native readings. Counts are work measurements, not CPU estimates.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const root = new URL("../", import.meta.url);
const flush = () => new Promise(setImmediate);
const same = (a, b) => a && b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
function harness(baseline) {
  const slots = [], effects = [], timers = new Map(), listeners = new Map();
  let slot = 0, nextTimer = 0, stateChanges = 0;
  let now = 1_000_000;
  const react = {
    lazy: () => () => null,
    useRef(initial) { return slots[slot++] ??= { current: initial }; },
    useMemo(fn, deps) {
      const id = slot++;
      if (!same(slots[id]?.deps, deps)) slots[id] = { deps, value: fn() };
      return slots[id].value;
    },
    useCallback(fn, deps) { return react.useMemo(() => fn, deps); },
    useState(initial) {
      const id = slot++;
      slots[id] ??= { value: typeof initial === "function" ? initial() : initial };
      return [slots[id].value, update => {
        const value = typeof update === "function" ? update(slots[id].value) : update;
        if (!Object.is(value, slots[id].value)) stateChanges++;
        slots[id].value = value;
      }];
    },
    useEffect(fn, deps) {
      const id = slot++;
      if (!same(slots[id]?.deps, deps)) effects.push(() => {
        slots[id]?.cleanup?.();
        slots[id] = { deps, cleanup: fn() };
      });
    },
  };
  const environment = { focused: true, visible: "visible" };
  function events(target) {
    return {
      addEventListener(name, fn) {
        const key = `${target}:${name}`;
        if (!listeners.has(key)) listeners.set(key, new Set());
        listeners.get(key).add(fn);
      },
      removeEventListener(name, fn) { listeners.get(`${target}:${name}`)?.delete(fn); },
    };
  }
  function schedule(fn, ms, recurring) {
    timers.set(++nextTimer, { fn, ms, due: now + ms, recurring });
    return nextTimer;
  }
  const window = {
    __TAURI_INTERNALS__: {}, ...events("window"),
    setInterval(fn, ms) { return schedule(fn, ms, true); },
    setTimeout(fn, ms) { return schedule(fn, ms, false); },
    clearInterval(id) { timers.delete(id); },
    clearTimeout(id) { timers.delete(id); },
  };
  const document = {
    ...events("document"),
    get visibilityState() { return environment.visible; },
    hasFocus: () => environment.focused,
  };
  const modules = new Map();
  function load(file, dependencies = {}) {
    if (modules.has(file)) return modules.get(file);
    const source = baseline
      ? execFileSync("git", ["show", `${baseline}:${file}`], { cwd: root, encoding: "utf8" })
      : readFileSync(new URL(file, root), "utf8");
    const js = ts.transpileModule(source, { fileName: file, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
    const exports = {};
    runInNewContext(js, {
      exports, window, document, navigator: { onLine: true }, queueMicrotask,
      setInterval: window.setInterval, clearInterval: window.clearInterval,
      Date: class extends Date { static now() { return now; } },
      require(id) {
        if (id === "react") return react;
        if (id.endsWith("/mac-resources")) return {
          routineRefresh(fn, ms) {
            const id = window.setInterval(fn, ms);
            return () => window.clearInterval(id);
          },
        };
        if (id in dependencies) return dependencies[id];
        throw Error(`Unexpected dependency ${id} in ${file}`);
      },
    });
    modules.set(file, exports);
    return exports;
  }
  return {
    load, timers, environment,
    render(fn) { slot = 0; const result = fn(); while (effects.length) effects.shift()(); return result; },
    event(target, name) { for (const fn of listeners.get(`${target}:${name}`) ?? []) fn(); },
    tick() { for (const { fn } of [...timers.values()]) fn(); },
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...timers].sort(([, a], [, b]) => a.due - b.due)[0];
        if (!due || due[1].due > end) break;
        const [id, timer] = due;
        now = timer.due;
        if (timer.recurring) timer.due += timer.ms;
        else timers.delete(id);
        timer.fn();
        await flush();
      }
      now = end;
    },
    stateChanges: () => stateChanges,
    cleanup() { for (const value of slots) value?.cleanup?.(); },
  };
}

async function measure(baseline) {
  const usage = harness(baseline);
  const reading = { providerId: "openai", fetchedAt: "2026-11-08T12:00:00Z", windows: [{ id: "weekly", label: "Weekly", usedPercent: 42 }] };
  const state = usage.load("apps/desktop/src/provider-usage-state.ts");
  let calls = 0, ledger = 0;
  const { useProviderUsage } = usage.load("apps/desktop/src/use-provider-usage.ts", {
    "@tauri-apps/api/core": { invoke: async () => { calls++; return structuredClone(reading); } },
    "@tauri-apps/api/event": { listen: async () => () => {} },
    "@gyro-dev/ui": { providerSupportsUsage: () => true },
    "./provider-usage-state": state,
  });
  const notify = () => {};
  const refreshProviderLedger = async () => { ledger++; };
  let api;
  for (let index = 0; index < 20; index++) {
    api = usage.render(() => useProviderUsage({ notify, refreshProviderLedger, backgroundUsageProviderIds: ["openai"], backgroundLedgerProviderIds: ["openai"] }));
    await flush();
  }
  const configCalls = calls;
  const startChanges = usage.stateChanges();
  usage.tick();
  await flush();
  const cachedReadingStateChanges = usage.stateChanges() - startChanges;
  usage.environment.focused = false;
  const beforeBackground = calls;
  for (let tick = 0; tick < 60; tick++) { usage.tick(); await flush(); }
  const unfocusedCalls = calls - beforeBackground;
  const beforeExplicit = calls;
  await api.refreshProviderUsage("openai", false, true);
  assert.equal(calls - beforeExplicit, 1, "Explicit post-turn reads must work while unfocused");
  usage.environment.focused = true;
  const beforeFocus = calls;
  usage.event("window", "focus");
  await flush();
  assert.equal(calls - beforeFocus, 1, "Focus must refresh immediately");
  usage.cleanup();
  assert.equal(usage.timers.size, 0);

  const explorer = harness(baseline);
  const { useWorkspaceExplorerFiles } = explorer.load("apps/desktop/src/workspace-explorer.ts", {
    "@gyro-dev/ui/workspace-project": { workspaceExplorerRootEntryGroup: () => "source" },
  });
  explorer.render(() => useWorkspaceExplorerFiles([], async () => [], notify));
  const collapsedExplorerTimers = explorer.timers.size;
  explorer.cleanup();

  const language = harness(baseline);
  let disposals = 0, diagnosticPolls = 0;
  const { useLanguageSessions } = language.load("apps/desktop/src/editor/use-language-sessions.ts", {
    "@tauri-apps/api/core": {},
    "@gyro-dev/ui": {
      workspaceRootForPath: roots => roots[0], isWorkspaceTrusted: () => true,
      editorFilePolicy: () => ({ binary: false, limited: false }),
      resolveLanguage: () => ({ id: "typescript", lsp: { command: "fixture-lsp" } }),
    },
    "../tauri-runtime": { isTauriRuntime: () => true },
    "./language-sessions": { LanguageSessions: class {
      async reconcile() {} async dispose() { disposals++; } async poll() { diagnosticPolls++; }
    } },
  });
  const languageOptions = { roots: [], buffers: {}, languageOverrides: {}, trust: {}, onState: notify, onMessages: notify };
  language.render(() => useLanguageSessions(languageOptions));
  const emptyEditorTimers = language.timers.size;
  language.render(() => useLanguageSessions({ ...languageOptions, roots: ["/fixture"], buffers: { "/fixture/a.ts": { content: "const a = 1;", sizeBytes: 12 } } }));
  assert.equal(language.timers.size, 1, "An eligible editor must retain diagnostic polling");
  language.tick();
  assert.equal(diagnosticPolls, 1);
  language.environment.visible = "hidden";
  language.tick();
  assert.equal(diagnosticPolls, 1, "Hidden windows must not poll diagnostics");
  language.environment.visible = "visible";
  language.event("document", "visibilitychange");
  if (!baseline) assert.equal(diagnosticPolls, 2, "Visibility restores current diagnostics immediately");
  language.render(() => useLanguageSessions(languageOptions));
  assert.equal(disposals, 0, "Removing a timer must not prematurely dispose the shared manager");
  if (!baseline) assert.equal(language.timers.size, 0);
  language.cleanup();
  await flush();
  assert.equal(disposals, 1, "Unmount still releases the language manager");

  const sessions = harness(baseline);
  const { LanguageSessions } = sessions.load("apps/desktop/src/editor/language-sessions.ts", {
    "./document-uri": { canonicalFileUri: path => `file://${path}` },
  });
  const pendingPolls = [];
  const manager = new LanguageSessions({
    transport: {
      start: async doc => ({ serverId: doc.root, message: "ready" }),
      send: async (_id, method) => method === "$/gyro/poll"
        ? new Promise(resolve => pendingPolls.push(resolve)) : { status: "sent" },
      stop: async () => {},
    },
    onState: notify, onMessages: notify,
  });
  await manager.reconcile(["/first", "/second"].map(root => ({
    root, path: `${root}/a.ts`, languageId: "typescript", command: "fixture-lsp", content: "fixture",
  })));
  const polls = Array.from({ length: 60 }, () => manager.poll());
  await flush();
  const slowLanguagePollRequests = pendingPolls.length;
  pendingPolls.forEach(resolve => resolve({ status: "ok" }));
  await Promise.all(polls);
  await manager.dispose();
  return { configCalls, cachedReadingStateChanges, unfocusedCalls, collapsedExplorerTimers, emptyEditorTimers, slowLanguagePollRequests };
}

async function measureTerminal() {
  const terminal = harness();
  const refreshed = [];
  let outputChanged;
  let unsubscribed = false;
  let subscriptionFails = false;
  const { watchTerminalOutput } = terminal.load("apps/desktop/src/terminal-output-updates.ts", {
    "@tauri-apps/api/event": {
      listen: async (name, handler) => {
        assert.equal(name, "gyro://terminal-output-changed");
        if (subscriptionFails) throw new Error("event unavailable");
        outputChanged = (payload) => handler({ payload });
        return () => { unsubscribed = true; };
      },
    },
  });
  const refresh = async (...call) => { refreshed.push(call); };
  const stop = watchTerminalOutput(["visible"], refresh);
  await flush();
  assert.deepEqual(refreshed.splice(0), [["visible", true]]);

  for (let now = 100; now <= 10_000; now += 100) {
    for (const { fn, ms } of terminal.timers.values()) if (now % ms === 0) fn();
  }
  const idleTerminalReadsInTenSeconds = refreshed.splice(0).length;
  assert.equal(idleTerminalReadsInTenSeconds, 10);
  outputChanged(["different", "visible"]);
  outputChanged(null);
  assert.deepEqual(refreshed.splice(0), [["visible", true], ["visible", true]]);

  terminal.environment.visible = "hidden";
  terminal.event("document", "visibilitychange");
  outputChanged(["visible"]);
  assert.equal(terminal.timers.size, 0);
  assert.equal(refreshed.length, 0);
  terminal.environment.visible = "visible";
  terminal.event("document", "visibilitychange");
  assert.deepEqual(refreshed.splice(0), [["visible", true]]);
  stop();
  assert.ok(unsubscribed);
  assert.equal(terminal.timers.size, 0);

  subscriptionFails = true;
  const stopFallback = watchTerminalOutput(["visible"], refresh);
  await flush();
  assert.equal([...terminal.timers.values()][0].ms, 100);
  stopFallback();
  assert.equal(terminal.timers.size, 0);
  return { idleTerminalReadsInTenSeconds };
}

async function measureRemoteAccess(baseline) {
  const remote = harness(baseline);
  const element = (tag, props) => ({ tag, props });
  const { RemoteWorkspaceRoot } = remote.load("apps/desktop/src/remote-access/root.tsx", {
    "react/jsx-runtime": { jsx: element, jsxs: element },
    "@gyro-dev/ui": { Dialog: {} },
    "../../../../packages/ui/src/remote-access-context": { RemoteAccessSlots: {} },
    "./context": { RemoteAccessContext: {} },
    "./client": remote.load("apps/desktop/src/remote-access/client.ts"),
    "./ports": {},
    "./remote-access.css": {},
    "./catalog": { useRemoteCatalog: () => ({ catalogs: [], refresh() {} }) },
    "./navigation": {},
  });
  let statusReads = 0, projectSyncs = 0;
  let onNativeChange;
  let status = { settings: { enabled: false }, peers: [], sshHosts: [] };
  const ports = {
    async invoke(command, args) {
      if (command === "remote_access_status") {
        statusReads++;
        return structuredClone(status);
      }
      assert.equal(command, "remote_access_action");
      if (args.request.action === "syncProjects") projectSyncs++;
      return null;
    },
    async listen(event, callback) {
      assert.equal(event, "gyro://remote-access-changed");
      onNativeChange = callback;
      return () => { onNativeChange = undefined; };
    },
  };
  const render = () => remote.render(() => RemoteWorkspaceRoot({ ports }));
  render();
  await flush();
  const projects = [{ path: "/first", name: "First" }];
  render().props.children.props.value.syncProjects(projects);
  assert.equal(projectSyncs, 1, "Sidebar changes sync even with hosting disabled");
  await flush();
  const idleReads = statusReads;
  const idleSyncs = projectSyncs;
  await remote.advance(60_000);
  const disabledRemoteStatusReadsPerMinute = statusReads - idleReads - (projectSyncs - idleSyncs);
  const disabledProjectSyncsPerMinute = projectSyncs - idleSyncs;

  status = { ...status, settings: { enabled: true } };
  onNativeChange();
  await flush();
  assert.equal(render().props.value.status.settings.enabled, true);
  await flush();
  const activeReads = statusReads;
  await remote.advance(5_000);
  assert.equal(statusReads - activeReads, 1, "Active access keeps foreground polling");
  remote.environment.focused = false;
  remote.event("window", "blur");
  const backgroundReads = statusReads;
  const backgroundSyncs = projectSyncs;
  await remote.advance(60_000);
  assert.equal(projectSyncs - backgroundSyncs, 1, "Hosting reconciles mounted folders in the background");
  const backgroundRemoteStatusReadsPerMinute = statusReads - backgroundReads - 1;

  status = { ...status, pairing: true };
  onNativeChange();
  await flush();
  const context = render().props.value;
  assert.equal(context.status.pairing, true, "Native events update status while unfocused");
  const beforeAction = statusReads;
  await context.action({ action: "fixture" });
  assert.equal(statusReads - beforeAction, 1, "Manual actions refresh while unfocused");
  if (!baseline) {
    const beforeFocus = statusReads;
    remote.environment.focused = true;
    remote.event("window", "focus");
    await flush();
    assert.equal(statusReads - beforeFocus, 1, "Returning to Gyro refreshes immediately");
    remote.environment.visible = "hidden";
    remote.event("document", "visibilitychange");
    assert.deepEqual([...remote.timers.values()].map((timer) => timer.ms), [60_000]);
    assert.deepEqual({ disabledRemoteStatusReadsPerMinute, disabledProjectSyncsPerMinute, backgroundRemoteStatusReadsPerMinute }, {
      disabledRemoteStatusReadsPerMinute: 0,
      disabledProjectSyncsPerMinute: 0,
      backgroundRemoteStatusReadsPerMinute: 0,
    });
  }
  remote.cleanup();
  assert.equal(remote.timers.size, 0);
  assert.equal(onNativeChange, undefined);
  return { disabledRemoteStatusReadsPerMinute, disabledProjectSyncsPerMinute, backgroundRemoteStatusReadsPerMinute };
}

async function checkEditorSaves() {
  const renderer = harness();
  const autoSave = renderer.load("apps/desktop/src/editor/use-auto-save.ts");
  const { useAutoSave } = autoSave;
  const modes = { a: "afterDelay", b: "afterDelay", c: "onFocusChange", d: "off" };
  const settingsForPath = path => modes[path] && { filesAutoSave: modes[path], filesAutoSaveDelay: 100 };
  let buffers = Object.fromEntries(["a", "b", "c", "d", "outside"].map(path =>
    [path, { path, content: "draft", savedContent: "original", status: "dirty" }]));
  const saved = [];
  const render = activePath => renderer.render(() => useAutoSave({
    settingsForPath, buffers, activePath, save: async path => { saved.push(path); },
  }));
  render("c");
  await renderer.advance(50);
  buffers = { ...buffers, b: { ...buffers.b, content: "still typing" } };
  render("d");
  assert.deepEqual(saved, ["c"], "Leaving a file uses its own focus-change policy");
  await renderer.advance(50);
  assert.deepEqual(saved, ["c", "a"], "Typing in B must not postpone A");
  await renderer.advance(50);
  assert.deepEqual(saved, ["c", "a", "b"]);
  saved.length = 0;
  buffers = { ...buffers, b: { ...buffers.b, status: "conflict" } };
  render("d");
  renderer.event("window", "blur");
  assert.deepEqual(saved, ["a", "c"], "Blur skips conflicts, disabled folders, and files outside the workspace");
  renderer.cleanup();
  assert.equal(renderer.timers.size, 0);

  const host = harness();
  const writes = [];
  let disk = { content: "external", contentHash: "hash4", truncated: false };
  const { useEditorSave } = host.load("apps/desktop/src/editor/use-editor-save.ts", {
    "@gyro-dev/ui": { workspaceRootForPath: (roots, path) => roots.find(root => path.startsWith(root + "/")) },
    "@tauri-apps/api/core": { invoke(command, { request }) {
      if (command === "read_workspace_file_full") return Promise.resolve(disk);
      assert.equal(command, "write_workspace_file");
      return new Promise((resolve, reject) => writes.push({ request, resolve, reject }));
    } },
    "../tauri-runtime": { isTauriRuntime: () => true },
    "./edit-recovery": { hasEditRecovery: () => false },
    "./use-auto-save": autoSave,
  });
  const path = "/fixture/a";
  const live = { current: { [path]: { path, content: "draft one", savedContent: "base", contentHash: "hash0", status: "dirty" } } };
  const viewUpdates = [];
  const save = host.render(() => useEditorSave({
    roots: ["/fixture"], buffers: live, settingsForPath: () => settingsForPath("a"),
    formatBeforeSave: async () => {}, dispatch: () => {}, notify: () => {}, appendEvent: async () => {},
    selectedPath: { current: "/fixture/b" }, setFileContent: value => viewUpdates.push(value),
  }));
  const first = save(path, { quiet: true });
  await flush();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].request.content, "draft one");
  assert.equal(writes[0].request.expectedHash, "hash0");
  live.current[path] = { ...live.current[path], content: "draft two" };
  const second = save(path), duplicate = save(path);
  assert.equal(writes.length, 1, "Manual and automatic requests share the pending write");
  writes[0].resolve({ path, content: "draft one", contentHash: "hash1", sizeBytes: 9 });
  await first;
  await flush();
  assert.equal(writes.length, 2);
  assert.equal(writes[1].request.content, "draft two");
  assert.equal(writes[1].request.expectedHash, "hash1", "A queued save must use the last successful base");
  writes[1].resolve({ path, content: "draft two", contentHash: "hash2", sizeBytes: 9 });
  assert.deepEqual(await Promise.all([second, duplicate]), [true, true]);
  assert.equal(writes.length, 2, "An already-saved buffer is not written again");
  assert.equal(live.current[path].status, "saved");
  assert.deepEqual(viewUpdates, [], "A background save cannot replace the foreground editor");
  live.current[path] = { ...live.current[path], content: "draft three", status: "dirty" };
  const failed = save(path), queued = save(path);
  await flush();
  writes[2].reject(Error("file changed on disk"));
  assert.deepEqual(await Promise.all([failed, queued]), [false, false]);
  assert.equal(writes.length, 3, "A failed write must not retry automatically");
  assert.equal(live.current[path].content, "draft three");
  const retry = save(path);
  await flush();
  delete live.current[path];
  writes[3].resolve({ path, content: "draft three", contentHash: "hash3", sizeBytes: 11 });
  assert.equal(await retry, true);
  assert.equal(live.current[path], undefined, "Completing a write must not restore a closed buffer");
  live.current[path] = { path, content: "old draft", savedContent: "old base", status: "dirty" };
  assert.equal(await save(path), false);
  assert.equal(writes.length, 4, "A legacy draft cannot overwrite a changed file without a hash receipt");
  disk = { ...disk, content: "old base" };
  const recovered = save(path);
  await flush();
  assert.equal(writes[4].request.expectedHash, "hash4");
  writes[4].resolve({ path, content: "old draft", contentHash: "hash5", sizeBytes: 9 });
  assert.equal(await recovered, true);
  host.cleanup();
}
await checkEditorSaves();

const after = await measure();
assert.deepEqual(after, { configCalls: 1, cachedReadingStateChanges: 0, unfocusedCalls: 0, collapsedExplorerTimers: 0, emptyEditorTimers: 0, slowLanguagePollRequests: 2 });
const baselineIndex = process.argv.indexOf("--baseline");
const baseline = baselineIndex < 0 ? undefined : process.argv[baselineIndex + 1];
const result = {
  schema: "gyro.resource-scheduling.v1", evidence: "Actual hook execution with controlled clocks and stub native transports; not a native CPU or RAM measurement",
  ...(baseline ? { baseline, before: { ...await measure(baseline), ...await measureRemoteAccess(baseline) } } : {}),
  after: { ...after, ...await measureTerminal(), ...await measureRemoteAccess() },
};
const outputIndex = process.argv.indexOf("--output");
if (outputIndex >= 0) writeFileSync(process.argv[outputIndex + 1], JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify(result, null, 2));

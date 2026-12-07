// Replay production scheduling and stream handlers with a deterministic clock.
// Work counts are comparable across machines. They do not measure OS wakeups.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const dir = new URL("../apps/desktop/src/", import.meta.url);
const source = name => readFileSync(new URL(name, dir), "utf8");
const app = source("App.tsx");
const compile = s => ts.transpileModule(s, { compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
} }).outputText;
const flush = () => new Promise(setImmediate);

async function replay(stages, streamPressure = 0) {
  const window = new EventTarget(), document = new EventTarget();
  let now = 0, sequence = 0, timerFirings = 0;
  const timers = new Map();
  function schedule(run, delay, repeating) {
    timers.set(++sequence, { run, at: now + delay, interval: repeating ? delay : 0 });
    return sequence;
  }
  window.setTimeout = (run, ms) => schedule(run, ms, false);
  window.setInterval = (run, ms) => schedule(run, ms, true);
  window.clearTimeout = window.clearInterval = id => timers.delete(id);
  window.requestAnimationFrame = run => schedule(run, 64, false); // Busy renderer
  window.cancelAnimationFrame = window.clearTimeout;
  document.hidden = false;
  Object.defineProperty(document, "visibilityState", { get: () => document.hidden ? "hidden" : "visible" });
  document.hasFocus = () => !document.hidden;
  const advance = ms => {
    const end = now + ms;
    for (;;) {
      const entry = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
      if (!entry || entry[1].at > end) break;
      const [id, task] = entry;
      now = task.at;
      if (task.interval) task.at += task.interval;
      else timers.delete(id);
      timerFirings++;
      task.run();
    }
    now = end;
  };
  const ctx = { window, document, Event, performance: { now: () => now }, queueMicrotask };
  function load(name, dependencies = {}) {
    const exports = {};
    runInNewContext(compile(source(name)), { ...ctx, exports, require: id => {
      assert.ok(id in dependencies, id);
      return dependencies[id];
    } });
    return exports;
  }
  const base = { revision: 1, bytes: 8 * 1024 ** 3, processors: 8, pressure: 0, lowPower: false, hot: false, stages };
  const policy = load("mac-resource-policy.ts");
  let publish;
  const resources = load("mac-resources.ts", {
    "./tauri-runtime": { isTauriRuntime: () => true },
    "./mac-resource-policy": policy,
    "@tauri-apps/api/core": { invoke: async () => base },
    "@tauri-apps/api/event": { listen: async (_, fn) => { publish = fn; return () => {}; } },
  });
  assert.equal(resources.adaptiveRender(), false);
  const stop = resources.observeMacResources();
  await flush();
  let revision = base.revision;
  const send = patch => publish({ payload: { ...base, revision: ++revision, ...patch } });
  const limit = () => policy.backgroundReadLimit(resources.macSnapshot());
  assert.equal(resources.adaptiveRender(), stages.includes("render"));
  if (stages.length) {
    assert.equal(limit(), 2);
    send({ bytes: 32 * 1024 ** 3 }); assert.equal(limit(), 4);
    send({ processors: 1 }); assert.equal(limit(), 1);
    send({ pressure: 2, hot: true }); assert.equal(limit(), 1);
    send({}); advance(29_999); assert.equal(limit(), 1);
    send({ lowPower: true }); advance(1); assert.equal(limit(), 2);
    assert.equal(resources.macSnapshot().lowPower, true);
    publish({ payload: base }); assert.equal(resources.macSnapshot().revision, revision);
    send({}); advance(30_000);
    resources.outputPacer.sample(); advance(64);
    assert.equal(resources.outputPacer.delayed(), true);
    resources.outputPacer.sample();
    send({ pressure: 1 });
    assert.equal(resources.adaptiveRender(), false);
    advance(64); assert.equal(resources.outputPacer.delayed(), false);
    send({}); advance(29_999); assert.equal(resources.adaptiveRender(), false);
    send({ pressure: 1 }); advance(1); assert.equal(resources.adaptiveRender(), false);
    send({}); advance(30_000); assert.equal(resources.adaptiveRender(), true);
  }
  let peakReads = 0;
  const pending = new Map(), order = [];
  const keys = Array.from({ length: 12 }, (_, i) => i);
  for (const key of keys) {
    const job = { priority: () => key === 8 ? 0 : 2, read: () => new Promise(resolve => {
      order.push(key); pending.set(key, resolve); peakReads = Math.max(peakReads, pending.size);
    }) };
    resources.backgroundReads.queue(job);
    resources.backgroundReads.queue(job);
  }
  resources.backgroundReads.drain();
  if (stages.length) assert.equal(order[0], 8);
  while (pending.size) {
    for (const resolve of pending.values()) resolve();
    pending.clear();
    await flush();
  }
  assert.equal(order.length, keys.length);

  // Replay the same text and lifecycle events through App's actual batcher.
  const flushStart = app.indexOf("  const flushProviderStreamBatches = useCallback");
  const flushEnd = app.indexOf("  useProviderCapabilityEvents(", flushStart);
  const start = app.indexOf("  const scheduleProviderStreamFlush = useCallback");
  const end = app.indexOf("  turnTiming.useTurnTiming", start);
  assert.ok(flushStart >= 0 && flushEnd > flushStart && start > flushEnd && end > start);
  const batches = new Map(), timerRef = {}, turnRef = { current: new Map() };
  const sending = new Set();
  let paints = 0, firstText, text = "";
  const handlerSource = app.slice(flushStart, flushEnd) + app.slice(start, end);
  const process = runInNewContext(compile(handlerSource + "\nprocessProviderChatStreamEvent;"), {
    ...ctx, useCallback: fn => fn, ...resources, PROVIDER_STREAM_FLUSH_MS: 80,
    providerStreamFlushTimerRef: timerRef, providerStreamBatchRef: { current: batches },
    visibleChatSessionIdsRef: { current: new Set(["anthropic", "openai", "gemini"]) },
    sendingSessionIdsRef: { current: sending },
    providerStreamBatchKey: (s, t) => s + ":" + t, firstTextTurnRef: turnRef,
    applyProviderChatStreamDeltas(_ref, _set, frames) {
      firstText ??= now;
      paints++;
      for (const frame of frames) text += frame.textDelta;
    },
    clearProviderSignInRejection() {},
    recordProviderSignInRejection() {}, dispatchWorkbench() {}, setEventsForSession() {},
    isProviderId: () => false, optimisticEventsRef: { current: new Map() },
    applyProviderChatStreamEvent() {}, settleOpenProviderActivitiesForTurn() {},
    applyProviderChatStreamPresentation() {},
  });
  send({ pressure: streamPressure });
  const began = now;
  for (const providerId of ["anthropic", "openai", "gemini"]) {
    const frame = { providerId, sessionId: providerId, turnId: "turn-1" };
    for (let i = 0; i < 200; i++) {
      process({ ...frame, phase: "delta", textDelta: "x" });
      advance(5);
    }
    process({ ...frame, phase: "completed" });
    assert.equal(batches.size, 0);
  }
  assert.equal(text, "x".repeat(600));
  const sequentialUpdates = paints;
  // An activity in a different chat cannot force pending background output to
  // paint early, or cancel the original timeout for the nine remaining chats.
  for (let i = 0; i < 10; i++) process({
    sessionId: "worker" + i, turnId: "t", phase: "delta", textDelta: String(i),
  });
  const scheduled = timerRef.current;
  advance(10);
  process({ sessionId: "worker3", turnId: "t", phase: "activity" });
  assert.equal(batches.size, 9);
  assert.equal(text.slice(-1), "3");
  assert.equal(timerRef.current, scheduled);
  process({ sessionId: "worker0", turnId: "t", phase: "completed" });
  assert.equal(batches.size, 8);
  assert.equal(text.slice(-2), "30");
  advance(160);
  assert.equal(batches.size, 0);
  assert.equal(text.slice(-10), "3012456789");

  sending.add("openai"); sending.add("worker0");
  process({ sessionId: "worker0", turnId: "next", phase: "delta", textDelta: "background" });
  const deadline = timerRef.current;
  process({ sessionId: "openai", turnId: "next", phase: "delta", textDelta: "visible" });
  assert.ok(text.endsWith("visible"));
  assert.equal(timerRef.current, deadline);
  assert.equal(batches.size, 1);
  advance(160);
  assert.ok(text.endsWith("visiblebackground"));

  send({}); advance(30_000);

  let catalogs = new Map(keys.map(k => [String(k), { branches: ["branch".repeat(300)] }]));
  let stopMemory;
  const trims = [];
  const memory = load("use-inactive-cache-pressure.ts", {
    react: { useRef: current => ({ current }), useEffect: fn => { stopMemory = fn(); } },
    "@tauri-apps/api/core": { invoke: async (_, args) => trims.push(args) },
    "./mac-resources": resources,
  });
  memory.useInactiveCachePressure(["0", "1"], update => { catalogs = update(catalogs); }, v => v);
  const inactiveBytes = () => Buffer.byteLength(JSON.stringify([...catalogs].filter(([k]) => k !== "0" && k !== "1")));
  send({ pressure: 1 });
  const retainedInactiveBytes = inactiveBytes();
  if (stages.length) {
    assert.equal(catalogs.size, 7);
    send({ pressure: 2 });
    assert.deepEqual([...catalogs.keys()], ["0", "1"]);
    assert.deepEqual(trims.map(t => [...t.activeRoots]), [["0", "1"], ["0", "1"]]);
  }
  stopMemory();
  send({}); advance(30_000);
  send({ lowPower: true });
  // Settle the outstanding render-frame observation before counting idle ticks.
  advance(100);
  let fallbackChecks = 0;
  const stopFallback = resources.routineRefresh(() => fallbackChecks++, 3000, true);
  advance(9000); assert.equal(fallbackChecks, 3); stopFallback();
  const stops = [15_000, 20_000, 60_000].map(ms => resources.routineRefresh(() => {}, ms));
  const before = timerFirings;
  advance(120_000);
  const idleTimerCallbacks = timerFirings - before;
  document.hidden = true; document.dispatchEvent(new Event("visibilitychange"));
  if (stages.length) assert.equal(timers.size, 0);
  advance(60_000);
  document.hidden = false; document.dispatchEvent(new Event("visibilitychange"));
  for (const dispose of stops) dispose();
  stop();
  assert.equal(timers.size, 0);
  return { peakReads, retainedInactiveBytes, textUpdates: sequentialUpdates, firstTextMs: firstText - began, idleTimerCallbacks };
}
const baseline = await replay([]);
const stages = ["workspace", "render", "memory", "energy"];
const adaptive = await replay(stages);
for (const pressure of [1, 2, null]) {
  const fallback = await replay(stages, pressure);
  assert.equal(fallback.firstTextMs, baseline.firstTextMs);
  assert.equal(fallback.textUpdates, baseline.textUpdates);
}
assert.ok(adaptive.peakReads <= baseline.peakReads * 0.75);
assert.ok(adaptive.textUpdates <= baseline.textUpdates * 0.8);
assert.equal(adaptive.firstTextMs, 0);
assert.ok(adaptive.retainedInactiveBytes <= baseline.retainedInactiveBytes * 0.8);
assert.ok(adaptive.idleTimerCallbacks <= baseline.idleTimerCallbacks * 0.8);
console.log(JSON.stringify({ baseline, adaptive }, null, 2));

// Check the renderer's actual effect with xterm's write/reset boundary stubbed.
{
  const { terminalOutputUpdate } = await import("../apps/desktop/src/terminal-output.ts");
  const renderer = source("live-terminal-pane.tsx");
  const from = renderer.indexOf("  const flushOutput = useCallback");
  const to = renderer.indexOf("  const renderedOutputRef", from);
  const effect = renderer.lastIndexOf("  useEffect(() => {", renderer.indexOf("    const nextOutput = pane.output"));
  const end = renderer.indexOf("  useEffect(() => {", effect + 5);
  assert.ok(from >= 0 && to > from && effect > to && end > effect);
  const writes = [], timers = new Map();
  let id = 0;
  const ctx = {
    window: { clearTimeout: id => timers.delete(id), setTimeout: fn => { timers.set(++id, fn); return id; } },
    pane: {}, pendingWrites: { current: [] }, paintTimer: {}, renderedOutputRef: { current: "" },
    renderedCursorRef: {}, useEffect: run => run(), useCallback: run => run,
    terminalRef: { current: { write: data => writes.push(data), reset: () => writes.push("<reset>") } },
    markParsed() {}, modesRef: { current: new Map() },
    adaptiveRender: () => true, outputPacer: { sample() {}, delayed: () => true }, terminalOutputUpdate,
  };
  ctx.flushOutput = runInNewContext(compile(renderer.slice(from, to) + "\nflushOutput;"), ctx);
  const code = compile(renderer.slice(effect, end));
  function render(output, generation, status = "running") {
    ctx.pane = { output, outputCursor: { start: 0, end: output.length, generation }, status };
    runInNewContext(code, ctx);
  }
  render("A", "first"); render("AB", "first"); render("ABC", "first");
  assert.deepEqual(writes.splice(0), ["<reset>", "A"]);
  assert.equal(timers.size, 1);
  render("ABC", "first", "done");
  assert.deepEqual(writes.splice(0), ["BC"]);
  render("ABCD", "first"); render("NEW", "second");
  assert.deepEqual(writes, ["<reset>", "NEW"]);
  assert.equal(timers.size, 0);
}

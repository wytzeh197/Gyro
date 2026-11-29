// node --expose-gc scripts/benchmark-chat-updates.mjs [path to the checkout being measured]
// JS-side work only. The native benchmark handles process footprint, GPU and keyboard latency.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const sourceRoot = resolve(process.argv[2] ?? ".");
const source = (name) => import(pathToFileURL(resolve(sourceRoot, name)));
const { deriveMenuBarSnapshot, deriveLatestMenuBarOutcome } = await source("apps/desktop/src/menu-bar-state.ts");
const { sessionApprovalCounts, sessionQuestionCounts } = await source("packages/ui/src/session-approvals.ts");
const { applyProviderChatStreamContextUsage } = await source("apps/desktop/src/provider-stream-events.ts");

const sessions = Array.from({ length: 10 }, (_, index) => ({
  id: "agent" + index, title: "Task " + index, providerId: "openai",
  providerLabel: "OpenAI", modelId: "example", modelLabel: "Example",
}));

function event(sessionId, turn, kind, message, payload = {}) {
  return {
    id: [sessionId, turn, kind, payload.kind].join("-"), sessionId, turnId: "turn" + turn,
    createdAt: new Date(1700000000000 + turn * 1000).toISOString(), kind, message, payload,
  };
}

function jobUpdates() {
  const sessionEventsById = {};
  for (const { id } of sessions) {
    const events = [];
    for (let turn = 0; turn < 80; turn++) {
      events.push(event(id, turn, "user-message", "Run the build"),
        event(id, turn, "system-event", "Building", { kind: "provider-activity" }),
        event(id, turn, "assistant-message", "Build complete.", { kind: "provider-response" }),
        event(id, turn, "system-event", "Finished", { kind: "provider-status", status: "done" }));
    }
    events.push(event(id, 80, "user-message", "Run once more"),
      event(id, 80, "assistant-message", "", { kind: "provider-stream", streaming: true }));
    sessionEventsById[id] = events;
  }
  const sendingSessionIds = sessions.map(({ id }) => id);
  const input = { sessions, sessionEventsById, sendingSessionIds, automations: [], theme: "dark",
    reduceMotion: false, notifications: { enabled: true } };
  let previous = "", submittedBytes = 0, submissions = 0, snapshot;
  const cpu = process.cpuUsage(), start = performance.now();
  for (let update = 0; update < 240; update++) {
    for (const { id } of sessions) {
      const next = sessionEventsById[id].slice();
      const last = next.at(-1);
      next[next.length - 1] = { ...last, message: last.message + " The build completed successfully." };
      sessionEventsById[id] = next;
    }
    sessionApprovalCounts(sessions, sessionEventsById);
    sessionQuestionCounts(sessions, sessionEventsById, sendingSessionIds);
    input.outcome = deriveLatestMenuBarOutcome(sessions, sessionEventsById, []);
    snapshot = deriveMenuBarSnapshot(input);
    // App.tsx submits a snapshot to set_menu_bar_snapshot only when this JSON changes.
    const serialized = JSON.stringify(snapshot);
    if (serialized === previous) continue;
    submissions++;
    submittedBytes += Buffer.byteLength(serialized);
    previous = serialized;
  }
  const wallMs = performance.now() - start, used = process.cpuUsage(cpu);
  assert.equal(snapshot.totalActive, 10);
  assert.equal(snapshot.jobs.length, 10);
  assert.ok(snapshot.jobs.every(job => job.detail.startsWith("The build completed")));
  return { wallMs, cpuMs: (used.user + used.system) / 1000, submissions, submittedBytes };
}

function retainedHistory() {
  const histories = sessions.map(() => []), optimistic = { current: new Map() };
  for (let turn = 0; turn < 100; turn++) {
    for (const [index, { id }] of sessions.entries()) {
      const request = event(id, turn, "user-message", "Run build");
      histories[index].push(request);
      optimistic.current.set(id, [request]);
      applyProviderChatStreamContextUsage(optimistic, update => { histories[index] = update(histories[index]); }, {
        sessionId: id, turnId: request.turnId, providerId: "openai", modelId: "example",
        phase: "context-usage", contextWindowSource: "runtime", contextUsage: { inputTokens: turn + 1, outputTokens: 0 },
      });
      assert.equal(histories[index].at(-1).payload.contextUsage.inputTokens, turn + 1);
      histories[index].push(event(id, turn, "assistant-message", "Finished", { kind: "provider-response" }),
        event(id, turn, "system-event", "Done", { kind: "provider-status", status: "done" }));
      optimistic.current.delete(id);
    }
  }
  return histories;
}

if (!global.gc) throw Error("Run with node --expose-gc so retained heap can be measured after collection.");
jobUpdates();
const jobs = Array.from({ length: 5 }, jobUpdates);
retainedHistory();
global.gc();
const startHeap = process.memoryUsage().heapUsed;
const histories = retainedHistory();
global.gc();
const retainedHeapBytes = process.memoryUsage().heapUsed - startHeap;
const heap = { retainedHeapBytes, serializedHistoryBytes: Buffer.byteLength(JSON.stringify(histories)),
  sessions: histories.length, eventsPerSession: histories[0].length };
console.log(JSON.stringify({ jobs, heap }, null, 2));

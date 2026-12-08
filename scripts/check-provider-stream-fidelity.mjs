import assert from "node:assert/strict";

import {
  CHAT_RESPONSE_TRUNCATION_SUFFIX,
  MAX_CHAT_RESPONSE_CHARS,
  PROVIDER_STREAM_GAP_WAIT_MS,
  applyProviderChatStreamDeltas,
  flushExpiredProviderStreamGaps,
  nextProviderStreamGapDeadline,
  orderProviderChatStreamEvent,
  truncateChatResponse,
  upsertStreamingAssistantEvent,
} from "../apps/desktop/src/provider-stream-events.ts";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";

// Offline fidelity check for the provider-event boundary in
// docs/performance-contract.md: "latency, duplicates, and missing sequence
// gaps". The ordering layer trades a lost IPC frame for liveness, so this
// script measures what that trade costs and asserts what it must never cost:
// text that arrived is never dropped, duplicated, or reordered.
//
// The dispatcher runs on a virtual clock, so the numbers are reproducible and
// the gap-recovery timer is exercised for real rather than simulated.

function loadProviderStreamDispatcher() {
  // The dispatcher imports its sibling without a file extension, which Node's
  // transpile-only loader cannot resolve. Transpiling it the way
  // check-backend-responsiveness.mjs does reuses the real timer logic instead of
  // a copy of it that could drift.
  const exports = {};
  runInNewContext(
    ts.transpileModule(
      readFileSync(
        new URL(
          "../apps/desktop/src/provider-stream-dispatcher.ts",
          import.meta.url,
        ),
        "utf8",
      ),
      {
        compilerOptions: {
          target: ts.ScriptTarget.ES2022,
          module: ts.ModuleKind.CommonJS,
        },
      },
    ).outputText,
    {
      exports,
      require: () => ({
        orderProviderChatStreamEvent,
        nextProviderStreamGapDeadline,
        flushExpiredProviderStreamGaps,
      }),
    },
  );
  return exports;
}

const dispatcherModule = loadProviderStreamDispatcher();

function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function virtualClock() {
  let now = 0;
  let nextTimerId = 1;
  const timers = new Map();
  const advanceTo = (target) => {
    for (;;) {
      let dueId;
      let due;
      for (const [id, timer] of timers) {
        if (timer.at <= target && (!due || timer.at < due.at)) {
          dueId = id;
          due = timer;
        }
      }
      if (!due) {
        break;
      }
      timers.delete(dueId);
      now = Math.max(now, due.at);
      due.callback();
    }
    now = Math.max(now, target);
  };
  return {
    clock: {
      now: () => now,
      setTimer: (callback, delay) => {
        const id = nextTimerId;
        nextTimerId += 1;
        timers.set(id, { at: now + Math.max(0, delay), callback });
        return id;
      },
      clearTimer: (id) => timers.delete(id),
    },
    advanceTo,
    advance: (by) => advanceTo(now + by),
    pendingTimers: () => timers.size,
  };
}

function buildFrames({ deltas, intervalMs, activityEvery = 0 }) {
  const frames = [
    {
      at: 0,
      protected: true,
      event: {
        sessionId: "session-1",
        turnId: "turn-1",
        providerId: "openai",
        eventId: "event-0",
        sequence: 0,
        phase: "started",
        textDelta: "",
      },
    },
  ];
  let at = 0;
  let sequence = 0;
  for (let index = 1; index <= deltas; index += 1) {
    at += intervalMs;
    sequence += 1;
    frames.push({
      at: Math.round(at),
      event: {
        sessionId: "session-1",
        turnId: "turn-1",
        providerId: "openai",
        eventId: `event-${sequence}`,
        sequence,
        phase: "delta",
        textDelta: `w${String(index).padStart(4, "0")} `,
      },
    });
    if (activityEvery > 0 && index % activityEvery === 0) {
      sequence += 1;
      frames.push({
        at: Math.round(at),
        event: {
          sessionId: "session-1",
          turnId: "turn-1",
          providerId: "openai",
          eventId: `event-${sequence}`,
          sequence,
          phase: "activity",
          activityLabel: `step ${index}`,
        },
      });
    }
  }
  const last = frames[frames.length - 1].event;
  frames.push({
    at: Math.round(at) + intervalMs,
    protected: true,
    event: {
      sessionId: "session-1",
      turnId: "turn-1",
      providerId: "openai",
      eventId: "event-terminal",
      sequence: last.sequence + 1,
      phase: "completed",
      textDelta: "",
    },
  });
  return frames;
}

function simulate({ frames, dropRate, duplicateRate, seed }) {
  const random = seededRandom(seed);
  const state = new Map();
  const delivered = [];
  const timers = virtualClock();
  const dispatcher = dispatcherModule.createProviderStreamDispatcher(
    state,
    (event) => delivered.push({ event, at: timers.clock.now() }),
    timers.clock,
  );
  for (const frame of frames) {
    const dropped = frame.protected !== true && random() < dropRate;
    const duplicate = random() < duplicateRate;
    if (dropped) {
      continue;
    }
    timers.advanceTo(frame.at);
    dispatcher.push(frame.event);
    if (duplicate) {
      // IPC frames are FIFO; a repeat arrives shortly after the original.
      timers.advanceTo(frame.at + 3);
      dispatcher.push(frame.event);
    }
  }
  timers.advance(PROVIDER_STREAM_GAP_WAIT_MS + 250);
  dispatcher.dispose();
  assert.equal(timers.pendingTimers(), 0, "no recovery timer may outlive its turn");
  return { delivered, endedAt: timers.clock.now() };
}

function measure({ frames, dropRate, duplicateRate, seed, label }) {
  const { delivered } = simulate({ frames, dropRate, duplicateRate, seed });
  const sentDeltaText = frames
    .filter((frame) => frame.event.phase === "delta")
    .map((frame) => frame.event.textDelta)
    .join("");
  const deliveredDeltas = delivered.filter(
    (entry) => entry.event.phase === "delta",
  );
  const deliveredDeltaText = deliveredDeltas
    .map((entry) => entry.event.textDelta)
    .join("");
  const optimisticEventsRef = { current: new Map([["session-1", []]]) };
  let renderedEvents = [];
  applyProviderChatStreamDeltas(
    optimisticEventsRef,
    (update) => {
      renderedEvents =
        typeof update === "function" ? update(renderedEvents) : update;
    },
    deliveredDeltas.map((entry) => entry.event),
  );
  const message =
    optimisticEventsRef.current.get("session-1")?.[0]?.message ?? "";

  const firstDelivery = new Map();
  const repeatCount = new Map();
  for (const entry of delivered) {
    const sequence = entry.event.sequence;
    repeatCount.set(sequence, (repeatCount.get(sequence) ?? 0) + 1);
    if (!firstDelivery.has(sequence)) {
      firstDelivery.set(sequence, entry.at);
    }
  }
  const duplicateRenders = Array.from(repeatCount.values()).filter(
    (count) => count > 1,
  ).length;
  const renderedSequences = delivered.map((entry) => entry.event.sequence);
  const orderViolations = renderedSequences.filter(
    (sequence, index) => index > 0 && sequence <= renderedSequences[index - 1],
  ).length;

  // A frame that waits behind a gap arrives on time and paints late. That hold
  // is the stall a reader sees, and it is what the gap bound exists to cap.
  const scheduledAt = new Map();
  for (const frame of frames) {
    scheduledAt.set(frame.event.sequence, frame.at);
  }
  const holds = deliveredDeltas
    .map((entry) =>
      Math.max(
        0,
        entry.at - (scheduledAt.get(entry.event.sequence) ?? entry.at),
      ),
    )
    .filter((hold) => hold > 0)
    .sort((first, second) => first - second);
  const droppedDeltaChars = frames
    .filter(
      (frame) =>
        frame.event.phase === "delta" &&
        !firstDelivery.has(frame.event.sequence),
    )
    .reduce((total, frame) => total + frame.event.textDelta.length, 0);

  const terminalDelivered = delivered.some(
    (entry) => entry.event.phase === "completed",
  );

  // Text that arrived must render exactly once, in order, unaltered: the
  // measured loss has to come from frames IPC never delivered.
  assert.equal(
    message,
    deliveredDeltaText,
    `${label}: rendered text must equal the deltas that arrived`,
  );
  assert.equal(duplicateRenders, 0, `${label}: a repeated frame painted twice`);
  assert.equal(orderViolations, 0, `${label}: frames painted out of order`);
  assert.ok(terminalDelivered, `${label}: turn never ended`);

  return {
    label,
    dropRate,
    duplicateRate,
    deltas: frames.filter((frame) => frame.event.phase === "delta").length,
    sentChars: sentDeltaText.length,
    renderedChars: message.length,
    lostChars: sentDeltaText.length - message.length,
    droppedFrameChars: droppedDeltaChars,
    duplicateRenders,
    orderViolations,
    maxHoldMs: holds.length > 0 ? holds[holds.length - 1] : 0,
    medianHoldMs: holds.length > 0 ? holds[Math.floor(holds.length / 2)] : 0,
    gaps: frames.filter(
      (frame) =>
        frame.event.phase === "delta" &&
        !firstDelivery.has(frame.event.sequence),
    ).length,
  };
}

// The cap cut must not split a surrogate pair: a lone high surrogate paints a
// replacement glyph where the answer was cut.
const emojiCap = `${"a".repeat(MAX_CHAT_RESPONSE_CHARS - 1)}\u{1f600}`;
const emojiCut = truncateChatResponse(emojiCap);
assert.ok(
  emojiCut.endsWith(CHAT_RESPONSE_TRUNCATION_SUFFIX),
  "a cut message keeps the shared truncation suffix",
);
assert.ok(
  !/[\ud800-\udbff](?![\udc00-\udfff])/.test(emojiCut),
  "a cut must not leave an unpaired high surrogate behind",
);
assert.equal(
  emojiCut,
  `${"a".repeat(MAX_CHAT_RESPONSE_CHARS - 1)}${CHAT_RESPONSE_TRUNCATION_SUFFIX}`,
  "the character that straddled the cut is dropped whole",
);
assert.equal(
  truncateChatResponse("short answer"),
  "short answer",
  "text under the cap is never touched",
);

// A block that opens on a capped message has no text to land in, so it must
// not record a segment for it and must not reorder the timeline around a seam
// nothing was written to.
const cappedMessage = `${"a".repeat(MAX_CHAT_RESPONSE_CHARS)}${CHAT_RESPONSE_TRUNCATION_SUFFIX}`;
const activity = {
  id: "activity-1",
  sessionId: "session-1",
  turnId: "turn-1",
  createdAt: new Date(0).toISOString(),
  kind: "system-event",
  message: "ran a tool",
  payload: {
    kind: "provider-activity",
    activityId: "call-1",
    activityLabel: "ran a tool",
  },
};
const streamedEvent = {
  sessionId: "session-1",
  turnId: "turn-1",
  providerId: "openai",
  eventId: "event-9",
  sequence: 9,
  phase: "delta",
  textDelta: "Resumed text",
};
const cappedAssistant = {
  id: "session-1-assistant-turn-1",
  sessionId: "session-1",
  turnId: "turn-1",
  createdAt: new Date(0).toISOString(),
  kind: "assistant-message",
  message: cappedMessage,
  payload: {
    kind: "provider-stream",
    streaming: true,
    segments: [{ start: 0, sequence: 0 }],
  },
};
const roomyResult = upsertStreamingAssistantEvent(
  [{ ...cappedAssistant, message: "The answer so far." }, activity],
  streamedEvent,
  "turn-1",
  streamedEvent.textDelta,
);
assert.equal(
  roomyResult[1].message,
  "The answer so far.\n\nResumed text",
  "a message with room still opens a block after a tool",
);
assert.equal(roomyResult[1].payload.segments.length, 2);
const cappedResult = upsertStreamingAssistantEvent(
  [cappedAssistant, activity],
  streamedEvent,
  "turn-1",
  streamedEvent.textDelta,
);
assert.equal(
  cappedResult[0].message,
  cappedMessage,
  "a capped message must not take text it cannot keep",
);
assert.equal(
  cappedResult[0].payload.segments.length,
  1,
  "a block that never landed must not record a segment",
);
assert.equal(cappedResult[1].id, activity.id, "the timeline order is kept");

const scenarios = [
  {
    label: "dense text",
    frames: buildFrames({ deltas: 600, intervalMs: 6 }),
    dropRate: 0.01,
  },
  {
    label: "tool-sparse",
    frames: buildFrames({ deltas: 120, intervalMs: 350, activityEvery: 1 }),
    dropRate: 0.01,
  },
  {
    label: "mixed turns",
    frames: buildFrames({
      deltas: 300,
      intervalMs: 15,
      activityEvery: 20,
    }),
    dropRate: 0.02,
  },
  {
    label: "clean stream",
    frames: buildFrames({ deltas: 300, intervalMs: 15, activityEvery: 20 }),
    dropRate: 0,
  },
];
const results = scenarios.map((scenario, index) =>
  measure({
    ...scenario,
    duplicateRate: 0.01,
    seed: 20261201 + index,
  }),
);

const clean = results.find((result) => result.label === "clean stream");
assert.equal(
  clean.lostChars,
  0,
  "a stream with no dropped frames must render every character",
);
for (const result of results) {
  assert.ok(
    result.lostChars <= result.droppedFrameChars,
    `${result.label}: rendered text lost more than IPC dropped`,
  );
  assert.ok(
    result.maxHoldMs <= PROVIDER_STREAM_GAP_WAIT_MS + 1,
    `${result.label}: a held frame painted after the gap wait expired`,
  );
}

if (process.argv.includes("--json")) {
  process.stdout.write(
    `${JSON.stringify({ generated: new Date().toISOString(), results }, null, 2)}\n`,
  );
} else {
  const header = [
    "scenario",
    "drops",
    "dupes",
    "gaps",
    "lost chars",
    "max hold",
    "median hold",
  ];
  const rows = results.map((result) => [
    result.label,
    `${Math.round(result.dropRate * 100)}%`,
    `${Math.round(result.duplicateRate * 100)}%`,
    `${result.gaps}`,
    `${result.lostChars}/${result.droppedFrameChars}`,
    `${result.maxHoldMs}ms`,
    `${result.medianHoldMs}ms`,
  ]);
  const widths = header.map((cell, column) =>
    Math.max(cell.length, ...rows.map((row) => row[column].length)),
  );
  const line = (cells) =>
    cells.map((cell, column) => cell.padEnd(widths[column])).join("  ");
  process.stdout.write(`${line(header)}\n`);
  process.stdout.write(`${line(widths.map((width) => "-".repeat(width)))}\n`);
  for (const row of rows) {
    process.stdout.write(`${line(row)}\n`);
  }
  process.stdout.write(
    "Provider stream fidelity checks passed (no lost, duplicated or reordered text; bounded gap recovery).\n",
  );
}

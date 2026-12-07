// Development-only acceptance surface: production parser and run UI, sample events.
import React, { Profiler, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ChatRun, type SessionEvent } from "@gyro-dev/ui";
import { buildRunModel } from "../../../packages/ui/src/chat-run";
import { ChatFileActionsContext } from "../../../packages/ui/src/chat-file-card";
import "@gyro-dev/ui/styles.css";
import "./chat-work-process-fixture.css";
// Design proposal for the run view, loaded only with ?after so screenshots can compare.
if (new URLSearchParams(location.search).has("after"))
  void import("./chat-work-process-polish.css");

const params = new URLSearchParams(location.search);
document.documentElement.dataset.theme =
  params.get("theme") === "light" ? "light" : "dark";
const startedAt = Date.now() - 42_000;
let sequence = 0;
function activity(
  kind: string,
  label: string,
  extra: Record<string, unknown> = {},
): SessionEvent {
  sequence += 1;
  return {
    id: `work-process-${sequence}`,
    sessionId: "work-process",
    turnId: "turn-1",
    kind: "system-event",
    createdAt: new Date(startedAt + sequence * 1000).toISOString(),
    message: label,
    payload: {
      kind: "provider-activity",
      activityKind: kind,
      label,
      status: "done",
      ...extra,
    },
  };
}
const initial: SessionEvent[] = [
  activity(
    "commentary",
    "I’ll trace the retry loop, then add a limit and check the failure case.",
  ),
  activity("read", "Read file", { path: "src/sync.ts" }),
  activity("read", "Read file", { path: "src/sync.test.ts" }),
  activity("command", "Ran command", { command: "git status --short" }),
  activity("read", "Read file", { path: "/tmp/screenshots/settings-page.png" }),
  activity(
    "commentary",
    "The retry loop has no ceiling. I’ve added a five-attempt limit and I’m checking how it handles the last error.",
  ),
  activity("file", "Edited file", {
    path: "src/sync.ts",
    additions: 12,
    deletions: 4,
  }),
  activity("file", "Edited file", {
    path: "src/sync.test.ts",
    additions: 6,
    deletions: 0,
  }),
  activity("command", "Ran command", { command: "pnpm lint" }),
  activity(
    "commentary",
    "The checks are clean. I’m running the retry tests now.",
  ),
  activity("command", "Running tests", {
    command: "pnpm test",
    status: "running",
  }),
];

// ?capability ends on Gyro's own run_command call, as the app sends it, instead of a provider command.
if (params.has("capability")) {
  const summary = params.get("capability") || "Running workspace.run_command";
  initial[initial.length - 1] = {
    ...initial.at(-1)!,
    payload: { schema: "gyro.capability.v1", kind: "capability-call", capabilityId: "workspace-run-command", status: "running", summary },
  };
}

type FixtureState = "running" | "done" | "failed" | "cancelled";
// ?state=done|failed starts settled; ?expand opens every segment (for screenshots).
const startState = (params.get("state") ?? "running") as FixtureState;
const startEvents =
  startState === "running"
    ? initial
    : initial.map((event) => {
        const payload = event.payload as Record<string, unknown>;
        return payload?.status === "running"
          ? {
              ...event,
              payload: {
                ...payload,
                status: startState === "failed" ? "failed" : "done",
              },
            }
          : event;
      });

// A stand-in browser screenshot, drawn so the fixture needs no image file.
function fakeScreenshot() {
  const canvas = Object.assign(document.createElement("canvas"), { width: 320, height: 200 });
  const g = canvas.getContext("2d")!;
  g.fillStyle = "#f4f4f5"; g.fillRect(0, 0, 320, 200);
  g.fillStyle = "#18181b"; g.fillRect(0, 0, 320, 28);
  g.fillStyle = "#e4e4e7"; g.fillRect(0, 28, 72, 172);
  g.fillStyle = "#6366f1"; g.fillRect(92, 48, 120, 14);
  g.fillStyle = "#a1a1aa";
  for (let y = 76; y < 180; y += 18) g.fillRect(92, y, 200 - (y % 36), 8);
  return canvas.toDataURL("image/png");
}
const fileActions = {
  preview: async () => fakeScreenshot(),
  open: () => {},
};

// ?stress=N seeds N finished calls and streams a new event every 50ms, the way a
// busy run arrives; window.__runPerf collects each ChatRun commit's render time.
const stress = Number(params.get("stress") ?? 0);
const stressEvents = (count: number) =>
  Array.from({ length: count }, (_, index) =>
    index % 6 === 0
      ? activity("commentary", `Step ${index}: checking the next part of the retry loop.`)
      : index % 3 === 0
        ? activity("command", "Ran command", { command: `pnpm test --filter part-${index}` })
        : activity("read", "Read file", { path: `src/part-${index}.ts` }),
  );
const perf: number[] = [];
const buildTimes: number[] = [];
Object.assign(window, { __runPerf: perf, __buildPerf: buildTimes });

const clicked = new WeakSet<HTMLButtonElement>();

function Fixture() {
  const [events, setEvents] = useState(() =>
    stress ? [...stressEvents(stress), ...startEvents] : startEvents,
  );
  useEffect(() => {
    if (!stress) return;
    let tick = 0;
    const timer = setInterval(() => {
      tick += 1;
      setEvents((current) =>
        // Most ticks only rewrite the tail, like a streamed text delta; every tenth adds a call.
        tick % 10 === 0
          ? [...current.slice(0, -1), activity("read", "Read file", { path: `src/live-${tick}.ts` }), current.at(-1)!]
          : [...current.slice(0, -1), { ...current.at(-1)! }],
      );
    }, 50);
    return () => clearInterval(timer);
  }, []);
  const [state, setState] = useState<FixtureState>(startState);
  useEffect(() => {
    if (!params.has("expand")) return;
    // Each toggle is clicked once: StrictMode runs this effect twice, and a second
    // click would close it again. Segments mount only once the header has opened.
    const timer = setInterval(() => {
      document
        .querySelectorAll<HTMLButtonElement>(
          '.gyro-run-header-toggle[aria-expanded="false"], .gyro-run-segment-toggle[aria-expanded="false"]',
        )
        .forEach((button) => {
          if (clicked.has(button)) return;
          clicked.add(button);
          button.click();
        });
    }, 50);
    // No cutoff: a cold headless load can take seconds; the WeakSet keeps it idempotent.
  }, []);
  const [selection, setSelection] = useState("");
  const buildStart = performance.now();
  const model = buildRunModel(events, {
    isRunning: state === "running",
    startedAt: new Date(startedAt).toISOString(),
    status:
      state === "failed"
        ? {
            status: "failed",
            error: "The retry test failed.",
            recoveryKind: "invalid-request",
          }
        : state === "cancelled"
          ? { status: "cancelled" }
          : undefined,
    ...(state === "done" ? { durationMs: 42_000 } : {}),
  });
  if (stress) buildTimes.push(performance.now() - buildStart);
  const settle = (failed = false) =>
    setEvents((current) =>
      current.map((event) => {
        const payload = event.payload as Record<string, unknown>;
        return payload?.status === "running"
          ? {
              ...event,
              payload: { ...payload, status: failed ? "failed" : "done" },
            }
          : event;
      }),
    );
  return (
    <>
      {/* ?shot hides the controls for clean screenshots. */}
      {params.has("shot") ? null : <nav aria-label="Fixture controls" className="work-process-controls">
        <button onClick={() => settle()}>Complete current command</button>
        <button
          onClick={() => {
            settle();
            setEvents((current) => [
              ...current,
              activity(
                "commentary",
                "The retry tests pass. I’m checking the production build next.",
              ),
              activity("command", "Building project", {
                command: "pnpm build",
                status: "running",
              }),
            ]);
            setState("running");
          }}
        >
          Add progress update
        </button>
        <button
          onClick={() => {
            settle(true);
            setState("failed");
          }}
        >
          Fail command
        </button>
        <button
          onClick={() => {
            settle();
            setState("done");
          }}
        >
          Finish turn
        </button>
        <button
          onClick={() => {
            setEvents(initial);
            setState("running");
          }}
        >
          Reset
        </button>
      </nav>}
      <ChatFileActionsContext.Provider value={fileActions}>
      <main className="gyro-chat-surface is-thread work-process-fixture">
        <Profiler id="run" onRender={(_id, _phase, duration) => perf.push(duration)}>
        <ChatRun
          model={model}
          headerActions={
            state === "running" ? (
              <button
                aria-label="Stop response"
                onClick={() => setState("cancelled")}
              >
                Stop
              </button>
            ) : undefined
          }
          renderSay={(text) => <span>{text}</span>}
          onOpenChanges={() => setSelection("Opened recorded changes")}
        />
        </Profiler>
        {selection ? <p role="status">{selection}</p> : null}
      </main>
      </ChatFileActionsContext.Provider>
    </>
  );
}

const root = createRoot(document.getElementById("root")!);
root.render(<Fixture />);
if (import.meta.hot) import.meta.hot.dispose(() => root.unmount());

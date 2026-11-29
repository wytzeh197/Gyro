import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "./tauri-runtime";
import {
  backgroundReadLimit,
  createBackgroundReads,
  createMacPolicy,
  createOutputPacer,
  type MacSnapshot,
} from "./mac-resource-policy";

const listeners = new Set<() => void>();
const policy = createMacPolicy(() => {
  if (!adaptiveRender()) outputPacer.reset();
  backgroundReads.drain();
  for (const callback of listeners) callback();
});
export const macSnapshot = policy.snapshot;
export const backgroundReads = createBackgroundReads(() =>
  backgroundReadLimit(macSnapshot()),
);
export const outputPacer = createOutputPacer();
export function adaptiveRender(): boolean {
  const snapshot = macSnapshot();
  return snapshot?.pressure === 0 && snapshot.stages.includes("render");
}

export function subscribeMacResources(callback: () => void) {
  listeners.add(callback);
  return () => {
    listeners.delete(callback);
  };
}

let initialObservation: Promise<void> = Promise.resolve();
export function afterInitialMacObservation(run: () => void) {
  void initialObservation.then(run);
}

export function observeMacResources() {
  if (!isTauriRuntime()) return;
  let disposed = false;
  let stop: (() => void) | undefined;
  const accept = (s: MacSnapshot) => {
    if (!disposed) policy.accept(s);
  };
  initialObservation = (async () => {
    const unsubscribe = await listen<MacSnapshot>("gyro://mac-resources", (e) =>
      accept(e.payload),
    );
    if (disposed) return unsubscribe();
    stop = unsubscribe;
    accept(await invoke<MacSnapshot>("mac_resource_snapshot"));
  })().catch(() => {}); // Native observations are optional.
  const onVisibility = () => {
    if (document.hidden) outputPacer.reset();
  };
  document.addEventListener("visibilitychange", onVisibility);
  return () => {
    disposed = true;
    stop?.();
    policy.dispose();
    outputPacer.reset();
    document.removeEventListener("visibilitychange", onVisibility);
  };
}

type Routine = {
  every: number;
  fallback: boolean;
  run: () => void;
  due: number;
};
const routines = new Set<Routine>();
let timer: number | undefined;

function interval(r: Routine) {
  const s = macSnapshot();
  return !r.fallback && (s?.hot || s?.lowPower) ? r.every * 2 : r.every;
}

function nextDue(r: Routine, now: number) {
  const due = now + interval(r);
  const s = macSnapshot();
  // Align opportunistic reads to the same wall-clock boundary.
  return !r.fallback && (s?.hot || s?.lowPower)
    ? Math.ceil(due / 5000) * 5000
    : due;
}
function schedule() {
  window.clearTimeout(timer);
  if (document.hidden || !routines.size) return;
  const due = Math.min(...Array.from(routines, (r) => r.due));
  timer = window.setTimeout(
    () => {
      const now = performance.now();
      try {
        for (const r of routines) {
          if (r.due > now) continue;
          r.due = nextDue(r, now);
          r.run();
        }
      } finally {
        schedule();
      }
    },
    Math.max(0, due - performance.now()),
  );
}

function resetVisibleDeadlines() {
  const now = performance.now();
  for (const r of routines) r.due = nextDue(r, now);
  schedule();
}

export function onWorkbenchReturn(run: () => void) {
  const active = () =>
    document.visibilityState === "visible" && document.hasFocus();
  let wasActive = active();
  const change = () => {
    const focused = active();
    const returned = focused && !wasActive;
    wasActive = focused;
    if (returned) run();
  };
  window.addEventListener("focus", change);
  window.addEventListener("blur", change);
  document.addEventListener("visibilitychange", change);
  return () => {
    window.removeEventListener("focus", change);
    window.removeEventListener("blur", change);
    document.removeEventListener("visibilitychange", change);
  };
}

// Focus/visibility catch-up stays with the owning view. Fallback polls keep
// their deadlines even when routine reads are grouped in Low Power Mode.
export function routineRefresh(
  run: () => void,
  every: number,
  fallback = false,
) {
  const routine: Routine = { run, every, fallback, due: 0 };
  let ordinary: number | undefined;
  let mode = "";
  function sync() {
    const s = macSnapshot();
    const next = !s?.stages.includes("energy")
      ? "legacy"
      : s.hot || s.lowPower
        ? "saving"
        : "normal";
    if (mode === next) return;
    mode = next;
    window.clearInterval(ordinary);
    if (next === "legacy") {
      routines.delete(routine);
      ordinary = window.setInterval(run, every);
    } else {
      routine.due = nextDue(routine, performance.now());
      routines.add(routine);
      document.addEventListener("visibilitychange", resetVisibleDeadlines);
    }
    if (!routines.size)
      document.removeEventListener("visibilitychange", resetVisibleDeadlines);
    schedule();
  }
  sync();
  const stop = subscribeMacResources(sync);
  return () => {
    stop();
    window.clearInterval(ordinary);
    routines.delete(routine);
    if (!routines.size)
      document.removeEventListener("visibilitychange", resetVisibleDeadlines);
    schedule();
  };
}

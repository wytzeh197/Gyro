export type MacStage = "workspace" | "render" | "memory" | "energy";
export type MacSnapshot = {
  revision: number;
  bytes: number;
  processors: number;
  pressure: number | null;
  hot: boolean;
  lowPower: boolean;
  stages: MacStage[];
};

export function backgroundReadLimit(s: MacSnapshot | undefined) {
  if (!s?.stages.includes("workspace")) return Infinity;
  if (s.hot || (s.pressure ?? 0) > 0) return 1;
  if (!s.bytes || !s.processors) return Infinity;
  return Math.min(s.processors, s.bytes <= 8 * 1024 ** 3 ? 2 : 4);
}

// A separate recovery deadline per signal keeps unrelated changes independent.
export function createMacPolicy(changed: () => void) {
  let current: MacSnapshot | undefined;
  let revision = -1;
  type Signal = "pressure" | "lowPower" | "hot";
  const recovering = new Map<
    Signal,
    { target: number | boolean | null; timer: number }
  >();
  return {
    snapshot: () => current,
    accept(next: MacSnapshot) {
      if (next.revision <= revision) return;
      revision = next.revision;
      const previous = current;
      current = { ...next };
      for (const key of ["pressure", "lowPower", "hot"] as const) {
        const target = next[key];
        const prior = previous?.[key];
        const pending = recovering.get(key);
        if (prior != null && target != null && Number(target) < Number(prior)) {
          current = { ...current, [key]: prior };
          if (pending?.target === target) continue;
          window.clearTimeout(pending?.timer);
          const timer = window.setTimeout(() => {
            recovering.delete(key);
            if (current) current = { ...current, [key]: target };
            changed();
          }, 30_000);
          recovering.set(key, { target, timer });
        } else if (pending) {
          window.clearTimeout(pending.timer);
          recovering.delete(key);
        }
      }
      changed();
    },
    dispose() {
      for (const { timer } of recovering.values()) window.clearTimeout(timer);
      recovering.clear();
      current = undefined;
      revision = -1;
    },
  };
}

type ReadJob = { priority: () => number; read: () => Promise<unknown> };

// Set insertion order breaks priority ties, including across polling rounds.
export function createBackgroundReads(limit: () => number) {
  const waiting = new Set<ReadJob>();
  const running = new Set<ReadJob>();
  function launch(job: ReadJob) {
    waiting.delete(job);
    running.add(job);
    void job
      .read()
      .catch(() => {})
      .finally(() => {
        running.delete(job);
        drain();
      });
  }
  function drain() {
    const available = limit() - running.size;
    if (available <= 0 || !waiting.size) return;
    const entries = [...waiting];
    if (available < entries.length)
      entries.sort((a, b) => a.priority() - b.priority());
    for (const job of entries.slice(0, available)) launch(job);
  }
  return {
    queue(job: ReadJob) {
      if (!running.has(job)) waiting.add(job);
    },
    immediate(job: ReadJob) {
      if (!running.has(job)) launch(job);
    },
    cancel: (job: ReadJob) => waiting.delete(job),
    drain,
  };
}

// Sample the next frame only when there is visible output to paint. A late
// frame holds the longer batching interval for 30s without an idle timer.
export function createOutputPacer() {
  let frame: number | undefined;
  let slowUntil = 0;
  return {
    sample() {
      if (frame !== undefined || document.visibilityState !== "visible") return;
      const start = performance.now();
      frame = window.requestAnimationFrame(() => {
        frame = undefined;
        const now = performance.now();
        if (document.visibilityState === "visible" && now - start > 50)
          slowUntil = now + 30_000;
      });
    },
    delayed: () => performance.now() < slowUntil,
    reset() {
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      frame = undefined;
      slowUntil = 0;
    },
  };
}

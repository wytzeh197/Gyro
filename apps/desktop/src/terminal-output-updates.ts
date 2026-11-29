import { listen } from "@tauri-apps/api/event";

const RECONCILE_INTERVAL_MS = 1_000;
const FALLBACK_POLL_INTERVAL_MS = 100;

export function watchTerminalOutput(
  paneIds: readonly string[],
  refresh: (paneId: string, catchUp?: boolean) => Promise<void>,
  adaptive = () => false,
  pacer?: { sample(): void; delayed(): boolean },
) {
  const live = new Set(paneIds);
  let disposed = false;
  let unlisten: (() => void) | undefined;
  let timer: number | undefined;
  const pending = new Set<string>();
  let queued = false;
  const flush = () => {
    queued = false;
    if (visible()) for (const paneId of pending) void refresh(paneId, true);
    pending.clear();
  };
  let interval = RECONCILE_INTERVAL_MS;

  const visible = () => !disposed && document.visibilityState === "visible";
  const reconcile = () => {
    if (!visible()) return;
    for (const paneId of live) void refresh(paneId);
  };
  const syncTimer = () => {
    window.clearInterval(timer);
    timer = visible() ? window.setInterval(reconcile, interval) : undefined;
  };
  const onVisibility = () => {
    syncTimer();
    if (!visible()) return;
    for (const paneId of live) void refresh(paneId, true);
  };
  syncTimer();
  window.addEventListener("focus", reconcile);
  document.addEventListener("visibilitychange", onVisibility);

  void listen<string[] | null>("gyro://terminal-output-changed", ({ payload }) => {
    if (!visible()) return;
    // A lagged native subscriber sends null so every live pane can catch up.
    if (adaptive() && pacer) {
      if (payload && pacer.delayed()) {
        for (const id of payload) if (live.has(id)) pending.add(id);
        if (pending.size && !queued) {
          queued = true;
          queueMicrotask(flush);
        }
        return;
      }
    }
    for (const paneId of payload ?? live) {
      if (live.has(paneId)) void refresh(paneId, true);
    }
  }).then((stop) => {
    if (disposed) {
      stop();
      return;
    }
    unlisten = stop;
    onVisibility();
  }, () => {
    // A window that cannot subscribe still gets timely output.
    interval = FALLBACK_POLL_INTERVAL_MS;
    onVisibility();
  });

  return () => {
    disposed = true;
    pending.clear();
    window.clearInterval(timer);
    window.removeEventListener("focus", reconcile);
    document.removeEventListener("visibilitychange", onVisibility);
    unlisten?.();
  };
}

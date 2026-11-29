import type { WorkspaceFile } from "@gyro-dev/ui";
import {
  afterInitialMacObservation,
  backgroundReads,
  onWorkbenchReturn,
  routineRefresh,
} from "./mac-resources";

type TreeWatch = {
  roots: readonly string[];
  priorities: { current: string[] };
  version: { current: number };
  mode: "event" | "polling";
  refreshSelected: { current: (() => void) | undefined };
  read(
    root: string,
    generation?: number,
  ): Promise<{ generation: number; files: WorkspaceFile[] } | null>;
  apply(root: string, files: WorkspaceFile[]): void;
};

export function watchWorkspaceTrees(watch: TreeWatch) {
  let cancelled = false;
  const visible = () =>
    document.visibilityState === "visible" && document.hasFocus();
  const jobs = watch.roots.map((root) => {
    let known: { version: number; generation: number } | undefined;
    return {
      root,
      priority: () => {
        const rank = watch.priorities.current.indexOf(root);
        return rank < 0 ? 2 : rank;
      },
      read: async () => {
        if (cancelled || !visible()) return;
        const version = watch.version.current;
        const tree = await watch.read(
          root,
          known?.version === version ? known.generation : undefined,
        );
        if (!tree || cancelled || version !== watch.version.current) return;
        known = { version, generation: tree.generation };
        watch.apply(root, tree.files);
      },
    };
  });
  let start = 0;
  const refresh = () => {
    if (cancelled || !visible()) return;
    for (let i = 0; i < jobs.length; i++) {
      const job = jobs[(i + start) % jobs.length]!;
      backgroundReads.queue(job);
    }
    start = (start + 1) % jobs.length;
    backgroundReads.drain();
  };
  const foreground = () => {
    if (cancelled || !visible()) return;
    const job = jobs.find((j) => j.root === watch.priorities.current[0]);
    if (job) backgroundReads.immediate(job);
  };
  watch.refreshSelected.current = foreground;
  foreground();
  afterInitialMacObservation(refresh);
  const polling = watch.mode === "polling";
  const stop = routineRefresh(refresh, polling ? 3_000 : 20_000, polling);
  const stopFocus = onWorkbenchReturn(() => {
    foreground();
    refresh();
  });
  return () => {
    cancelled = true;
    watch.refreshSelected.current = undefined;
    for (const job of jobs) backgroundReads.cancel(job);
    stop();
    stopFocus();
  };
}

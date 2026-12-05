import type { SessionPlanItem } from "./types";

/** Six steps fit above the work. Past that, finished steps fold. */
export const TASK_STEP_OPEN_LIMIT = 6;

export type TaskStepRow =
  | { kind: "step"; item: SessionPlanItem }
  | { kind: "done"; count: number }
  | { kind: "later"; count: number };

/**
 * Rows for the pinned task card. A short list stays open. A longer list folds
 * finished steps into one line and keeps the step underway in view.
 */
export function taskStepRows(items: readonly SessionPlanItem[]): TaskStepRow[] {
  if (items.length <= TASK_STEP_OPEN_LIMIT) {
    return items.map((item) => ({ kind: "step", item }));
  }
  const doneCount = items.reduce(
    (count, item) => count + (item.status === "complete" ? 1 : 0),
    0,
  );
  const open = items.filter((item) => item.status !== "complete");
  const rows: TaskStepRow[] = [];
  if (doneCount > 0) rows.push({ kind: "done", count: doneCount });
  const room = TASK_STEP_OPEN_LIMIT - rows.length;
  if (open.length <= room) {
    for (const item of open) rows.push({ kind: "step", item });
    return rows;
  }
  const shown = open.slice(0, Math.max(1, room - 1));
  for (const item of shown) rows.push({ kind: "step", item });
  const later = open.length - shown.length;
  if (later > 0) rows.push({ kind: "later", count: later });
  return rows;
}

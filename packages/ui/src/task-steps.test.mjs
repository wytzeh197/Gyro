import assert from "node:assert/strict";
import test from "node:test";
import { taskStepRows } from "./task-steps.ts";

const step = (id, status) => ({
  id,
  title: id,
  status,
  createdAt: "2026-12-05T00:00:00.000Z",
  updatedAt: "2026-12-05T00:00:00.000Z",
});

test("a short task stays fully open", () => {
  const rows = taskStepRows([
    step("a", "complete"),
    step("b", "in-progress"),
    step("c", "todo"),
  ]);
  assert.deepEqual(
    rows.map((row) => row.kind === "step" ? row.item.id : row.kind),
    ["a", "b", "c"],
  );
});

test("a long task folds finished steps and keeps the step underway", () => {
  const rows = taskStepRows([
    step("a", "complete"),
    step("b", "complete"),
    step("c", "complete"),
    step("d", "complete"),
    step("e", "in-progress"),
    step("f", "todo"),
    step("g", "todo"),
    step("h", "todo"),
    step("i", "blocked"),
    step("j", "todo"),
  ]);
  assert.deepEqual(
    rows.map((row) =>
      row.kind === "step" ? `${row.item.id}:${row.item.status}` : `${row.kind}:${row.count}`,
    ),
    ["done:4", "e:in-progress", "f:todo", "g:todo", "h:todo", "later:2"],
  );
});

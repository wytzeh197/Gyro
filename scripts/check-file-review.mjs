import { readFileSync } from "./read-product-source.mjs";
import { readRepoSource } from "./read-repo-source.mjs";
import assert from "node:assert/strict";
import { buildRunModel } from "../packages/ui/src/chat-run.ts";

import { createRequire } from "node:module";
import ts from "typescript";
import { totalFileChangeCounts } from "../packages/ui/src/file-change-counts.ts";
import { filesForReviewScope } from "../packages/ui/src/review-scope.ts";

import {
  askAboutFilePrompt,
  changeSummaryLine,
  diffPreviewLines,
  fileReviewDecisions,
  isKeptCurrent,
  latestFileReviewTurn,
} from "../packages/ui/src/file-review.ts";
import { FILE_REVIEW_SCHEMA } from "../packages/ui/src/types.ts";

let sequence = 0;
const at = (minutes) =>
  new Date(
    Date.parse("2026-08-02T09:00:00.000Z") + minutes * 60_000,
  ).toISOString();

const event = (kind, message, payload = {}, turnId = "turn_1", minutes = 0) => {
  sequence += 1;
  return {
    id: `evt_${sequence}`,
    sessionId: "ses_1",
    turnId,
    createdAt: at(minutes),
    kind,
    message,
    payload,
  };
};

const fileEdit = (path, extra = {}, turnId = "turn_1") =>
  event(
    "system-event",
    `Updated ${path}`,
    {
      kind: "provider-activity",
      activityKind: "file",
      status: "done",
      path,
      additions: 4,
      deletions: 1,
      ...extra,
    },
    turnId,
  );

const kept = (path, contentHash, turnId = "turn_1", minutes = 0) =>
  event(
    "system-event",
    `Kept ${path}`,
    {
      schema: FILE_REVIEW_SCHEMA,
      kind: "file-review",
      path,
      contentHash,
      decision: "kept",
    },
    turnId,
    minutes,
  );

// --- The one line under a file name ------------------------------------------
// Nothing here may be invented: the card shows a sentence bought for this diff,
// the agent's own note, or the measured counts — in that order, and nothing at
// all when it has none of them.

assert.equal(
  changeSummaryLine({}, undefined),
  undefined,
  "a file with no summary and no note gets no line rather than filler",
);

assert.deepEqual(
  changeSummaryLine(
    { intent: "tidying imports" },
    {
      path: "a.ts",
      contentHash: "h",
      summary: "Adds a retry.",
      source: "provider",
    },
  ),
  { text: "Adds a retry.", source: "provider" },
  "a sentence written about this diff outranks the agent's own note",
);

assert.deepEqual(
  changeSummaryLine(
    { intent: "tidying   imports" },
    {
      path: "a.ts",
      contentHash: "h",
      summary: "4 lines added, 1 removed.",
      source: "fallback",
    },
  ),
  { text: "Tidying imports.", source: "intent" },
  "the agent's note outranks a count, and is written as a sentence",
);

assert.deepEqual(
  changeSummaryLine(
    {},
    {
      path: "a.ts",
      contentHash: "h",
      summary: "4 lines added, 1 removed.",
      source: "fallback",
    },
  ),
  { text: "4 lines added, 1 removed.", source: "fallback" },
  "a count is a last resort, and says so through its source",
);

assert.deepEqual(
  changeSummaryLine(
    {},
    { path: "a.ts", contentHash: "h", summary: "   ", source: "provider" },
  ),
  undefined,
  "an empty provider sentence is not a line",
);

// --- Keep is a reading record ------------------------------------------------

const decisions = fileReviewDecisions([
  fileEdit("src/a.ts"),
  kept("src/a.ts", "hash-1"),
  kept("src/b.ts", "hash-2", "turn_1", 1),
]);
assert.deepEqual(
  [...decisions.keys()].sort(),
  ["src/a.ts", "src/b.ts"],
  "every kept file is replayed out of the session log",
);
assert.equal(decisions.get("src/a.ts").decision, "kept");

const relit = fileReviewDecisions([
  kept("src/a.ts", "hash-1"),
  kept("src/a.ts", "hash-2", "turn_1", 1),
]);
assert.equal(
  relit.get("src/a.ts").contentHash,
  "hash-2",
  "the newest Keep for a path wins",
);

assert.equal(
  fileReviewDecisions([
    event("system-event", "Updated src/a.ts", {
      kind: "provider-activity",
      activityKind: "file",
      path: "src/a.ts",
    }),
  ]).size,
  0,
  "only file-review events count as decisions",
);

// A Keep is about content, so an edit after it retires the badge rather than
// telling the user they have read something they have not.
assert.equal(isKeptCurrent(undefined, "hash-1"), false);
assert.equal(
  isKeptCurrent(
    { decision: "kept", contentHash: "hash-1", at: at(0) },
    "hash-1",
  ),
  true,
);
assert.equal(
  isKeptCurrent(
    { decision: "kept", contentHash: "hash-1", at: at(0) },
    "hash-2",
  ),
  false,
  "a file edited again since the Keep is unread again",
);
assert.equal(
  isKeptCurrent(
    { decision: "kept", contentHash: "hash-1", at: at(0) },
    undefined,
  ),
  true,
  "an unknown current hash leaves the last known answer standing",
);

// --- The turn a summary call is spent on -------------------------------------

assert.equal(
  latestFileReviewTurn([event("user-message", "hello")]),
  undefined,
  "a turn that edited nothing is not worth a summary call",
);

const target = latestFileReviewTurn([
  fileEdit("src/old.ts", {}, "turn_1"),
  event("assistant-message", "done", {}, "turn_1"),
  fileEdit("src/a.ts", { intent: "add a retry" }, "turn_2"),
  fileEdit("src/a.ts", { additions: 9, deletions: 2 }, "turn_2"),
  fileEdit("Files", {}, "turn_2"),
]);
assert.equal(target.turnId, "turn_2", "only the newest turn is described");
assert.deepEqual(
  target.files,
  [{ path: "src/a.ts", additions: 9, deletions: 2, intent: "add a retry" }],
  "a path edited twice is one file, keeping the note the agent left with it",
);

// --- Unknown counts and rendered badges --------------------------------------

const unknownTurn = latestFileReviewTurn([
  fileEdit("unknown.ts", { additions: undefined, deletions: undefined }),
]);
assert.equal(unknownTurn.files[0].additions, undefined);
assert.equal(unknownTurn.files[0].deletions, undefined);
const unknownListing = filesForReviewScope(
  { kind: "turn", turnId: unknownTurn.turnId },
  { turnFiles: unknownTurn.files },
);
assert.deepEqual(unknownListing.files, [
  { path: "unknown.ts", additions: undefined, deletions: undefined },
]);
const measured = [
  { additions: 9, deletions: 2 },
  { additions: 3, deletions: 0 },
];
assert.deepEqual(totalFileChangeCounts(measured), {
  additions: 12,
  deletions: 2,
});
assert.equal(
  totalFileChangeCounts([...measured, ...unknownTurn.files]),
  undefined,
);
assert.equal(totalFileChangeCounts([{ additions: 3 }]), undefined);
assert.equal(
  totalFileChangeCounts([{ additions: -1, deletions: 0 }]),
  undefined,
);
assert.equal(
  totalFileChangeCounts([{ additions: NaN, deletions: 0 }]),
  undefined,
);
assert.equal(totalFileChangeCounts([]), undefined);
assert.deepEqual(totalFileChangeCounts([{ additions: 0, deletions: 0 }]), {
  additions: 0,
  deletions: 0,
});

// Render the actual shared badges used by live, completed, and Review surfaces.
const badgeUrl = new URL(
  "../packages/ui/src/file-change-counts-view.tsx",
  import.meta.url,
);
const requireUi = createRequire(badgeUrl);
const { createElement } = requireUi("react");
const { renderToStaticMarkup } = requireUi("react-dom/server");
const compiled = ts.transpileModule(readFileSync(badgeUrl, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const badgeModule = { exports: {} };
new Function("require", "module", "exports", compiled)(
  requireUi,
  badgeModule,
  badgeModule.exports,
);
const renderCounts = (counts, showUnknown = true) =>
  renderToStaticMarkup(
    createElement(badgeModule.exports.FileChangeCountBadges, {
      counts,
      showUnknown,
    }),
  );
assert.equal(renderCounts(undefined, false), "");
assert.equal(renderCounts({ additions: 3 }, false), "");
assert.match(
  renderCounts({ additions: 9, deletions: 2 }, false),
  />\+9<.*>−2</,
);
assert.equal(renderCounts(undefined), "<span>Line counts unavailable</span>");
assert.equal(
  renderCounts({ additions: 3 }),
  "<span>Line counts unavailable</span>",
);
assert.match(renderCounts({ additions: 9, deletions: 2 }), />\+9<.*>−2</);
assert.match(renderCounts({ additions: 0, deletions: 0 }), />\+0<.*>−0</);
assert.equal(
  renderCounts(totalFileChangeCounts([...measured, {}])),
  "<span>Line counts unavailable</span>",
);

// Applied mutations supply counts even when provider/capability rows omit them.
const appliedEdit = (id, fileChanges, extra = {}) =>
  event("system-event", "Applied edits", {
    schema: "gyro.mutation.v1",
    kind: "mutation-approval",
    status: "applied",
    proposalId: id,
    fileChanges,
    ...extra,
  });
const countedEvents = [
  fileEdit("src/a.ts"),
  appliedEdit("edit-1", [{ path: "src/a.ts", additions: 2, deletions: 1 }]),
  appliedEdit("edit-1", [{ path: "src/a.ts", additions: 2, deletions: 1 }]),
  appliedEdit("edit-2", [{ path: "src/a.ts", additions: 3, deletions: 0 }]),
  appliedEdit("native-1", [{ path: "src/b.ts", additions: 0, deletions: 4 }], {
    schema: "gyro.provider-approval.v1",
    kind: "provider-tool-approval",
    approvalId: "native-1",
  }),
  fileEdit("src/a.ts", { additions: 3, deletions: 0 }),
  appliedEdit(
    "rejected",
    [{ path: "ignored.ts", additions: 99, deletions: 99 }],
    { status: "rejected" },
  ),
];
const countedRun = buildRunModel(countedEvents);
for (const isRunning of [true, false]) {
  const receiptOnly = buildRunModel(
    countedEvents.filter((event) => event.payload.status === "applied"),
    { isRunning },
  );
  assert.equal(
    receiptOnly.steps.length,
    0,
    "applied receipts measure files without creating work or approval rows",
  );
  assert.deepEqual(receiptOnly.files, countedRun.files);
}
assert.deepEqual(
  countedRun.files.map(({ path, additions, deletions }) => ({
    path,
    additions,
    deletions,
  })),
  [
    { path: "src/a.ts", additions: 5, deletions: 1 },
    { path: "src/b.ts", additions: 0, deletions: 4 },
  ],
);
assert.deepEqual(
  latestFileReviewTurn(countedEvents).files.map(
    ({ path, additions, deletions }) => ({ path, additions, deletions }),
  ),
  countedRun.files.map(({ path, additions, deletions }) => ({
    path,
    additions,
    deletions,
  })),
);
assert.match(renderCounts(countedRun.files[0]), />\+5<.*>−1</);
assert.match(renderCounts(countedRun.files[1]), />\+0<.*>−4</);
assert.match(
  renderCounts(totalFileChangeCounts(countedRun.files)),
  />\+5<.*>−5</,
);
assert.deepEqual(
  buildRunModel(JSON.parse(JSON.stringify(countedEvents))).files,
  countedRun.files,
  "counts survive persisted-event reloads",
);

// A receipt that carries the turn's net for a path replaces the per-edit sums:
// writing a file and then rewriting two of its lines is one change to the file,
// not both edits added together.
const turnCountedEvents = [
  appliedEdit("turn-1", [
    { path: "src/a.ts", additions: 300, deletions: 0, turnAdditions: 300, turnDeletions: 0 },
  ]),
  appliedEdit("turn-2", [
    { path: "src/a.ts", additions: 2, deletions: 2, turnAdditions: 301, turnDeletions: 1 },
  ]),
  appliedEdit("turn-3", [
    { path: "src/b.ts", additions: 4, deletions: 0, turnAdditions: 4, turnDeletions: 0 },
  ]),
];
const turnCountedRun = buildRunModel(turnCountedEvents);
assert.deepEqual(
  turnCountedRun.files.map(({ path, additions, deletions }) => ({
    path,
    additions,
    deletions,
  })),
  [
    { path: "src/a.ts", additions: 301, deletions: 1 },
    { path: "src/b.ts", additions: 4, deletions: 0 },
  ],
  "the turn's net, not the sum of every edit, is the file's reading",
);
assert.match(
  renderCounts(totalFileChangeCounts(turnCountedRun.files)),
  />\+305<.*>−1</,
);

// A proposal still waiting on the user adds nothing to a path whose turn net is
// already known: the file has not changed yet, so its share would describe a
// change that has not happened.
const pendingAfterTurnNet = [
  ...turnCountedEvents,
  event("approval-requested", "Review changes to src/a.ts", {
    kind: "mutation-approval",
    status: "pending",
    proposalId: "turn-pending",
    fileChanges: [{ path: "src/a.ts", additions: 10, deletions: 3 }],
  }),
];
assert.deepEqual(
  buildRunModel(pendingAfterTurnNet)
    .files.filter((file) => file.path === "src/a.ts")
    .map(({ additions, deletions }) => ({ additions, deletions })),
  [{ additions: 301, deletions: 1 }],
  "a pending share never re-inflates a measured file",
);

// The same file can be spelled `./src/a.ts` in one receipt and `src/a.ts` in
// the next. They are one row and one net, not a net beside a per-edit sum.
const respelledPath = buildRunModel([
  appliedEdit("turn-1", [{ path: "./src/a.ts", additions: 300, deletions: 0 }]),
  appliedEdit("turn-2", [
    { path: "src/a.ts", additions: 2, deletions: 2, turnAdditions: 301, turnDeletions: 1 },
  ]),
]);
assert.deepEqual(
  respelledPath.files.map(({ path, additions, deletions }) => ({
    path,
    additions,
    deletions,
  })),
  [{ path: "src/a.ts", additions: 301, deletions: 1 }],
  "a leading ./ names the same file as the backend's own key",
);

// The net is cumulative, so it replaces what the sums had reached before it —
// but a change measured after it is its own. A command the turn ran after its
// last edit of the file keeps its lines instead of vanishing behind the net.
const commandAfterNet = buildRunModel([
  appliedEdit("turn-1", [
    { path: "src/a.ts", additions: 2, deletions: 2, turnAdditions: 301, turnDeletions: 1 },
  ]),
  event(
    "system-event",
    "Commands changed 1 file",
    {
      schema: "gyro.command-edits.v1",
      kind: "command-edits",
      status: "applied",
      fileChanges: [{ path: "src/a.ts", additions: 3, deletions: 0 }],
    },
    "turn-1",
    2,
  ),
]);
assert.deepEqual(
  commandAfterNet.files.map(({ path, additions, deletions }) => ({
    path,
    additions,
    deletions,
  })),
  [{ path: "src/a.ts", additions: 304, deletions: 1 }],
  "a command measured after the turn's net adds its own lines",
);

// A net the backend could not state — its base was lost to a restart, the
// ledger's ceiling, or another process — must not be added to a net already
// stated for the path: that edit's numbers are measured against the content the
// net left behind, so summing reads high where the net is a lower bound.
const netLostAfterRestart = buildRunModel([
  appliedEdit("turn-1", [
    { path: "src/a.ts", additions: 300, deletions: 0, turnAdditions: 300, turnDeletions: 0 },
  ]),
  appliedEdit("turn-2", [{ path: "src/a.ts", additions: 2, deletions: 2 }]),
]);
assert.deepEqual(
  netLostAfterRestart.files.map(({ path, additions, deletions }) => ({
    path,
    additions,
    deletions,
  })),
  [{ path: "src/a.ts", additions: 300, deletions: 0 }],
  "an unmeasured edit does not re-inflate a path whose net is already known",
);

// --- The inline diff ---------------------------------------------------------

for (const activityKind of ["edit", "delete", "move"]) {
  const run = buildRunModel([
    fileEdit("src/native.ts", {
      activityKind,
      additions: 0,
      deletions: 3,
    }),
  ]);
  assert.equal(
    run.files[0].additions,
    0,
    `${activityKind} retains zero additions`,
  );
  assert.equal(
    run.files[0].deletions,
    3,
    `${activityKind} retains measured deletions`,
  );
  assert.match(renderCounts(totalFileChangeCounts(run.files)), />\+0<.*>−3</);
}

const preview = diffPreviewLines(
  [
    "diff --git a/src/a.ts b/src/a.ts",
    "index 1111111..2222222 100644",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -1,3 +1,4 @@",
    " const a = 1;",
    "-const b = 2;",
    "+const b = 3;",
    "",
  ].join("\n"),
);
assert.equal(preview.truncated, false);
assert.deepEqual(
  preview.lines.map((line) => line.kind),
  ["meta", "meta", "meta", "meta", "hunk", "context", "removed", "added"],
  "file headers are metadata, not added and removed content",
);

const long = diffPreviewLines(
  Array.from({ length: 40 }, (_, index) => `+line ${index}`).join("\n"),
  10,
);
assert.equal(long.lines.length, 10, "the inline preview is capped");
assert.equal(long.truncated, true, "and says so, rather than silently ending");

// --- Ask AI ------------------------------------------------------------------
// Prefill only: the prompt is a question opener the user finishes and sends.

assert.equal(askAboutFilePrompt("src/a.ts"), "About src/a.ts: ");

// --- The card cannot claim work it did not do --------------------------------

const surfaces = readRepoSource(
  new URL("../packages/ui/src/surfaces.tsx", import.meta.url),
  "utf8",
);
// Render the real mutation-card function's props for every durable state.
const surfaceAst = ts.createSourceFile("surfaces.tsx", surfaces, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const mutationCardNode = surfaceAst.statements.find(
  (node) => ts.isFunctionDeclaration(node) && node.name?.text === "MutationApprovalCard",
);
assert.ok(mutationCardNode);
const mutationModule = { exports: {} };
let mutationProps;
new Function("require", "module", "exports", "InlineApprovalCard", "FileCode2", "useState", "useEffect",
  ts.transpileModule("export " + mutationCardNode.getText(surfaceAst), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText,
)(requireUi, mutationModule, mutationModule.exports, props => { mutationProps = props; return null; }, () => null, requireUi("react").useState, requireUi("react").useEffect);
for (const operation of ["create", "update"]) {
  for (const status of ["pending", "applied", "rejected", "failed"]) {
    requireUi("react-dom/server").renderToStaticMarkup(createElement(mutationModule.exports.MutationApprovalCard, {
      approval: { proposalId: "edit", operation, path: "src/a.ts", status,
        effect: "Replace this file with the reviewed content", risk: "Writes one file" },
    }));
    const props = mutationProps;
    assert.equal(props.title.endsWith("?"), status === "pending",
      "only a pending mutation asks the user for permission");
    assert.equal(props.status, status);
    if (status === "applied") {
      assert.equal(props.title, operation === "create" ? "File created" : "File updated");
      assert.equal(props.description, "", "a completed edit has no future-tense approval instructions");
    }
  }
}
const cardStart = surfaces.indexOf("function ChatRunChangeSummary(");
assert.doesNotMatch(surfaces, /additions: file\.additions \?\? 0/);
const turnSource = surfaces.slice(
  surfaces.indexOf("function ChatTurnView("),
  cardStart,
);
assert.doesNotMatch(
  turnSource,
  /fileStats:/,
  "turn totals must not borrow shared Git counts",
);
assert.match(surfaces, /FileChangeCountBadges counts=\{totals\}/);
assert.ok(cardStart > 0, "the review card should be findable in surfaces.tsx");
const card = surfaces.slice(
  cardStart,
  surfaces.indexOf("function ChangeSummaryDiff(", cardStart),
);
for (const claim of ["Applied", "Reverted", "Pending", "Discard"]) {
  assert.equal(
    card.includes(`>${claim}`),
    false,
    `Keep records a reading, so the card must not offer "${claim}"`,
  );
}
assert.ok(
  card.includes("isSummarizing"),
  "the waiting line is shown only while a summary call is actually in flight",
);

const app = readRepoSource(new URL("../apps/desktop/src/App.tsx", import.meta.url), "utf8");
const diffLoaderStart = app.indexOf("  const loadInlineChangeDiff = useCallback(");
const diffLoaderEnd = app.indexOf("  const loadComparisonDiff = useCallback(", diffLoaderStart);
assert.ok(diffLoaderStart > 0 && diffLoaderEnd > diffLoaderStart);
const loadReviewDiff = new Function(
  "useCallback", "isTauriRuntime", "activeSession", "workspacePath",
  "workbench", "sourceControlForWorkspace", "invoke",
  ts.transpileModule(app.slice(diffLoaderStart, diffLoaderEnd), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText + "\nreturn loadInlineChangeDiff;",
);
const reviewDiff = (output) => loadReviewDiff(
  (fn) => fn, () => true, undefined, "/workspace", { ide: {} }, () => undefined,
  () => Promise.resolve(output),
)("src/a.ts");
assert.equal(await reviewDiff({ status: "done", stdout: "", stderr: "" }), "");
assert.equal(await reviewDiff({ status: "failed", stdout: "", stderr: "Git diagnostic" }), "");
const observedDiff = "@@ -1 +1 @@\n-before\n+after\n";
assert.equal(await reviewDiff({ status: "done", stdout: observedDiff, stderr: "warning" }), observedDiff);

console.log("file review checks passed");

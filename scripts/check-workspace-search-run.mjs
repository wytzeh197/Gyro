import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { workspaceSearchRequestFlags } from "../packages/ui/src/workspace-search.ts";
import { runWorkspaceSearchRoots } from "../apps/desktop/src/workspace-search-run.ts";

const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
const first = deferred();
const second = deferred();
const published = [];
const running = runWorkspaceSearchRoots(
  ["first", "second"],
  (root) => (root === "first" ? first.promise : second.promise),
  (results) => published.push(results),
  () => true,
  3,
);
second.resolve(["b", "c"]);
await new Promise(setImmediate);
assert.deepEqual(
  published,
  [["b", "c"]],
  "A fast root must publish before a slow root completes",
);
first.resolve(["a", "a2"]);
await running;
assert.deepEqual(
  published.at(-1),
  ["a", "a2", "b"],
  "Workspace order and global cap must hold",
);

const slow = deferred();
let current = true;
const stale = [];
const obsolete = runWorkspaceSearchRoots(
  ["root"],
  () => slow.promise,
  (results) => stale.push(results),
  () => current,
  10,
);
current = false;
slow.resolve(["obsolete"]);
await obsolete;
assert.deepEqual(stale, [], "Superseded queries must not publish");

const partial = [];
await assert.rejects(
  runWorkspaceSearchRoots(
    ["good", "bad"],
    async (root) => {
      if (root === "bad") throw new Error("permission denied");
      return ["kept"];
    },
    (results) => partial.push(results),
    () => true,
    10,
  ),
  /Search incomplete.*permission denied/,
);
assert.deepEqual(
  partial.at(-1),
  ["kept"],
  "A failed root must not erase successful roots",
);
console.log("Workspace search orchestration checks passed.");


// Exercise the renderer callback against controlled native reads, match plans and writes.
const source = ts.createSourceFile("App.tsx",
  readFileSync(new URL("../apps/desktop/src/App.tsx", import.meta.url), "utf8"),
  ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function findReplace(node) {
  if (ts.isVariableDeclaration(node) && node.name.getText(source) === "applyWorkspaceReplace")
    return node.initializer.arguments[0].getText(source);
  return ts.forEachChild(node, findReplace);
}
const callback = ts.transpileModule(`(${findReplace(source)})`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;

const query = { query: "hit", matchCase: true, useRegex: true, wholeWord: true };
const paths = ["/project/a", "/project/b"];
for (const interruption of ["typing", "trust", "truncated"]) {
  const editorBuffersRef = { current: {} };
  const replaceWorkspace = { current: { roots: ["/project"], trust: true } };
  const writes = [], notices = [], refreshes = [];
  let activeRead;
  const apply = vm.runInNewContext(callback, {
    workspaceSearchRequestRef: { current: 1 }, editorBuffersRef, replaceWorkspace,
    workspaceRootForPath: (roots, path) => roots.find(root => path.startsWith(root + "/")),
    isWorkspaceTrusted: trust => trust,
    editorBufferHasUnsavedChanges: buffer => buffer && buffer.content !== buffer.savedContent,
    workspaceSearchRequestFlags, workspaceName: path => path.split("/").at(-1),
    isTauriRuntime: () => true, confirmAction: async () => true,
    selectedFileRef: { current: undefined }, workspaceContentToEditorBuffer: file => file,
    dispatchWorkbench() {}, notify: (...args) => notices.push(args),
    runWorkspaceSearch: async query => refreshes.push(query),
    invoke: async (command, args) => {
      if (command === "read_workspace_file_full") {
        activeRead = args.path;
        return { path: activeRead, content: "hit", contentHash: "original",
          truncated: activeRead === paths[1] && interruption === "truncated" };
      }
      if (command === "preview_workspace_search_replace") {
        assert.deepEqual({ ...args.request }, { content: "hit", query: "hit", replacement: "$&!",
          regex: true, caseSensitive: true, wholeWord: true });
        if (activeRead === paths[1]) {
          if (interruption === "typing") editorBuffersRef.current[activeRead] = { content: "draft", savedContent: "hit" };
          if (interruption === "trust") replaceWorkspace.current.trust = false;
        }
        return { content: "hit!", occurrences: 1 };
      }
      assert.equal(command, "write_workspace_file");
      writes.push({ ...args.request });
      return { path: args.request.path, content: "hit!", contentHash: "new", sizeBytes: 4 };
    },
  });
  await apply(query, "$&!", paths);
  assert.deepEqual(writes, [{ path: paths[0], content: "hit!", workspacePath: "/project", expectedHash: "original" }]);
  assert.equal(notices.at(-1)[1], "Workspace replace stopped");
  assert.match(notices.at(-1)[2], /Saved changes to 1 file before stopping/);
  assert.deepEqual(refreshes, [query], "Refresh the result list after partial success");
}
console.log("Workspace replace preserves newer edits, checks trust and full reads, and reports partial changes.");

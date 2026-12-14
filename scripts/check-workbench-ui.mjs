#!/usr/bin/env node
import ts from "typescript";
import { readUiStyles } from "./ui-style-sources.mjs";

import { readRepoSource } from "./read-repo-source.mjs";
import { sourceIncludes } from "./source-includes.mjs";
import { existsSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { formatCompactTokenCount } from "../packages/ui/src/token-count.ts";
import { workspaceEditorOptions } from "../apps/desktop/src/editor-presentation.ts";
import { completionMenuGeometry } from "../packages/ui/src/composer-completion-geometry.ts";
import {
  providerLoginProfile,
  providerLoginCommandText,
} from "../apps/desktop/src/provider-login-profile.ts";
import { workspaceEditorColors } from "../packages/ui/src/editor/themes/workspace-colors.ts";
import {
  appearanceAccentProperties,
  colorContrast,
  interfaceScales,
} from "../packages/ui/src/appearance.ts";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  CLI_LAUNCH_PRESET_MAX_PANES,
  CHAT_GRID_MAX_SLOTS,
  chatGridReducer,
  createInitialChatGridState,
  canSendChat,
  createInitialWorkbenchState,
  createTerminalPane,
  defaultCliLaunchPreset,
  defaultCommandProfiles,
  isTransientWorkspacePath,
  isUserSelectedWorkspacePath,
  normalizeCliLaunchPreset,
  parseProviderHealthOutput,
  resolveChatGridDropSlot,
  sanitizeStoredIdeState,
  sanitizeStoredChatGridState,
  workbenchReducer,
} from "../packages/ui/src/workbench-state.ts";
import {
  chatGridDropLayout,
  chatGridDropZones,
} from "../packages/ui/src/chat-grid-drop.ts";
import { resolveCleanMachinePath } from "../packages/ui/src/clean-machine-path.ts";
import {
  globalSearchMatchScore,
  normalizedGlobalSearchText,
} from "../packages/ui/src/global-search.ts";
import {
  workspaceCommandForKeybinding,
  workspaceCommandRegistry,
  workspacePanelContributions,
  workspaceViewContainers,
} from "../packages/ui/src/workspace-shell.ts";
import {
  workspaceSearchGlobs,
  workspaceSearchGlobText,
} from "../packages/ui/src/workspace-search.ts";
import {
  isWorkspaceTrusted,
  normalizedWorkspaceTrustPath,
} from "../packages/ui/src/workspace-trust.ts";
import {
  absoluteWorkspaceFilePath,
  mergeWorkspaceRootFiles,
  parseGyroWorkspaceFile,
  serializeGyroWorkspaceFile,
  workspaceFolderPaths,
  workspaceFilesForRoot,
  planWorkspaceMove,
  workspaceRelativeFilePath,
  workspaceRootForPath,
} from "../packages/ui/src/workspace-project.ts";
import {
  resolvedWorkspaceSettings,
  workspacePathExcluded,
} from "../packages/ui/src/workspace-settings.ts";
import {
  CLAUDE_REASONING_EFFORTS,
  GROK_46_REASONING_EFFORTS,
  isProviderExecutable,
  isProviderRuntimeUsable,
  KIMI_K3_REASONING_EFFORTS,
  normalizedConfig,
  providerCatalog,
  providerAuthStatusAfterHealth,
  providerConnectionStatusFromRuntime,
  providerNeedsSignInRepair,
  providersForConfig,
  PROVIDER_SIGN_IN_REJECTED_SUMMARY,
} from "../packages/ui/src/provider-catalog.ts";
import {
  CHAT_RESPONSE_TRUNCATION_SUFFIX,
  limitSessionEventsForUi,
  MAX_CHAT_EVENT_RENDER_COUNT,
  MAX_CHAT_RESPONSE_CHARS,
  applyProviderChatStreamDeltas,
  mergePersistedAndOptimisticEvents,
  orderProviderChatStreamEvent,
  resetStreamingAssistantForRetry,
} from "../apps/desktop/src/provider-stream-events.ts";
import {
  shouldShowSidebarUpdate,
  updateAnnouncement,
  updateFacts,
  updateInstalledVersion,
  updateLatestLabel,
  updatePrimaryActionLabel,
  updateProgressPercent,
  updateSidebarLabel,
  updateStatusLevel,
} from "../packages/ui/src/update-state.ts";
import { isUpdateVersionNewer } from "../apps/desktop/src/update-version.ts";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const failures = [];

function expect(condition, message) {
  if (!condition) {
    failures.push(message);
  }
}

// Resetting presentation must never erase open work or behavioral preferences.
{
  const before = createInitialWorkbenchState();
  before.preferences.mainColor = "#ff0000";
  before.preferences.workspaceTrust = { "/project": "trusted" };
  before.preferences.workspaceKeybindings = { "workspace.open": null };
  before.preferences.missionSessionIds = ["active-mission"];
  const after = workbenchReducer(before, { type: "reset-ui-preferences" });
  expect(
    after.preferences.mainColor === "#ffffff",
    "UI reset restores the default palette.",
  );
  expect(
    after.terminalPanes === before.terminalPanes &&
      after.ide === before.ide &&
      after.providerSessions === before.providerSessions &&
      after.tasks === before.tasks,
    "UI reset preserves open terminal panes, editor state, provider sessions, and tasks.",
  );
  expect(
    after.preferences.workspaceTrust === before.preferences.workspaceTrust &&
      after.preferences.workspaceKeybindings ===
        before.preferences.workspaceKeybindings &&
      after.preferences.missionSessionIds ===
        before.preferences.missionSessionIds,
    "UI reset preserves workspace trust, keyboard overrides, and mission ownership.",
  );
  const cleared = workbenchReducer(before, {
    type: "set-workspace-keybinding",
    commandId: "terminal.split",
    keybinding: null,
  });
  expect(
    cleared.preferences.workspaceKeybindings["terminal.split"] === null,
    "Clearing a keybinding persists an explicit unassigned override.",
  );
}

function readRepoFile(path) {
  return readRepoSource(resolve(repoRoot, path), "utf8");
}

// Runtime domains moved out of lib.rs. Inspect their actual source while
// excluding test modules, so a test's expected text cannot satisfy a guard.
function readRuntimeDomain(directory) {
  return readdirSync(resolve(repoRoot, directory), { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() ||
        (entry.name.endsWith(".rs") &&
          entry.name !== "tests.rs" &&
          !entry.name.endsWith("_tests.rs")),
    )
    .map((entry) =>
      entry.isDirectory()
        ? readRuntimeDomain(`${directory}/${entry.name}`)
        : readFileSync(resolve(repoRoot, directory, entry.name), "utf8"),
    )
    .join("\n");
}
const extractedNativeSource = [
  "app",
  "automation",
  "browser",
  "capabilities",
  "git",
  "ide",
  "providers",
  "sessions",
  "state",
  "workspace",
  "terminal",
  "usage",
]
  .map((domain) => readRuntimeDomain(`apps/desktop/src-tauri/src/${domain}`))
  .join("\n");

// Some docs are deliberately kept out of the repo. Their checks still run for
// the working copies that have them, and skip everywhere else rather than
// taking the whole suite down with an ENOENT.
function readLocalOnlyFile(path) {
  const full = resolve(repoRoot, path);
  return existsSync(full) ? readFileSync(full, "utf8") : undefined;
}

const gridPane = (sessionId, workspacePath = "/Users/example/Gyro") => ({
  paneId: `pane:${sessionId}`,
  kind: "session",
  sessionId,
  workspacePath,
});
let chatGridState = createInitialChatGridState();
chatGridState = chatGridReducer(chatGridState, {
  type: "select-pane",
  projectKey: "/Users/example/Gyro",
  pane: gridPane("one"),
  mode: "replace",
});
chatGridState = chatGridReducer(chatGridState, {
  type: "select-pane",
  projectKey: "/Users/example/Gyro",
  pane: gridPane("two"),
  mode: "drop",
  slotIndex: 1,
});
chatGridState = chatGridReducer(chatGridState, {
  type: "move-pane",
  projectKey: "/Users/example/Gyro",
  paneId: "pane:two",
  slotIndex: 0,
});
const testedGridLayout = chatGridState.layouts["/Users/example/Gyro"];
expect(
  CHAT_GRID_MAX_SLOTS === 4 &&
    testedGridLayout?.slots.length === 4 &&
    testedGridLayout.slots[0]?.kind === "session" &&
    testedGridLayout.slots[0].sessionId === "two" &&
    testedGridLayout.slots[1]?.kind === "session" &&
    testedGridLayout.slots[1].sessionId === "one" &&
    testedGridLayout.focusedPaneId === "pane:two",
  "Chat grid state should add, focus, and reorder four stable project slots.",
);
// The layout owns placement; the pane keeps its original workspace.
const crossProjectGrid = chatGridReducer(chatGridState, {
  type: "select-pane",
  projectKey: "/Users/example/Gyro",
  pane: gridPane("stranger", "/private/tmp/gyro-alpha45-smoke"),
  mode: "replace",
});
expect(
  crossProjectGrid.layouts["/Users/example/Gyro"].slots.some(
    (pane) => pane?.sessionId === "stranger" &&
      pane.workspacePath === "/private/tmp/gyro-alpha45-smoke",
  ),
  "Cross-folder panes retain their workspace inside the destination layout.",
);
// Dropping a sidebar chat already open in the split moves its existing pane,
// preserving the React key, draft ownership and every other conversation.
let reorderedGrid = chatGridReducer(chatGridState, {
  type: "select-pane",
  projectKey: "/Users/example/Gyro",
  pane: gridPane("two"),
  mode: "drop",
  slotIndex: 1,
  insertPosition: "after",
  arrangement: "columns",
});
expect(
  reorderedGrid.layouts["/Users/example/Gyro"].slots
    .slice(0, 2)
    .map((pane) => pane?.sessionId)
    .join(",") === "one,two" &&
    reorderedGrid.layouts["/Users/example/Gyro"].slots[1]?.paneId ===
      "pane:two",
  "Dropping an open chat at a split seam should move its existing pane.",
);
for (const sessionId of ["three", "four"]) {
  reorderedGrid = chatGridReducer(reorderedGrid, {
    type: "select-pane",
    projectKey: "/Users/example/Gyro",
    pane: gridPane(sessionId),
    mode: "drop",
    slotIndex:
      reorderedGrid.layouts["/Users/example/Gyro"].slots.findLastIndex(Boolean),
    insertPosition: "after",
    arrangement: "columns",
  });
}
const fullRow = reorderedGrid.layouts["/Users/example/Gyro"];
expect(
  chatGridDropZones(fullRow.slots, "columns").length === 0 &&
    chatGridDropZones(fullRow.slots, "columns", true).length === 5 &&
    chatGridDropZones(fullRow.slots, "grid").length === 0 &&
    chatGridDropZones(fullRow.slots, "grid", true).length === 4,
  "A full row or grid should expose destinations only when rearranging one of its chats.",
);
reorderedGrid = chatGridReducer(reorderedGrid, {
  type: "select-pane",
  projectKey: "/Users/example/Gyro",
  pane: gridPane("one"),
  mode: "drop",
  slotIndex: 3,
  insertPosition: "after",
  arrangement: "columns",
});
expect(
  reorderedGrid.layouts["/Users/example/Gyro"].slots
    .map((pane) => pane?.sessionId)
    .filter(Boolean)
    .join(",") === "two,three,four,one" &&
    reorderedGrid.layouts["/Users/example/Gyro"].slots[3]?.paneId ===
      "pane:one",
  "Repeated drops in a full row should reorder without duplicating or replacing chats.",
);
const rejectedFullRowDrop = chatGridReducer(reorderedGrid, {
  type: "select-pane",
  projectKey: "/Users/example/Gyro",
  pane: gridPane("five"),
  mode: "drop",
  slotIndex: 3,
  insertPosition: "after",
  arrangement: "columns",
});
expect(
  rejectedFullRowDrop === reorderedGrid,
  "A new chat dropped on a full row must not silently evict one already open.",
);
// Re-focusing the already-focused pane must keep state identity. Grid slots
// fire focus on every pointerdown; a fresh object re-rendered the chat under
// the finger and could turn empty-margin presses into stops.
const refocusSamePane = chatGridReducer(chatGridState, {
  type: "focus-pane",
  projectKey: "/Users/example/Gyro",
  paneId: "pane:two",
});
expect(
  refocusSamePane === chatGridState &&
    refocusSamePane.layouts["/Users/example/Gyro"] === testedGridLayout &&
    refocusSamePane.layouts["/Users/example/Gyro"]?.focusedPaneId ===
      "pane:two",
  "focus-pane should no-op when the pane is already focused.",
);
let directionalGridState = createInitialChatGridState();
directionalGridState = chatGridReducer(directionalGridState, {
  type: "select-pane",
  projectKey: "/Users/example/Gyro",
  pane: gridPane("one"),
  mode: "replace",
});
directionalGridState = chatGridReducer(directionalGridState, {
  type: "select-pane",
  projectKey: "/Users/example/Gyro",
  pane: gridPane("above"),
  mode: "drop",
  slotIndex: 0,
  insertPosition: "before",
  splitDirection: "vertical",
});
const directionalGridLayout =
  directionalGridState.layouts["/Users/example/Gyro"];
expect(
  directionalGridLayout?.splitDirection === "vertical" &&
    directionalGridLayout.slots[0]?.kind === "session" &&
    directionalGridLayout.slots[0].sessionId === "above" &&
    directionalGridLayout.slots[1]?.kind === "session" &&
    directionalGridLayout.slots[1].sessionId === "one",
  "Directional chat drops should preserve above/below ordering and split orientation.",
);
let emptyGridDropState = createInitialChatGridState();
emptyGridDropState = chatGridReducer(emptyGridDropState, {
  type: "select-pane",
  projectKey: "/Users/example/Other",
  pane: gridPane("first", "/Users/example/Other"),
  mode: "drop",
  slotIndex: 0,
  insertPosition: "after",
});
const emptyGridDropLayout = emptyGridDropState.layouts["/Users/example/Other"];
expect(
  emptyGridDropState.activeProjectKey === "/Users/example/Other" &&
    emptyGridDropLayout?.slots.filter(Boolean).length === 1 &&
    emptyGridDropLayout.slots[0]?.kind === "session" &&
    emptyGridDropLayout.slots[0].sessionId === "first" &&
    emptyGridDropLayout.focusedPaneId === "pane:first" &&
    emptyGridDropLayout.splitDirection === undefined,
  "Dropping onto an empty project grid should create and focus its first full-size chat pane.",
);
// Two chats tile as full-height columns, so the right column's top quadrant
// sits over an occupied slot. Dropping there belongs in that quadrant, with the
// sitting chat stepping down into the bottom half of its own column.
let quadrantDropState = createInitialChatGridState();
quadrantDropState = chatGridReducer(quadrantDropState, {
  type: "select-pane",
  projectKey: "/Users/example/Gyro",
  pane: gridPane("left"),
  mode: "drop",
  slotIndex: 0,
});
quadrantDropState = chatGridReducer(quadrantDropState, {
  type: "select-pane",
  projectKey: "/Users/example/Gyro",
  pane: gridPane("right"),
  mode: "drop",
  slotIndex: 0,
  insertPosition: "after",
  splitDirection: "horizontal",
});
quadrantDropState = chatGridReducer(quadrantDropState, {
  type: "select-pane",
  projectKey: "/Users/example/Gyro",
  pane: gridPane("dropped"),
  mode: "drop",
  slotIndex: 1,
});
const quadrantDropLayout = quadrantDropState.layouts["/Users/example/Gyro"];
expect(
  quadrantDropLayout?.slots[0]?.sessionId === "left" &&
    quadrantDropLayout.slots[1]?.sessionId === "dropped" &&
    quadrantDropLayout.slots[2] === null &&
    quadrantDropLayout.slots[3]?.sessionId === "right" &&
    quadrantDropLayout.focusedPaneId === "pane:dropped" &&
    resolveChatGridDropSlot(quadrantDropLayout.slots, 0).displacedIndex === 2 &&
    resolveChatGridDropSlot(quadrantDropLayout.slots, 2).targetIndex === 2,
  "A grid-position drop should land in the quadrant it was aimed at, displacing the column's sitting chat.",
);
// Two chats side by side leave only their two edges and the seam between them,
// so a third chat dropped there keeps one row of three instead of opening a
// second row that nothing on screen offers.
let rowDropState = createInitialChatGridState();
rowDropState = chatGridReducer(rowDropState, {
  type: "select-pane",
  projectKey: "/Users/example/Gyro",
  pane: gridPane("left"),
  mode: "replace",
});
rowDropState = chatGridReducer(rowDropState, {
  type: "select-pane",
  projectKey: "/Users/example/Gyro",
  pane: gridPane("right"),
  mode: "drop",
  slotIndex: 0,
  insertPosition: "after",
  splitDirection: "horizontal",
});
const twoPaneRowZones = chatGridDropZones(
  rowDropState.layouts["/Users/example/Gyro"]?.slots ?? [],
  "columns",
);
expect(
  twoPaneRowZones.length === 3 &&
    twoPaneRowZones.map((zone) => zone.position).join(",") ===
      "row-start,row-seam-1,row-end" &&
    twoPaneRowZones.every(
      (zone) => zone.placement?.arrangement === "columns",
    ) &&
    twoPaneRowZones[0]?.placement?.insertPosition === "before" &&
    twoPaneRowZones[1]?.placement?.insertPosition === "before" &&
    twoPaneRowZones[2]?.placement?.insertPosition === "after" &&
    twoPaneRowZones[0]?.slotIndex === 0 &&
    twoPaneRowZones[1]?.slotIndex === 1 &&
    twoPaneRowZones[2]?.slotIndex === 1 &&
    chatGridDropLayout(twoPaneRowZones) === "row",
  "A row of two chats should offer its two edges and the seam between them, and nothing above or below.",
);
const rowSeamZone = twoPaneRowZones[1];
rowDropState = chatGridReducer(rowDropState, {
  type: "select-pane",
  projectKey: "/Users/example/Gyro",
  pane: gridPane("between"),
  mode: "drop",
  slotIndex: rowSeamZone?.slotIndex,
  insertPosition: rowSeamZone?.placement?.insertPosition,
  arrangement: rowSeamZone?.placement?.arrangement,
});
const threePaneRowLayout = rowDropState.layouts["/Users/example/Gyro"];
const threePaneRowZones = chatGridDropZones(
  threePaneRowLayout?.slots ?? [],
  threePaneRowLayout?.arrangement ?? "grid",
);
expect(
  threePaneRowLayout?.arrangement === "columns" &&
    threePaneRowLayout.slots[0]?.sessionId === "left" &&
    threePaneRowLayout.slots[1]?.sessionId === "between" &&
    threePaneRowLayout.slots[2]?.sessionId === "right" &&
    threePaneRowLayout.slots[3] === null &&
    threePaneRowZones.length === 4 &&
    threePaneRowZones.map((zone) => zone.position).join(",") ===
      "row-start,row-seam-1,row-seam-2,row-end",
  "A seam drop should insert the chat into the row and leave four bars behind.",
);
const rowEndZone = threePaneRowZones[3];
rowDropState = chatGridReducer(rowDropState, {
  type: "select-pane",
  projectKey: "/Users/example/Gyro",
  pane: gridPane("last"),
  mode: "drop",
  slotIndex: rowEndZone?.slotIndex,
  insertPosition: rowEndZone?.placement?.insertPosition,
  arrangement: rowEndZone?.placement?.arrangement,
});
const fourPaneRowLayout = rowDropState.layouts["/Users/example/Gyro"];
expect(
  fourPaneRowLayout?.slots.filter(Boolean).length === 4 &&
    fourPaneRowLayout.slots[3]?.sessionId === "last" &&
    fourPaneRowLayout.arrangement === "columns" &&
    chatGridDropZones(fourPaneRowLayout.slots, "columns").length === 0 &&
    chatGridDropZones(
      [gridPane("one"), gridPane("two"), gridPane("three"), null],
      "grid",
    ).every((zone) => zone.position.startsWith("position-")) &&
    chatGridDropZones(
      [gridPane("one"), gridPane("two"), null, null],
      "rows",
    ).every(
      (zone) =>
        zone.position.startsWith("stack-") &&
        zone.placement?.arrangement === "rows",
    ),
  "A full row rejects new chats; stacks use horizontal insertion boundaries and grids use quadrants.",
);
const sanitizedChatGrid = sanitizeStoredChatGridState({
  activeProjectKey: "/Users/example/Gyro",
  layouts: {
    "/Users/example/Gyro": {
      focusedPaneId: "pane:one",
      slots: [
        gridPane("one"),
        gridPane("one"),
        { ...gridPane("three"), paneId: "pane:one" },
        null,
        gridPane("five"),
      ],
    },
  },
});
expect(
  sanitizedChatGrid.layouts["/Users/example/Gyro"]?.slots.length === 4 &&
    sanitizedChatGrid.layouts["/Users/example/Gyro"]?.slots.filter(Boolean)
      .length === 1,
  "Stored chat grids should cap slots and reject duplicate sessions and pane IDs.",
);

expect(
  globalSearchMatchScore("gyro", "Gyro", "Gyro desktop") <
    globalSearchMatchScore("gyro", "Gyro workspace", "Gyro workspace") &&
    globalSearchMatchScore("work", "Open workspace", "Open workspace") <
      globalSearchMatchScore("space", "Open workspace", "Open workspace") &&
    !Number.isFinite(
      globalSearchMatchScore("missing", "Gyro", "Gyro desktop"),
    ) &&
    normalizedGlobalSearchText("SésSïon") === "session",
  "Global search should rank exact, prefix, word, and substring matches deterministically.",
);

function cssRules(source, selector) {
  const rules = [];
  const needle = `${selector} {`;
  let selectorIndex = source.indexOf(needle);
  while (selectorIndex !== -1) {
    const ruleStart = source.indexOf("{", selectorIndex);
    const ruleEnd = source.indexOf("}", ruleStart);
    rules.push(source.slice(selectorIndex, ruleEnd + 1));
    selectorIndex = source.indexOf(needle, ruleEnd + 1);
  }
  return rules;
}

expect(
  canSendChat(true) &&
    canSendChat(true, "/tmp/gyro-session-1783969000000") &&
    !canSendChat(false, "/Users/example/Project") &&
    canSendChat(true, "/Users/example/Project") &&
    isUserSelectedWorkspacePath("/Users/example/Project") &&
    isTransientWorkspacePath("/private/tmp/gyro-live-provider-20260713") &&
    isTransientWorkspacePath(
      "/var/folders/20/example/T/TemporaryItems/gyro-smoke",
    ) &&
    !isTransientWorkspacePath("/Users/example/Project"),
  "Chat send requires a connected provider; a project is optional.",
);
expect(
  !isUserSelectedWorkspacePath(
    "/Users/dev/Documents/gyro-luna-benchmark-2026-11-04",
  ) &&
    !isUserSelectedWorkspacePath("/private/tmp/gyro-live-provider-20260713") &&
    !isUserSelectedWorkspacePath("/Users/dev/gyro-session-1783969000000") &&
    isUserSelectedWorkspacePath("/projects/gyro-cloud") &&
    isUserSelectedWorkspacePath("/Users/dev/Gyro") &&
    isUserSelectedWorkspacePath("/Users/dev/Documents/notes-2026-11-04"),
  "Generated Gyro scratch folders are not projects, including hyphenated dates.",
);

const appSource = [
  readRepoFile("apps/desktop/src/provider-login-profile.ts"),
  readRepoFile("apps/desktop/src/App.tsx"),
  readRepoFile("apps/desktop/src/chat-access-mode.ts"),
  readRepoFile("apps/desktop/src/use-chat-access-mode.ts"),
  readRepoFile("apps/desktop/src/use-terminal-launch.ts"),
  readRepoFile("apps/desktop/src/use-workbench-appearance.ts"),
  readRepoFile("apps/desktop/src/use-workbench-navigation.ts"),
  readRepoFile("apps/desktop/src/editor-presentation.ts"),
  readRepoFile("apps/desktop/src/session-context-events.ts"),
  readRepoFile("apps/desktop/src/browser-capture.ts"),
  readRepoFile("apps/desktop/src/session-listing.ts"),
  readRepoFile("apps/desktop/src/usage-actions.ts"),
  readRepoFile("apps/desktop/src/use-remote-check.ts"),
  readRepoFile("apps/desktop/src/use-session-context-events.ts"),
  readRepoFile("apps/desktop/src/use-session-model-save.ts"),
  readRepoFile("apps/desktop/src/unread-completed-chats.ts"),
  readRepoFile("apps/desktop/src/provider-stream-events.ts"),
].join("\n");
const turnTimingSource = readRepoFile("apps/desktop/src/turn-timing.ts");
const captureFixtureSource = readRepoFile(
  "apps/desktop/src/capture-fixtures.ts",
);
const workbenchSource = readRepoFile("packages/ui/src/workbench-state.ts");
const monacoEditorSource = readRepoFile("apps/desktop/src/monaco-editor.ts");
const workspaceCodeEditorSource = readRepoFile(
  "apps/desktop/src/editor/workspace-code-editor.tsx",
);
const languageSessionsHookSource = readRepoFile(
  "apps/desktop/src/editor/use-language-sessions.ts",
);
const languageSessionsSource = readRepoFile(
  "apps/desktop/src/editor/language-sessions.ts",
);
const workspaceRenameSource = readRepoFile(
  "apps/desktop/src/editor/use-workspace-rename.ts",
);
const providerStreamSource = readRepoFile(
  "apps/desktop/src/provider-stream-events.ts",
);
const appAndStreamSource = `${appSource}\n${providerStreamSource}`;
const liveTerminalPaneSource = readRepoFile(
  "apps/desktop/src/live-terminal-pane.tsx",
);
const terminalOutputUpdatesSource = readRepoFile(
  "apps/desktop/src/terminal-output-updates.ts",
);
const systemAccessBootstrapStart = appSource.indexOf("const alreadyPrompted =");
const systemAccessRestartGuard = appSource.indexOf(
  "if (alreadyPrompted)",
  systemAccessBootstrapStart,
);
const systemAccessStartupProbe = appSource.indexOf(
  "void checkSystemAccess().then",
  systemAccessBootstrapStart,
);
expect(
  systemAccessBootstrapStart >= 0 &&
    systemAccessRestartGuard > systemAccessBootstrapStart &&
    systemAccessStartupProbe > systemAccessRestartGuard,
  "Restarting Gyro should not re-probe macOS folder access after the first prompt.",
);
const indexSource = readRepoFile("packages/ui/src/index.ts");
const packageSource = readRepoFile("package.json");
const readmeSource = readRepoFile("README.md");
const launchDocsSource = readRepoFile("docs/launch.md");
const installLocalSource = readRepoFile("scripts/install-local-app.mjs");
const readinessAuditSource = readLocalOnlyFile(
  "docs/product-readiness-audit.md",
);
const surfaceSource = [
  readRepoFile("packages/ui/src/diff-file-tree.ts"),
  readRepoFile("packages/ui/src/surfaces.tsx"),
  readRepoFile("packages/ui/src/cli-session-list.tsx"),
  readRepoFile("packages/ui/src/chat-session-drag.ts"),
  readRepoFile("packages/ui/src/workspace-header.tsx"),
  readRepoFile("packages/ui/src/browser-capture-view.tsx"),
  readRepoFile("packages/ui/src/browser-viewport-controls.tsx"),
  readRepoFile("packages/ui/src/settings-controls.tsx"),
  readRepoFile("packages/ui/src/menu-dismiss.ts"),
  readRepoFile("packages/ui/src/provider-settings-fields.tsx"),
  readRepoFile("packages/ui/src/settings-presentation.tsx"),
  readRepoFile("packages/ui/src/appearance-settings.tsx"),
  readRepoFile("packages/ui/src/desktop-notification-settings.tsx"),
  readRepoFile("packages/ui/src/use-chat-transcript-scroll.ts"),
  readRepoFile("packages/ui/src/chat-run-view.tsx"),
  readRepoFile("packages/ui/src/composer-usage-layout.ts"),
  readRepoFile("packages/ui/src/composer-usage-popover.tsx"),
  readRepoFile("packages/ui/src/settings-disclosure.tsx"),
  readRepoFile("packages/ui/src/efficiency-settings.tsx"),
].join("\n");
const chatGridDropSource = readRepoFile("packages/ui/src/chat-grid-drop.ts");
const modelRailSource = readRepoFile("packages/ui/src/composer-model-rail.tsx");
const scmFileActionsSource = readRepoFile(
  "packages/ui/src/scm-file-actions.tsx",
);
const inlineApprovalSource = readRepoFile(
  "packages/ui/src/inline-approval-card.tsx",
);
const timelineSource = readRepoFile("packages/ui/src/chat-timeline.ts");
const runSource = readRepoFile("packages/ui/src/chat-run.ts");
const runViewSource = readRepoFile("packages/ui/src/chat-run-view.tsx");
const styleSource = readUiStyles();
const chatDesignSource = styleSource;
const planModeSource = [
  readRepoFile("packages/ui/src/plan-mode.tsx"),
  readRepoFile("packages/ui/src/chat-question-popup.tsx"),
  readRepoFile("packages/ui/src/chat-questions.ts"),
].join("\n");
const planModeStyleSource = styleSource;
const workspaceModeSource = readRepoFile("packages/ui/src/workspace-mode.ts");
const desktopMainSource = readRepoFile("apps/desktop/src/main.tsx");
const desktopIndexSource = readRepoFile("apps/desktop/index.html");
const menuBarStyleSource = readRepoFile("apps/desktop/src/menu-bar.css");
const menuBarRustSource = readRepoFile(
  "apps/desktop/src-tauri/src/menu_bar.rs",
);
const desktopRustSource = [
  extractedNativeSource,
  readRuntimeDomain("crates/gyro-core/src/provider_runtime"),
  readRepoFile("apps/desktop/src-tauri/src/lib.rs"),
  readRepoFile("apps/desktop/src-tauri/src/git/status_cache.rs"),
  readRepoFile("apps/desktop/src-tauri/src/provider_context.rs"),
  readRepoFile("crates/gyro-core/src/provider_permissions.rs"),
].join("\n");
// Row heights live in tokens on the surface root and menu_bar.rs mirrors them.
// The point of the check is that the two agree, so it compares the values
// instead of pinning either side to a literal. Everything on the surface is
// border-box, so these are the whole row.
const menuBarGeometry = [
  ["--menu-gutter-top", "MENU_BAR_GUTTER_TOP"],
  // The gutters exist so the CSS drop shadow is not clipped by the window.
  ["--menu-gutter-x", "MENU_BAR_GUTTER_X"],
  ["--menu-gutter-bottom", "MENU_BAR_GUTTER_BOTTOM"],
  ["--menu-header", "MENU_BAR_HEADER_HEIGHT"],
  ["--menu-row", "MENU_BAR_ROW_HEIGHT"],
  ["--menu-approval", "MENU_BAR_APPROVAL_HEIGHT"],
  ["--menu-question", "MENU_BAR_QUESTION_HEIGHT"],
  ["--menu-overflow", "MENU_BAR_OVERFLOW_HEIGHT"],
  ["--menu-footer", "MENU_BAR_FOOTER_HEIGHT"],
];
expect(
  menuBarGeometry.every(([token, constant]) => {
    // Exactly one declaration each: a themed override would break the match.
    const css = [
      ...menuBarStyleSource.matchAll(new RegExp(`${token}:\\s*([^;]+);`, "g")),
    ];
    const rust = menuBarRustSource.match(
      new RegExp(`const ${constant}: f64 = ([\\d.]+);`),
    );
    const px = css[0]?.[1].match(/^(\d+(?:\.\d+)?)px$/);
    return (
      css.length === 1 &&
      Boolean(px && rust) &&
      Number(px[1]) > 0 &&
      Number(px[1]) === Number(rust[1])
    );
  }) &&
    [
      [".gyro-menu-bar-job-row", "--menu-row"],
      [".gyro-menu-bar-outcome", "--menu-row"],
      [".gyro-menu-bar-approval", "--menu-approval"],
      [".gyro-menu-bar-question", "--menu-question"],
      [".gyro-menu-bar-overflow", "--menu-overflow"],
    ].every(([selector, token]) =>
      cssRules(menuBarStyleSource, selector).some((rule) =>
        rule.includes(`height: var(${token})`),
      ),
    ),
  "The macOS menu-bar popover should use bounded rows that match its native window-height calculation.",
);
expect(
  desktopMainSource.includes("EarlyShell") &&
    desktopMainSource.includes('import("./App")') &&
    !desktopIndexSource.includes("gyro-boot") &&
    !desktopIndexSource.includes("Loading the desktop shell") &&
    desktopRustSource.includes("warm_desktop_shell") &&
    appSource.includes('"warm_desktop_shell"') &&
    appSource.includes("isShellOptimizing") &&
    surfaceSource.includes("isShellOptimizing") &&
    surfaceSource.includes("gyro-shell-optimizing") &&
    surfaceSource.includes("Optimizing Gyro") &&
    styleSource.includes(".gyro-shell-optimizing-spinner") &&
    surfaceSource.includes("shellReady") &&
    appSource.includes("shellReady={!isShellOptimizing}"),
  "Desktop should paint chat immediately, warm the shell in the background, and show a minimal Optimizing Gyro indicator.",
);
expect(
  !surfaceSource.includes("gyro-chat-pane-frame-actions") &&
    !surfaceSource.includes('isFocused ? "is-focused"') &&
    !styleSource.includes("gyro-chat-pane-frame-actions") &&
    !styleSource.includes("gyro-chat-grid-slot.is-focused"),
  "Chat panes should omit floating controls and focused-pane outlines.",
);
expect(
  appSource.includes("const sidebarActiveSessionId =") &&
    appSource.includes("activeChatPane.sessionId") &&
    appSource.includes("activeSessionId={sidebarActiveSessionId}") &&
    surfaceSource.includes(
      'paneFocused ? "is-current-pane" : "is-subdued-pane"',
    ) &&
    styleSource.includes("color-mix(in srgb, var(--gyro-chat-media-shade) 9%, transparent)") &&
    styleSource.includes(".gyro-session-row.is-open:not(.is-active)") &&
    styleSource.includes(
      ".gyro-app-shell:has(.gyro-chat-grid.has-multiple-panes)\n  .gyro-session-row.is-active::before",
    ) &&
    styleSource.includes("transform: translateY(-50%);") &&
    styleSource.includes("width: 4px;"),
  "Grid focus should drive the selected sidebar chat, emphasize it with a substantial accent, and dim every inactive pane and row.",
);
expect(
  surfaceSource.includes('aria-label="Close chat"') &&
    surfaceSource.includes("onCloseChat={onCloseChat}") &&
    surfaceSource.includes("ChatCloseConfirmOverlay") &&
    surfaceSource.includes("Stop and close") &&
    surfaceSource.includes("Keep running") &&
    appSource.includes('type: "close-pane"') &&
    appSource.includes("requestCloseChatPane") &&
    appSource.includes("closeChatPane") &&
    appSource.includes("ChatCloseConfirmOverlay") &&
    appSource.includes("confirmStopAndCloseChat") &&
    appSource.includes("confirmKeepRunningChatClose") &&
    appSource.includes("activeSessionIdRef.current = nextPane.sessionId") &&
    appSource.includes("setActiveSessionId(undefined)"),
  "Each Grid close control should remove its own pane and synchronize focus before session selection can restore the closed pane.",
);
expect(
  surfaceSource.includes('className="gyro-chat-thread-identity"') &&
    !surfaceSource.includes('className="gyro-chat-thread-branch"') &&
    !surfaceSource.includes('className="gyro-thread-context-branch"') &&
    !surfaceSource.includes('id="gyro-thread-workspace-menu"') &&
    surfaceSource.includes("isEnvironmentOpen={isEnvironmentPopoverOpen}") &&
    surfaceSource.includes("showEnvironment") &&
    surfaceSource.includes("showToolPanel"),
  "Chat headers should keep the title clean and move workspace context into the Environment control.",
);
expect(
  /className="gyro-chat-thread-identity"[\s\S]{0,900}?className="gyro-thread-project-icon"[\s\S]{0,600}?<strong[\s\S]{0,600}?data-chat-pane-drag=\{paneKey\}[\s\S]{0,600}?\{sessionTitle \?\? "Gyro session"\}\s*<\/strong>/.test(
    surfaceSource,
  ) &&
    !surfaceSource.includes("items={threadWorkspaceItems}") &&
    surfaceSource.includes('aria-label="Environment"') &&
    surfaceSource.includes('aria-label="Toggle bottom drawer"'),
  "The chat header should lead with project and title, then use the three compact surface controls.",
);
expect(
  !surfaceSource.includes("items={threadWorkspaceItems}") &&
    !surfaceSource.includes('className="gyro-thread-context-branch"') &&
    styleSource.includes(".gyro-chat-environment-popover"),
  "The Environment popover should replace the old nested workspace menu.",
);
expect(
  cssRules(
    styleSource,
    ".gyro-chat-surface.is-thread > .gyro-chat-thread-topbar",
  ).some(
    (rule) =>
      rule.includes("overflow: visible") &&
      rule.includes("position: relative") &&
      rule.includes("z-index: 80"),
  ) &&
    cssRules(
      styleSource,
      ".gyro-chat-surface.is-thread > .gyro-chat-thread-canvas",
    ).some(
      (rule) =>
        rule.includes("position: relative") && rule.includes("z-index: 0"),
    ) &&
    cssRules(styleSource, ".gyro-chat-environment-popover").some(
      (rule) =>
        rule.includes("position: absolute") &&
        rule.includes("right: 14px") &&
        rule.includes("z-index: 100"),
    ),
  "The Environment popover should layer above the chat canvas without becoming a persistent column.",
);
expect(
  !surfaceSource.includes('className="gyro-thread-context-project"') &&
    !surfaceSource.includes('className="gyro-thread-context-mode"') &&
    !surfaceSource.includes('className="gyro-thread-context-branch"') &&
    surfaceSource.includes("showEnvironment") &&
    surfaceSource.includes("showToolPanel"),
  "Grid chat headers should use the same compact Environment, drawer, and companion controls.",
);
expect(
  surfaceSource.includes('className="gyro-chat-grid-drop-overlay"') &&
    surfaceSource.includes('className="gyro-chat-grid-empty"') &&
    surfaceSource.includes("occupiedCount === 0 && children") &&
    surfaceSource.includes('className="gyro-chat-grid-drop-tile"') &&
    chatGridDropSource.includes("function chatGridLinearDropZones") &&
    chatDesignSource.includes("--gyro-chat-drop-zone-count") &&
    chatDesignSource.includes('[data-layout="row"]') &&
    chatGridDropSource.includes('label: "Open here"') &&
    chatGridDropSource.includes('label: "Left"') &&
    chatGridDropSource.includes('label: "Right"') &&
    chatGridDropSource.includes('"Top left"') &&
    chatGridDropSource.includes('"Top right"') &&
    chatGridDropSource.includes('"Bottom left"') &&
    chatGridDropSource.includes('"Bottom right"') &&
    surfaceSource.includes("const dropZones = zonesForDrag(dragIdentity)") &&
    surfaceSource.includes(
      "point && bounds ? { ...point, bounds, sourceSlotIndex }",
    ) &&
    surfaceSource.includes(
      "const dropLayout = chatGridDropLayout(dropZones)",
    ) &&
    surfaceSource.includes("data-layout={dropLayout}") &&
    surfaceSource.includes("subscribeChatDrag(observe)") &&
    surfaceSource.includes("endChatDragForTransfer(event.dataTransfer)") &&
    surfaceSource.includes("didDrop && maximizedPaneId") &&
    appSource.includes("const displayedChatLayout =") &&
    appSource.includes("createChatProjectLayout(currentChatProjectKey)") &&
    appSource.includes("!activeChatLayout?.slots.some(Boolean)") &&
    appSource.includes("projectKey: displayedChatLayout.projectKey") &&
    !surfaceSource.includes("Drag another chat here") &&
    !surfaceSource.includes("Choose one of four chat slots") &&
    styleSource.includes(".gyro-chat-grid-empty") &&
    styleSource.includes(".gyro-chat-grid-drop-overlay") &&
    styleSource.includes(
      ".gyro-chat-grid-drop-zone.is-drop-target .gyro-chat-grid-drop-tile",
    ) &&
    !styleSource.includes(
      ".gyro-chat-grid.is-count-4,\n.gyro-chat-grid.is-dragging",
    ),
  "Chat dragging should cover empty and occupied canvases, preserve the live surface and cross-folder workspace ownership, and reveal adaptive placement tiles.",
);
expect(
  chatGridDropSource.includes("function nearestChatGridDropZone") &&
    surfaceSource.includes("nearestChatGridDropZone(") &&
    surfaceSource.includes("highlightZoneUnderPointer") &&
    surfaceSource.includes("if (isChatDragging) highlightZoneUnderPointer()") &&
    surfaceSource.includes("paneElementCache") &&
    surfaceSource.includes("cached.renderPane === renderPane") &&
    surfaceSource.includes("cached.isTiled === isTiled") &&
    !surfaceSource.includes("onDragEnter={(event) => {"),
  "Chat drag hover should light the tile under the pointer immediately and reuse pane elements instead of rebuilding every open chat mid-drag.",
);
expect(
  !sourceIncludes(surfaceSource, 'className="gyro-chat-pane-drag-handle"') &&
    !sourceIncludes(surfaceSource, "Drag chat to rearrange split") &&
    !styleSource.includes(".gyro-chat-pane-drag-handle") &&
    sourceIncludes(appSource, "onPaneDragStart={options.onPaneDragStart}") &&
    sourceIncludes(surfaceSource, "data-chat-pane-drag={paneKey}") &&
    readRepoFile("packages/ui/src/chat-session-drag.ts").includes(
      "CHAT_SESSION_DRAG_MIME",
    ) &&
    sourceIncludes(surfaceSource, "onDropSession(") &&
    sourceIncludes(surfaceSource, "function dataTransferHasType") &&
    sourceIncludes(surfaceSource, "types.contains(type)") &&
    !sourceIncludes(
      surfaceSource,
      "dataTransfer.types.includes(CHAT_SESSION_DRAG_MIME)",
    ) &&
    sourceIncludes(surfaceSource, "function dragPointerIsOutside") &&
    sourceIncludes(surfaceSource, "event.clientX < bounds.left") &&
    sourceIncludes(
      surfaceSource,
      "Updating a provider CLI. Sending will unlock",
    ) &&
    sourceIncludes(surfaceSource, "!isCliUpdating &&") &&
    sourceIncludes(appSource, "isCliUpdating={paneComposerCliUpdating}") &&
    sourceIncludes(appSource, "isCliUpdating={activeComposerCliUpdating}") &&
    !sourceIncludes(
      appSource,
      'isCliUpdating={cliUpdatePhase === "updating"}',
    ) &&
    styleSource.includes("Sessions/Workspace is navigation") &&
    styleSource.includes("var(--gyro-sidebar-mode-active)") &&
    sourceIncludes(surfaceSource, "{zone.label}"),
  "Sidebar chats and pane titles can rearrange splits; toolbar controls stay separate from draggable titles.",
);
expect(
  surfaceSource.includes('className="gyro-sidebar-scm-identity"') &&
    surfaceSource.includes("gyro-sidebar-scm-directory") &&
    surfaceSource.includes("gyro-sidebar-scm-state is-") &&
    surfaceSource.includes('className="gyro-sidebar-scm-stage"') &&
    scmFileActionsSource.includes(
      'className="gyro-scm-file-actions-trigger"',
    ) &&
    surfaceSource.includes("function workspaceParentFolder") &&
    cssRules(styleSource, ".gyro-sidebar-scm-row").some(
      (rule) =>
        rule.includes(
          "grid-template-columns: 16px minmax(0, 1fr) 24px 24px 18px",
        ) && rule.includes("min-height: 30px"),
    ) &&
    cssRules(
      styleSource,
      ".gyro-sidebar-scm-row > .gyro-scm-file-actions-trigger",
    ).some((rule) => rule.includes("opacity: 0")) &&
    !cssRules(styleSource, ".gyro-sidebar-scm-row > button").some((rule) =>
      rule.includes("grid-template-columns"),
    ),
  "Workspace Source Control files should use compact single-line rows with stable actions.",
);
const compactStyleSource = styleSource.replace(/\s+/g, " ");
expect(
  surfaceSource.includes('className="gyro-sidebar-commit-actions"') &&
    compactStyleSource.includes(
      ".gyro-scm-panel .gyro-sidebar-commit-actions > button:not(.is-secondary):disabled, .gyro-sidebar-section:has(.gyro-scm-panel) .gyro-sidebar-commit-actions > button:not(.is-secondary):disabled { background: color-mix(in srgb, var(--gyro-muted) 18%, transparent); color: var(--gyro-muted); cursor: not-allowed;",
    ),
  "Disabled Source Control commits should look unavailable instead of like a primary action.",
);

// Source Control reads the way VS Code's does: staged and unstaged changes in
// their own collapsible groups, each row carrying a language-coloured icon and
// a git decoration letter.
expect(
  surfaceSource.includes("function ScmChangeGroup") &&
    surfaceSource.includes('title="Staged Changes"') &&
    surfaceSource.includes("gyro-sidebar-scm-file-icon is-") &&
    surfaceSource.includes("function scmFileBadge") &&
    surfaceSource.includes("function scmStateDecoration") &&
    cssRules(styleSource, ".gyro-scm-panel").some((rule) =>
      rule.includes("--gyro-scm-modified"),
    ) &&
    cssRules(
      styleSource,
      ".gyro-scm-panel .gyro-sidebar-scm-row .gyro-sidebar-scm-state.is-deleted",
    ).some((rule) => rule.includes("var(--gyro-scm-deleted)")) &&
    styleSource.includes(".gyro-sidebar-scm-filename.is-gone"),
  "Source Control should group staged and unstaged changes with coloured file icons and git decoration letters.",
);

// The activity rail carries the change count, capped at 99+, and the panel
// refreshes itself so that count reflects the repository rather than the last
// edit Gyro happened to make.
expect(
  surfaceSource.includes("function activityBadgeLabel") &&
    surfaceSource.includes('count > 99 ? "99+" : String(count)') &&
    surfaceSource.includes("function sourceControlRailBadge") &&
    surfaceSource.includes("gyro-activity-rail-badge") &&
    cssRules(styleSource, ".gyro-activity-rail-badge").some(
      (rule) =>
        rule.includes("background: var(--gyro-accent)") &&
        rule.includes("position: absolute"),
    ) &&
    appSource.includes("isSourceControlVisible") &&
    /refreshIdeSourceControl\(workspaceActionRoot\)/.test(appSource),
  "The Source Control rail icon should badge the change count, and status should refresh from the workspace root.",
);
expect(
  surfaceSource.includes("function ScmBranchPicker") &&
    /<Popover\.Content[^>]*className="gyro-scm-branch-menu"/s.test(
      surfaceSource,
    ) &&
    !surfaceSource.includes("function scmBranchMenuStyle") &&
    cssRules(styleSource, ".gyro-scm-branch-menu").some(
      (rule) =>
        /max-block-size:\s*min\(280px,\s*var\(--available-height\)\)/.test(
          rule,
        ) && /overflow:\s*auto/.test(rule),
    ) &&
    cssRules(styleSource, ".gyro-scm-branch-item span").some(
      (rule) =>
        rule.includes("overflow-wrap: anywhere") &&
        rule.includes("white-space: normal"),
    ),
  "The branch picker menu should portal above the commit form so long names are not clipped.",
);
const branchDialogSource = readRepoFile(
  "apps/desktop/src/branch-name-dialog.tsx",
);
const branchDialogCss = readRepoFile("apps/desktop/src/branch-name-dialog.css");
expect(
  branchDialogSource.includes("<Dialog.Root") &&
    branchDialogSource.includes("<Dialog.Content") &&
    branchDialogSource.includes("initialFocus={inputRef}") &&
    branchDialogSource.includes('<Button variant="outline"') &&
    branchDialogSource.includes('type="submit"') &&
    branchDialogSource.includes("<Input") &&
    branchDialogSource.includes("<code>{startPoint}</code>") &&
    !branchDialogSource.includes("<dialog") &&
    !branchDialogSource.includes("useDialogDismiss") &&
    !branchDialogCss.includes("::backdrop") &&
    !branchDialogCss.includes("box-shadow") &&
    !branchDialogCss.includes("background: canvas") &&
    !branchDialogCss.includes("--gyro-topbar"),
  "The new-branch dialog should use the Dialog, Input and Button primitives instead of native system chrome.",
);
const quitDialogSource = readRepoFile("apps/desktop/src/quit-confirm-dialog.tsx");
const configRecoverySource = readRepoFile("apps/desktop/src/config-recovery-dialog.tsx");
expect(
  [quitDialogSource, configRecoverySource].every(
    (source) =>
      source.includes("<AlertDialog.Root") &&
      source.includes("initialFocus=") &&
      source.includes("<Button") &&
      !source.includes("<dialog") &&
      !source.includes("showModal"),
  ),
  "The quit and config-recovery prompts should use the AlertDialog and Button primitives.",
);
expect(
  cssRules(styleSource, ".gyro-settings-topbar").some((rule) =>
    rule.includes("background: var(--gyro-sidebar)"),
  ) &&
    cssRules(styleSource, ".gyro-sidebar-persistent-header.is-settings").some(
      (rule) => rule.includes("background: transparent"),
    ),
  "Settings should share one sidebar-colored titlebar across the whole window.",
);
expect(
  cssRules(styleSource, ".gyro-composer-input > .gyro-chat-message-queue").some(
    (rule) => rule.includes("grid-row: 1"),
  ) &&
    cssRules(styleSource, ".gyro-chat-message-queue").some((rule) =>
      rule.includes("border-bottom: 1px solid var(--gyro-chat-hairline)"),
    ) &&
    styleSource.includes("--gyro-chat-content-width: 760px"),
  "The chat message queue should sit at the top of the composer text box, divided from the typing area.",
);
// Run-rail token ownership is checked by check-chat-styles; rendered theme values are captured by test:chat-render.

expect(
  surfaceSource.includes('className={[\n        "gyro-session-row"') &&
    surfaceSource.includes("draggable={Boolean(onDragStart)}") &&
    surfaceSource.includes("onDragStart={onDragStart}") &&
    !surfaceSource.includes("gyro-session-drag-handle") &&
    !styleSource.includes(".gyro-session-drag-handle"),
  "The full chat row should remain directly draggable without a separate dotted grip.",
);
expect(
  readRepoFile("packages/ui/src/transcript-attachments.tsx").includes(
    "title={`${attachment.name} · ${formatSize(attachment.size)}`}",
  ) &&
    cssRules(
      styleSource,
      ".gyro-composer-input > .gyro-composer-attachments",
    ).some(
      (rule) =>
        rule.includes("overflow-x: auto") &&
        !rule.includes("position: absolute"),
    ) &&
    !styleSource.includes(
      ".gyro-composer-shell:has(> .gyro-composer-attachments .is-image) {\n  margin-top:",
    ) &&
    styleSource.includes("object-fit: contain"),
  "Linked screenshots should use a contained preview tray inside the composer.",
);
expect(
  surfaceSource.includes("<ChatFileCard") &&
    readRepoFile("packages/ui/src/chat-file-card.tsx").includes(
      "{file.name}",
    ) &&
    styleSource.includes(
      "object-fit: contain",
    ) &&
    styleSource.includes(
      "text-overflow: ellipsis",
    ),
  "Linked files and restored media should show contained previews with visible, truncated titles.",
);

expect(
  surfaceSource.includes("buildRunModel(turn.timelineEvents, {") &&
    runSource.includes("export function buildRunModel") &&
    runSource.includes("orderedChatTimelineEvents(") &&
    runSource.includes("expandAssistantMessageSegments(") &&
    // One item per step: the rail is flat, so nothing batches parallel calls
    // into a collapsed group the way the old activity groups did.
    // Work steps stay flat; a repeated beat folds via optional `repeat` rather
    // than a nested group or a collapsed preview mode.
    runSource.includes('kind: "work"') &&
    runSource.includes("item: WorkItem") &&
    runSource.includes("repeat?: number") &&
    !runSource.includes("batchWorkSteps") &&
    !runViewSource.includes('"collapsed" | "preview" | "expanded"') &&
    // File edits stay inline on the rail and carry their own stats, rather than
    // being hoisted into a summary card that only appeared after completion.
    runViewSource.includes('className="gyro-run-row-stat"') &&
    runSource.includes("fileStats?: (") &&
    !surfaceSource.includes("changeSummaryItems"),
  "Chat turns should build one flat run model, with file edits inline rather than hoisted into a completion-only summary.",
);
const chatTurnSource = surfaceSource.slice(
  surfaceSource.indexOf("function ChatTurnView({"),
  surfaceSource.indexOf(
    "function formatMessageTime(",
    surfaceSource.indexOf("function ChatTurnView({"),
  ),
);
expect(
  chatTurnSource.includes("<ChatRun") &&
    chatTurnSource.indexOf("<ChatRun") <
      chatTurnSource.indexOf('aria-label="Final response"'),
  "The run rail should render above the final response.",
);
expect(
  chatTurnSource.includes(
    "const shouldShowFinalResponse = Boolean(responseEvent);",
  ) &&
    chatTurnSource.includes(
      "{responseEvent && shouldShowFinalResponse && !isPlanResponseTurn && !waitingForOpinion ? (",
    ),
  "A completed workspace turn should retain its final response above the change summary, except when the plan lives in the right panel.",
);
expect(
  runViewSource.includes('aria-label="Work timeline"') &&
    // Narration is a peer row on the rail, in the place it was spoken, and is
    // the one label allowed to wrap rather than run off the thread.
    runSource.includes(
      '{ kind: "say"; id: string; at: string; text: string }',
    ) &&
    runViewSource.includes('step.kind === "say" && renderSay') &&
    styleSource.includes(".gyro-run-row.is-say .gyro-run-row-label") &&
    // No per-step clock: the rail is timestamp-free.
    !styleSource.includes(".gyro-run-step-time") &&
    !runViewSource.includes("offsetLabel"),
  "Mid-run narration should stay on the rail where it was spoken, with no per-step timestamps.",
);
expect(
  surfaceSource.includes('label: "Suggested"') &&
    surfaceSource.includes('label: "Recent sessions"') &&
    surfaceSource.includes('role="combobox"') &&
    surfaceSource.includes('role="listbox"') &&
    surfaceSource.includes('event.key === "ArrowDown"') &&
    surfaceSource.includes("onSelectProject?.(entry.selection.path)") &&
    appSource.includes("const openGlobalSearch = useCallback") &&
    appSource.includes('{ type: "ide-select-view", view: "search" }'),
  "Global search should group navigation metadata, support keyboard selection, reset on open, and route file search to the IDE search view.",
);
expect(
  desktopRustSource.includes(
    'WORKSPACE_PREPARATION_EVENT: &str = "gyro://workspace-preparation"',
  ) &&
    desktopRustSource.includes(
      'WORKSPACE_CHANGED_EVENT: &str = "gyro://workspace-changed"',
    ) &&
    desktopRustSource.includes("WORKSPACE_CHANGE_DEBOUNCE") &&
    desktopRustSource.includes("fn test_tree_from_tasks") &&
    desktopRustSource.includes("WORKSPACE_PREPARATION_GIT_TIMEOUT") &&
    desktopRustSource.includes("fn git_status_for_preparation") &&
    desktopRustSource.includes('message: "Inspecting Git timed out"') &&
    desktopRustSource.includes(
      "wait_timeout(state, WORKSPACE_PREPARATION_WAIT_TIMEOUT)",
    ) &&
    readRepoFile("apps/desktop/src/resource-workspace.ts").includes("polling ? 3_000 : 20_000") &&
    appSource.includes("workspacePreparationPathRef.current ===") &&
    appSource.includes("normalizeProjectPath(activeSession.workspacePath)") &&
    appSource.includes(
      "settleWorkspacePreparation(snapshot);\n        refreshIdeSourceControl(root)",
    ),
  "Workspace preparation should expose native stages, bound Git inspection, and slow reconciliation for watched roots.",
);
expect(
  desktopRustSource.includes("untracked_lines_before(&path, deadline)") &&
    desktopRustSource.includes("fn cached_git_status") &&
    desktopRustSource.includes("fn git_status_stamp") &&
    desktopRustSource.includes("--untracked-files=normal") &&
    desktopRustSource.includes("--untracked-files=all") &&
    appSource.includes("if (eventRoot === workspaceActionRoot) void refreshIdeSourceControl(eventRoot)") &&
    appSource.includes(
      'if (workspaceWatchMode === "event") {\n      return;',
    ) &&
    !appSource.includes("refreshIdeSourceControl(root),\n      800"),
  "Git status should reuse porcelain stamps, count all untracked files within its deadline, and not poll a full scan every 800ms.",
);
expect(
  surfaceSource.includes('aria-label="Workspace preparation details"') &&
    surfaceSource.includes("<Popover.Root open={isOpen} onOpenChange=") &&
    styleSource.includes("gyro-preparation-spin") &&
    styleSource.includes("max-height: min(26.25rem, var(--available-height));") &&
    styleSource.includes("width: min(18.25rem, var(--available-width));"),
  "Workspace preparation details should stay on-screen when opened from the sidebar footer.",
);
const composerSourceStart = surfaceSource.indexOf("function Composer({");
const composerSourceEnd = surfaceSource.indexOf(
  "\nfunction ComposerMediaPreview(",
  composerSourceStart + 1,
);
const composerSource = surfaceSource.slice(
  composerSourceStart,
  composerSourceEnd,
);
const composerHandlerStart = appSource.indexOf(
  "const handleComposerAction = useCallback",
);
const composerHandlerEnd = appSource.indexOf(
  "const splitTerminalPane = useCallback",
  composerHandlerStart,
);
const composerHandlerSource = appSource.slice(
  composerHandlerStart,
  composerHandlerEnd,
);
const threadSurfaceRules = cssRules(
  styleSource,
  ".gyro-chat-surface.is-thread",
);
const threadTopbarRules = cssRules(
  styleSource,
  ".gyro-chat-surface.is-thread > .gyro-chat-thread-topbar",
);
const threadCanvasRules = cssRules(
  styleSource,
  ".gyro-chat-surface.is-thread > .gyro-chat-thread-canvas",
);
const threadRailRules = cssRules(
  styleSource,
  ".gyro-chat-surface.is-thread.has-environment > .gyro-environment-rail",
);
const typeSource = readRepoFile("packages/ui/src/types.ts");
const chatArtifactSource = readRepoFile("packages/ui/src/chat-artifacts.tsx");
const reducerSource = readRepoFile("packages/ui/src/workbench-state.ts");
const coreHarnessSource = readRepoFile("crates/gyro-core/src/harness.rs");
const coreExecutionSource = readRepoFile("crates/gyro-core/src/execution.rs");
const coreAutomationSource = readRepoFile(
  "crates/gyro-core/src/automations.rs",
);
const coreIpcSource = readRepoFile("crates/gyro-core/src/ipc.rs");
const coreProviderHealthSource = readRepoFile(
  "crates/gyro-core/src/provider_health.rs",
);
const coreCredentialsSource = readRepoFile(
  "crates/gyro-core/src/credentials.rs",
);
const providerApiKeysSource = readRepoFile(
  "apps/desktop/src/provider-api-keys.ts",
);
const nativeProviderApiKeysSource = readRepoFile(
  "apps/desktop/src-tauri/src/provider_api_keys.rs",
);
const catalogSource = readRepoFile("packages/ui/src/provider-catalog.ts");
const coreCliPathSource = readRepoFile("crates/gyro-core/src/cli_path.rs");
const coreProviderStreamSource = readRepoFile(
  "crates/gyro-core/src/provider_stream.rs",
);
const coreProviderContractSource = readRepoFile(
  "crates/gyro-core/src/provider_contract.rs",
);
const coreMutationsSource = readRepoFile("crates/gyro-core/src/mutations.rs");
const coreCapabilitiesSource = readRepoFile(
  "crates/gyro-core/src/capabilities.rs",
);
const coreSessionsSource = readRepoFile("crates/gyro-core/src/sessions.rs");
const kimiAcpSource = readRepoFile("crates/gyro-core/src/kimi_acp.rs");
// Extracted domains are read alongside the shell: these checks assert on the
// source that holds the code, not on where it used to live.
const providerTestsSource = readRepoFile(
  "apps/desktop/src-tauri/src/providers/tests.rs",
);
const tauriSource = [
  extractedNativeSource,
  readRuntimeDomain("crates/gyro-core/src/provider_runtime"),
  readRepoFile("apps/desktop/src-tauri/src/lib.rs"),
  readRepoFile("apps/desktop/src-tauri/src/desktop_notifications.rs"),
  readRepoFile("apps/desktop/src-tauri/src/automation/scheduler.rs"),
  readRepoFile("apps/desktop/src-tauri/src/browser_pointer.rs"),
  readRepoFile("apps/desktop/src-tauri/src/browser_smoke.rs"),
  readRepoFile("apps/desktop/src-tauri/src/context_compaction.rs"),
  readRepoFile("apps/desktop/src-tauri/src/git/status_cache.rs"),
  readRepoFile("apps/desktop/src-tauri/src/ide/language_server.rs"),
  readRepoFile("apps/desktop/src-tauri/src/terminal_process.rs"),
  readRepoFile("apps/desktop/src-tauri/src/provider_activity.rs"),
  readRepoFile("apps/desktop/src-tauri/src/provider_context.rs"),
  readRepoFile("crates/gyro-core/src/provider_permissions.rs"),
  readRepoFile("apps/desktop/src-tauri/src/ollama_runner.rs"),
  readRepoFile("apps/desktop/src-tauri/src/capability_workspace_helpers.rs"),
  readRepoFile("apps/desktop/src-tauri/src/session_browser.rs"),
  readRepoFile("apps/desktop/src-tauri/src/session_goal.rs"),
  readRepoFile("apps/desktop/src-tauri/src/session_model.rs"),
  readRepoFile("apps/desktop/src-tauri/src/subagent_capability.rs"),
  readRepoFile("apps/desktop/src-tauri/src/workspace_capability_list.rs"),
].join("\n");
const languageServerRustSource = readRepoFile(
  "apps/desktop/src-tauri/src/ide/language_server.rs",
);
const turnTimingRustSource = readRepoFile(
  "apps/desktop/src-tauri/src/turn_timing.rs",
);
const delegatedAgentRustSource = readRepoFile(
  "apps/desktop/src-tauri/src/delegated_agents.rs",
);
const subagentRustSource = readRepoFile(
  "apps/desktop/src-tauri/src/subagent_capability.rs",
);
const sessionListingSource = readRepoFile(
  "apps/desktop/src/session-listing.ts",
);
const menuBarStateSource = readRepoFile("apps/desktop/src/menu-bar-state.ts");
const updateStateSource = readRepoFile("packages/ui/src/update-state.ts");
const updateControllerSource = readRepoFile(
  "apps/desktop/src/update-controller.ts",
);
const tauriConfigSource = readRepoFile(
  "apps/desktop/src-tauri/tauri.conf.json",
);
const tauriConfig = JSON.parse(tauriConfigSource);
const releaseWorkflowSource = readRepoFile(".github/workflows/release.yml");

expect(
  coreCapabilitiesSource.includes("WorkspaceContextSnapshot") &&
    coreCapabilitiesSource.includes('"gyro_workspace_get_context"') &&
    coreCapabilitiesSource.includes('"gyro_workspace_check"') &&
    coreCapabilitiesSource.includes('"gyro_workspace_read_range"') &&
    coreCapabilitiesSource.includes('"gyro_workspace_propose_edit"') &&
    coreCapabilitiesSource.includes('"gyro_workspace_edit"') &&
    coreCapabilitiesSource.includes('"gyro_workspace_create"') &&
    coreCapabilitiesSource.includes('"gyro_workspace_rename"') &&
    coreCapabilitiesSource.includes('"gyro_workspace_delete"') &&
    coreCapabilitiesSource.includes('"gyro_git_log"') &&
    coreCapabilitiesSource.includes('"gyro_git_show"') &&
    coreCapabilitiesSource.includes('"gyro_git_blame"') &&
    coreCapabilitiesSource.includes('"gyro_web_fetch"') &&
    coreCapabilitiesSource.includes('"gyro_memory_read"') &&
    coreCapabilitiesSource.includes('"gyro_memory_write"') &&
    coreCapabilitiesSource.includes('"gyro_research"') &&
    coreCapabilitiesSource.includes('"gyro_workspace_run_task"') &&
    coreCapabilitiesSource.includes('"gyro_workspace_run_test"') &&
    tauriSource.includes("Workspace context attached") &&
    tauriSource.includes("workspace_context_revision") &&
    appSource.includes("workspaceContextSnapshot"),
  "The selected model should receive a live, versioned Workspace runtime with observation, navigation, proposals, and verification tools.",
);

// Opening a file in Workspace is not a request to put it in front of the
// model. The composer shows no automatic file chip, the turn snapshot carries
// no active path/tabs/selection/buffer, and the only way a file reaches a turn
// is the composer "+" context menu or an editor AI action that names it.
expect(
  !sourceIncludes(surfaceSource, "Live Workspace context") &&
    !sourceIncludes(surfaceSource, "workspaceContext") &&
    sourceIncludes(appSource, "activePath: undefined") &&
    sourceIncludes(appSource, "buffers: []") &&
    sourceIncludes(
      appSource,
      'selectChatAttachment("workspace-file", undefined, attachmentTarget)',
    ) &&
    sourceIncludes(appSource, "attachEditorSnapshot") &&
    sourceIncludes(
      tauriSource,
      "Gyro does not attach the user's open editor file",
    ),
  "The file open in Workspace should never become chat context on its own; only composer attachments and editor AI actions may put a file in a turn.",
);

expect(
  typeSource.includes("export type ChatArtifact =") &&
    typeSource.includes('kind: "decision"') &&
    typeSource.includes('kind: "completion"') &&
    chatArtifactSource.includes("export function chatArtifactsFromEvent") &&
    chatArtifactSource.includes("function normalizeChatArtifact") &&
    chatArtifactSource.includes("MAX_ARTIFACTS = 8") &&
    !surfaceSource.includes("derivedCompletionArtifacts") &&
    surfaceSource.includes('artifact.kind !== "completion"') &&
    surfaceSource.includes("<ChatArtifacts") &&
    tauriSource.includes("extract_chat_artifact_marker") &&
    tauriSource.includes("valid_chat_artifact") &&
    styleSource.includes(".gyro-chat-artifact-options"),
  "Chat artifacts should remain typed, bounded, persisted, and interactive without rendering completion receipts.",
);

expect(
  cssRules(
    styleSource,
    ".gyro-chat-surface.is-tiled > .gyro-chat-thread-topbar",
  ).some(
    (rule) =>
      rule.includes("height: 48px") &&
      rule.includes("min-height: 48px") &&
      rule.includes("padding-inline: var(--gyro-chat-block-gap)"),
  ) &&
    cssRules(
      styleSource,
      ".gyro-chat-grid.has-multiple-panes > .gyro-chat-grid-slot",
    ).some((rule) => rule.includes("border: 0")) &&
    !cssRules(
      styleSource,
      ".gyro-chat-surface.is-tiled > .gyro-chat-thread-topbar",
    ).some((rule) => rule.includes("padding-right: 96px")),
  "Grid chat headers should share the 48px title row, keep compact edge insets, and meet at one clean seam.",
);

const emittedComposerActions = new Set([
  ...[...surfaceSource.matchAll(/onComposerAction\?\.\("([^"]+)"\)/g)].map(
    (match) => match[1],
  ),
  ...[
    ...composerSource.matchAll(
      /action:[^,\n]*?(?:"([^"$]+)"|`([^`$]+)(?:\$\{|`))/g,
    ),
  ].map((match) => match[1] ?? match[2]),
]);
const handledComposerActions = new Set(
  [
    ...composerHandlerSource.matchAll(/case\s+"([^"]+)"\s*:/g),
    ...composerHandlerSource.matchAll(/action === "([^"]+)"/g),
  ].map((match) => match[1]),
);
// Plugins open at the Add button itself, before the fallback to App's handler.
// Only count the wired menu branch that opens the panel and returns locally.
const localMenuHandler = composerSource.match(
  /const runPopoverAction\s*=[\s\S]*?\n\s*};/,
)?.[0];
if (
  localMenuHandler &&
  sourceIncludes(composerSource, "items={contextItems} onAction={runPopoverAction}") &&
  /if\s*\(action === "open-plugins" && plugins\)\s*\{[^{}]*if\s*\(trigger\)\s*plugins\.open\(trigger\);\s*return;\s*\}/.test(localMenuHandler)
) {
  handledComposerActions.add("open-plugins");
}
const handledComposerPrefixes = [
  ...composerHandlerSource.matchAll(/action\.startsWith\("([^"]+)"\)/g),
].map((match) => match[1]);
const unhandledComposerActions = [...emittedComposerActions].filter(
  (action) =>
    !handledComposerActions.has(action) &&
    !handledComposerPrefixes.some((prefix) => action.startsWith(prefix)),
);
expect(
  composerSourceStart >= 0 &&
    composerSourceEnd > composerSourceStart &&
    composerHandlerStart >= 0 &&
    composerHandlerEnd > composerHandlerStart &&
    emittedComposerActions.size > 0 &&
    unhandledComposerActions.length === 0,
  `Every visible Chat/composer action should have a concrete handler; unhandled: ${unhandledComposerActions.join(", ") || "none"}.`,
);

const profiles = defaultCommandProfiles();
expect(
  providerCatalog.map((provider) => provider.id).join(",") ===
    "openai,anthropic,kimi,xai,antigravity,opencode,deepseek,mistral,openrouter,minimax,ollama",
  "Provider catalog should include executable local Ollama after the CLI-backed providers.",
);
const orderedStreamState = new Map();
const orderedStreamBase = {
  sessionId: "ordered-session",
  turnId: "ordered-turn",
  providerId: "openai",
  eventId: "ordered-0",
  sequence: 0,
  phase: "started",
};
expect(
  orderProviderChatStreamEvent(orderedStreamState, orderedStreamBase).length ===
    1 &&
    orderProviderChatStreamEvent(orderedStreamState, {
      ...orderedStreamBase,
      eventId: "ordered-2",
      sequence: 2,
      phase: "delta",
      textDelta: "second",
    }).length === 0 &&
    orderProviderChatStreamEvent(orderedStreamState, {
      ...orderedStreamBase,
      eventId: "ordered-1",
      sequence: 1,
      phase: "delta",
      textDelta: "first",
    })
      .map((event) => event.sequence)
      .join(",") === "1,2",
  "Provider stream IPC should reorder delayed events and reject duplicate sequences.",
);
const availableUpdate = {
  status: "available",
  currentVersion: "0.1.0",
  nextVersion: "0.2.0",
};
const repeatedMessageBase = {
  id: "user-turn-1",
  sessionId: "session-1",
  turnId: "turn-1",
  createdAt: "2026-07-12T12:00:00.000Z",
  kind: "user-message",
  message: "Test",
  payload: { turnId: "turn-1" },
};
const repeatedMessageNext = {
  ...repeatedMessageBase,
  id: "user-turn-2",
  turnId: "turn-2",
  payload: { turnId: "turn-2", optimistic: true },
};
const repeatedMessages = mergePersistedAndOptimisticEvents(
  [repeatedMessageBase],
  [repeatedMessageNext],
);
const retriedStreamingEvents = resetStreamingAssistantForRetry(
  [
    repeatedMessageBase,
    {
      id: "streaming-answer",
      sessionId: "session-1",
      turnId: "turn-1",
      createdAt: "2026-07-12T12:00:01.000Z",
      kind: "assistant-message",
      message: "partial",
      payload: { streaming: true },
    },
  ],
  "turn-1",
);
expect(
  repeatedMessages.filter((event) => event.kind === "user-message").length ===
    2 &&
    mergePersistedAndOptimisticEvents(
      [repeatedMessageBase],
      [{ ...repeatedMessageNext, turnId: "turn-1" }],
    ).filter((event) => event.kind === "user-message").length === 1 &&
    retriedStreamingEvents.length === 1 &&
    retriedStreamingEvents[0]?.id === "user-turn-1",
  "Repeated messages should remain distinct by turn while retry clears only partial streamed output.",
);
expect(
  appSource.includes("retryTurnId") &&
    appSource.includes("if (!isRetry)") &&
    appSource.includes("resetStreamingAssistantForRetry") &&
    appSource.includes(
      "const attachments = Array.isArray(userPayload?.attachments)",
    ) &&
    appSource.includes("attachments,") &&
    desktopRustSource.includes('"attachments": attachments') &&
    runViewSource.includes("Previous send was interrupted") &&
    runViewSource.includes("Retry continues the same message") &&
    // A turn the provider never closed out is its own phase, so the rail can
    // offer Retry without inferring interruption from a status string.
    runSource.includes('{ name: "interrupted" }') &&
    runSource.includes("INFLIGHT_STATUSES.includes(status.status)") &&
    surfaceSource.includes('runModel.phase.name === "interrupted"') &&
    surfaceSource.includes('onProviderStatusAction?.("retry-send"') &&
    readRepoFile("apps/desktop/src-tauri/src/provider_run_cleanup.rs").includes("flags.contains_key(session_id)") &&
    readRepoFile("apps/desktop/src-tauri/src/provider_run_cleanup.rs").includes("a provider turn is already running for this session"),
  "Chat recovery should retry the same turn, recover interrupted runs, and reject concurrent provider sends.",
);
expect(
  shouldShowSidebarUpdate(availableUpdate) &&
    !shouldShowSidebarUpdate({ status: "current", currentVersion: "0.2.0" }) &&
    !shouldShowSidebarUpdate({
      status: "failed",
      currentVersion: "0.1.0",
      silentFailure: true,
    }) &&
    updateSidebarLabel(availableUpdate) === "Update Gyro" &&
    updatePrimaryActionLabel(availableUpdate) === "Update to 0.2.0" &&
    updateSidebarLabel({
      status: "downloading",
      currentVersion: "0.1.0",
      progressPercent: 64,
    }) === "Downloading 64%" &&
    updateProgressPercent(64, 100) === 64 &&
    updateProgressPercent(10, undefined) === undefined,
  "Update state should drive sidebar visibility, labels, and bounded progress.",
);
// The Settings card reads from the same module as the sidebar button, so its
// level, its facts, and its live-region line are testable without rendering.
expect(
  updateStatusLevel({ status: "current", currentVersion: "0.2.0" }) ===
    "good" &&
    updateStatusLevel({ status: "ready", currentVersion: "0.2.0" }) ===
      "info" &&
    updateStatusLevel({ status: "failed", currentVersion: "0.2.0" }) ===
      "critical" &&
    updateStatusLevel({ status: "development", currentVersion: "0.2.0" }) ===
      "neutral" &&
    updateStatusLevel(undefined) === "neutral",
  "One status level should drive both the card's mark and the Settings status dot: up to date is good, waiting or working is accent, a failure is critical, and a disabled updater is neutral.",
);
expect(
  updateInstalledVersion({
    status: "current",
    currentVersion: "0.1.0-alpha.49.3",
  }) === "0.1.0-alpha.49.3" &&
    updateInstalledVersion({
      status: "development",
      currentVersion: "development",
    }) === undefined &&
    updateInstalledVersion({ status: "checking", currentVersion: "" }) ===
      undefined &&
    updateLatestLabel({ status: "current", currentVersion: "0.2.0" }) ===
      "Up to date" &&
    updateLatestLabel({ status: "checking", currentVersion: "0.2.0" }) ===
      undefined &&
    updateFacts(undefined).length === 0 &&
    updateFacts({ status: "current", currentVersion: "0.2.0" }).length === 2 &&
    updateFacts({
      status: "current",
      currentVersion: "unknown",
    }).length === 1 &&
    updateFacts({
      status: "available",
      currentVersion: "0.2.0",
      nextVersion: "0.3.0",
      totalBytes: 41_943_040,
    }).length === 3 &&
    updateFacts({
      status: "ready",
      currentVersion: "0.2.0",
      nextVersion: "0.3.0",
      totalBytes: 41_943_040,
    })[2].label === "Downloaded" &&
    updateAnnouncement({
      status: "available",
      currentVersion: "0.2.0",
      nextVersion: "0.3.0",
    }) === "Update available: 0.3.0" &&
    updateAnnouncement({ status: "ready", currentVersion: "0.2.0" }) ===
      "Update downloaded. Restart Gyro to install it." &&
    updateAnnouncement({ status: "development", currentVersion: "0.2.0" }) ===
      "",
  "The card should list only the facts Gyro has — never a placeholder version or an empty cell — and announce its state in words while staying silent when there is nothing to say.",
);
expect(
  !isUpdateVersionNewer("0.1.0-alpha.44", "0.1.0-alpha.45") &&
    !isUpdateVersionNewer("0.1.0-alpha.45", "0.1.0-alpha.45") &&
    isUpdateVersionNewer("0.1.0-alpha.46", "0.1.0-alpha.45") &&
    isUpdateVersionNewer("0.1.0", "0.1.0-alpha.45") &&
    !isUpdateVersionNewer("0.1.0-alpha.45", "0.1.0"),
  "Updater should never offer an equal or older SemVer release, including Alpha downgrades.",
);
const openAiCatalog = providerCatalog.find(
  (provider) => provider.id === "openai",
);
expect(
  openAiCatalog?.models
    .slice(0, 5)
    .map((model) => model.id)
    .join(",") ===
    "gpt-6.1-sol,gpt-6-astra,gpt-5.6-sol,gpt-5.6-terra,gpt-5.6-luna" &&
    openAiCatalog.selectedModelId === "gpt-5.6-sol" &&
    openAiCatalog.models
      .slice(0, 5)
      .every(
        (model) =>
          model.supportedReasoningEfforts?.join(",") ===
            (model.id === "gpt-5.6-luna"
              ? "low,medium,high,xhigh,max"
              : "low,medium,high,xhigh,max,ultra") &&
          model.contextWindowTokens ===
            (model.id === "gpt-6.1-sol" ? 500_000 : 272_000),
      ),
  "OpenAI should expose GPT-6.1 Sol, GPT-6 Astra, and all GPT-5.6 variants with their supported effort levels.",
);
const restoredEnabledConfig = normalizedConfig({
  telemetryEnabled: false,
  requireCommandApproval: true,
  requireFileEditApproval: true,
  modelProviders: [
    {
      id: "openai",
      displayName: "OpenAI",
      baseUrl: null,
      apiKeyRef: "provider:openai",
      enabled: true,
    },
  ],
  commandProfiles: [],
});
expect(
  restoredEnabledConfig.modelProviders
    .find((provider) => provider.id === "openai")
    ?.models.slice(0, 5)
    .map((model) => model.id)
    .join(",") ===
    "gpt-6.1-sol,gpt-6-astra,gpt-5.6-sol,gpt-5.6-terra,gpt-5.6-luna",
  "Saved legacy provider configs should merge in the current OpenAI catalog.",
);
expect(
  providersForConfig(restoredEnabledConfig).find(
    (provider) => provider.id === "openai",
  )?.authStatus === "connected",
  "Saved enabled providers should rehydrate as connected when backend config omits authStatus.",
);
expect(
  restoredEnabledConfig.selectedProviderId === "openai",
  "A restored config with an enabled provider should select it for new chats instead of falsely blocking the composer.",
);
const kimiCatalog = providerCatalog.find((provider) => provider.id === "kimi");
const kimiK3 = kimiCatalog?.models.find((model) => model.id === "k3");
expect(
  // The Kimi Code service provisions k3 with low/high/max thinking efforts
  // (default high); anything else is rejected at turn time. K3.1 is listed
  // above it, and the default stays k3.
  KIMI_K3_REASONING_EFFORTS.join(",") === "low,high,max" &&
    kimiCatalog?.defaultModelId === "k3" &&
    kimiCatalog?.selectedModelId === "k3" &&
    kimiK3?.displayName === "Kimi K3" &&
    kimiK3?.defaultReasoningEffort === "high" &&
    kimiK3?.supportedReasoningEfforts?.join(",") ===
      KIMI_K3_REASONING_EFFORTS.join(",") &&
    isProviderExecutable("kimi"),
  "Kimi should default to K3 with the low/high/max effort levels it accepts.",
);
const xaiCatalog = providerCatalog.find((provider) => provider.id === "xai");
const grok47 = xaiCatalog?.models.find((model) => model.id === "grok-4.7");
const grok46 = xaiCatalog?.models.find((model) => model.id === "grok-4.6");
expect(
  GROK_46_REASONING_EFFORTS.join(",") === "low,medium,high,xhigh" &&
    xaiCatalog?.defaultModelId === "grok-4.7" &&
    xaiCatalog.selectedModelId === "grok-4.7" &&
    grok47?.displayName === "Grok 4.7" &&
    grok47.contextWindowTokens === 256_000 &&
    grok47.defaultReasoningEffort === "high" &&
    grok47.supportedReasoningEfforts?.join(",") ===
      GROK_46_REASONING_EFFORTS.join(",") &&
    grok46?.contextWindowTokens === 256_000 &&
    xaiCatalog.models.some((model) => model.id === "grok-4.5"),
  "xAI should expose Grok 4.7 as the default while retaining Grok 4.6 and 4.5.",
);
const restoredGrok45Config = normalizedConfig({
  telemetryEnabled: false,
  requireCommandApproval: true,
  requireFileEditApproval: true,
  selectedProviderId: "xai",
  modelProviders: [
    {
      ...xaiCatalog,
      enabled: true,
      authStatus: "connected",
      defaultModelId: "grok-4.5",
      selectedModelId: "grok-4.5",
    },
  ],
  commandProfiles: [],
});
expect(
  restoredGrok45Config.modelProviders.find((provider) => provider.id === "xai")
    ?.selectedModelId === "grok-4.5" &&
    restoredGrok45Config.modelProviders
      .find((provider) => provider.id === "xai")
      ?.models.some((model) => model.id === "grok-4.7"),
  "Adding Grok 4.7 should preserve an existing user's saved Grok 4.5 choice.",
);
const restoredGrok46Config = normalizedConfig({
  telemetryEnabled: false,
  requireCommandApproval: true,
  requireFileEditApproval: true,
  selectedProviderId: "xai",
  modelProviders: [
    {
      ...xaiCatalog,
      enabled: true,
      authStatus: "connected",
      defaultModelId: "grok-4.6",
      selectedModelId: "grok-4.6",
    },
  ],
  commandProfiles: [],
});
expect(
  restoredGrok46Config.modelProviders.find((provider) => provider.id === "xai")
    ?.selectedModelId === "grok-4.6" &&
    restoredGrok46Config.modelProviders
      .find((provider) => provider.id === "xai")
      ?.models.some((model) => model.id === "grok-4.7"),
  "Adding Grok 4.7 should preserve an existing user's saved Grok 4.6 choice.",
);

const streamRegressionEvents = [
  {
    id: "stream-session-created",
    sessionId: "stream-session",
    createdAt: "2026-07-09T00:00:00.000Z",
    kind: "session-created",
    message: "Stream session",
    payload: {},
  },
  ...Array.from({ length: MAX_CHAT_EVENT_RENDER_COUNT + 30 }, (_, index) => ({
    id: `stream-user-${index}`,
    sessionId: "stream-session",
    createdAt: "2026-07-09T00:00:00.000Z",
    turnId: `old-turn-${index}`,
    kind: "user-message",
    message: `older message ${index}`,
    payload: {},
  })),
];
const streamRegressionDeltas = Array.from({ length: 800 }, (_, index) => ({
  sessionId: "stream-session",
  turnId: "stream-turn",
  providerId: "openai",
  modelId: "gpt-5",
  eventId: `stream-delta-${index}`,
  phase: "delta",
  textDelta: `chunk-${index.toString().padStart(4, "0")}: ${"x".repeat(120)}\n`,
}));
const streamOptimisticEventsRef = { current: new Map() };
let streamRegressionState = streamRegressionEvents;
let streamRegressionSetCalls = 0;
applyProviderChatStreamDeltas(
  streamOptimisticEventsRef,
  (value) => {
    streamRegressionSetCalls += 1;
    streamRegressionState =
      typeof value === "function" ? value(streamRegressionState) : value;
  },
  streamRegressionDeltas,
);
const streamingAssistantEvents = streamRegressionState.filter(
  (event) =>
    event.kind === "assistant-message" && event.turnId === "stream-turn",
);
const [streamingAssistantEvent] = streamingAssistantEvents;
expect(
  streamRegressionSetCalls === 1,
  "Provider stream deltas should be applied in one state update per flushed batch.",
);
streamRegressionState = limitSessionEventsForUi(streamRegressionState);
expect(
  streamRegressionState.length === streamRegressionEvents.length + 1,
  "Provider stream delta batches must retain the entire displayed history.",
);
expect(
  limitSessionEventsForUi(streamRegressionState, MAX_CHAT_EVENT_RENDER_COUNT)
    .length === MAX_CHAT_EVENT_RENDER_COUNT,
  "Explicit transient buffers remain bounded.",
);
expect(
  streamRegressionState[0]?.kind === "session-created",
  "Provider stream event capping should keep the session-created event.",
);
expect(
  streamingAssistantEvents.length === 1,
  "Provider stream deltas should merge into one streaming assistant event.",
);
expect(
  streamingAssistantEvent?.message.length ===
    MAX_CHAT_RESPONSE_CHARS + CHAT_RESPONSE_TRUNCATION_SUFFIX.length &&
    streamingAssistantEvent?.message.endsWith(CHAT_RESPONSE_TRUNCATION_SUFFIX),
  "Provider stream deltas should truncate oversized assistant responses once.",
);
expect(
  streamOptimisticEventsRef.current.get("stream-session")?.length === 1,
  "Provider stream deltas should keep one optimistic streaming assistant event.",
);
const codexProfile = profiles.find((profile) => profile.id === "codex");
expect(Boolean(codexProfile), "Default Codex command profile is missing.");
const shellProfile = profiles.find((profile) => profile.id === "shell");
expect(
  shellProfile?.command === "zsh" && shellProfile.args.includes("-il"),
  "Default Shell profile should launch an interactive login zsh.",
);

const initialState = createInitialWorkbenchState();
const invalidThemeState = createInitialWorkbenchState({
  preferences: { theme: "not-a-theme" },
});
const systemThemeState = workbenchReducer(initialState, {
  type: "set-theme",
  theme: "system",
});
expect(
  initialState.preferences.theme === "system" &&
    invalidThemeState.preferences.theme === "system" &&
    systemThemeState.preferences.theme === "system",
  "Theme preferences should default to System, reject invalid stored values, and remain selectable.",
);
const { languageServers: _legacyLanguageServers, ...legacyIdeState } =
  initialState.ide;
const migratedIdeState = createInitialWorkbenchState({
  ...initialState,
  ide: legacyIdeState,
});
expect(
  Array.isArray(migratedIdeState.ide.languageServers) &&
    migratedIdeState.ide.languageServers.length === 0,
  "Persisted IDE state from before language servers should hydrate safely.",
);
const modelFocusBase = workbenchReducer(createInitialWorkbenchState(), {
  type: "select-destination",
  destination: "settings",
});
const modelFocusState = workbenchReducer(modelFocusBase, {
  type: "set-model-focus",
  focus: {
    sessionId: "session-one",
    kind: "ide",
    label: "surfaces.tsx",
    path: "packages/ui/src/surfaces.tsx",
    line: 1204,
    callId: "call-one",
    updatedAt: "2026-07-27T10:00:00.000Z",
  },
});
expect(
  modelFocusState.activeDestination === "settings" &&
    modelFocusState.activeWorkspaceLayout ===
      modelFocusBase.activeWorkspaceLayout &&
    modelFocusState.isToolPanelOpen === modelFocusBase.isToolPanelOpen &&
    modelFocusState.modelFocus?.callId === "call-one" &&
    modelFocusState.modelFocusHistory.length === 1,
  "Recording model focus should report position without moving the user's destination, layout, or drawer.",
);
const repeatedModelFocusState = workbenchReducer(modelFocusState, {
  type: "set-model-focus",
  focus: {
    sessionId: "session-one",
    kind: "terminal",
    label: "pnpm test",
    paneTab: "terminal",
    callId: "call-one",
    updatedAt: "2026-07-27T10:00:05.000Z",
  },
});
expect(
  repeatedModelFocusState.modelFocusHistory.length === 1 &&
    repeatedModelFocusState.modelFocus?.kind === "terminal",
  "A repeated capability call should update its focus entry rather than stacking duplicates.",
);
expect(
  createInitialWorkbenchState().preferences.modelFollow === "peek" &&
    createInitialWorkbenchState({
      preferences: { modelFollow: "nonsense" },
    }).preferences.modelFollow === "peek" &&
    workbenchReducer(initialState, {
      type: "set-model-follow",
      mode: "follow",
    }).preferences.modelFollow === "follow",
  "Model follow should default to peek, reject unknown stored values, and stay switchable.",
);

let backgroundOpenState = workbenchReducer(createInitialWorkbenchState(), {
  type: "ide-open-tab",
  tab: { path: "src/reading.ts", title: "reading.ts", dirty: false },
});
backgroundOpenState = workbenchReducer(backgroundOpenState, {
  type: "select-destination",
  destination: "chat",
});
const backgroundOpenBefore = backgroundOpenState;
backgroundOpenState = workbenchReducer(backgroundOpenState, {
  type: "ide-open-tab",
  tab: {
    path: "src/model-read.ts",
    title: "model-read.ts",
    dirty: false,
    preview: true,
  },
  background: true,
});
const backgroundOpenGroup = backgroundOpenState.ide.layout.groups.find(
  (group) => group.id === backgroundOpenState.ide.layout.activeGroupId,
);
expect(
  backgroundOpenState.activeDestination ===
    backgroundOpenBefore.activeDestination &&
    backgroundOpenState.activeWorkspaceLayout ===
      backgroundOpenBefore.activeWorkspaceLayout &&
    backgroundOpenState.ide.activePath === "src/reading.ts" &&
    backgroundOpenGroup?.activePath === "src/reading.ts" &&
    backgroundOpenState.ide.tabs.some(
      (tab) => tab.path === "src/model-read.ts",
    ) &&
    backgroundOpenGroup?.tabs.some((tab) => tab.path === "src/model-read.ts"),
  "A background tab open should join the tab strip without changing the destination, layout, or active file.",
);

let editorGroupState = workbenchReducer(initialState, {
  type: "ide-open-tab",
  tab: { path: "src/main.ts", title: "main.ts", dirty: false },
});
editorGroupState = workbenchReducer(editorGroupState, {
  type: "ide-split-group",
  direction: "right",
});
const splitGroupId = editorGroupState.ide.layout.activeGroupId;
expect(
  splitGroupId === "group-2" &&
    editorGroupState.ide.layout.groups.length === 2 &&
    editorGroupState.ide.layout.groups.every(
      (group) => group.activePath === "src/main.ts",
    ),
  "Splitting the editor should create a deterministic second live group with the active file.",
);
editorGroupState = workbenchReducer(editorGroupState, {
  type: "ide-close-group",
  groupId: splitGroupId,
});
expect(
  editorGroupState.ide.layout.groups.length === 1,
  "Closing an editor group should preserve one usable editor group.",
);

let tabMoveState = workbenchReducer(createInitialWorkbenchState(), {
  type: "ide-open-tab",
  tab: {
    path: "src/shared.ts",
    title: "shared.ts",
    dirty: false,
    pinned: true,
  },
});
tabMoveState = workbenchReducer(tabMoveState, {
  type: "ide-split-group",
  direction: "right",
});
const tabMoveSourceGroupId = tabMoveState.ide.layout.activeGroupId;
tabMoveState = workbenchReducer(tabMoveState, {
  type: "ide-open-tab",
  tab: {
    path: "src/side-only.ts",
    title: "side-only.ts",
    dirty: false,
    pinned: true,
  },
});
tabMoveState = workbenchReducer(tabMoveState, {
  type: "ide-split-group",
  direction: "right",
});
const tabMoveTargetGroupId = tabMoveState.ide.layout.activeGroupId;
expect(
  tabMoveSourceGroupId === "group-2" && tabMoveTargetGroupId === "group-3",
  "Repeated editor splits should allocate deterministic group IDs.",
);
tabMoveState = workbenchReducer(tabMoveState, {
  type: "ide-move-tab",
  path: "src/shared.ts",
  fromGroupId: tabMoveSourceGroupId,
  toGroupId: tabMoveTargetGroupId,
});
expect(
  tabMoveState.ide.layout.groups
    .find((group) => group.id === "group-main")
    ?.tabs.some((tab) => tab.path === "src/shared.ts") &&
    tabMoveState.ide.layout.groups
      .find((group) => group.id === tabMoveSourceGroupId)
      ?.tabs.every((tab) => tab.path !== "src/shared.ts") &&
    tabMoveState.ide.layout.groups
      .find((group) => group.id === tabMoveTargetGroupId)
      ?.tabs.some((tab) => tab.path === "src/shared.ts"),
  "Moving a duplicated editor should remove only the dragged group copy.",
);
tabMoveState = workbenchReducer(tabMoveState, {
  type: "ide-move-tab",
  path: "src/side-only.ts",
  fromGroupId: tabMoveTargetGroupId,
  toGroupId: tabMoveTargetGroupId,
});
expect(
  tabMoveState.ide.layout.groups
    .find((group) => group.id === tabMoveTargetGroupId)
    ?.tabs.map((tab) => tab.path)
    .join(",") === "src/shared.ts,src/side-only.ts",
  "Dropping a tab within its group should reorder it without duplicating it.",
);
expect(
  initialState.terminalPanes.length === 0,
  "Initial workbench state should start without demo terminal panes.",
);
expect(
  initialState.tasks.length === 0,
  "Initial workbench state should start without demo task board data.",
);
expect(
  initialState.automations.length === 0,
  "Initial workbench state should start without demo automations.",
);
expect(
  initialState.diffReview.files.length === 0,
  "Initial workbench state should start without demo diff review files.",
);
expect(
  initialState.providerStatuses.length === providerCatalog.length &&
    providerCatalog.every((entry) =>
      initialState.providerStatuses.some((status) => status.id === entry.id),
    ) &&
    initialState.providerStatuses.some((provider) => provider.id === "kimi") &&
    initialState.providerStatuses.some((provider) => provider.id === "xai") &&
    initialState.providerStatuses.some((provider) => provider.id === "ollama"),
  "Initial workbench state should include the executable provider statuses, including local Ollama.",
);
expect(
  initialState.browserPreview.status === "idle",
  "Initial browser preview should start idle.",
);
expect(
  initialState.providerStatuses.find((provider) => provider.id === "openai")
    ?.connectionStatus === "not-configured",
  "OpenAI provider should not look connected by default.",
);
expect(
  initialState.providerReadiness.status === "idle",
  "Provider readiness should start idle.",
);
expect(
  JSON.stringify(initialState.preferences.cliLaunchPreset) ===
    JSON.stringify(defaultCliLaunchPreset()),
  "Initial workbench state should include a default CLI launch preset.",
);
const missingProfilePreset = normalizeCliLaunchPreset(
  {
    entries: [{ profileId: "missing-profile", count: 3 }],
    focus: "last",
  },
  profiles,
);
expect(
  missingProfilePreset.entries.length === 1 &&
    missingProfilePreset.entries[0]?.profileId === "shell" &&
    missingProfilePreset.entries[0]?.count === 1 &&
    missingProfilePreset.focus === "first",
  "CLI launch preset should fall back to one Shell pane when stored profiles are missing.",
);
const cappedPreset = normalizeCliLaunchPreset(
  {
    entries: [{ profileId: "codex", count: CLI_LAUNCH_PRESET_MAX_PANES + 4 }],
    focus: "last",
  },
  profiles,
);
expect(
  cappedPreset.entries[0]?.profileId === "codex" &&
    cappedPreset.entries[0]?.count === CLI_LAUNCH_PRESET_MAX_PANES &&
    cappedPreset.focus === "last",
  "CLI launch preset should cap launched panes and preserve valid focus.",
);
expect(
  initialState.onboarding.activeStep === "account",
  "Onboarding should start with local device access.",
);
expect(
  initialState.preferences.sidebarChatsCollapsed === false,
  "Sidebar chats should start expanded.",
);
expect(
  initialState.preferences.workspaceSidebarHidden === false &&
    initialState.preferences.workspaceSidebarWidth === undefined &&
    initialState.preferences.workspacePanelHeight === 280 &&
    Object.keys(initialState.preferences.workspaceTrust).length === 0 &&
    Object.keys(initialState.preferences.workspaceFolders).length === 0,
  "Workspace sidebar should start visible at its responsive default width.",
);
expect(
  initialState.preferences.chatEnvironmentRailOpen === true,
  "Chat environment is the rail's resting state, so a fresh chat shows it.",
);
expect(
  initialState.preferences.mainColor === "#ffffff" &&
    initialState.preferences.secondaryColor === "#ffffff",
  "Appearance colors should start with the theme-adaptive monochrome palette.",
);
expect(
  initialState.preferences.dailyPaceWarning === true,
  "Daily pace warning should start enabled.",
);
expect(
  initialState.preferences.activeChatPanel === undefined,
  "Chat side panel should not default to the environment rail.",
);
expect(
  initialState.activeDestination === "workspace" &&
    initialState.activeWorkspaceLayout === "thread" &&
    initialState.lastSessionsLayout === "thread" &&
    initialState.isToolPanelOpen === false,
  "Initial workbench state should start in Chat within Sessions with the tool panel closed.",
);
expect(
  appSource.includes('activeWorkspaceLayout === "thread"') &&
    appSource.includes("isToolPanelOpen = false"),
  "Persisted chat/thread restore should force the shared tool panel closed.",
);
expect(
  typeSource.includes(
    'export type SessionsLayoutId = Exclude<WorkspaceLayoutId, "code">',
  ) &&
    typeSource.includes("lastSessionsLayout: SessionsLayoutId") &&
    reducerSource.includes('case "select-sessions"') &&
    appSource.includes("normalizeStoredSessionsLayout") &&
    appSource.includes("parsed.lastSessionsLayout"),
  "Sessions routing should persist and safely hydrate the last Chat or CLI layout.",
);

for (const scale of Object.values(interfaceScales)) {
  const options = workspaceEditorOptions({
    scale,
    reduceMotion: true,
    minimapEnabled: true,
    limited: true,
    readOnly: true,
  });
  expect(
    options.fontSize === 13.5 * scale &&
      options.lineHeight >= options.fontSize &&
      options.readOnly === true &&
      options.minimap.enabled === false &&
      options.smoothScrolling === false &&
      options.cursorBlinking === "solid",
    "Shared sizing must retain readable editor lines, reduced motion, and large-file safety settings.",
  );
  expect(
    styleSource.includes(`--gyro-ui-scale: ${scale};`),
    "Canvas font scaling and CSS must use the same size factors.",
  );
}
for (const theme of ["dark", "light"]) {
  expect(
    colorContrast(
      workspaceEditorColors[theme]["editorLineNumber.foreground"],
      workspaceEditorColors[theme]["editorGutter.background"],
    ) >= 4.5,
    `${theme} editor line numbers must remain readable.`,
  );
}

// Appearance migrations accept only supported values and leave other state alone.
for (const [field, action, values] of [
  ["interfaceSize", "set-interface-size", ["small", "default", "large"]],
  ["motionSpeed", "set-motion-speed", ["slower", "default", "faster"]],
]) {
  for (const value of [undefined, null, "invalid", 99, ...values]) {
    const expected = values.includes(value) ? value : "default";
    const restored = createInitialWorkbenchState({
      preferences: { [field]: value },
    });
    expect(
      restored.preferences[field] === expected,
      `Restoring ${field} must validate ${value}.`,
    );
    const changed = workbenchReducer(initialState, {
      type: action,
      [field]: value,
    });
    expect(
      changed.preferences[field] === expected,
      `${field} actions must normalize invalid values.`,
    );
    const roundTrip = createInitialWorkbenchState(
      JSON.parse(JSON.stringify(changed)),
    );
    expect(
      roundTrip.preferences[field] === expected,
      `${field} must survive serialization and restore.`,
    );
    expect(
      changed.preferences.density === initialState.preferences.density &&
        changed.preferences.mainColor === initialState.preferences.mainColor,
      "Changing size or motion must preserve density and the user's palette.",
    );
    const reset = workbenchReducer(changed, { type: "reset-ui-preferences" });
    expect(
      reset.preferences[field] === "default",
      `Reset must restore ${field}.`,
    );
  }
}
expect(
  interfaceScales.small < 1 &&
    interfaceScales.default === 1 &&
    interfaceScales.large > 1,
  "Default size must preserve the existing scale, with smaller and larger choices.",
);
for (const theme of ["dark", "light"]) {
  for (const color of [
    "#000000",
    "#ffffff",
    "#ff0000",
    "#00ff00",
    "#0000ff",
    "#ffff00",
    "#ff00ff",
    "#00ffff",
    "#0874df",
    "#8b6fcb",
    "#888888",
  ]) {
    const palette = appearanceAccentProperties(color, color, theme);
    if (color === "#ffffff") {
      for (const role of ["--gyro-accent", "--gyro-accent-strong",
        "--gyro-secondary-accent", "--gyro-secondary-accent-strong", "--gyro-primary-bg"]) {
        expect(palette[role] === (theme === "dark" ? "#ffffff" : "#000000"),
          `Default ${role} must be white in dark mode and black in light mode.`);
      }
    }
    for (const surface of theme === "dark"
      ? ["#181818", "#383c41"]
      : ["#ffffff", "#e7ebf0"]) {
      for (const role of [
        "--gyro-accent",
        "--gyro-accent-strong",
        "--gyro-secondary-accent",
        "--gyro-secondary-accent-strong",
      ]) {
        expect(
          colorContrast(palette[role], surface) >= 4.5,
          `${theme} ${color} ${role} must remain readable on ${surface}.`,
        );
      }
    }
    for (const role of ["--gyro-primary-bg", "--gyro-primary-hover"]) {
      expect(
        colorContrast(palette[role], palette["--gyro-primary-text"]) >= 4.5,
        `${theme} ${color} buttons must retain readable text.`,
      );
    }
  }
}

// Restored preference values must not silently become Compact after the redesign.
for (const [density, expected] of [
  [undefined, "comfortable"],
  ["invalid", "comfortable"],
  ["compact", "compact"],
  ["comfortable", "comfortable"],
]) {
  expect(
    createInitialWorkbenchState({ preferences: { density } }).preferences
      .density === expected,
    `Restored density ${String(density)} should resolve to ${expected}.`,
  );
}

let state = workbenchReducer(initialState, {
  type: "set-theme",
  theme: "light",
});
state = workbenchReducer(state, {
  type: "set-density",
  density: "comfortable",
});
state = workbenchReducer(state, {
  type: "set-daily-pace-warning",
  enabled: false,
});
state = workbenchReducer(state, {
  type: "set-appearance-colors",
  mainColor: "#1570ef",
  secondaryColor: "#7f56d9",
});
state = workbenchReducer(state, {
  type: "record-command",
  commandId: "new-terminal",
});
expect(state.preferences.theme === "light", "Theme reducer did not update.");
expect(
  state.preferences.density === "comfortable",
  "Density reducer did not update.",
);
expect(
  state.preferences.dailyPaceWarning === false,
  "Daily pace warning reducer did not update.",
);
expect(
  state.preferences.mainColor === "#1570ef" &&
    state.preferences.secondaryColor === "#7f56d9",
  "Appearance color reducer did not persist a valid custom palette.",
);
expect(
  state.preferences.commandPaletteRecents[0] === "new-terminal",
  "Command palette recents did not record the latest command.",
);
state = workbenchReducer(state, {
  type: "set-workspace-sidebar-hidden",
  hidden: true,
});
state = workbenchReducer(state, {
  type: "set-workspace-sidebar-width",
  width: 900,
});
expect(
  state.preferences.workspaceSidebarHidden === true &&
    state.preferences.workspaceSidebarWidth === 520 &&
    appSource.includes(
      "workspaceSidebarHidden={workbench.preferences.workspaceSidebarHidden}",
    ) &&
    appSource.includes(
      "workspaceSidebarWidth={workbench.preferences.workspaceSidebarWidth}",
    ),
  "Workspace sidebar visibility and bounded custom width should persist through workbench preferences.",
);
state = workbenchReducer(state, {
  type: "set-workspace-panel-height",
  height: 90,
});
expect(
  state.preferences.workspacePanelHeight === 140 &&
    appSource.includes(
      "const toolPanelHeight = workbench.preferences.workspacePanelHeight",
    ) &&
    appSource.includes('type: "set-workspace-panel-height"'),
  "Workspace panel height should persist and remain above the usable minimum.",
);
state = workbenchReducer(state, {
  type: "set-workspace-trust",
  path: "/Users/example/Gyro/",
  decision: "restricted",
});
expect(
  normalizedWorkspaceTrustPath("/Users/example/Gyro/") ===
    "/Users/example/Gyro" &&
    !isWorkspaceTrusted(
      state.preferences.workspaceTrust,
      "/Users/example/Gyro",
    ) &&
    isWorkspaceTrusted(
      state.preferences.workspaceTrust,
      "/Users/example/Old",
    ) &&
    surfaceSource.includes("gyro-workspace-trust-banner") &&
    surfaceSource.includes("Trust workspace") &&
    appSource.includes("Terminal blocked in Restricted Mode") &&
    appSource.includes("Debug blocked in Restricted Mode") &&
    appSource.includes("Task blocked in Restricted Mode") &&
    appSource.includes("!workspaceCommand.requiresTrust || workspaceTrusted"),
  "Workspace Trust should persist restricted roots, preserve legacy workspaces as trusted, and gate executable Workspace capabilities.",
);
state = workbenchReducer(state, {
  type: "add-workspace-folder",
  workspacePath: "/Users/example/Gyro/",
  path: "/Users/example/Shared",
});
expect(
  JSON.stringify(
    workspaceFolderPaths("/project", { "/project": ["/extra"] }, "/extra"),
  ) === JSON.stringify(["/extra", "/project"]) &&
    JSON.stringify(
      workspaceFolderPaths("/project", { "/project": ["/extra"] }, "/removed"),
    ) === JSON.stringify(["/project", "/extra"]),
  "Primary folder selection should lead workspace actions and safely fall back when removed.",
);
const testedWorkspaceRoots = workspaceFolderPaths(
  "/Users/example/Gyro",
  state.preferences.workspaceFolders,
);
const testedRootFiles = workspaceFilesForRoot("/Users/example/Shared", [
  { path: "src", kind: "directory", depth: 1 },
  { path: "src/index.ts", kind: "file", depth: 2 },
]);
const testedMergedFiles = mergeWorkspaceRootFiles(
  workspaceFilesForRoot("/Users/example/Gyro", [
    { path: "README.md", kind: "file", depth: 1 },
  ]),
  testedWorkspaceRoots,
  "/Users/example/Shared",
  testedRootFiles,
);
const serializedWorkspaceFile = serializeGyroWorkspaceFile(
  testedWorkspaceRoots,
  "/Users/example/workspaces/Gyro.gyro-workspace.json",
  {
    workspaceSettings: { searchMaxResults: 350 },
    folderSettingsByPath: {
      "/Users/example/Shared": { editorMinimapEnabled: false },
    },
  },
);
const parsedWorkspaceFile = parseGyroWorkspaceFile(
  serializedWorkspaceFile,
  "/Users/example/workspaces/Gyro.gyro-workspace.json",
);
expect(
  testedWorkspaceRoots.join("|") ===
    "/Users/example/Gyro|/Users/example/Shared" &&
    absoluteWorkspaceFilePath("/Users/example/Shared", "src/index.ts") ===
      "/Users/example/Shared/src/index.ts" &&
    workspaceRootForPath(
      testedWorkspaceRoots,
      "/Users/example/Shared/src/index.ts",
    ) === "/Users/example/Shared" &&
    workspaceRelativeFilePath(
      "/Users/example/Gyro/README.md",
      "/Users/example/Gyro",
    ) === "README.md" &&
    workspaceRelativeFilePath(
      "/Users/example/Gyro/packages/ui/src/surfaces.tsx",
      "/Users/example/Gyro",
    ) === "packages/ui/src/surfaces.tsx" &&
    workspaceRelativeFilePath(
      "packages/ui/src/surfaces.tsx",
      "/Users/example/Gyro",
    ) === "packages/ui/src/surfaces.tsx" &&
    testedMergedFiles.filter((file) => file.isWorkspaceRoot).length === 2 &&
    testedMergedFiles.some(
      (file) =>
        file.path === "/Users/example/Shared/src/index.ts" &&
        file.workspacePath === "/Users/example/Shared",
    ) &&
    parsedWorkspaceFile.folders.map((folder) => folder.path).join("|") ===
      testedWorkspaceRoots.join("|") &&
    parsedWorkspaceFile.settings?.searchMaxResults === 350 &&
    parsedWorkspaceFile.folders[1]?.settings?.editorMinimapEnabled === false &&
    appSource.includes('type: "add-workspace-folder"') &&
    appSource.includes('case "open-workspace-file"') &&
    appSource.includes('case "save-workspace-file"') &&
    appSource.includes("workspaceRootForPath(workspaceRoots, selectedFile)") &&
    // The Explorer overflow is the shared Menu; its item carries the action.
    /<Menu\.Item[\s\S]{0,120}onClick=\{onAddWorkspaceFolder\}[\s\S]{0,80}Add folder to workspace/.test(surfaceSource) &&
    surfaceSource.includes("selectedExplorerPaths") &&
    /anchor=\{pointAnchor\(\s*explorerMenuTarget\.x,\s*explorerMenuTarget\.y,?\s*\)\}/.test(surfaceSource) &&
    surfaceSource.includes('"Remove folder from workspace"') &&
    surfaceSource.includes("Move…") &&
    surfaceSource.includes("application/x-gyro-explorer-path") &&
    appSource.includes("planWorkspaceMove("),
  "Multi-root workspaces should persist folder membership, expose root identity in Explorer, and resolve file actions to the owning root.",
);
const sameFolderMove = planWorkspaceMove(
  testedWorkspaceRoots,
  "/Users/example/Gyro/notes.md",
  "/Users/example/Gyro",
);
const nestedMove = planWorkspaceMove(
  testedWorkspaceRoots,
  "/Users/example/Gyro/docs",
  "/Users/example/Gyro/docs/api",
);
const crossRootMove = planWorkspaceMove(
  testedWorkspaceRoots,
  "/Users/example/Gyro/notes.md",
  "/Users/example/Shared/inbox",
);
const relativeMove = planWorkspaceMove(
  testedWorkspaceRoots,
  "/Users/example/Gyro/notes.md",
  "docs",
);
const rootMove = planWorkspaceMove(
  testedWorkspaceRoots,
  "/Users/example/Shared/src/index.ts",
  "",
);
const parentEscapeMove = planWorkspaceMove(
  testedWorkspaceRoots,
  "/Users/example/Gyro/notes.md",
  "../Shared/inbox",
);
const dottedAbsoluteMove = planWorkspaceMove(
  testedWorkspaceRoots,
  "/Users/example/Gyro/notes.md",
  "/Users/example/Gyro/../Shared/inbox",
);
const dottedInsideMove = planWorkspaceMove(
  testedWorkspaceRoots,
  "/Users/example/Gyro/notes.md",
  "docs/../archive",
);
expect(
  sameFolderMove.kind === "noop" &&
    nestedMove.kind === "noop" &&
    crossRootMove.kind === "blocked" &&
    relativeMove.kind === "move" &&
    relativeMove.toPath === "/Users/example/Gyro/docs/notes.md" &&
    rootMove.kind === "move" &&
    rootMove.toPath === "/Users/example/Shared/index.ts" &&
    parentEscapeMove.kind === "blocked" &&
    dottedAbsoluteMove.kind === "blocked" &&
    dottedInsideMove.kind === "move" &&
    dottedInsideMove.toPath === "/Users/example/Gyro/archive/notes.md" &&
    surfaceSource.includes("planWorkspaceMove("),
  "Explorer moves stay in the source workspace, skip same-folder and descendant drops, and keep the entry name.",
);
state = workbenchReducer(state, {
  type: "set-workspace-settings",
  scope: "workspace",
  path: "/Users/example/Gyro",
  settings: { searchMaxResults: 400, editorMinimapEnabled: false },
});
state = workbenchReducer(state, {
  type: "set-workspace-settings",
  scope: "folder",
  path: "/Users/example/Shared",
  settings: { searchMaxResults: 75, filesExclude: ["generated/**"] },
});
const testedResolvedSettings = resolvedWorkspaceSettings(
  state.preferences.workspaceUserSettings,
  state.preferences.workspaceSettingsByWorkspace,
  state.preferences.workspaceSettingsByFolder,
  "/Users/example/Gyro",
  "/Users/example/Shared",
);
expect(
  testedResolvedSettings.searchMaxResults === 75 &&
    testedResolvedSettings.editorMinimapEnabled === false &&
    workspacePathExcluded(
      "generated/client.ts",
      testedResolvedSettings.filesExclude,
    ) &&
    surfaceSource.includes("WorkspaceSettingsEditor") &&
    surfaceSource.includes('aria-label="Settings scope"') &&
    appSource.includes("effectiveWorkspaceSettings.editorMinimapEnabled") &&
    appSource.includes("settings.searchExclude.map") &&
    appSource.includes("files={visibleWorkspaceFiles}"),
  "Workspace settings should resolve by User, Workspace, and Folder scope and drive Explorer, Search, and editor behavior.",
);
expect(
  surfaceSource.includes('aria-label="Toggle replace preview"') &&
    surfaceSource.includes("Replace preview") &&
    appSource.includes("const applyWorkspaceReplace = useCallback") &&
    appSource.includes("Replace blocked by unsaved changes") &&
    appSource.includes("Replace blocked in Restricted Mode") &&
    // The old text-scanned Outline stays gone; the current one is built from
    // the language server's textDocument/documentSymbol answer.
    !surfaceSource.includes("documentOutlineSymbols(") &&
    surfaceSource.includes("<DocumentOutline") &&
    appSource.includes("useDocumentSymbols({"),
  "Workspace navigation should keep Explorer persistent while providing guarded search-and-replace preview.",
);
expect(
  surfaceSource.includes('aria-label="Select all source control changes"') &&
    surfaceSource.includes(
      'aria-label="Stage selected source control changes"',
    ) &&
    appSource.includes("Git action blocked in Restricted Mode") &&
    surfaceSource.includes('aria-label="Test Results"') &&
    workspacePanelContributions.some(
      (panel) => panel.id === "test-results" && panel.label === "Test Results",
    ) &&
    workspaceCodeEditorSource.includes("registerDefinitionProvider") &&
    workspaceCodeEditorSource.includes('"textDocument/definition"') &&
    workspaceCodeEditorSource.includes("registerReferenceProvider") &&
    workspaceCodeEditorSource.includes('"textDocument/references"') &&
    appSource.includes("onRenameSymbol={workspaceRename.begin}") &&
    workspaceCodeEditorSource.includes('id: "gyro.workspace.renameSymbol"') &&
    workspaceCodeEditorSource.includes(
      "propsRef.current.onRenameSymbol?.(path, position)",
    ) &&
    workspaceRenameSource.includes('"textDocument/rename"') &&
    workspaceRenameSource.includes("prepareWorkspaceEdit(raw, snapshots)"),
  "Developer workflows should include batch SCM, structured test results, and LSP definition, reference, and rename providers.",
);
state = workbenchReducer(state, {
  type: "set-workspace-keybinding",
  commandId: "search-files",
  keybinding: { key: "g", primary: true, shift: true },
});
const overriddenSearchCommand = workspaceCommandForKeybinding(
  {
    key: "g",
    altKey: false,
    ctrlKey: false,
    metaKey: true,
    shiftKey: true,
  },
  "mac",
  state.preferences.workspaceKeybindings,
);
state = workbenchReducer(state, {
  type: "ide-register-contribution",
  contribution: {
    id: "example.local-tools",
    label: "Local Tools",
    version: "1.0.0",
    publisher: "Example",
    source: "local",
    enabled: false,
    permissions: ["commands"],
    manifestName: "local.gyro-extension.json",
    views: ["settings"],
    commands: [],
  },
});
state = workbenchReducer(state, {
  type: "ide-set-contribution-enabled",
  id: "example.local-tools",
  enabled: true,
});
expect(
  overriddenSearchCommand?.id === "search-files" &&
    state.ide.contributions.some(
      (contribution) =>
        contribution.id === "example.local-tools" && contribution.enabled,
    ) &&
    surfaceSource.includes("Keyboard shortcuts") &&
    surfaceSource.includes("Install from manifest") &&
    surfaceSource.includes("parsedLocalIdeContribution") &&
    surfaceSource.includes("Contributions stay disabled until you enable them"),
  "Workspace customization should persist editable keybindings and expose local, permission-declared contributions with provenance and explicit enablement.",
);
state = workbenchReducer(state, {
  type: "set-provider-readiness",
  status: "blocked",
  message: "OpenAI is not connected yet",
  providerId: "openai",
});
expect(
  state.providerReadiness.status === "blocked" &&
    state.providerReadiness.providerId === "openai",
  "Provider readiness reducer did not record blocked state.",
);
state = workbenchReducer(state, { type: "toggle-sidebar-chats" });
expect(
  state.preferences.sidebarChatsCollapsed === true,
  "Sidebar chats disclosure did not collapse.",
);
state = workbenchReducer(state, { type: "toggle-sidebar-chats" });
expect(
  state.preferences.sidebarChatsCollapsed === false,
  "Sidebar chats disclosure did not expand.",
);
state = workbenchReducer(state, { type: "toggle-chat-environment-rail" });
expect(
  state.preferences.chatEnvironmentRailOpen === false &&
    state.preferences.activeChatPanel === undefined &&
    state.isToolPanelOpen === false,
  "Chat environment rail toggle should withdraw only the right-side panel.",
);
state = workbenchReducer(state, { type: "toggle-chat-environment-rail" });
expect(
  state.preferences.chatEnvironmentRailOpen === true &&
    state.preferences.activeChatPanel === undefined &&
    state.isToolPanelOpen === false,
  "Chat environment rail toggle should restore only the right-side panel.",
);
state = workbenchReducer(state, {
  type: "set-chat-environment-rail",
  open: false,
});
expect(
  state.preferences.chatEnvironmentRailOpen === false &&
    state.preferences.activeChatPanel === undefined &&
    state.isToolPanelOpen === false,
  "Chat environment rail setter should close only the right-side panel.",
);
state = workbenchReducer(state, { type: "toggle-chat-plan" });
expect(
  state.preferences.activeChatPanel === "plan" &&
    state.preferences.chatEnvironmentRailOpen === false &&
    state.isToolPanelOpen === false,
  "Chat plan toggle should take the rail without opening the bottom drawer, and without reviving a withdrawn Environment.",
);
// A panel on the rail hides the Environment; asking for the Environment back
// clears the panel in the same action rather than leaving both claiming it.
state = workbenchReducer(state, {
  type: "set-chat-environment-rail",
  open: true,
});
expect(
  state.preferences.activeChatPanel === undefined &&
    state.preferences.chatEnvironmentRailOpen === true,
  "Showing the Environment must hand the rail back from the panel holding it.",
);
state = workbenchReducer(state, { type: "toggle-chat-plan" });
expect(
  state.preferences.activeChatPanel === "plan" &&
    state.preferences.chatEnvironmentRailOpen === true,
  "Opening a panel hides the Environment without withdrawing it.",
);
state = workbenchReducer(state, { type: "toggle-chat-plan" });
expect(
  state.preferences.activeChatPanel === undefined &&
    state.preferences.chatEnvironmentRailOpen === true,
  "Closing the panel uncovers the Environment again rather than blanking the rail.",
);
state = workbenchReducer(
  { ...state, activeWorkspaceLayout: "thread", isToolPanelOpen: true },
  { type: "set-workbench-mode", mode: "worktree" },
);
expect(
  state.workspaceMode === "worktree" && state.isToolPanelOpen === false,
  "Workspace mode changes from chat should keep the shared tool panel closed.",
);
state = workbenchReducer(state, {
  type: "select-workspace-layout",
  layout: "terminal-grid",
});
expect(
  state.activeDestination === "workspace" &&
    state.activeWorkspaceLayout === "terminal-grid" &&
    state.isToolPanelOpen === true,
  "Terminal Grid layout should activate the workspace and shared terminal panel.",
);
state = workbenchReducer(state, {
  type: "select-workspace-layout",
  layout: "thread",
});
expect(
  state.activeDestination === "workspace" &&
    state.activeWorkspaceLayout === "thread" &&
    state.isToolPanelOpen === false,
  "Chat layout should activate the composer without opening the shared tool panel.",
);
state = workbenchReducer(state, {
  type: "select-workspace-layout",
  layout: "code",
});
expect(
  state.activeDestination === "workspace" &&
    state.activeWorkspaceLayout === "code",
  "Code layout should activate the persistent workspace shell.",
);
let sessionsState = workbenchReducer(initialState, {
  type: "select-workspace-layout",
  layout: "terminal-grid",
});
sessionsState = workbenchReducer(sessionsState, {
  type: "select-workspace-layout",
  layout: "code",
});
expect(
  sessionsState.lastSessionsLayout === "terminal-grid",
  "Workspace navigation should preserve the last Chat or CLI layout.",
);
sessionsState = workbenchReducer(sessionsState, { type: "select-sessions" });
expect(
  sessionsState.activeWorkspaceLayout === "terminal-grid" &&
    sessionsState.activePaneTab === "terminal" &&
    sessionsState.isToolPanelOpen === true,
  "Sessions should restore the last-used CLI layout and terminal focus.",
);
const defaultDrawerState = workbenchReducer(
  { ...state, activePaneTab: "diff", isToolPanelOpen: false },
  { type: "open-tool-panel" },
);
expect(
  defaultDrawerState.isToolPanelOpen &&
    defaultDrawerState.activePaneTab === "terminal",
  "Opening the drawer without choosing a tool should default to Shell.",
);
state = workbenchReducer(state, { type: "open-tool-panel", tab: "browser" });
expect(
  state.activeDestination === "workspace" &&
    state.activePaneTab === "browser" &&
    state.isToolPanelOpen === true,
  "Opening a tool panel tab should route through the workspace shell.",
);

// A browser reveal from a thread lands in the chat's side rail: the drawer is a
// Workspace surface, so opening it over the thread left the page nowhere to be
// seen. Drawer state itself is unchanged — the Chat layout simply draws none.
let chatBrowserState = workbenchReducer(createInitialWorkbenchState(), {
  type: "select-workspace-layout",
  layout: "thread",
});
chatBrowserState = workbenchReducer(chatBrowserState, {
  type: "browser-navigate",
  url: "http://127.0.0.1:5173",
});
expect(
  chatBrowserState.isToolPanelOpen === false &&
    chatBrowserState.preferences.activeChatPanel === "browser" &&
    workbenchReducer(chatBrowserState, {
      type: "open-tool-panel",
      tab: "browser",
    }).isToolPanelOpen === false &&
    workbenchReducer(chatBrowserState, {
      type: "open-tool-panel",
      tab: "terminal",
    }).isToolPanelOpen === true,
  "A browser reveal inside a chat should open the chat browser rail and leave the shared tool panel alone.",
);
state = workbenchReducer(state, { type: "close-tool-panel" });
expect(state.isToolPanelOpen === false, "Tool panel close action failed.");
state = workbenchReducer(state, { type: "select-surface", surface: "cli" });
expect(
  state.activeDestination === "workspace" &&
    state.activeWorkspaceLayout === "terminal-grid",
  "Legacy CLI surface selection should migrate to Terminal Grid.",
);

if (codexProfile) {
  const pane = createTerminalPane("pane-smoke", codexProfile, "restored", {
    workingDirectory: "/tmp/gyro-worktree",
  });
  state = workbenchReducer(state, { type: "add-terminal-pane", pane });
  state = workbenchReducer(state, {
    type: "run-terminal-pane",
    paneId: pane.id,
    profileId: codexProfile.id,
    command: "codex --help",
    output: "waiting for approval",
  });
  state = workbenchReducer(state, {
    type: "set-terminal-pane-status",
    paneId: pane.id,
    status: "failed",
    event: "killed",
  });
  state = workbenchReducer(state, {
    type: "sync-terminal-pane-snapshot",
    paneId: pane.id,
    status: "done",
    event: "done (0)",
    command: "codex --help",
    output: "terminal output captured",
    workingDirectory: "/tmp/gyro-worktree-resolved",
  });
  const updatedPane = state.terminalPanes.find((item) => item.id === pane.id);
  expect(
    updatedPane?.status === "done" &&
      updatedPane?.output === "terminal output captured" &&
      updatedPane?.workingDirectory === "/tmp/gyro-worktree-resolved" &&
      updatedPane?.attention === "failed",
    "Terminal pane lifecycle failed.",
  );
  state = workbenchReducer(state, {
    type: "set-terminal-pane-attention",
    paneId: pane.id,
    attention: "waiting",
  });
  state = workbenchReducer(state, {
    type: "select-terminal-pane",
    paneId: pane.id,
  });
  expect(
    state.terminalPanes.find((item) => item.id === pane.id)?.attention ===
      undefined,
    "Focusing a terminal should clear waiting attention.",
  );
  const unchangedTerminalState = workbenchReducer(state, {
    type: "sync-terminal-pane-snapshot",
    paneId: pane.id,
    status: "done",
    event: "done (0)",
    command: "codex --help",
    output: "terminal output captured",
  });
  expect(
    unchangedTerminalState === state,
    "Unchanged terminal snapshots should not create new workbench state.",
  );
  state = workbenchReducer(state, {
    type: "set-terminal-pane-keep-alive",
    paneId: pane.id,
    keepAlive: { turnId: "turn-keep", restartCount: 0, phase: "watching" },
  });
  expect(
    state.terminalPanes.find((item) => item.id === pane.id)?.keepAlive
      ?.phase === "watching",
    "Keep-alive arming failed.",
  );
  const armedPane = state.terminalPanes.find((item) => item.id === pane.id);
  const { keepAlive: _ignoredKeepAlive, ...paneWithoutKeepAlive } = armedPane;
  state = workbenchReducer(state, {
    type: "upsert-background-terminal-pane",
    pane: { ...paneWithoutKeepAlive, output: "still running" },
  });
  expect(
    state.terminalPanes.find((item) => item.id === pane.id)?.keepAlive
      ?.turnId === "turn-keep",
    "Keep-alive should survive a background pane upsert.",
  );
  const movedTerminalState = workbenchReducer(state, {
    type: "sync-terminal-pane-snapshot",
    paneId: pane.id,
    status: "done",
    event: "done (0)",
    command: "codex --help",
    output: "terminal output captured",
    workingDirectory: "/tmp/gyro-worktree-final",
  });
  expect(
    movedTerminalState !== state &&
      movedTerminalState.terminalPanes.find((item) => item.id === pane.id)
        ?.workingDirectory === "/tmp/gyro-worktree-final",
    "Terminal snapshots should apply working-directory-only updates.",
  );
  state = movedTerminalState;
  let terminalLayoutState = workbenchReducer(state, {
    type: "set-terminal-pane-layout",
    paneId: pane.id,
    layout: "wide",
  });
  terminalLayoutState = workbenchReducer(terminalLayoutState, {
    type: "upsert-restored-terminal-pane",
    pane: createTerminalPane(pane.id, codexProfile, "running"),
  });
  expect(
    terminalLayoutState.terminalPanes.find((item) => item.id === pane.id)
      ?.layout === "wide",
    "Terminal pane layout should persist across backend snapshot restores.",
  );
  const destinationBeforeRestore = state.activeDestination;
  state = workbenchReducer(state, {
    type: "upsert-restored-terminal-pane",
    pane: createTerminalPane("pane-restored", codexProfile, "running"),
  });
  expect(
    state.terminalPanes.some((item) => item.id === "pane-restored") &&
      state.activeDestination === destinationBeforeRestore,
    "Restored terminal panes should sync without forcing CLI navigation.",
  );
  const hiddenRestoredPane = createTerminalPane(
    "pane-restored-hidden",
    codexProfile,
    "restored",
  );
  let restoredChatState = createInitialWorkbenchState({
    activePaneTab: "browser",
    activeWorkspaceLayout: "thread",
    isToolPanelOpen: false,
    selectedTerminalPaneId: hiddenRestoredPane.id,
    terminalPanes: [hiddenRestoredPane],
  });
  restoredChatState = workbenchReducer(restoredChatState, {
    type: "set-terminal-pane-status",
    paneId: hiddenRestoredPane.id,
    status: "failed",
    event: "restored shell failed",
  });
  expect(
    restoredChatState.activePaneTab === "browser" &&
      restoredChatState.isToolPanelOpen === false,
    "Passive restored terminal failures should not open the chat tool panel.",
  );
  restoredChatState = workbenchReducer(restoredChatState, {
    type: "sync-terminal-pane-snapshot",
    paneId: hiddenRestoredPane.id,
    status: "running",
    event: "restored shell running",
    command: "zsh",
    output: "restored",
  });
  expect(
    restoredChatState.activePaneTab === "browser" &&
      restoredChatState.isToolPanelOpen === false,
    "Passive restored terminal snapshots should stay hidden in chat.",
  );
  restoredChatState = workbenchReducer(restoredChatState, {
    type: "upsert-restored-terminal-pane",
    pane: createTerminalPane("pane-restored-hidden-2", codexProfile, "running"),
  });
  expect(
    restoredChatState.isToolPanelOpen === false,
    "Restored terminal panes should be preserved without revealing the panel.",
  );
  const reorderState = workbenchReducer(
    workbenchReducer(
      workbenchReducer(createInitialWorkbenchState(), {
        type: "add-terminal-pane",
        pane: createTerminalPane("pane-a", codexProfile, "running"),
      }),
      {
        type: "add-terminal-pane",
        pane: createTerminalPane("pane-b", codexProfile, "running"),
      },
    ),
    {
      type: "move-terminal-pane",
      sourcePaneId: "pane-a",
      targetPaneId: "pane-b",
    },
  );
  expect(
    reorderState.terminalPanes.map((pane) => pane.id).join(",") ===
      "pane-b,pane-a" && reorderState.selectedTerminalPaneId === "pane-a",
    "Terminal pane move action should reorder panes and keep the moved pane selected.",
  );
  const presetState = workbenchReducer(reorderState, {
    type: "set-cli-launch-preset",
    preset: {
      entries: [{ profileId: "codex", count: 3 }],
      focus: "last",
    },
  });
  expect(
    presetState.preferences.cliLaunchPreset.entries[0]?.profileId === "codex" &&
      presetState.preferences.cliLaunchPreset.entries[0]?.count === 3 &&
      presetState.preferences.cliLaunchPreset.focus === "last",
    "CLI launch preset reducer action should persist profile counts and focus.",
  );
}

state = workbenchReducer(state, {
  type: "sync-diff-event",
  path: "packages/ui/src/workbench-state.ts",
  message: "file-edit-proposed smoke",
  source: "agent-generated",
});
state = workbenchReducer(state, {
  type: "sync-diff-event",
  path: "apps/desktop/src/App.tsx",
  message: "second file-edit-proposed smoke",
  source: "agent-generated",
});
state = workbenchReducer(state, {
  type: "toggle-diff-directory",
  directory: "packages",
});
expect(
  state.diffReview.collapsedDirectories.includes("packages"),
  "Diff review tree directory did not collapse.",
);
state = workbenchReducer(state, {
  type: "select-diff-file",
  path: "packages/ui/src/workbench-state.ts",
});
expect(
  !state.diffReview.collapsedDirectories.includes("packages"),
  "Selecting a diff file should expand collapsed parent directories.",
);
state = workbenchReducer(state, {
  type: "set-diff-file-state",
  path: state.diffReview.selectedPath,
  state: "accepted",
  action: "accepted in smoke",
});
expect(
  state.diffReview.files.find(
    (file) => file.path === state.diffReview.selectedPath,
  )?.state === "accepted",
  "Diff file accept transition failed.",
);
state = workbenchReducer(state, {
  type: "undo-diff-action",
  action: "reset in smoke",
});
expect(
  state.diffReview.approvalState === "pending",
  "Diff undo transition failed.",
);
expect(
  state.diffReview.selectedPath === "packages/ui/src/workbench-state.ts",
  "Session event did not sync into diff review.",
);
expect(
  state.diffReview.gitActions.find((action) => action.id === "commit")
    ?.status === "blocked",
  "Git commit action should stay blocked before approval.",
);
// Git actions are a two-phase lifecycle: the reducer marks an action running,
// and only the real backend result settles it. Starting one must never report
// success on its own.
const gitActionStatus = (id) =>
  state.diffReview.gitActions.find((action) => action.id === id)?.status;
state = workbenchReducer(state, {
  type: "start-git-review-action",
  actionId: "create-branch",
});
expect(
  gitActionStatus("create-branch") === "running",
  "Starting a git action should mark it running, not done.",
);
expect(
  !appSource.includes('type: "run-git-review-action"') &&
    !workbenchSource.includes("completed locally"),
  "Git review actions must call the backend instead of faking completion.",
);
state = workbenchReducer(state, {
  type: "settle-git-review-action",
  actionId: "create-branch",
  outcome: "done",
  message: "Switched to gyro/smoke",
});
expect(
  gitActionStatus("create-branch") === "done",
  "A settled git action should record the backend result.",
);
state = workbenchReducer(state, {
  type: "set-diff-review-state",
  state: "approved",
  action: "approved in smoke",
});
expect(
  gitActionStatus("commit") === "ready",
  "Git commit action should become ready after approval.",
);
state = workbenchReducer(state, {
  type: "settle-git-review-action",
  actionId: "commit",
  outcome: "done",
  message: "Commit succeeded",
});
expect(
  gitActionStatus("push") === "ready",
  "Git push action should become ready after commit.",
);
// A failed push has to stay retryable rather than latching permanently.
state = workbenchReducer(state, {
  type: "settle-git-review-action",
  actionId: "push",
  outcome: "failed",
  message: "Push failed: no upstream",
});
expect(
  gitActionStatus("push") === "ready" &&
    state.diffReview.gitActions.find((action) => action.id === "push")
      ?.error === "Push failed: no upstream",
  "A failed git action should keep its error and become retryable.",
);
state = workbenchReducer(state, {
  type: "settle-git-review-action",
  actionId: "push",
  outcome: "done",
  message: "Push succeeded",
});
expect(
  gitActionStatus("open-pr") === "ready",
  "Git PR action should become ready after push.",
);
// Real repository state should drive availability once git status arrives.
// Reset the completed actions first so gating is derived, not inherited.
const gitStateBase = workbenchReducer(state, {
  type: "undo-diff-action",
  action: "reset for source control check",
});
const sourceControlBase = {
  provider: "git",
  available: true,
  branch: "gyro/smoke",
  behind: 0,
  additions: 0,
  deletions: 0,
  statsPartial: false,
  files: [],
};
const unpushedState = workbenchReducer(gitStateBase, {
  type: "ide-set-source-control",
  sourceControl: { ...sourceControlBase, ahead: 2, upstream: undefined },
});
const statusIn = (next, id) =>
  next.diffReview.gitActions.find((action) => action.id === id)?.status;
expect(
  statusIn(unpushedState, "push") === "ready" &&
    statusIn(unpushedState, "open-pr") === "blocked",
  "Unpushed commits with no upstream should allow push but block the PR.",
);
const pushedState = workbenchReducer(gitStateBase, {
  type: "ide-set-source-control",
  sourceControl: {
    ...sourceControlBase,
    ahead: 0,
    upstream: "origin/gyro/smoke",
  },
});
expect(
  statusIn(pushedState, "open-pr") === "ready",
  "A pushed branch with an upstream should allow opening a PR.",
);
const stagedState = workbenchReducer(gitStateBase, {
  type: "ide-set-source-control",
  sourceControl: {
    ...sourceControlBase,
    ahead: 0,
    upstream: "origin/gyro/smoke",
    files: [{ path: "a.ts", status: "modified", staged: true }],
  },
});
expect(
  statusIn(stagedState, "commit") === "ready",
  "Staged files should make the commit action available.",
);

// A branch that has never been pushed reports no ahead count — git has no
// upstream to count against — so the push has to stay available on the fact
// that it is unpublished, which is when pushing matters most.
const unpublishedState = workbenchReducer(gitStateBase, {
  type: "ide-set-source-control",
  sourceControl: { ...sourceControlBase, ahead: 0, upstream: undefined },
});
expect(
  statusIn(unpublishedState, "push") === "ready",
  "An unpublished branch should still allow a push that publishes it.",
);

// Committing writes local history; the panel has to offer the press that gets
// it to the remote, and say where the branch stands until it does.
expect(
  surfaceSource.includes("function ScmSyncRow") &&
    surfaceSource.includes("<ScmSyncRow") &&
    surfaceSource.includes('"Publish branch"') &&
    surfaceSource.includes("onPushSourceControl") &&
    surfaceSource.includes("onPullSourceControl"),
  "The source control panel should offer push, pull, and publish.",
);
expect(
  appSource.includes('invoke<GitSyncResult>("git_push"') &&
    appSource.includes('invoke<GitSyncResult>("git_pull"') &&
    appSource.includes("pushSourceControl") &&
    appSource.includes("pullSourceControl"),
  "The desktop app should run the panel's push and pull through git.",
);

// A commit git refused still answers with output rather than an error, so the
// exit status is the only thing separating it from one that worked.
expect(
  appSource.includes('if (output.status !== "done") {') &&
    appSource.includes("function gitOutputDetail"),
  "A refused commit should be reported as a failure, not as a commit.",
);

state = workbenchReducer(state, {
  type: "browser-navigate",
  url: "http://localhost:1421",
});
expect(
  state.browserPreview.status === "loading" &&
    state.browserPreview.verificationMessage === "Loading…" &&
    appSource.includes('invoke<BrowserPreviewCheck>("check_browser_preview"') &&
    tauriSource.includes("check_browser_preview_blocking"),
  "Browser preview navigation should verify reachability before claiming success.",
);
state = workbenchReducer(state, { type: "browser-device", device: "mobile" });
state = workbenchReducer(state, { type: "browser-capture-start" });
expect(
  state.browserPreview.captureStatus === "capturing",
  "Browser capture should expose a real in-progress state.",
);
state = workbenchReducer(state, {
  type: "browser-capture-success",
  capture: {
    path: "/tmp/Gyro/browser-captures/browser-preview-smoke.png",
    filename: "browser-preview-smoke.png",
    width: 390,
    height: 844,
    createdAt: "2026-07-14T12:00:00.000Z",
  },
});
state = workbenchReducer(state, {
  type: "browser-status",
  status: "console-error",
  message: "Local preview reachable (HTTP 200)",
  consoleErrors: 1,
  diagnostics: [
    {
      kind: "page-error",
      message: "Render failed",
      source: "/src/app.ts",
      line: 12,
    },
  ],
  diagnosticsSupported: true,
  diagnosticsCaptured: true,
});
expect(
  state.browserPreview.device === "mobile" &&
    state.browserPreview.captureStatus === "captured" &&
    state.browserPreview.latestCapture?.width === 390 &&
    state.browserPreview.consoleErrors === 1 &&
    state.browserPreview.diagnostics[0]?.source === "/src/app.ts" &&
    state.browserPreview.diagnosticsCaptured,
  "Browser preview transitions failed.",
);

state = workbenchReducer(state, {
  type: "set-provider-status",
  providerId: "openai",
  status: "checking",
});
const parsedConnectedProvider = parseProviderHealthOutput(
  "openai",
  "codex auth status: authenticated; model probe ok",
);
expect(
  parsedConnectedProvider.connectionStatus === "connected",
  "Provider health parser should accept authenticated output.",
);
const parsedClaudeJsonProvider = parseProviderHealthOutput(
  "anthropic",
  '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max"}',
);
expect(
  parsedClaudeJsonProvider.connectionStatus === "connected",
  "Provider health parser should accept Claude auth JSON.",
);
expect(
  parsedClaudeJsonProvider.healthDetails.subscriptionLabel === "max",
  "Provider health parser should surface subscription metadata as context.",
);
const parsedMissingProvider = parseProviderHealthOutput(
  "anthropic",
  "claude auth status: not authenticated",
);
expect(
  parsedMissingProvider.connectionStatus === "not-configured",
  "Provider health parser should prioritize missing auth over auth keywords.",
);
const parsedMissingCliProvider = parseProviderHealthOutput(
  "cursor",
  "cursor-agent not installed or unavailable: No such file or directory",
);
expect(
  parsedMissingCliProvider.runtimeStatus === "not-installed",
  "Provider health parser should distinguish missing CLIs.",
);
const parsedGeminiEnvProvider = parseProviderHealthOutput(
  "gemini",
  "gemini provider-env auth available; GEMINI_API_KEY is set; value not read by Gyro.",
);
expect(
  parsedGeminiEnvProvider.connectionStatus === "connected" &&
    parsedGeminiEnvProvider.authOwner === "provider-env",
  "Provider health parser should support env-owned provider readiness.",
);
const parsedXaiEnvProvider = parseProviderHealthOutput(
  "xai",
  "xai provider-env auth available; XAI_API_KEY is set; value not read by Gyro.",
);
expect(
  parsedXaiEnvProvider.connectionStatus === "connected" &&
    parsedXaiEnvProvider.authOwner === "provider-env",
  "Provider health parser should support xAI env-owned readiness.",
);
expect(
  providerConnectionStatusFromRuntime("ready") === "connected" &&
    providerConnectionStatusFromRuntime("not-logged-in") === "not-configured" &&
    providerConnectionStatusFromRuntime("no-models") === "not-configured" &&
    providerConnectionStatusFromRuntime("warning") === "failed",
  "Typed backend runtime status should distinguish an Ollama runtime with no installed models.",
);
expect(
  providerAuthStatusAfterHealth("connected", "failed") === "connected" &&
    providerAuthStatusAfterHealth("connected", "not-configured") ===
      "connected" &&
    providerAuthStatusAfterHealth("not-connected", "connected") === "connected",
  "Provider probes should promote success without persisting failures as logout.",
);
const enabledOpenAiProvider = {
  ...providerCatalog.find((provider) => provider.id === "openai"),
  authStatus: "connected",
  enabled: true,
};
expect(
  isProviderRuntimeUsable(enabledOpenAiProvider, {
    connectionStatus: "failed",
    runtimeStatus: "warning",
  }) &&
    !isProviderRuntimeUsable(enabledOpenAiProvider, {
      connectionStatus: "not-configured",
      runtimeStatus: "not-logged-in",
    }) &&
    !isProviderRuntimeUsable(enabledOpenAiProvider, {
      connectionStatus: "not-configured",
      runtimeStatus: "no-models",
    }),
  "Transient health warnings should retain enabled providers while missing authentication or local models blocks execution.",
);
const ollamaNeedsModelPath = resolveCleanMachinePath({
  hasReadyProvider: false,
  preferredProviderId: "ollama",
  preferredProviderLabel: "Ollama",
  providerBlockAction: "open-settings:providers",
  providerBlockActionLabel: "Open provider settings",
  providerBlockMessage:
    "Ollama is running, but no models are installed. Run `ollama pull <model>`, then test Ollama in provider settings.",
  providerBlockPlaceholder: "Run ollama pull <model>, then test Ollama…",
  providerBlockStepLabel: "Ollama needs a model",
  workspacePath: "/Users/example/Gyro",
});
expect(
  ollamaNeedsModelPath.blockedReason?.includes("no models are installed") &&
    ollamaNeedsModelPath.nextAction === "open-settings:providers" &&
    ollamaNeedsModelPath.nextActionLabel === "Open provider settings" &&
    ollamaNeedsModelPath.placeholder ===
      "Run ollama pull <model>, then test Ollama…" &&
    ollamaNeedsModelPath.steps.find((step) => step.id === "provider")?.label ===
      "Ollama needs a model",
  "A running Ollama service without models should explain the repair and never offer a misleading reconnect action.",
);
const connectedOllama = {
  ...providerCatalog.find((provider) => provider.id === "ollama"),
  authStatus: "connected",
  enabled: true,
};
expect(
  !providerNeedsSignInRepair(connectedOllama, {
    connectionStatus: "not-configured",
    runtimeStatus: "no-models",
  }) &&
    surfaceSource.includes("const needsModelInstall =") &&
    surfaceSource.includes('? "Model required"') &&
    surfaceSource.includes('"Test after install"') &&
    surfaceSource.includes("ollama pull &lt;model&gt;"),
  "A missing Ollama model should point to model installation, never trigger a sign-in repair.",
);
state = workbenchReducer(state, {
  type: "record-provider-health",
  providerId: "openai",
  status: parsedConnectedProvider.connectionStatus,
  summary: parsedConnectedProvider.healthSummary,
  details: parsedConnectedProvider.healthDetails,
  output: "codex auth status: authenticated; model probe ok",
});
state = workbenchReducer(state, {
  type: "set-provider-model",
  providerId: "openai",
  model: "Smoke Model",
});
expect(
  state.providerStatuses.find((provider) => provider.id === "openai")
    ?.defaultModel === "Smoke Model",
  "Provider model transition failed.",
);
expect(
  state.providerStatuses.find((provider) => provider.id === "openai")
    ?.healthSummary === parsedConnectedProvider.healthSummary,
  "Provider health reducer did not store the parsed summary.",
);
state = workbenchReducer(state, {
  type: "queue-provider-handoff",
  handoff: {
    id: "handoff-smoke",
    fromProviderId: "openai",
    fromLabel: "OpenAI",
    toProviderId: "anthropic",
    toLabel: "Anthropic",
    status: "queued",
    sessionTitle: "Smoke session",
    contextSummary: "Carry current thread context.",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
  session: {
    id: "provider-session-smoke",
    providerId: "anthropic",
    displayName: "Anthropic",
    status: "queued",
    model: "Claude Sonnet 5",
    sessionTitle: "Smoke session",
    workspaceMode: "local",
    branch: "main",
    lastEvent: "handoff queued from OpenAI",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
});
expect(
  state.providerHandoffs[0]?.id === "handoff-smoke" &&
    state.providerSessions[0]?.id === "provider-session-smoke",
  "Provider handoff transition failed.",
);

state = workbenchReducer(state, {
  type: "complete-onboarding-step",
  step: "account",
});
expect(
  state.onboarding.completedSteps.includes("account"),
  "Onboarding completion transition failed.",
);

state = workbenchReducer(state, {
  type: "create-automation",
  automation: {
    id: "automation-smoke",
    title: "Smoke automation",
    prompt: "Run the workbench smoke check.",
    schedule: "manual",
    status: "current",
    triageState: "none",
    project: "Gyro",
    provider: "Codex",
    branch: "main",
    workspaceMode: "local",
    lastResult: "not run",
    unreadResults: 0,
    runHistory: [],
  },
});
state = workbenchReducer(state, {
  type: "run-automation",
  automationId: "automation-smoke",
  summary: "smoke automation passed",
});
state = workbenchReducer(state, {
  type: "set-automation-status",
  automationId: "automation-smoke",
  status: "paused",
});
state = workbenchReducer(state, {
  type: "triage-automation",
  automationId: "automation-smoke",
  triageState: "archived",
});
const smokeAutomation = state.automations.find(
  (automation) => automation.id === "automation-smoke",
);
expect(
  smokeAutomation?.status === "paused" &&
    smokeAutomation?.triageState === "archived" &&
    smokeAutomation?.runHistory.length === 1,
  "Automation lifecycle transitions failed.",
);

state = workbenchReducer(state, {
  type: "reconcile-active-turn",
  turn: {
    id: "turn-current",
    sessionId: "session-smoke",
    sessionTitle: "Smoke session",
    status: "running",
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    lastEvent: "running",
    changedFiles: 0,
    approvalsPending: 0,
  },
});
state = workbenchReducer(state, {
  type: "sync-diff-event",
  path: "stale.ts",
  message: "stale turn edit",
  turnId: "turn-old",
});
expect(
  !state.diffReview.files.some((file) => file.path === "stale.ts"),
  "Stale turn diff event should not update live diff review.",
);
state = workbenchReducer(state, {
  type: "sync-diff-event",
  path: "current.ts",
  message: "current turn edit",
  turnId: "turn-current",
});
expect(
  state.diffReview.activeTurnId === "turn-current" &&
    state.diffReview.files.some((file) => file.path === "current.ts"),
  "Active turn diff event transition failed.",
);
state = workbenchReducer(state, {
  type: "reconcile-active-turn-timeout",
  idleMs: 1,
  now: new Date(Date.now() + 1000).toISOString(),
});
expect(
  state.activeTurn?.status === "failed" &&
    state.activeTurn?.lastEvent === "Idle watchdog marked turn stale",
  "Active turn idle watchdog transition failed.",
);

const ideHydrationBase = createInitialWorkbenchState().ide;
const restoredIde = sanitizeStoredIdeState(
  {
    ...ideHydrationBase,
    activePath: "src/side.ts",
    activeView: "search",
    tabs: [
      {
        path: "src/main.ts",
        title: "main.ts",
        dirty: true,
        pinned: true,
      },
      {
        path: "src/side.ts",
        title: "side.ts",
        dirty: true,
        preview: true,
      },
    ],
    buffers: {
      "src/main.ts": {
        path: "src/main.ts",
        content: "unsaved",
        savedContent: "saved",
        sizeBytes: 7,
        truncated: false,
        status: "dirty",
        updatedAt: new Date().toISOString(),
      },
    },
    diagnostics: [
      {
        id: "stale-diagnostic",
        path: "src/main.ts",
        lineNumber: 1,
        column: 1,
        endLineNumber: 1,
        endColumn: 2,
        message: "stale",
        severity: "error",
        source: "test",
      },
    ],
    layout: {
      groups: [
        {
          id: "group-main",
          title: "Main",
          activePath: "src/main.ts",
          tabs: [{ path: "src/main.ts" }],
          panes: [{ id: "unsafe-pane", path: "../escape" }],
        },
        {
          id: "group-side",
          title: "Side",
          activePath: "src/side.ts",
          tabs: [{ path: "src/side.ts" }],
          panes: [],
        },
      ],
      activeGroupId: "group-side",
      splitDirection: "down",
      minimapEnabled: false,
      restoreOnLaunch: true,
    },
  },
  ideHydrationBase,
);
expect(
  restoredIde.activePath === "src/side.ts" &&
    restoredIde.activeView === "search" &&
    restoredIde.tabs.length === 2 &&
    restoredIde.tabs.find((tab) => tab.path === "src/main.ts")?.dirty ===
      true &&
    restoredIde.tabs.find((tab) => tab.path === "src/side.ts")?.dirty ===
      false &&
    restoredIde.tabs.every((tab) => tab.preview === false) &&
    restoredIde.layout.groups.length === 2 &&
    restoredIde.layout.activeGroupId === "group-side" &&
    restoredIde.layout.splitDirection === "down" &&
    restoredIde.layout.minimapEnabled === false &&
    restoredIde.layout.groups[1]?.panes[0]?.id === "group-side-pane" &&
    restoredIde.buffers["src/main.ts"]?.content === "unsaved" &&
    restoredIde.buffers["src/main.ts"]?.status === "dirty" &&
    restoredIde.diagnostics.length === 0,
  "IDE hydration should restore validated layout state and bounded dirty-buffer recovery without stale diagnostics.",
);

const rejectedStoredIde = sanitizeStoredIdeState(
  {
    tabs: [
      { path: "../outside.ts", title: "outside.ts", dirty: false },
      { path: "/absolute.ts", title: "absolute.ts", dirty: false },
      { path: "src/safe.ts", title: "safe.ts", dirty: false },
      { path: "src/safe.ts", title: "duplicate.ts", dirty: false },
    ],
    activePath: "../outside.ts",
    layout: {
      groups: [
        {
          id: "group-main",
          title: "Main",
          activePath: "src/safe.ts",
          tabs: [{ path: "src/safe.ts" }],
        },
        { id: "group-main", title: "Duplicate", tabs: [] },
        { id: "bad group id", title: "Invalid", tabs: [] },
      ],
      activeGroupId: "bad group id",
      splitDirection: "right",
      minimapEnabled: true,
      restoreOnLaunch: true,
    },
  },
  ideHydrationBase,
);
expect(
  rejectedStoredIde.tabs.length === 2 &&
    rejectedStoredIde.tabs.some((tab) => tab.path === "/absolute.ts") &&
    rejectedStoredIde.tabs.some((tab) => tab.path === "src/safe.ts") &&
    rejectedStoredIde.activePath === "src/safe.ts" &&
    rejectedStoredIde.layout.groups.length === 1 &&
    rejectedStoredIde.layout.activeGroupId === "group-main",
  "IDE hydration should accept multi-root absolute paths while rejecting traversal, duplicate tabs, and invalid groups.",
);

const restoreDisabledIde = sanitizeStoredIdeState(
  {
    activeView: "source-control",
    tabs: [{ path: "src/main.ts", title: "main.ts", dirty: false }],
    layout: {
      ...ideHydrationBase.layout,
      restoreOnLaunch: false,
    },
  },
  ideHydrationBase,
);
expect(
  restoreDisabledIde.tabs.length === 0 &&
    restoreDisabledIde.activePath === undefined &&
    restoreDisabledIde.activeView === "source-control" &&
    restoreDisabledIde.layout.restoreOnLaunch === false &&
    restoreDisabledIde.layout.groups.length === 1,
  "IDE hydration should honor restore-on-launch being disabled.",
);

const legacySettingsIde = sanitizeStoredIdeState(
  {
    activeView: "settings",
    layout: ideHydrationBase.layout,
  },
  ideHydrationBase,
);
expect(
  legacySettingsIde.activeView === "explorer",
  "Legacy persisted Workspace settings views should normalize to Explorer.",
);

let unifiedSettingsState = createInitialWorkbenchState();
unifiedSettingsState = workbenchReducer(unifiedSettingsState, {
  type: "ide-select-view",
  view: "search",
});
unifiedSettingsState = workbenchReducer(unifiedSettingsState, {
  type: "set-settings-section",
  section: "editor-workspace",
});
unifiedSettingsState = workbenchReducer(unifiedSettingsState, {
  type: "select-destination",
  destination: "settings",
});
unifiedSettingsState = workbenchReducer(unifiedSettingsState, {
  type: "select-destination",
  destination: "workspace",
});
expect(
  unifiedSettingsState.activeWorkspaceLayout === "code" &&
    unifiedSettingsState.ide.activeView === "search" &&
    unifiedSettingsState.preferences.lastSettingsSection === "editor-workspace",
  "Shared Settings navigation should preserve the originating Workspace layout and activity view.",
);

let backgroundScmState = createInitialWorkbenchState();
backgroundScmState = workbenchReducer(backgroundScmState, {
  type: "ide-select-view",
  view: "search",
});
backgroundScmState = workbenchReducer(backgroundScmState, {
  type: "ide-set-source-control",
  sourceControl: {
    ...backgroundScmState.ide.sourceControl,
    available: true,
    branch: "main",
    files: [
      {
        path: "src/main.ts",
        state: "modified",
        staged: false,
        additions: 1,
        deletions: 0,
      },
    ],
  },
});
expect(
  backgroundScmState.ide.activeView === "search" &&
    backgroundScmState.ide.sourceControl.branch === "main" &&
    backgroundScmState.ide.fileDecorations[0]?.path === "src/main.ts",
  "Background source-control refresh should not steal the active IDE view.",
);

// Switching to the Workspace tab must not carry the open session into the AI
// side chat, and a working session's tool calls must not open it either.
let sessionHandoffState = workbenchReducer(createInitialWorkbenchState(), {
  type: "select-workspace-layout",
  layout: "thread",
});
sessionHandoffState = workbenchReducer(sessionHandoffState, {
  type: "ide-record-ai-tool-call",
  toolCall: { id: "call-1", name: "Bash", status: "running" },
});
expect(
  sessionHandoffState.ide.activeView !== "ai" &&
    sessionHandoffState.ide.aiToolCalls.length === 1,
  "A session's tool calls should be recorded without switching the Workspace sidebar to AI.",
);
sessionHandoffState = workbenchReducer(
  workbenchReducer(sessionHandoffState, {
    type: "ide-select-view",
    view: "ai",
  }),
  { type: "select-workspace-layout", layout: "thread" },
);
const enteredWorkspaceState = workbenchReducer(sessionHandoffState, {
  type: "enter-workspace",
});
expect(
  enteredWorkspaceState.activeDestination === "workspace" &&
    enteredWorkspaceState.activeWorkspaceLayout === "code" &&
    enteredWorkspaceState.ide.activeView === "explorer",
  "Entering Workspace from Sessions should open the explorer, not the session in the AI side chat.",
);
const stayInWorkspaceAiState = workbenchReducer(
  workbenchReducer(enteredWorkspaceState, {
    type: "ide-select-view",
    view: "ai",
  }),
  { type: "enter-workspace" },
);
expect(
  stayInWorkspaceAiState.ide.activeView === "ai",
  "Re-selecting Workspace while already there should keep the AI view the user chose.",
);

let previewState = createInitialWorkbenchState();
previewState = workbenchReducer(previewState, {
  type: "ide-open-tab",
  tab: {
    path: "src/preview-a.ts",
    title: "preview-a.ts",
    dirty: false,
    preview: true,
  },
});
previewState = workbenchReducer(previewState, {
  type: "ide-open-tab",
  tab: {
    path: "src/preview-b.ts",
    title: "preview-b.ts",
    dirty: false,
    preview: true,
  },
});
expect(
  previewState.ide.tabs.length === 1 &&
    previewState.ide.tabs[0]?.path === "src/preview-b.ts" &&
    previewState.ide.layout.groups[0]?.tabs[0]?.preview === true,
  "A clean preview tab should be replaced by the next preview file.",
);
previewState = workbenchReducer(previewState, {
  type: "ide-pin-tab",
  path: "src/preview-b.ts",
});
previewState = workbenchReducer(previewState, {
  type: "ide-open-tab",
  tab: {
    path: "src/preview-c.ts",
    title: "preview-c.ts",
    dirty: false,
    preview: true,
  },
});
expect(
  previewState.ide.tabs.length === 2 &&
    previewState.ide.tabs.find((tab) => tab.path === "src/preview-b.ts")
      ?.pinned === true &&
    previewState.ide.layout.groups[0]?.tabs.some(
      (tab) => tab.path === "src/preview-c.ts" && tab.preview === true,
    ),
  "Pinned tabs should remain open beside a new preview tab.",
);
previewState = workbenchReducer(previewState, {
  type: "ide-upsert-buffer",
  buffer: {
    path: "src/preview-c.ts",
    content: "const preview = true;\n",
    savedContent: "const preview = true;\n",
    contentHash: "preview-hash",
    sizeBytes: 22,
    truncated: false,
    status: "ready",
    updatedAt: new Date().toISOString(),
  },
});
previewState = workbenchReducer(previewState, {
  type: "ide-update-buffer",
  path: "src/preview-c.ts",
  content: "const preview = false;\n",
});
expect(
  previewState.ide.tabs.find((tab) => tab.path === "src/preview-c.ts")
    ?.pinned === true &&
    previewState.ide.layout.groups[0]?.tabs.some(
      (tab) =>
        tab.path === "src/preview-c.ts" &&
        tab.preview === false &&
        tab.dirty === true,
    ),
  "Editing a preview tab should pin it before it becomes dirty.",
);

let groupCloseState = createInitialWorkbenchState();
groupCloseState = workbenchReducer(groupCloseState, {
  type: "ide-open-tab",
  tab: {
    path: "src/shared.ts",
    title: "shared.ts",
    dirty: false,
    pinned: true,
  },
});
groupCloseState = workbenchReducer(groupCloseState, {
  type: "ide-upsert-buffer",
  buffer: {
    path: "src/shared.ts",
    content: "shared\n",
    savedContent: "shared\n",
    contentHash: "shared-hash",
    sizeBytes: 7,
    truncated: false,
    status: "ready",
    updatedAt: new Date().toISOString(),
  },
});
groupCloseState = workbenchReducer(groupCloseState, {
  type: "ide-split-group",
  direction: "right",
});
const groupCloseSplitId = groupCloseState.ide.layout.activeGroupId;
groupCloseState = workbenchReducer(groupCloseState, {
  type: "ide-close-tab",
  path: "src/shared.ts",
  groupId: groupCloseSplitId,
});
expect(
  groupCloseState.ide.tabs.some((tab) => tab.path === "src/shared.ts") &&
    groupCloseState.ide.buffers["src/shared.ts"]?.status === "ready" &&
    groupCloseState.ide.activePath === "src/shared.ts" &&
    groupCloseState.ide.layout.activeGroupId === "group-main" &&
    groupCloseState.ide.layout.groups[0]?.tabs.some(
      (tab) => tab.path === "src/shared.ts",
    ) &&
    groupCloseState.ide.layout.groups
      .find((group) => group.id === groupCloseSplitId)
      ?.tabs.every((tab) => tab.path !== "src/shared.ts"),
  "Closing a duplicated editor should affect only the targeted group.",
);
groupCloseState = workbenchReducer(groupCloseState, {
  type: "ide-select-group",
  groupId: groupCloseSplitId,
});
groupCloseState = workbenchReducer(groupCloseState, {
  type: "ide-open-tab",
  tab: {
    path: "src/side-only.ts",
    title: "side-only.ts",
    dirty: false,
    pinned: true,
  },
});
groupCloseState = workbenchReducer(groupCloseState, {
  type: "ide-upsert-buffer",
  buffer: {
    path: "src/side-only.ts",
    content: "side\n",
    savedContent: "side\n",
    contentHash: "side-hash",
    sizeBytes: 5,
    truncated: false,
    status: "ready",
    updatedAt: new Date().toISOString(),
  },
});
groupCloseState = workbenchReducer(groupCloseState, {
  type: "ide-close-group",
  groupId: groupCloseSplitId,
});
expect(
  groupCloseState.ide.layout.groups.length === 1 &&
    groupCloseState.ide.layout.activeGroupId === "group-main" &&
    groupCloseState.ide.activePath === "src/shared.ts" &&
    groupCloseState.ide.tabs.length === 1 &&
    groupCloseState.ide.tabs[0]?.path === "src/shared.ts" &&
    groupCloseState.ide.buffers["src/shared.ts"]?.status === "ready" &&
    groupCloseState.ide.buffers["src/side-only.ts"] === undefined,
  "Closing an editor group should remove orphaned tabs and preserve shared editors.",
);

let pathMutationState = createInitialWorkbenchState();
pathMutationState = workbenchReducer(pathMutationState, {
  type: "ide-open-tab",
  tab: {
    path: "src/components/Button.tsx",
    title: "Button.tsx",
    dirty: false,
    pinned: true,
  },
});
pathMutationState = workbenchReducer(pathMutationState, {
  type: "ide-upsert-buffer",
  buffer: {
    path: "src/components/Button.tsx",
    content: "export function Button() {}\n",
    savedContent: "export function Button() {}\n",
    contentHash: "button-hash",
    sizeBytes: 28,
    truncated: false,
    status: "ready",
    updatedAt: new Date().toISOString(),
  },
});
pathMutationState = workbenchReducer(pathMutationState, {
  type: "ide-set-selection",
  selection: {
    path: "src/components/Button.tsx",
    startLineNumber: 1,
    startColumn: 1,
    endLineNumber: 1,
    endColumn: 7,
    text: "export",
  },
});
pathMutationState = workbenchReducer(pathMutationState, {
  type: "ide-rename-path",
  fromPath: "src",
  toPath: "app",
});
expect(
  pathMutationState.ide.activePath === "app/components/Button.tsx" &&
    pathMutationState.ide.tabs[0]?.path === "app/components/Button.tsx" &&
    pathMutationState.ide.layout.groups[0]?.activePath ===
      "app/components/Button.tsx" &&
    pathMutationState.ide.layout.groups[0]?.tabs[0]?.path ===
      "app/components/Button.tsx" &&
    pathMutationState.ide.buffers["app/components/Button.tsx"]?.path ===
      "app/components/Button.tsx" &&
    pathMutationState.ide.buffers["src/components/Button.tsx"] === undefined &&
    pathMutationState.ide.selection?.path === "app/components/Button.tsx",
  "Renaming a workspace directory should remap descendant editor state atomically.",
);
pathMutationState = workbenchReducer(pathMutationState, {
  type: "ide-delete-path",
  path: "app/components",
});
expect(
  pathMutationState.ide.activePath === undefined &&
    pathMutationState.ide.tabs.length === 0 &&
    pathMutationState.ide.layout.groups[0]?.tabs.length === 0 &&
    Object.keys(pathMutationState.ide.buffers).length === 0 &&
    pathMutationState.ide.selection === undefined,
  "Deleting a workspace directory should remove descendant editor state atomically.",
);

state = workbenchReducer(state, {
  type: "ide-open-tab",
  tab: {
    path: "packages/ui/src/surfaces.tsx",
    title: "surfaces.tsx",
    dirty: false,
  },
});
state = workbenchReducer(state, {
  type: "ide-upsert-buffer",
  buffer: {
    path: "packages/ui/src/surfaces.tsx",
    content: "export const value = 1;\n",
    savedContent: "export const value = 1;\n",
    contentHash: "hash-1",
    sizeBytes: 24,
    truncated: false,
    status: "ready",
    updatedAt: new Date().toISOString(),
  },
});
state = workbenchReducer(state, {
  type: "ide-update-buffer",
  path: "packages/ui/src/surfaces.tsx",
  content: "export const value = 2;\n",
});
expect(
  state.ide.activePath === "packages/ui/src/surfaces.tsx" &&
    state.ide.buffers["packages/ui/src/surfaces.tsx"]?.status === "dirty" &&
    state.ide.tabs[0]?.dirty === true &&
    state.ide.layout.groups.some((group) =>
      group.tabs.some(
        (tab) =>
          tab.path === "packages/ui/src/surfaces.tsx" && tab.dirty === true,
      ),
    ),
  "IDE buffer dirty transition failed.",
);
state = workbenchReducer(state, {
  type: "ide-set-selection",
  selection: {
    path: "packages/ui/src/surfaces.tsx",
    startLineNumber: 1,
    startColumn: 1,
    endLineNumber: 1,
    endColumn: 7,
    text: "export",
  },
});
state = workbenchReducer(state, {
  type: "ide-record-assistant-request",
  request: {
    id: "ide-ai-smoke",
    action: "explain-selection",
    instruction: "Explain selection",
    path: "packages/ui/src/surfaces.tsx",
    selection: state.ide.selection,
    visibleTabs: state.ide.tabs.map((tab) => tab.path),
    providerId: "openai",
    model: "gpt-5.5",
    createdAt: new Date().toISOString(),
  },
});
state = workbenchReducer(state, {
  type: "ide-mark-buffer-saved",
  path: "packages/ui/src/surfaces.tsx",
  content: "export const value = 2;\n",
  contentHash: "hash-2",
  sizeBytes: 24,
});
expect(
  state.ide.buffers["packages/ui/src/surfaces.tsx"]?.status === "saved" &&
    state.ide.tabs[0]?.dirty === false &&
    state.ide.layout.groups.every((group) =>
      group.tabs.every(
        (tab) =>
          tab.path !== "packages/ui/src/surfaces.tsx" || tab.dirty === false,
      ),
    ) &&
    state.ide.lastAssistantRequest?.action === "explain-selection",
  "IDE save, selection, and assistant request transitions failed.",
);

for (const typeName of [
  "WorkbenchState",
  "WorkbenchTurn",
  "SessionPlan",
  "SessionPlanItem",
  "SessionPlanItemStatus",
  "Automation",
  "TerminalPane",
  "DiffReview",
  "BrowserPreview",
  "ProviderStatus",
  "ProviderSession",
  "ProviderHandoff",
  "OnboardingState",
  "EditorTab",
  "EditorBuffer",
  "EditorSelection",
  "IdeAssistantRequest",
  "IdeState",
  "WorkspaceFileContent",
  "WorkspaceFileStat",
]) {
  expect(
    typeSource.includes(`type ${typeName}`),
    `${typeName} type is missing.`,
  );
}

for (const commandName of [
  "list_sessions",
  "create_desktop_session",
  "set_session_model",
  "rename_session",
  "delete_session",
  "read_session_events",
  "append_user_message",
  "run_provider_chat",
  "append_plan_event",
  "append_editor_event",
  "load_config",
  "get_account_session",
  "start_account_login",
  "refresh_account_session",
  "logout_account",
  "save_config",
  "list_workspace_files",
  "list_workspace_tree",
  "read_workspace_file",
  "read_workspace_file_full",
  "stat_workspace_file",
  "write_workspace_file",
  "create_terminal_pane",
  "write_terminal_input",
  "read_terminal_output",
  "resize_terminal_pane",
  "stop_terminal_pane",
  "restart_terminal_pane",
  "restore_terminal_panes",
  "list_automations",
  "list_due_automations",
  "create_automation",
  "set_automation_status",
  "run_automation",
  "claim_due_automation",
  "complete_automation_lease",
  "recover_automation_leases",
  "triage_automation",
  "get_notification_permission",
  "test_notification",
]) {
  expect(
    appSource.includes(commandName) || tauriSource.includes(commandName),
    `Desktop app no longer references stable Tauri command ${commandName}.`,
  );
}

expect(
  tauriSource.includes("start_automation_scheduler(app.handle().clone())") &&
    tauriSource.includes("run_automation_scheduler_once_with") &&
    tauriSource.includes("execute_claimed_automation") &&
    tauriSource.includes("tauri::RunEvent::Resumed") &&
    tauriSource.includes("wait_for_change") &&
    tauriSource.includes("AutomationSchedulerClock") &&
    tauriSource.includes("automation_scheduler_effective_now") &&
    tauriSource.includes("run_automation_scheduler_once_at_with") &&
    tauriSource.includes("AutomationLeaseHeartbeat") &&
    tauriSource.includes("AUTOMATION_LEASE_HEARTBEAT_INTERVAL") &&
    tauriSource.includes("require_command_approval: true") &&
    tauriSource.includes("require_file_edit_approval: true") &&
    appSource.includes('listen<Automation>("gyro://automation-updated"') &&
    !appSource.includes("pane-automation-${Date.now()}"),
  "Automations should execute through the durable backend provider/session path without opening a terminal panel.",
);

expect(
  tauriSource.includes("tauri_plugin_notification::init()") &&
    tauriSource.includes("notify_automation_outcome") &&
    tauriSource.includes("notification_permission_allows_delivery") &&
    tauriSource.includes("permission_state()") &&
    tauriSource.includes("request_permission()") &&
    tauriSource.includes("A scheduled automation completed") &&
    tauriSource.includes("A scheduled automation failed") &&
    appSource.includes(
      'invoke<NotificationPermissionState>("test_notification")',
    ) &&
    surfaceSource.includes("Test notification") &&
    surfaceSource.includes("Send a test to request access") &&
    !tauriSource.includes("body(automation.prompt)") &&
    !tauriSource.includes("body(automation.last_result)"),
  "Background automation outcomes should require explicit native permission and use generic notices without exposing prompts or results.",
);

expect(
  coreAutomationSource.includes("AutomationExecutionContext") &&
    coreAutomationSource.includes("queue_automation_now") &&
    coreAutomationSource.includes("claim_due_automation_at") &&
    coreAutomationSource.includes("renew_automation_lease") &&
    coreAutomationSource.includes("current_expiry.max(requested_expiry)") &&
    coreAutomationSource.includes("finish_automation_lease") &&
    coreAutomationSource.includes("recover_expired_automation_leases") &&
    coreAutomationSource.includes("automation_retry_delay"),
  "Automation storage should preserve execution context, deterministic due claims, leases, interruption recovery, and retry backoff.",
);

expect(
  coreAutomationSource.includes("stop_condition_met: Option<bool>") &&
    coreAutomationSource.includes(
      "finish_automation_lease_with_stop_condition",
    ) &&
    tauriSource.includes("parse_automation_execution_outcome") &&
    tauriSource.includes("gyro-automation-result") &&
    tauriSource.includes("failed closed") &&
    surfaceSource.includes("Stop condition met") &&
    surfaceSource.includes("Reactivate"),
  "Automation stop conditions should fail closed, persist their verdict, complete atomically, and remain visible to the user.",
);

expect(
  !/#\[tauri::command\]\s*fn /.test(tauriSource),
  "Tauri command handlers should be async so command entrypoints do not run synchronous work on the UI-facing command path.",
);

for (const commandName of [
  "load_config",
  "get_account_session",
  "start_account_login",
  "refresh_account_session",
  "logout_account",
  "list_automations",
  "list_due_automations",
  "create_automation",
  "set_automation_status",
  "run_automation",
  "claim_due_automation",
  "complete_automation_lease",
  "recover_automation_leases",
  "triage_automation",
]) {
  expect(
    tauriSource.includes(`async fn ${commandName}`) &&
      tauriSource.includes(`${commandName}_blocking`) &&
      tauriSource.includes("spawn_blocking"),
    `Tauri command ${commandName} should run through a blocking worker.`,
  );
}

for (const shortcut of [
  'event.key.toLowerCase() === "k"',
  'event.key.toLowerCase() === "n"',
  'event.key.toLowerCase() === "t"',
  'event.key === ","',
  'event.key === "1"',
  'event.key === "2"',
  'event.key === "3"',
]) {
  expect(
    appSource.includes(shortcut),
    `Keyboard shortcut missing: ${shortcut}`,
  );
}
expect(
  workspaceCommandRegistry.some(
    (command) =>
      command.id === "split-terminal" && command.keybinding?.key === "\\",
  ),
  "Keyboard shortcut missing: split-terminal registry binding",
);

for (const readinessCall of [
  'checkProviderReadiness("chat")',
  'checkProviderReadiness("chat", sessionModel.providerId)',
]) {
  expect(
    appSource.includes(readinessCall),
    `Provider readiness call missing: ${readinessCall}`,
  );
}

expect(
  sourceIncludes(appSource, "createOptimisticTurnEvents") &&
    sourceIncludes(appSource, 'providerStatusMessage("running", provider)') &&
    sourceIncludes(appSource, "waitForNextPaint") &&
    sourceIncludes(appSource, "optimisticEventsRef") &&
    sourceIncludes(appSource, "mergePersistedAndOptimisticEvents") &&
    appAndStreamSource.includes(
      "const merged = limitSessionEventsForUi(persistedEvents, maxEvents)",
    ) &&
    appAndStreamSource.includes("const seenEventIds = new Set<string>()") &&
    sourceIncludes(
      appSource,
      "limitOptimisticSessionEvents(updateEvents(optimisticEvents))",
    ) &&
    sourceIncludes(appSource, "items.findLastIndex(") &&
    sourceIncludes(appSource, "updateOptimisticProviderStatus") &&
    sourceIncludes(appSource, "setIsStartingFirstTurn") &&
    sourceIncludes(appSource, "sendingSessionIdsRef") &&
    sourceIncludes(appSource, "setSessionSending") &&
    sourceIncludes(
      appSource,
      "const activeSessionHasTranscriptEvents = useMemo",
    ) &&
    sourceIncludes(appSource, "[activeSessionId, events]") &&
    /shouldSuggestSessionTitle\(\s*targetSession,\s*targetSessionHasTranscriptEvents/.test(
      appSource,
    ) &&
    !sourceIncludes(
      appSource,
      "shouldSuggestSessionTitle(\n        activeSession,\n        events",
    ) &&
    sourceIncludes(appSource, "draftResetToken") &&
    sourceIncludes(appSource, "setEventsForSession(") &&
    sourceIncludes(appSource, "limitSessionEventsForUi(optimisticEvents)") &&
    sourceIncludes(
      appSource,
      "sessionModel,\n          chatWorkspacePath,\n          provisionalTitle",
    ) &&
    sourceIncludes(
      appSource,
      "const draftKey = options.draftKey ??`new:${projectKey}`",
    ) &&
    sourceIncludes(appSource, "resetChatDraft") &&
    !sourceIncludes(appSource, "const [draft, setDraft]") &&
    !sourceIncludes(appSource, "onDraftChange={setDraft}") &&
    sourceIncludes(appSource, "maxDraftLength={MAX_CHAT_MESSAGE_CHARS}") &&
    /invokeTimedProviderChat<ProviderChatResponse>\(\s*"run_provider_chat"/.test(
      appSource,
    ) &&
    sourceIncludes(appSource, "turnTiming.invokeTimedProviderChat") &&
    turnTimingSource.includes("return await invoke<T>(command, args)") &&
    sourceIncludes(appSource, "sessionTitleFromMessage") &&
    sourceIncludes(appSource, "shouldSuggestSessionTitle") &&
    sourceIncludes(appSource, "applyProviderChatResponse") &&
    sourceIncludes(appSource, "mergeProviderResponseEvents") &&
    sourceIncludes(appSource, "response?.statusEvent") &&
    sourceIncludes(appSource, "response?.assistantEvent") &&
    sourceIncludes(
      appSource,
      "const bySession = new Map<string, ProviderStreamBatch[]>()",
    ) &&
    sourceIncludes(
      appSource,
      "(value) => setEventsForSession(sessionId, value)",
    ) &&
    sourceIncludes(appSource, "applyProviderChatResponse(targetSessionId") &&
    sourceIncludes(
      appSource,
      "applyProviderChatResponse(persistedSession.id",
    ) &&
    !/applyProviderChatResponse\(persistedSession\.id,\s*providerResponse\);\s*updateOptimisticProviderStatus/.test(
      appSource,
    ) &&
    !/applyProviderChatResponse\(targetSessionId,\s*providerResponse\);\s*updateOptimisticProviderStatus/.test(
      appSource,
    ) &&
    sourceIncludes(appSource, "ProviderChatStreamEvent") &&
    sourceIncludes(appSource, "ProviderResumeCursor") &&
    sourceIncludes(appSource, "gyro://provider-chat-event") &&
    sourceIncludes(appSource, "applyProviderChatStreamEvent") &&
    sourceIncludes(appSource, 'streamEvent.phase === "started"') &&
    sourceIncludes(appSource, 'streamEvent.phase === "completed"') &&
    sourceIncludes(appSource, "applyProviderChatStreamDeltas") &&
    providerStreamSource.includes("applyProviderChatStreamActivity") &&
    sourceIncludes(appSource, "applyProviderChatStreamPresentation") &&
    sourceIncludes(appSource, 'streamEvent.phase === "activity"') &&
    sourceIncludes(appSource, "sessionBatches.map((batch) => ({") &&
    providerStreamSource.includes(
      "const coalescedDeltaEvents = new Map<string, PendingStreamDeltaEvent>()",
    ) &&
    providerStreamSource.includes("existing.chunks.push(textDelta)") &&
    providerStreamSource.includes('textDelta: chunks.join("")') &&
    providerStreamSource.includes(
      "const updatedSessionIds = new Set<string>()",
    ) &&
    appAndStreamSource.includes("upsertStreamingAssistantEvent") &&
    sourceIncludes(appSource, "PROVIDER_STREAM_FLUSH_MS") &&
    sourceIncludes(appSource, "providerStreamBatchRef") &&
    sourceIncludes(appSource, "flushProviderStreamBatches") &&
    sourceIncludes(appSource, "queueProviderChatStreamEvent") &&
    sourceIncludes(appSource, "startTransition") &&
    sourceIncludes(
      appSource,
      "const deferredEventsForPlan = useDeferredValue(events)",
    ) &&
    sourceIncludes(
      appSource,
      "const persistedSessionContext = useDerivedSessionContext(",
    ) &&
    sourceIncludes(appSource, "deferredEventsForPlan,") &&
    sourceIncludes(appSource, "plan: deriveSessionPlan(events, sessionId)") &&
    // Live turns must not wait on deferred events — otherwise the rail freezes
    // mid-stream while the provider is still working.
    sourceIncludes(appSource, "const isLiveTurnStreaming = activeSessionId") &&
    sourceIncludes(
      appSource,
      "const deferredEventsForTurn = isLiveTurnStreaming",
    ) &&
    sourceIncludes(appSource, "const derivedActiveTurn = useMemo") &&
    sourceIncludes(appSource, "deriveActiveTurn(") &&
    sourceIncludes(appSource, "deferredEventsForTurn,") &&
    sourceIncludes(appSource, "activeSession?.title,") &&
    sourceIncludes(
      appSource,
      "activeSession?.workspacePath ?? workspacePath",
    ) &&
    // Stream flushes stay high priority so concurrent React work cannot starve
    // the live token stream.
    sourceIncludes(
      appSource,
      "Stream text must paint at the same priority as the turn itself",
    ) &&
    sourceIncludes(appSource, "const nextTurn = derivedActiveTurn") &&
    sourceIncludes(
      appSource,
      "const activeTurnId = workbench.activeTurn?.id ?? derivedActiveTurn?.id",
    ) &&
    sourceIncludes(
      appSource,
      "const freshEvents = deferredEventsForTurn.filter",
    ) &&
    sourceIncludes(appSource, "let latestUserIndex = -1") &&
    sourceIncludes(appSource, "index = Math.max(0, latestUserIndex)") &&
    sourceIncludes(appSource, 'if (event.kind !== "plan-updated")') &&
    !sourceIncludes(
      appSource,
      'events.filter((event) => event.kind === "plan-updated")',
    ) &&
    providerStreamSource.includes("appendChatResponseDelta") &&
    // The streaming upsert has to locate the turn's existing assistant event
    // rather than append a second one. It searches from the end, because on a
    // live stream that event is the last one in the window.
    providerStreamSource.includes("events.findLastIndex") &&
    providerStreamSource.includes("CHAT_RESPONSE_TRUNCATION_SUFFIX") &&
    sourceIncludes(appSource, "isStreamingAssistantSessionEvent") &&
    !sourceIncludes(appSource, "[...events]\n    .reverse()") &&
    sourceIncludes(
      readRepoFile("packages/ui/src/appearance-runtime.ts"),
      "root.dataset.density = preferences.density",
    ) &&
    sourceIncludes(
      appSource,
      "window.localStorage.setItem(THEME_STORAGE_KEY, themePreference)",
    ) &&
    sourceIncludes(appSource, "WORKBENCH_PERSIST_DEBOUNCE_MS") &&
    sourceIncludes(appSource, "WORKBENCH_PERSIST_IDLE_TIMEOUT_MS") &&
    sourceIncludes(appSource, "persistableWorkbenchState") &&
    sourceIncludes(appSource, "flushPersistedWorkbenchState") &&
    sourceIncludes(appSource, "schedulePersistedWorkbenchStateFlush") &&
    sourceIncludes(appSource, "cancelPersistedWorkbenchStateFlush") &&
    sourceIncludes(appSource, "const persistableWorkbench = useMemo") &&
    sourceIncludes(
      appSource,
      "pendingWorkbenchPersistRef.current = persistableWorkbench",
    ) &&
    sourceIncludes(appSource, "workbenchPersistIdleRef") &&
    sourceIncludes(appSource, "requestIdleCallback") &&
    sourceIncludes(appSource, "JSON.stringify(pending)") &&
    !sourceIncludes(
      appSource,
      "pendingWorkbenchPersistRef.current = workbench",
    ) &&
    !sourceIncludes(
      appSource,
      "JSON.stringify(persistableWorkbenchState(pending))",
    ) &&
    sourceIncludes(appSource, "MAX_PERSISTED_TERMINAL_OUTPUT_CHARS") &&
    sourceIncludes(appSource, "activeTurn: undefined") &&
    sourceIncludes(appSource, "areWorkbenchTurnsEqual") &&
    sourceIncludes(appSource, "const eventsRef = useRef<SessionEvent[]>([])") &&
    sourceIncludes(appSource, "eventsRef.current = events") &&
    sourceIncludes(appSource, "eventSessionEvents.find(") &&
    sourceIncludes(
      appSource,
      "sessionEventsById[event.sessionId] ?? eventsRef.current",
    ) &&
    sourceIncludes(appSource, "item.sessionId === event.sessionId &&") &&
    !sourceIncludes(appSource, "[connectProvider, events, sendDraft]") &&
    providerStreamSource.includes('kind: "provider-stream"') &&
    providerStreamSource.includes('kind: "provider-activity"') &&
    providerStreamSource.includes("applyProviderChatStreamActivity") &&
    providerStreamSource.includes("receivedTerminalEvent") &&
    providerStreamSource.includes('event.phase === "started"') &&
    sourceIncludes(appSource, 'streamEvent.phase === "cancelled"') &&
    providerStreamSource.includes("hasSameTurnAssistant") &&
    sourceIncludes(appSource, "suggestTitle: shouldSuggestTitle") &&
    sourceIncludes(appSource, 'kind: "provider-status"') &&
    sourceIncludes(surfaceSource, "function ChatTurn") &&
    runViewSource.includes("function RunHeader") &&
    runViewSource.includes("function RunRow") &&
    sourceIncludes(surfaceSource, "timelineEvents: SessionEvent[]") &&
    sourceIncludes(surfaceSource, "turn.timelineEvents.push(event)") &&
    runViewSource.includes('className="gyro-run-rail"') &&
    sourceIncludes(surfaceSource, "gyro-chat-run-timeline is-final-response") &&
    sourceIncludes(surfaceSource, '? " is-live" : ""') &&
    runViewSource.includes('aria-label="Work timeline"') &&
    runViewSource.includes("function RunWorkGroup") &&
    runViewSource.includes('"Show details"') &&
    sourceIncludes(surfaceSource, "buildRunModel(") &&
    sourceIncludes(
      surfaceSource,
      'isRunning ? "Assistant update" : "Final response"',
    ) &&
    runSource.includes("`Working for ${elapsedLabel}`") &&
    runSource.includes("`Worked for ${elapsedLabel}`") &&
    runSource.includes("export function formatRunDuration") &&
    sourceIncludes(surfaceSource, "formatMessageTime(event.createdAt)") &&
    sourceIncludes(surfaceSource, 'label="Copy message"') &&
    sourceIncludes(surfaceSource, 'aria-label={copied ? "Copied" : label}') &&
    runSource.includes("`${hours}h`") &&
    runSource.includes("`${minutes}m`") &&
    runSource.includes("`${seconds}s`") &&
    sourceIncludes(surfaceSource, "buildRunModel(") &&
    !sourceIncludes(surfaceSource, "providerActivityPathsMatch") &&
    runSource.includes('case "file":') &&
    runSource.includes('"Ran command"') &&
    runSource.includes('case "context":') &&
    runViewSource.includes("context: Minimize2") &&
    styleSource.includes(".gyro-run-header-toggle") &&
    /width:\s*100%;\s*max-width:\s*100%;\s*align-items:\s*stretch;\s*justify-items:\s*stretch;/.test(styleSource) &&
    styleSource.includes(".gyro-user-message-meta") &&
    styleSource.includes(".gyro-user-message-bubble") &&
    !/\.gyro-chat-surface\.has-companion\s+\.gyro-user-message-bubble \{\s*background: #000;/.test(
      styleSource,
    ) &&
    styleSource.includes(
      ".gyro-message.is-user:hover .gyro-user-message-meta",
    ) &&
    !sourceIncludes(surfaceSource, "assistantEvents: SessionEvent[]") &&
    !sourceIncludes(surfaceSource, "activityEvents: SessionEvent[]") &&
    sourceIncludes(surfaceSource, "const canStop = isSending && Boolean(onStop)") &&
    sourceIncludes(surfaceSource, "{canStop ? (") &&
    sourceIncludes(surfaceSource, '"Stop response"') &&
    sourceIncludes(surfaceSource, '"Queue message"') &&
    sourceIncludes(surfaceSource, "onStop?.();") &&
    // Stop must be armed by a press on the control so empty-margin focus
    // re-layout cannot convert a foreign click into a stop.
    sourceIncludes(surfaceSource, "stopArmedRef") &&
    sourceIncludes(surfaceSource, "stopArmedRef.current = true") &&
    sourceIncludes(surfaceSource, "event.detail === 0") &&
    sourceIncludes(
      surfaceSource,
      "disabled={!canSubmitComposer || plainDraft.trim().length === 0}",
    ) &&
    sourceIncludes(surfaceSource, '"gyro-send-button"') &&
    sourceIncludes(surfaceSource, 'className="gyro-send-button is-stop"') &&
    sourceIncludes(surfaceSource, 'isSending ? "is-sending"') &&
    styleSource.includes(".gyro-send-button.is-stop") &&
    styleSource.includes(".gyro-run.is-live") &&
    styleSource.includes(".gyro-run-problem.is-cancelled") &&
    !sourceIncludes(surfaceSource, 'className="gyro-composer-stop-button"') &&
    // Pane focus no longer re-renders mid-gesture when already focused.
    workbenchSource.includes("current.focusedPaneId !== action.paneId &&") &&
    sourceIncludes(
      appSource,
      'alreadyFocused && (pane.kind === "draft" || alreadyActiveSession)',
    ) &&
    sourceIncludes(
      appSource,
      "sendingSessionIdsRef.current.has(turn.sessionId)",
    ) &&
    // Composer/transcript gutters follow the pane, not the window width.
    styleSource.includes("padding-inline: var(--gyro-chat-gutter)") &&
    // Actual column edges are checked by the rendered chat contract.
    chatDesignSource.includes("--gyro-chat-gutter: calc(24px * var(--gyro-ui-scale, 1) * var(--gyro-density-scale, 1))") &&
    // Backend reliability: ACP wall clock is 24h; chat CLIs ignore stdout silence.
    sourceIncludes(tauriSource, "PROVIDER_CHAT_MAX_RUNTIME_SECS") &&
    sourceIncludes(
      tauriSource,
      "timeout: Duration::from_secs(PROVIDER_CHAT_MAX_RUNTIME_SECS)",
    ) &&
    sourceIncludes(tauriSource, "execution.inactivity_timeout = None") &&
    sourceIncludes(tauriSource, "heartbeat_stop") &&
    sourceIncludes(tauriSource, "run_kimi_acp_chat") &&
    sourceIncludes(tauriSource, "spawn_provider_chat_heartbeat") &&
    sourceIncludes(surfaceSource, "function ChatMessageQueue") &&
    sourceIncludes(surfaceSource, "{queue}\n        {/* A question or plan decision") &&
    sourceIncludes(surfaceSource, "gyro-chat-message-queue-more") &&
    !sourceIncludes(surfaceSource, "gyro-chat-message-queue-wrap") &&
    sourceIncludes(surfaceSource, 'label="Queued message options"') &&
    sourceIncludes(surfaceSource, "Options for queue position") &&
    sourceIncludes(surfaceSource, "onClick={() => onEditMessage?.(message.id)}>Edit</Menu.Item>") &&
    sourceIncludes(surfaceSource, "onClick={() => onRemoveMessage?.(message.id)}>Delete</Menu.Item>") &&
    sourceIncludes(appSource, "const editQueuedChatMessage") &&
    sourceIncludes(appSource, "onEditQueuedMessage={editQueuedChatMessage}") &&
    sourceIncludes(appSource, "const steerQueuedChatMessage") &&
    sourceIncludes(appSource, "promoteQueuedMessage") &&
    sourceIncludes(appSource, "steeringChatSessionsRef") &&
    sourceIncludes(
      appSource,
      "stopChatSession(sessionId, { pauseQueue: false })",
    ) &&
    sourceIncludes(
      appSource,
      "steeringChatSessionsRef.current.add(sessionId)",
    ) &&
    !sourceIncludes(appSource, '"Steering next"') &&
    styleSource.includes(".gyro-chat-message-queue article") &&
    !styleSource.includes(".gyro-chat-message-queue-wrap") &&
    sourceIncludes(appSource, '"Message queued"') &&
    sourceIncludes(appSource, "MAX_QUEUED_CHAT_MESSAGES_PER_SESSION = 8") &&
    sourceIncludes(appSource, "MAX_QUEUED_CHAT_MESSAGES_TOTAL = 24") &&
    sourceIncludes(
      appSource,
      "const totalQueued = Object.values(current).reduce",
    ) &&
    /queuedChatDispatchMessageIdsRef\.current\.set\([\s\S]*?setChatMessageQueues\([\s\S]*?item\.id !== nextMessage\.id[\s\S]*?void sendDraft\(nextMessage\.message/.test(
      appSource,
    ) &&
    sourceIncludes(appSource, ".then((outcome) =>") &&
    sourceIncludes(
      appSource,
      "const disposition = queuedDeliveryDisposition(outcome)",
    ) &&
    sourceIncludes(appSource, 'if (disposition === "settled") return') &&
    sourceIncludes(appSource, "queuedChatDispatchMessageIdsRef") &&
    sourceIncludes(appSource, "persistedChatTurnIdsRef") &&
    sourceIncludes(appSource, "didDeliverProviderResponse") &&
    sourceIncludes(appSource, "retryAt: undefined, status: disposition") &&
    sourceIncludes(appSource, 'status: "failed", retryAt: undefined') &&
    sourceIncludes(appSource, "Queued message not sent") &&
    sourceIncludes(
      readRepoFile("apps/desktop/src/chat-send-outcome.ts"),
      'if (outcome.persisted || ["completed", "cancelled"].includes(outcome.kind))',
    ) &&
    sourceIncludes(surfaceSource, 'message.hasFailed ? "Retry" : "Steer"') &&
    styleSource.includes(".gyro-chat-message-queue article.is-failed") &&
    sourceIncludes(appSource, "sessionModel: { ...sessionModel }") &&
    sourceIncludes(surfaceSource, "message.isDispatching") &&
    sourceIncludes(surfaceSource, "disabled={message.isDispatching}") &&
    !sourceIncludes(surfaceSource, "isRunning && onStopChat") &&
    runSource.includes('case "commentary":') &&
    runViewSource.includes("gyro-run-row-label") &&
    runSource.includes("stripUpdatedPrefix") &&
    sourceIncludes(surfaceSource, "totalFileChangeCounts(files)") &&
    runSource.includes("mergeFileChange") &&
    runSource.includes("files: FileChange[]") &&
    !sourceIncludes(surfaceSource, "fileStats: (path)") &&
    !sourceIncludes(surfaceSource, "sourceControlFileDelta") &&
    sourceIncludes(surfaceSource, "FileChangeCountBadges counts={totals}") &&
    sourceIncludes(surfaceSource, "turnSourceControlBaselines?.[turn.id]") &&
    runViewSource.includes("gyro-run-row-stat") &&
    runSource.includes("mergeFileChange(files, item)") &&
    runSource.includes('item.kind === "file"') &&
    runViewSource.includes("displaySteps.map((step)") &&
    runSource.includes('kind: "file"') &&
    runSource.includes('status === "running"') &&
    runSource.includes('text(payload, "activityKind")') &&
    runSource.includes(
      'return status === "failed" ? "Edit failed" : "Edited file"',
    ) &&
    runViewSource.includes('status === "running" ? "is-running" : ""') &&
    runViewSource.includes("WORK_ICON[item.kind]") &&
    !sourceIncludes(surfaceSource, "Hide changed files") &&
    !sourceIncludes(surfaceSource, "Show changed files") &&
    sourceIncludes(surfaceSource, "files.slice(0, 6)") &&
    sourceIncludes(appSource, "refreshedFileActivityKeysRef") &&
    sourceIncludes(appSource, "setTurnSourceControlBaselines") &&
    sourceIncludes(
      appSource,
      "sourceControlLineStats(scopedIde.sourceControl)",
    ) &&
    sourceIncludes(
      appSource,
      "useScopedIdeState(workbench.ide, workspaceActionRoot)",
    ) &&
    sourceIncludes(appSource, 'payload.activityKind !== "file"') &&
    sourceIncludes(appSource, "refreshIdeSourceControl(root)") &&
    sourceIncludes(appSource, "refreshedFileActivityKeysRef.current.clear()") &&
    sourceIncludes(surfaceSource, "deriveTranscriptState") &&
    sourceIncludes(surfaceSource, "useDeferredValue") &&
    sourceIncludes(
      surfaceSource,
      "const deferredEvents = useDeferredValue(events)",
    ) &&
    sourceIncludes(
      surfaceSource,
      "const transcriptEvents = isComposerSending ? events : deferredEvents",
    ) &&
    sourceIncludes(
      surfaceSource,
      "activeTranscriptTurnId(turns) ?? turns.at(-1)?.id",
    ) &&
    sourceIncludes(surfaceSource, "const transcriptContent = useMemo") &&
    sourceIncludes(
      surfaceSource,
      "const [localDraft, setLocalDraft] = useState(draft)",
    ) &&
    sourceIncludes(surfaceSource, "onSend(localDraft)") &&
    sourceIncludes(surfaceSource, "const ChatEvent = memo") &&
    sourceIncludes(surfaceSource, "const transcriptState = useMemo") &&
    sourceIncludes(surfaceSource, "const turns: ChatTranscriptTurn[] = []") &&
    sourceIncludes(surfaceSource, "const turnsById = new Map") &&
    sourceIncludes(surfaceSource, "isStreamingAssistantEvent") &&
    sourceIncludes(surfaceSource, "ASSISTANT_RESPONSE_RICH_PARSE_MAX_CHARS") &&
    sourceIncludes(
      surfaceSource,
      '{ kind: "ordered-list"; items: string[]; start: number }',
    ) &&
    runViewSource.includes("renderSay(step.text)") &&
    sourceIncludes(surfaceSource, "stripHiddenSessionTitleMarker") &&
    sourceIncludes(surfaceSource, "isHiddenControlMarkerActivity") &&
    sourceIncludes(surfaceSource, "const shouldUsePlainText") &&
    sourceIncludes(
      surfaceSource,
      "shownMessage.length > ASSISTANT_RESPONSE_RICH_PARSE_MAX_CHARS",
    ) &&
    sourceIncludes(surfaceSource, "gyro-response-streaming-text") &&
    styleSource.includes(".gyro-response-streaming-text") &&
    sourceIncludes(runViewSource, '<RunPulse label="Thinking"') &&
    runSource.includes("steps.length === 0") &&
    styleSource.includes(".gyro-run-header") &&
    // Completed chats lead with the final answer; the work stays expandable.
    // Live work, failures, and unresolved approvals remain visible.
    runViewSource.includes("showThinkingPulse") &&
    runViewSource.includes(
      "const [isCollapsed, setIsCollapsed] = useState(isDone && !needsApproval)",
    ) &&
    !runViewSource.includes("hasAutoCollapsed") &&
    runViewSource.includes('const isDone = model.phase.name === "done"') &&
    runViewSource.includes("setIsCollapsed(isDone && !needsApproval)") &&
    runViewSource.includes(
      "const showSteps = isLive || needsApproval || !isCollapsed",
    ) &&
    sourceIncludes(surfaceSource, "responseEvent") &&
    sourceIncludes(surfaceSource, "canContinue") &&
    styleSource.includes(".gyro-run-row") &&
    styleSource.includes(".gyro-run-row-stat .is-added") &&
    styleSource.includes(".gyro-run-row-item") &&
    styleSource.includes(".gyro-run-rail") &&
    styleSource.includes("@keyframes gyro-chat-composer-dock-enter") &&
    styleSource.includes("@keyframes gyro-chat-final-response-enter") &&
    sourceIncludes(surfaceSource, "isHiddenTranscriptEvent") &&
    sourceIncludes(surfaceSource, 'payload?.surface === "desktop-ide"') &&
    sourceIncludes(surfaceSource, '"provider-diagnostics"') &&
    // App bookkeeping never replays as a bare "system event" card: workspace
    // identity sync, verification receipts, and project-import migration.
    sourceIncludes(surfaceSource, "payload?.workspaceIdentity !== undefined") &&
    sourceIncludes(surfaceSource, '"task-check-recorded"') &&
    sourceIncludes(surfaceSource, '"project-import-metadata"') &&
    styleSource.includes(".gyro-response-actions .gyro-message-token-count") &&
    // Copy stays visible; it never hides until hover.
    !/\.gyro-message-copy \{\s*opacity: 0;/.test(styleSource) &&
    typeSource.includes("ProviderChatStreamEvent") &&
    typeSource.includes("ProviderResumeCursor") &&
    sourceIncludes(tauriSource, "SessionEventKind::AssistantMessage") &&
    sourceIncludes(tauriSource, "ProviderResumeCursor") &&
    sourceIncludes(tauriSource, "ProviderChatStreamEvent") &&
    sourceIncludes(tauriSource, "extract_provider_activity") &&
    sourceIncludes(tauriSource, "extract_provider_commentary_activity") &&
    sourceIncludes(tauriSource, "provider_activities_for_response") &&
    sourceIncludes(tauriSource, "strip_hidden_control_markers(&text)") &&
    sourceIncludes(tauriSource, "SESSION_TITLE_LATER_TURN_INSTRUCTION") &&
    sourceIncludes(tauriSource, "polished, scannable Markdown") &&
    sourceIncludes(tauriSource, "provider_activity_event_entry") &&
    sourceIncludes(tauriSource, "append_system_events_with_turn_id") &&
    sourceIncludes(tauriSource, 'phase: "activity"') &&
    sourceIncludes(tauriSource, "run_provider_chat_with_retry") &&
    sourceIncludes(tauriSource, "run_provider_chat_once") &&
    sourceIncludes(tauriSource, "TEXT_TRUNCATION_SUFFIX") &&
    sourceIncludes(tauriSource, "value.char_indices().nth(max_chars)") &&
    sourceIncludes(tauriSource, "assistant_text_truncated") &&
    sourceIncludes(
      providerTestsSource,
      "streaming_state_stops_emitting_after_response_cap",
    ) &&
    sourceIncludes(tauriSource, "run_anthropic_claude_chat") &&
    sourceIncludes(tauriSource, "codex_chat_args") &&
    sourceIncludes(tauriSource, "claude_chat_args") &&
    sourceIncludes(tauriSource, "extract_provider_session_id") &&
    coreProviderStreamSource.includes("pub enum ProviderTextChunk") &&
    sourceIncludes(tauriSource, "ProviderTextChunk::Snapshot") &&
    sourceIncludes(tauriSource, "push_assistant_snapshot") &&
    coreProviderStreamSource.includes("extract_provider_text_value") &&
    coreProviderStreamSource.includes('Some("reasoning" | "reasoning_text")') &&
    sourceIncludes(tauriSource, "extract_provider_text_delta") &&
    sourceIncludes(tauriSource, "PROVIDER_CHAT_EVENT") &&
    sourceIncludes(tauriSource, "clear_provider_session_binding") &&
    sourceIncludes(tauriSource, "upsert_provider_session_binding") &&
    sourceIncludes(tauriSource, "validate_chat_message") &&
    sourceIncludes(tauriSource, "async fn run_provider_chat") &&
    // Interactive sends must be tagged as chat for the usage ledger, so an
    // automation can never be counted against the person at the keyboard.
    (/spawn_blocking\(move \|\|\s*\{?\s*(?:turn_timing::run_timed_provider_chat|run_provider_chat_blocking)\((?:app|worker_app),\s*request,\s*UsageOrigin::Chat\)/.test(
      tauriSource,
    ) ||
      (sourceIncludes(
        tauriSource,
        "goal_runner::run(app, request, expected_run)",
      ) &&
        /run_timed_provider_chat_in_lease\(\s*app(?:\.clone\(\))?,\s*request(?:\.clone\(\))?,\s*UsageOrigin::Chat,\s*&lease,?\s*\)/.test(
          readRepoFile("apps/desktop/src-tauri/src/goal_runner.rs"),
        ))) &&
    /run_provider_chat_blocking_in_lease\(app, request, origin, Some\(lease\)\)/.test(
      turnTimingRustSource,
    ) &&
    sourceIncludes(tauriSource, "async fn save_config") &&
    sourceIncludes(tauriSource, "config save worker failed") &&
    sourceIncludes(tauriSource, "async fn create_desktop_session") &&
    sourceIncludes(tauriSource, "create_desktop_session_blocking") &&
    sourceIncludes(tauriSource, "desktop session worker failed") &&
    sourceIncludes(tauriSource, "async fn create_worktree_session") &&
    sourceIncludes(tauriSource, "create_worktree_session_blocking") &&
    sourceIncludes(tauriSource, "worktree session worker failed") &&
    sourceIncludes(tauriSource, "async fn append_user_message") &&
    sourceIncludes(tauriSource, "append_user_message_blocking") &&
    sourceIncludes(tauriSource, "user message worker failed") &&
    sourceIncludes(tauriSource, "async fn set_session_model") &&
    sourceIncludes(tauriSource, "session model worker failed") &&
    sourceIncludes(tauriSource, "async fn rename_session") &&
    sourceIncludes(tauriSource, "session rename worker failed") &&
    sourceIncludes(tauriSource, "extract_session_title_marker") &&
    sourceIncludes(tauriSource, "GYRO_SESSION_TITLE:") &&
    sourceIncludes(tauriSource, "run_streaming_command") &&
    sourceIncludes(tauriSource, "PROVIDER_STREAM_FLUSH_INTERVAL") &&
    sourceIncludes(tauriSource, "StreamingCommandState") &&
    coreExecutionSource.includes("run_command_with_stdin(request, cancellation, None, on_chunk)") &&
    coreExecutionSource.includes('File::open(path).context("open execution input")') &&
    coreExecutionSource.includes("(Some(file), _) => Stdio::from(file)") &&
    coreExecutionSource.includes("_ => Stdio::null()") &&
    coreExecutionSource.includes("finite_stdin_delivers_large_input_and_eof") &&
    sourceIncludes(tauriSource, "sanitize_provider_text_delta") &&
    sourceIncludes(tauriSource, "extract_codex_agent_message_text") &&
    sourceIncludes(coreProviderStreamSource, '"item.completed"') &&
    sourceIncludes(tauriSource, "PROVIDER_CHAT_MAX_RUNTIME_SECS") &&
    sourceIncludes(tauriSource, "PROVIDER_CHAT_INACTIVITY_TIMEOUT_SECS") &&
    // Chat provider CLIs do not kill quiet tools for stdout silence.
    sourceIncludes(tauriSource, "execution.inactivity_timeout = None") &&
    sourceIncludes(tauriSource, "ExecutionTermination::Inactive") &&
    sourceIncludes(tauriSource, "ProviderRunPayload::new") &&
    sourceIncludes(
      tauriSource,
      "Some(chat_message_preview(&request.message))",
    ) &&
    sourceIncludes(tauriSource, "async fn list_sessions") &&
    sourceIncludes(tauriSource, "list_sessions_blocking") &&
    sourceIncludes(tauriSource, "session list worker failed") &&
    sourceIncludes(tauriSource, "async fn delete_session") &&
    sourceIncludes(tauriSource, "delete_session_blocking") &&
    sourceIncludes(tauriSource, "session delete worker failed") &&
    sourceIncludes(tauriSource, "async fn append_plan_event") &&
    sourceIncludes(tauriSource, "append_plan_event_blocking") &&
    sourceIncludes(tauriSource, "plan event worker failed") &&
    sourceIncludes(tauriSource, "async fn append_editor_event") &&
    sourceIncludes(tauriSource, "append_editor_event_blocking") &&
    sourceIncludes(tauriSource, "editor event worker failed") &&
    sourceIncludes(tauriSource, "async fn list_workspace_files") &&
    sourceIncludes(tauriSource, "async fn list_workspace_tree") &&
    sourceIncludes(tauriSource, "list_workspace_tree_blocking") &&
    sourceIncludes(tauriSource, "workspace tree worker failed") &&
    sourceIncludes(tauriSource, "async fn read_workspace_file") &&
    sourceIncludes(tauriSource, "workspace file read worker failed") &&
    sourceIncludes(tauriSource, "async fn read_workspace_file_full") &&
    sourceIncludes(tauriSource, "full workspace file read worker failed") &&
    sourceIncludes(tauriSource, "async fn stat_workspace_file") &&
    sourceIncludes(tauriSource, "workspace file stat worker failed") &&
    sourceIncludes(tauriSource, "async fn write_workspace_file") &&
    sourceIncludes(tauriSource, "workspace file write worker failed") &&
    sourceIncludes(tauriSource, "async fn watch_workspace") &&
    sourceIncludes(tauriSource, "workspace watch worker failed") &&
    sourceIncludes(tauriSource, "async fn create_workspace_file") &&
    sourceIncludes(tauriSource, "workspace file create worker failed") &&
    sourceIncludes(tauriSource, "async fn rename_workspace_path") &&
    sourceIncludes(tauriSource, "workspace path rename worker failed") &&
    sourceIncludes(tauriSource, "async fn delete_workspace_path") &&
    sourceIncludes(tauriSource, "workspace path delete worker failed") &&
    sourceIncludes(tauriSource, "async fn search_workspace") &&
    sourceIncludes(tauriSource, "workspace search worker failed") &&
    sourceIncludes(tauriSource, "async fn git_status") &&
    sourceIncludes(tauriSource, "git status worker failed") &&
    sourceIncludes(tauriSource, "async fn git_diff") &&
    sourceIncludes(tauriSource, "git_diff_blocking") &&
    sourceIncludes(tauriSource, "git diff worker failed") &&
    sourceIncludes(tauriSource, "async fn git_stage") &&
    sourceIncludes(tauriSource, "git_stage_blocking") &&
    sourceIncludes(tauriSource, "git stage worker failed") &&
    sourceIncludes(tauriSource, "async fn git_unstage") &&
    sourceIncludes(tauriSource, "git_unstage_blocking") &&
    sourceIncludes(tauriSource, "git unstage worker failed") &&
    sourceIncludes(tauriSource, "async fn git_discard") &&
    sourceIncludes(tauriSource, "git_discard_blocking") &&
    sourceIncludes(tauriSource, "git discard worker failed") &&
    sourceIncludes(tauriSource, "async fn git_commit") &&
    sourceIncludes(tauriSource, "git_commit_blocking") &&
    sourceIncludes(tauriSource, "git commit worker failed") &&
    languageServerRustSource.includes("async fn lsp_start") &&
    languageServerRustSource.includes("struct LanguageServerManager") &&
    languageServerRustSource.includes("receive_lsp_response") &&
    languageServerRustSource.includes("write_lsp_message") &&
    sourceIncludes(tauriSource, "async fn task_discover") &&
    sourceIncludes(tauriSource, "task discover worker failed") &&
    sourceIncludes(tauriSource, "async fn task_run") &&
    sourceIncludes(tauriSource, "task_run_blocking") &&
    sourceIncludes(tauriSource, "task run worker failed") &&
    sourceIncludes(tauriSource, "async fn test_discover") &&
    sourceIncludes(tauriSource, "test discover worker failed") &&
    sourceIncludes(tauriSource, "async fn test_run") &&
    sourceIncludes(tauriSource, "test_run_blocking") &&
    sourceIncludes(tauriSource, "test run worker failed") &&
    sourceIncludes(tauriSource, "async fn debug_start") &&
    sourceIncludes(tauriSource, "struct DebugAdapterManager") &&
    sourceIncludes(tauriSource, "impl DebugAdapterManager") &&
    sourceIncludes(
      tauriSource,
      "fn start(&self, request: DebugStartRequest)",
    ) &&
    sourceIncludes(tauriSource, "manager.start(request).map_err(to_string)") &&
    sourceIncludes(tauriSource, "receive_dap_response") &&
    sourceIncludes(tauriSource, "handle_dap_adapter_request") &&
    sourceIncludes(tauriSource, "redact_json_strings") &&
    sourceIncludes(tauriSource, "async fn check_provider_health") &&
    sourceIncludes(tauriSource, "check_provider_health_blocking") &&
    sourceIncludes(tauriSource, "provider health worker failed") &&
    sourceIncludes(tauriSource, "async fn check_provider_auth") &&
    sourceIncludes(tauriSource, "provider auth worker failed") &&
    coreSessionsSource.includes("MAX_SESSION_EVENT_MESSAGE_CHARS") &&
    coreSessionsSource.includes("MAX_SESSION_EVENTS_READ") &&
    coreSessionsSource.includes("read_recent_events") &&
    coreSessionsSource.includes("fn read_recent_event_tail(") &&
    sourceIncludes(tauriSource, "MAX_DESKTOP_SESSION_EVENTS_READ") &&
    sourceIncludes(tauriSource, "async fn read_session_events") &&
    sourceIncludes(tauriSource, "read_session_events_blocking") &&
    sourceIncludes(tauriSource, "session event read worker failed") &&
    coreSessionsSource.includes("ProviderSessionBinding") &&
    coreSessionsSource.includes("provider_session_bindings") &&
    coreSessionsSource.includes("get_provider_session_binding") &&
    coreHarnessSource.includes("MAX_HARNESS_RESUME_CURSOR_BYTES") &&
    coreHarnessSource.includes("validate_provider_resume_cursor_value") &&
    coreSessionsSource.includes("session_events_path") &&
    coreSessionsSource.includes(
      "set provider_id = ?1, provider_label = ?2, model_id = ?3, model_label = ?4",
    ) &&
    !coreSessionsSource.includes("model_label = ?4, updated_at") &&
    coreSessionsSource.includes(
      "update sessions set title = ?1 where id = ?2",
    ) &&
    !coreSessionsSource.includes(
      "update sessions set title = ?1, updated_at",
    ) &&
    !sourceIncludes(tauriSource, '"userMessage": request.message.as_str()') &&
    sourceIncludes(tauriSource, "codex") &&
    sourceIncludes(tauriSource, "exec") &&
    sourceIncludes(tauriSource, "claude") &&
    sourceIncludes(tauriSource, "stream-json") &&
    !sourceIncludes(appSource, "I can keep this local. Connect a provider") &&
    !sourceIncludes(appSource, "shouldPreviewToolActivity"),
  "First send should create an optimistic thread, call the real provider runner, and persist assistant responses instead of fake previews.",
);
expect(
  appSource.includes('"New chat"') &&
    appSource.includes("normalizeSessionTitleInput") &&
    !appSource.includes(
      "void updateSessionTitle(targetSessionId, provisionalTitle",
    ) &&
    tauriSource.includes("begin_session_title") &&
    tauriSource.includes("pending_session_title") &&
    tauriSource.includes("apply_session_title") &&
    tauriSource.includes("session_title_stream::repair_missing") &&
    styleSource.includes(".gyro-session-row.is-active .gyro-session-actions") &&
    styleSource.includes(
      ".gyro-session-row.is-active .gyro-sidebar-thread-main",
    ) &&
    surfaceSource.includes('aria-label="Chat options"') &&
    surfaceSource.includes("<MoreHorizontal size={15} />") &&
    // The row menu is the shared Menu primitive; Rename is one of its items.
    /<Menu\.Item\s+icon=\{<Edit3[^>]*\/>\}\s+onClick=\{onRename\}\s*>\s*Rename/.test(
      surfaceSource,
    ),
  "Chat sessions should get first-turn titles and expose rename from the active row three-dot menu.",
);
expect(
  appSource.includes("sendingSessionIds={sendingSessionIds}") &&
    appSource.includes(
      "(value) => setEventsForSession(streamEvent.sessionId, value)",
    ) &&
    surfaceSource.includes("sendingSessionIds.includes(session.id)") &&
    surfaceSource.includes("aria-label={") &&
    surfaceSource.includes('"Chat working"') &&
    surfaceSource.includes("is-working") &&
    surfaceSource.includes("gyro-session-time") &&
    styleSource.includes(".gyro-session-time.is-working svg") &&
    styleSource.includes("gyro-chat-activity-spin 1.3s steps(26, end) infinite"),
  "Background chats should keep session-scoped updates and show a rotating sidebar activity indicator.",
);
expect(
  appSource.includes("unreadCompletedSessionIds") &&
    appSource.includes('latestMenuBarOutcome.kind === "chat"') &&
    appSource.includes("useUnreadCompletedChats(sessionEventsById)") &&
    appSource.includes(
      "markUnreadCompletedChatIfNeeded(latestMenuBarOutcome.targetId",
    ) &&
    appSource.includes('activeWorkspaceLayoutRef.current === "thread"') &&
    appSource.includes("outcomeId: latestMenuBarOutcome.id") &&
    appSource.includes("acknowledgeFinishedChat(sessionId);") &&
    appSource.includes("completedSessionIds={unreadCompletedSessionIds}") &&
    surfaceSource.includes("isUnreadComplete") &&
    surfaceSource.includes('"Chat completed, unread"') &&
    surfaceSource.includes('className="gyro-session-complete-dot"') &&
    styleSource.includes(".gyro-session-time.is-complete") &&
    styleSource.includes(".gyro-session-complete-dot") &&
    styleSource.includes("background: var(--gyro-update-blue)"),
  "Completed background chats should replace the working icon with a blue unread dot that clears when the chat is opened or focused in Grid.",
);
expect(
  typeSource.includes("providerId?: ProviderId") &&
    typeSource.includes("modelId?: string") &&
    surfaceSource.includes("providerIdForSession") &&
    surfaceSource.includes("gyro-sidebar-model-logo") &&
    surfaceSource.includes("<ProviderLogo providerId={sessionProviderId} />") &&
    styleSource.includes(".gyro-sidebar-thread-main.has-model-logo") &&
    appSource.includes("selectedSessionModelFromConfig") &&
    appSource.includes("saveSessionModel") &&
    appSource.includes('invoke<Session>("set_session_model"') &&
    appSource.includes("activeSession.modelId") &&
    coreSessionsSource.includes("provider_id text") &&
    coreSessionsSource.includes("model_id text") &&
    coreSessionsSource.includes("update_session_model") &&
    tauriSource.includes("fn set_session_model") &&
    tauriSource.includes("provider_id: Option<String>") &&
    tauriSource.includes("model_id: Option<String>"),
  "Chats should persist and restore their selected provider/model locally until deleted.",
);
expect(
  styleSource.includes("--gyro-provider-openai-logo: #fff") &&
    styleSource.includes("--gyro-provider-openai-logo: #000") &&
    cssRules(styleSource, ".gyro-provider-logo.is-openai").some((rule) =>
      rule.includes("color: var(--gyro-provider-openai-logo)"),
    ) &&
    styleSource.includes(
      ".gyro-composer-menu-item.is-provider:disabled .gyro-provider-logo.is-openai",
    ),
  "OpenAI marks should remain monochrome: white in dark mode and black in light mode.",
);
expect(
  providerCatalog.every((provider) => provider.enabled === false),
  "Fallback provider configs should not start enabled before setup.",
);
expect(
  !surfaceSource.includes("mock-polish") &&
    !surfaceSource.includes("mock-shell") &&
    surfaceSource.includes('aria-label="No terminal panes"') &&
    surfaceSource.includes('"gyro-terminal-workspace"') &&
    surfaceSource.includes('"is-empty"') &&
    surfaceSource.includes("gyro-terminal-toolbar is-empty") &&
    surfaceSource.includes("onAddTerminalPane?.(launchOptions)") &&
    surfaceSource.includes('className="gyro-terminal-agent-button"') &&
    surfaceSource.includes('aria-label="Terminals"') &&
    surfaceSource.includes("gyro-companion-launcher gyro-terminal-launcher") &&
    surfaceSource.includes('aria-label="Start a CLI"') &&
    surfaceSource.includes(
      'onShowToolLauncher ? "Add drawer tab" : "New terminal"',
    ) &&
    styleSource.includes(
      ".gyro-terminal-workspace.is-empty .gyro-terminal-empty",
    ) &&
    styleSource.includes(".gyro-terminal-launcher") &&
    surfaceSource.includes("<Plus size={14} />"),
  "CLI empty state should orient users and keep launch controls available.",
);
expect(
  surfaceSource.includes("const canStopActivePane =") &&
    surfaceSource.includes('label: "Split terminal"') &&
    surfaceSource.includes('label: "Stop active terminal"') &&
    surfaceSource.includes("icon: Command") &&
    surfaceSource.includes("icon: Columns2") &&
    surfaceSource.includes("icon: Square"),
  "CLI overflow actions should preserve commands, splitting, and stopping a live terminal.",
);
expect(
  styleSource.includes(
    ".gyro-workspace-tool-panel.is-primary .gyro-terminal-grid",
  ) &&
    styleSource.includes("grid-template-columns: repeat(2, minmax(0, 1fr))") &&
    styleSource.includes("overflow-x: hidden") &&
    styleSource.includes("overflow-y: auto") &&
    styleSource.includes(
      ".gyro-terminal-pane:nth-child(odd):last-child:not(",
    ) &&
    styleSource.includes(
      '.gyro-terminal-grid:not(:has(> .gyro-terminal-pane[data-layout="wide"]))',
    ) &&
    styleSource.includes("grid-column: 1 / -1"),
  "Odd primary terminal counts should expand the final pane across the full row.",
);
expect(
  typeSource.includes(
    'export type TerminalPaneLayout = "auto" | "wide" | "compact"',
  ) &&
    reducerSource.includes('case "set-terminal-pane-layout"') &&
    appSource.includes('type: "set-terminal-pane-layout"') &&
    surfaceSource.includes("Expand row") &&
    surfaceSource.includes("Fit to grid") &&
    surfaceSource.includes("Move first") &&
    surfaceSource.includes("Move last") &&
    surfaceSource.includes('data-layout={pane.layout ?? "auto"}') &&
    styleSource.includes('.gyro-terminal-pane[data-layout="wide"]') &&
    styleSource.includes('.gyro-terminal-pane[data-layout="compact"]'),
  "Terminal panes should support persisted structural layout and movement actions.",
);
expect(
  !surfaceSource.includes("gyro-sidebar-terminal-row") &&
    surfaceSource.includes("gyro-terminal-pane-close") &&
    surfaceSource.includes("onCloseTerminalPane?.(pane.id)") &&
    appSource.includes("onCloseTerminalPane={requestCloseTerminalPane}") &&
    styleSource.includes(
      ".gyro-terminal-pane.is-active .gyro-terminal-pane-close",
    ),
  "Terminal panes should expose close controls in the grid without appearing in chat project lists.",
);
expect(
  surfaceSource.includes("TerminalTerminateConfirmOverlay") &&
    surfaceSource.includes("Terminate terminal?") &&
    readRepoFile("packages/ui/src/workbench-confirmation.tsx").includes('role="alertdialog"') &&
    appSource.includes('pane.status === "running"') &&
    appSource.includes('pane.status === "waiting"') &&
    appSource.includes("terminalTerminateCandidate") &&
    styleSource.includes(".gyro-workbench-confirmation"),
  "Running terminal panes should confirm before their PTY is terminated.",
);
expect(
  appSource.includes('pane.profileId === "shell"') &&
    appSource.includes("profileId: profile.id") &&
    appSource.includes(
      "snapshot.profileId ?? inferredTerminalProfileId(snapshot)",
    ) &&
    appSource.includes("restored snapshot; restart to reconnect") &&
    appSource.includes("terminalPaneProcessIsMissing(error)") &&
    appSource.includes('"terminal_pane_has_foreground_job"') &&
    tauriSource.includes("profile_id: process.request.profile_id.clone()") &&
    tauriSource.includes("fn has_foreground_job") &&
    tauriSource.includes("terminal_pane_has_foreground_job"),
  "Idle shells should preserve their profile identity and close directly while foreground jobs remain protected.",
);
// A chat's model terminal is a focus, not a place. Selecting it whenever the
// chat owned one moved the terminal out from under a run or test the user had
// just started, and listed chat-owned processes in the strip they manage.
const devTaskSource = appSource.slice(
  appSource.indexOf("const launchIdeDevTask = useCallback("),
  appSource.indexOf("const runIdeTask = useCallback("),
);
expect(
  devTaskSource.includes('type: "select-terminal-pane"') &&
    !appSource.includes(
      "workbench.selectedTerminalPaneId !== modelTerminal.id",
    ) &&
    /if \(shouldFollow\) \{[\s\S]{0,200}?type: "select-terminal-pane",[\s\S]{0,200}?type: "open-tool-panel", tab: "terminal"/.test(
      appSource,
    ) &&
    surfaceSource.includes(
      "listedTerminalPanes(terminalPanes, selectedTerminalPaneId)",
    ),
  "Running a task must select the terminal that runs it; a model terminal may only be revealed by Follow and never crowds the user's terminal strip.",
);
expect(
  typeSource.includes(
    'export type TerminalPaneAttention = "waiting" | "failed"',
  ) &&
    typeSource.includes("workingDirectory?: string") &&
    typeSource.includes("statsPartial: boolean") &&
    reducerSource.includes('case "set-terminal-pane-attention"') &&
    surfaceSource.includes("TerminalDiffControl") &&
    surfaceSource.includes("gyro-terminal-diff-popover") &&
    surfaceSource.includes("Review in Workspace") &&
    surfaceSource.includes('label: "Review changes"') &&
    surfaceSource.includes('aria-label="CLI sessions"') &&
    surfaceSource.includes("pane.attention") &&
    styleSource.includes(".gyro-terminal-awareness") &&
    styleSource.includes(".gyro-terminal-diff-stats") &&
    styleSource.includes(".gyro-terminal-pane.needs-waiting") &&
    appSource.includes("terminalSourceControlByPane") &&
    appSource.includes("terminalSourceControlRequestRef") &&
    appSource.includes("openSourceControlDiffForRoot") &&
    liveTerminalPaneSource.includes("terminal.onBell") &&
    tauriSource.includes("apply_git_diff_stats") &&
    tauriSource.includes("git_line_counts::untracked_lines"),
  "CLI should keep changes accessible in the menu and terminal attention visible in its contextual sidebar.",
);
expect(
  appSource.includes("sessionEventsRequestRef") &&
    appSource.includes(
      "sessionEventsRequestRef.current[sessionId] === requestId",
    ) &&
    /optimisticEvents\?\.length|optimisticEvents && optimisticEvents.length > 0/.test(
      appSource,
    ) &&
    appSource.includes("workspaceSearchRequestRef") &&
    appSource.includes("workspaceTreeRequestRef") &&
    appSource.includes("ideSourceControlRootRef.current === root") &&
    appSource.includes("ideServicesRequestRef") &&
    appSource.includes("if (cancelled)") &&
    reducerSource.includes(
      "existingPane.workingDirectory === nextWorkingDirectory",
    ),
  "Chat, CLI, and Workspace async refreshes should reject stale results and preserve current state on transient failures.",
);
expect(
  appSource.includes("TerminalPaneSnapshot[]") &&
    appSource.includes("TerminalPaneSnapshot") &&
    appSource.includes("LiveTerminalPaneBody") &&
    appSource.includes("launchCliPreset") &&
    appSource.includes("launchTerminalPane") &&
    appSource.includes("@xterm/xterm") &&
    liveTerminalPaneSource.includes("@xterm/addon-fit") &&
    appSource.includes("selectedTerminalPaneIdRef") &&
    appSource.includes(
      "const terminalPanePollKey = liveTerminalPaneIds.join",
    ) &&
    appSource.includes("return watchTerminalOutput(") &&
    terminalOutputUpdatesSource.includes("gyro://terminal-output-changed") &&
    sourceIncludes(tauriSource, 'emit_to("main", "gyro://terminal-output-changed"') &&
    sourceIncludes(tauriSource, "publish_terminal_updates(app.handle().clone())") &&
    terminalOutputUpdatesSource.includes("RECONCILE_INTERVAL_MS") &&
    terminalOutputUpdatesSource.includes('document.addEventListener("visibilitychange"') &&
    appSource.includes("selectedPaneId === snapshot.paneId") &&
    appSource.includes("knownOutputRevision") &&
    appSource.includes("terminalOutputRevisionRef") &&
    appSource.includes("terminalReadInFlightRef") &&
    appSource.includes("restore_terminal_panes") &&
    appSource.includes("write_terminal_input") &&
    appSource.includes("resize_terminal_pane") &&
    tauriSource.includes(
      "#[derive(Clone, Default)]\npub(crate) struct TerminalProcessManager",
    ) &&
    tauriSource.includes("async fn create_terminal_pane") &&
    tauriSource.includes("terminal create worker failed") &&
    tauriSource.includes("async fn write_terminal_input") &&
    tauriSource.includes("terminal input worker failed") &&
    tauriSource.includes("async fn read_terminal_output") &&
    tauriSource.includes("known_output_revision") &&
    tauriSource.includes("output_revision") &&
    tauriSource.includes("snapshot_terminal_output") &&
    tauriSource.includes("has_foreground_job") &&
    tauriSource.includes("terminal read worker failed") &&
    tauriSource.includes("async fn resize_terminal_pane") &&
    tauriSource.includes("terminal resize worker failed") &&
    tauriSource.includes("async fn stop_terminal_pane") &&
    tauriSource.includes("terminal stop worker failed") &&
    tauriSource.includes("async fn restart_terminal_pane") &&
    tauriSource.includes("terminal restart worker failed") &&
    tauriSource.includes("async fn restore_terminal_panes") &&
    tauriSource.includes("terminal restore worker failed") &&
    surfaceSource.includes("renderTerminalPaneBody") &&
    surfaceSource.includes("gyro-terminal-drag-handle") &&
    reducerSource.includes("upsert-restored-terminal-pane") &&
    reducerSource.includes("existingPane.command === nextCommand"),
  "Terminal restore and stdin wiring are missing.",
);
expect(
  appSource.includes("initialTerminalRestoreModeRef") &&
    appSource.includes(
      "terminalPaneFromSnapshot(\n              snapshot,\n              initialTerminalRestoreModeRef.current",
    ) &&
    !appSource.includes("}, [syncTerminalSnapshot, workbench.workspaceMode]"),
  "Changing Work locally or Use worktree should not rerun passive terminal restore.",
);
expect(
  typeSource.includes("type CliLaunchPreset") &&
    reducerSource.includes("set-cli-launch-preset") &&
    surfaceSource.includes("onLaunchCliPreset?.(launchOptions)") &&
    surfaceSource.includes("CliLaunchPresetEditor") &&
    surfaceSource.includes("Launch preset") &&
    styleSource.includes(".gyro-cli-launch-preset") &&
    styleSource.includes(".gyro-terminal-preset-button"),
  "CLI preferred launcher UI and state wiring are missing.",
);
const spawnTerminalSource = tauriSource.slice(
  tauriSource.indexOf("fn spawn_terminal_process"),
  tauriSource.indexOf("fn resolve_terminal_cwd"),
);
expect(
  tauriSource.includes("portable_pty") &&
    tauriSource.includes("native_pty_system") &&
    tauriSource.includes("PtySize") &&
    tauriSource.includes('"TERM", "xterm-256color"') &&
    tauriSource.includes('"COLORTERM", "truecolor"') &&
    tauriSource.includes('"TERM_PROGRAM", "Gyro"') &&
    tauriSource.includes('env_remove("NO_COLOR")') &&
    tauriSource.includes('env_remove("CLICOLOR_FORCE")') &&
    tauriSource.includes('env_remove("FORCE_COLOR")') &&
    tauriSource.includes("terminal_command_path") &&
    !spawnTerminalSource.includes("Stdio::piped"),
  "Desktop terminal backend should use PTYs instead of piped stdio.",
);
expect(
  appSource.includes("startInHome: !folderPath") &&
    /directory: true,[\s\S]{0,100}?multiple: false,[\s\S]{0,100}?title: "Open terminal in folder"/.test(
      appSource,
    ) &&
    appSource.includes(
      "(template ? selectedPane?.projectPath : undefined) ??",
    ) &&
    !appSource.includes(
      "selectedPane?.projectPath ??\n        workspaceActionRoot ??\n        savedProjects[0]?.path",
    ) &&
    tauriSource.includes(
      'request.working_directory.as_deref() == Some("Home")',
    ) &&
    tauriSource.includes("return Ok(Some(user_home_directory()?));"),
  "Standalone terminals should default home and allow explicit folder selection.",
);
expect(
  liveTerminalPaneSource.includes(
    "Previous output · process is no longer running",
  ) &&
    liveTerminalPaneSource.includes("Start again") &&
    liveTerminalPaneSource.includes("macOptionIsMeta") &&
    liveTerminalPaneSource.includes("rightClickSelectsWord") &&
    appSource.includes(
      "startingOutput: `Reconnecting ${profile.displayName}",
    ) &&
    /reveal: false,\n        \}\);/.test(appSource) &&
    surfaceSource.includes('if (activePaneStatus !== "restored") return') &&
    styleSource.includes(
      ".gyro-xterm-host .xterm-helpers {\n  overflow: visible !important;",
    ),
  "Live terminal panes should expose real-terminal behavior and a restored-pane reconnect path.",
);
expect(
  typeSource.includes("GyroAccountSession") &&
    typeSource.includes("GyroAccountStatus") &&
    typeSource.includes("GyroAccountOidcConfig") &&
    reducerSource.includes('"account"') &&
    appSource.includes("<SettingsSurface") &&
    !appSource.includes("<ProvidersSurface") &&
    !appSource.includes("GyroAccountGate") &&
    !appSource.includes("gyro-account-gate") &&
    !appSource.includes("Use Gyro on this Mac") &&
    !appSource.includes("if (!accountSession.signedIn)") &&
    !appSource.includes("External Claude/OpenAI logins") &&
    !appSource.includes('className="gyro-account-provider"') &&
    !styleSource.includes(".gyro-account-gate") &&
    !styleSource.includes(".gyro-account-panel") &&
    !styleSource.includes(".gyro-account-provider") &&
    tauriSource.includes("get_account_session") &&
    tauriSource.includes("start_account_login") &&
    tauriSource.includes("refresh_account_session") &&
    tauriSource.includes("logout_account"),
  "First-install access gate removal or native account compatibility is missing.",
);
expect(
  readRepoFile("crates/gyro-core/src/account.rs").includes(
    "is_local_device_access",
  ) &&
    readRepoFile("crates/gyro-core/src/account.rs").includes(
      "local-device://gyro",
    ),
  "Local device Gyro access path is missing.",
);
expect(
  surfaceSource.includes("gyro-sidebar-windowbar") &&
    surfaceSource.includes("gyro-sidebar-persistent-header") &&
    styleSource.includes(
      ".gyro-sidebar-persistent-header > .gyro-sidebar-windowbar:not(.is-settings)",
    ) &&
    styleSource.includes("margin-bottom: 4px") &&
    styleSource.includes(".gyro-sidebar-persistent-header") &&
    surfaceSource.includes('aria-label="Window navigation"') &&
    surfaceSource.includes('aria-label="Hide sidebar"') &&
    surfaceSource.includes('aria-label="Show sidebar"') &&
    surfaceSource.includes("isSidebarHidden") &&
    surfaceSource.includes("gyro-sidebar-restore-button") &&
    surfaceSource.includes("gyro-sidebar-titlebar-drag-region") &&
    surfaceSource.includes("gyro-main-titlebar-drag-region") &&
    surfaceSource.includes("gyro-chat-empty-drag-region") &&
    surfaceSource.includes('className="gyro-topbar" data-tauri-drag-region') &&
    surfaceSource.includes(
      'className="gyro-chat-utility-bar" data-tauri-drag-region',
    ) &&
    surfaceSource.includes("data-tauri-drag-region") &&
    !surfaceSource.includes("gyro-sidebar-traffic-lights") &&
    !styleSource.includes(
      ".gyro-app-shell:has(.gyro-workspace-route.is-code) .gyro-sidebar {",
    ) &&
    !styleSource.includes(
      ".gyro-app-shell:has(.gyro-workspace-route.is-code) .gyro-sidebar-mode-group",
    ) &&
    tauriConfigSource.includes('"titleBarStyle": "Overlay"') &&
    tauriConfigSource.includes('"hiddenTitle": true') &&
    tauriConfigSource.includes('"trafficLightPosition"') &&
    (() => {
      // Every copy of the native traffic-light geometry must agree: the Rust
      // constant the app applies, the packaged config, and the CSS tokens the
      // title bar and its screenshot fixture read.
      const rustChrome = readRepoFile(
        "apps/desktop/src-tauri/src/window_controls.rs",
      );
      const rustNumber = (name) => {
        const declaration = rustChrome
          .split("\n")
          .find((line) => line.includes(`${name}: f64`));
        return Number.parseFloat((declaration ?? "").split("=")[1] ?? "");
      };
      const nativeX = rustNumber("MAIN_TRAFFIC_LIGHT_X");
      const nativeY = rustNumber("MAIN_TRAFFIC_LIGHT_Y");
      const tokensCss = readRepoFile("packages/ui/src/styles-foundation.css");
      const barCss = readRepoFile("packages/ui/src/styles.css");
      const conf = tauriConfig.app.windows[0].trafficLightPosition;
      return (
        Number.isFinite(nativeX) &&
        Number.isFinite(nativeY) &&
        conf.x === nativeX &&
        conf.y === nativeY &&
        tokensCss.includes(`--gyro-traffic-light-inset-x: ${nativeX}px`) &&
        tokensCss.includes(`--gyro-traffic-light-inset-y: ${nativeY}px`) &&
        barCss
          .replace(/\s+/g, "")
          .includes(
            "calc(var(--gyro-traffic-light-inset-y)+(var(--gyro-traffic-light-size)/2)-14px)",
          )
      );
    })() &&
    desktopRustSource.includes("apply_macos_traffic_light_position") &&
    readRepoFile("apps/desktop/src-tauri/src/window_controls.rs").includes(
      "inset_macos_traffic_lights",
    ) &&
    readRepoFile("apps/desktop/src-tauri/src/window_controls.rs").includes(
      "standardWindowButton",
    ) &&
    readRepoFile("apps/desktop/src-tauri/src/window_controls.rs").includes(
      "MAIN_TRAFFIC_LIGHT_X",
    ) &&
    readRepoFile("apps/desktop/src-tauri/src/window_controls.rs").includes(
      "MAIN_TRAFFIC_LIGHT_Y",
    ) &&
    desktopRustSource.includes("apply_macos_native_window_controls(&window)") &&
    desktopRustSource.includes("apply_macos_traffic_light_position(&main)") &&
    readRepoFile("apps/desktop/src-tauri/src/session_browser.rs").includes(
      "window_controls::apply_macos_traffic_light_position(&main)",
    ) &&
    surfaceSource.includes("New Chat") &&
    surfaceSource.includes('label="Primary surfaces"') &&
    surfaceSource.includes("function restingSidebarWidth()") &&
    surfaceSource.includes("ideSidebarMinimumWidth * 2") &&
    surfaceSource.includes('aria-label="Resize Workspace sidebar"') &&
    surfaceSource.includes('role="separator"') &&
    surfaceSource.includes("onDoubleClick") &&
    surfaceSource.includes("resizeIdeSidebarWithKeyboard") &&
    surfaceSource.includes("syncIdeSidebarBreakpoint") &&
    surfaceSource.includes('window.addEventListener("resize"') &&
    surfaceSource.includes("isIdeSidebarCustomized") &&
    surfaceSource.includes("requestAnimationFrame") &&
    surfaceSource.includes("appShellRef.current?.style.setProperty") &&
    styleSource.includes(".gyro-ide-sidebar-resizer") &&
    styleSource.includes(
      "grid-template-columns var(--gyro-motion-slow)",
    ) &&
    styleSource.includes("will-change: grid-template-columns") &&
    surfaceSource.includes('label="Sessions"') &&
    surfaceSource.includes('label="Workspace"') &&
    !surfaceSource.includes('label="IDE"') &&
    readRepoFile("packages/ui/src/workspace-sidebar.tsx").indexOf(
      "<PrimarySurfaceSwitch",
    ) <
      readRepoFile("packages/ui/src/workspace-sidebar.tsx").indexOf(
        'className="gyro-sidebar-actions gyro-sidebar-quick-actions"',
      ) &&
    readRepoFile("packages/ui/src/workspace-sidebar.tsx").includes(
      'className={`gyro-sidebar-action gyro-sidebar-artifacts-entry${activeDestination === "artifacts" ? " is-active" : ""}`}',
    ) &&
    readRepoFile("packages/ui/src/workspace-sidebar.tsx").includes(
      "<Shapes size={15} />",
    ) &&
    readRepoFile("packages/ui/src/workspace-sidebar.tsx").includes(
      "<span>Artifacts</span>",
    ) &&
    surfaceSource.includes("<Shapes size={18} />") &&
    surfaceSource.includes('label="Artifacts"') &&
    surfaceSource.includes("onOpenArtifacts={onOpenWorkspaceArtifacts}") &&
    readRepoFile("packages/ui/src/workspace-sidebar.tsx").includes('onSelectDestination("artifacts")') &&
    surfaceSource.includes("gyro-sidebar-project-chat-list") &&
    surfaceSource.includes("gyro-sidebar-small-title") &&
    surfaceSource.includes("collapsedProjectIds") &&
    surfaceSource.includes("projectVisibleCounts") &&
    surfaceSource.includes("sidebarProjectGroups") &&
    !surfaceSource.includes("if (groups.size === 0)") &&
    surfaceSource.includes("showMoreProjectSessions") &&
    surfaceSource.includes("aria-expanded={isCollapsed") &&
    styleSource.includes(".gyro-sidebar-collapse-icon") &&
    styleSource.includes(".gyro-sidebar-more-button") &&
    surfaceSource.includes("projectSidebarName") &&
    surfaceSource.includes("SessionSidebarRow") &&
    !surfaceSource.includes("localCliPanes") &&
    surfaceSource.includes("Create Chat or CLI session") &&
    !surfaceSource.includes("meta={String(commandProfiles.length)}") &&
    !surfaceSource.includes("visibleCommandProfiles") &&
    surfaceSource.includes('title="Explorer"') &&
    surfaceSource.includes('className="gyro-editor-statusbar-panel-toggle"') &&
    appSource.includes("onTogglePanel={toggleChatToolPanel}") &&
    !surfaceSource.includes('className="gyro-ide-panel-shortcuts"') &&
    surfaceSource.includes("headerActions={") &&
    styleSource.includes(".gyro-sidebar-section-heading") &&
    styleSource.includes(".gyro-ide-panel-shortcuts") &&
    !surfaceSource.includes("Run terminal") &&
    !surfaceSource.includes("Split pane") &&
    !surfaceSource.includes("Command search") &&
    surfaceSource.includes("Diff review") &&
    surfaceSource.includes("Browser preview") &&
    !surfaceSource.includes('title="Chats"') &&
    !surfaceSource.includes("primarySidebarActionForLayout") &&
    !surfaceSource.includes('<SidebarSection title="Layouts">'),
  "The shared shell should expose Sessions and Workspace while preserving Chat, CLI, and Workspace-specific content.",
);

expect(
  surfaceSource.includes("onAddTerminalPane?.(launchOptions)") &&
    surfaceSource.includes("function TerminalActionsMenu") &&
    surfaceSource.includes("onRunCommandProfile(profile.id, launchOptions)") &&
    surfaceSource.includes(
      'onShowToolLauncher ? "Add drawer tab" : "New terminal"',
    ) &&
    surfaceSource.includes("cliProfileShortLabel") &&
    !surfaceSource.includes(
      'className="gyro-agent-launcher-heading">Start a terminal',
    ) &&
    surfaceSource.includes("Not connected") &&
    surfaceSource.includes("New Terminal") &&
    surfaceSource.includes("Start Codex CLI") &&
    surfaceSource.includes("Start Claude Code") &&
    surfaceSource.includes("Set CLI launch preset") &&
    surfaceSource.includes("Refresh output") &&
    surfaceSource.includes("Close pane") &&
    !surfaceSource.includes('aria-label="Run selected command profile"') &&
    !surfaceSource.includes('className="gyro-terminal-add"') &&
    appSource.includes("const runCommandProfile = useCallback") &&
    appSource.includes("setActiveProfileId(profileId)") &&
    appSource.includes(
      "void launchTerminalPane({ profile, reveal: options?.reveal, select: true })",
    ) &&
    appSource.includes("onRunCommandProfile={runCommandProfile}") &&
    appSource.includes('case "configure-cli-launcher"') &&
    styleSource.includes(".gyro-agent-launcher-menu") &&
    styleSource.includes(".gyro-terminal-agent-button") &&
    surfaceSource.includes('aria-label="Terminal actions"'),
  "CLI launcher should add command profiles in new panes while Sessions keeps its contextual sidebar.",
);

expect(
  !surfaceSource.includes('aria-label="Open a companion tool"') &&
    !surfaceSource.includes(
      '<span className="gyro-chat-surface-button-label">Tools</span>',
    ) &&
    !surfaceSource.includes(
      '<span className="gyro-chat-surface-button-label">Panel</span>',
    ) &&
    surfaceSource.includes('aria-label="Show companion"') &&
    surfaceSource.includes('aria-label="Add companion tab"'),
  "The chat header controls should remain icon-only; the companion itself owns the tool launcher.",
);

expect(
  /One companion toggle on the window's right[\s\S]{0,700}\.gyro-titlebar-pane\b(?!\.is-current)[\s\S]{0,280}button\[aria-label="Show companion"\]/.test(
    styleSource,
  ) && !styleSource.includes("unfocused split panes"),
  "Every split pane hides its own companion toggle; the window keeps the one on the right.",
);

expect(
  surfaceSource.includes("onToggleDock={onReopenCompanionDock}") &&
    surfaceSource.includes("showOverflow={false}") &&
    surfaceSource.includes("showEnvironment") &&
    surfaceSource.includes("showToolPanel") &&
    surfaceSource.includes('aria-label="Environment"') &&
    surfaceSource.includes('aria-label="Toggle bottom drawer"') &&
    surfaceSource.includes("!isDockOpen && onToggleDock") &&
    cssRules(
      styleSource,
      ".gyro-sidebar-persistent-header > .gyro-sidebar-windowbar:not(.is-settings)",
    ).some((rule) => rule.includes("border-bottom-color: transparent")) &&
    cssRules(styleSource, ".gyro-chat-thread-topbar").some((rule) =>
      rule.includes("border-bottom-color: var(--gyro-border-soft)"),
    ) &&
    cssRules(
      styleSource,
      ":root[data-theme]\n  .gyro-app-shell.is-thread-layout\n  .gyro-chat-surface\n  > .gyro-chat-thread-topbar",
    ).some(
      (rule) =>
        rule.includes("background: transparent") &&
        rule.includes("border-bottom-color: transparent") &&
        rule.includes("box-shadow: none"),
    ) &&
    styleSource.includes(
      ".gyro-app-shell:has(.gyro-chat-surface.is-thread)\n  .gyro-sidebar-persistent-header",
    ),
  "Session headers should expose the companion on drafts and blend into the transcript without a divider.",
);

expect(
  /(?:^|\n)\.gyro-chat-thread-topbar \{\n  background: var\(--gyro-pane\);/.test(
    styleSource,
  ) &&
    /(?:^|\n):root\[data-theme="dark"\] \.gyro-chat-thread-topbar \{\n  background: var\(--gyro-app\);/.test(
      styleSource,
    ) &&
    /gyro-chat-thread-topbar,[\s\S]{0,240}gyro-chat-thread-canvas,[\s\S]{0,240}gyro-chat-transcript \{\n  background: var\(--gyro-pane\);/.test(
      chatDesignSource,
    ) &&
    /data-theme="dark"[\s\S]{0,160}gyro-chat-thread-topbar,[\s\S]{0,500}background: var\(--gyro-app\);/.test(
      chatDesignSource,
    ) &&
    // The composer card is the only solid surface. The dock stays clear.
    /gyro-chat-composer-dock \{\n  background: transparent;/.test(
      chatDesignSource,
    ),
  "Embedded chat headers should use the theme canvas and the composer dock should stay clear.",
);

// Run-header pseudo-elements are checked in the rendered chat contract.


expect(
  surfaceSource.includes('"has-environment-popover"') &&
    cssRules(styleSource, ".gyro-chat-environment-popover").some(
      (rule) => rule.includes("position: absolute") && rule.includes("z-index: 100"),
    ) &&
    !styleSource.includes("--gyro-environment-popover-gutter") &&
    cssRules(
      styleSource,
      ".gyro-chat-surface.is-thread.has-environment-popover:not(.has-companion, .is-tiled)",
    ).some((rule) => rule.includes("grid-template-columns:") && rule.includes("column-gap:")) &&
    !styleSource.includes(
      ".gyro-sidebar-ai-chat\n  .gyro-chat-surface.is-thread.has-environment-popover",
    ),
  "The Environment panel should reserve space beside a single chat, overlay split panes, and add no sidebar strip.",
);

expect(
  appSource.includes("openUrl") &&
    appSource.includes("revealItemInDir") &&
    appSource.includes("openBrowserPreviewExternal") &&
    appSource.includes("invoke<BrowserPreviewCapture>(") &&
    appSource.includes('"capture_browser_preview"') &&
    appSource.includes("browser-capture-success") &&
    surfaceSource.includes('title="Browser preview"') &&
    surfaceSource.includes('aria-label="Capture browser screenshot"') &&
    surfaceSource.includes("isLoopbackBrowserPreviewUrl") &&
    surfaceSource.includes("Screenshots require the native browser host") &&
    surfaceSource.includes('onScreenshot?.("reveal")') &&
    surfaceSource.includes("normalizedBrowserPreviewUrl") &&
    surfaceSource.includes("<iframe") &&
    surfaceSource.includes("Browser preview diagnostics") &&
    surfaceSource.includes("No page errors") &&
    appSource.includes("result.diagnostics.length") &&
    tauriSource.includes("capture_browser_preview_diagnostics") &&
    tauriSource.includes("capture_macos_browser_preview_snapshot") &&
    tauriSource.includes("takeSnapshotWithConfiguration_completionHandler") &&
    tauriSource.includes("persist_browser_preview_capture") &&
    tauriSource.includes("MAX_BROWSER_PREVIEW_CAPTURES") &&
    tauriSource.includes(
      "screenshots are limited to local loopback previews",
    ) &&
    tauriSource.includes("browser_preview_capture_script") &&
    tauriSource.includes(".incognito(true)") &&
    tauriSource.includes(".visible(false)") &&
    tauriSource.includes("console.error") &&
    tauriSource.includes("unhandledrejection") &&
    tauriSource.includes("redact_secrets") &&
    !tauriSource.includes("dangerousRemoteDomainIpcAccess") &&
    surfaceSource.includes("gyro-browser-skeleton") &&
    !reducerSource.includes("screenshotCount") &&
    createInitialWorkbenchState().browserPreview.history.length === 0 &&
    /frame-src[^;"]*http:\/\/localhost:\*/.test(tauriConfigSource) &&
    tauriConfigSource.includes("http://127.0.0.1:*") &&
    styleSource.includes(".gyro-browser-page iframe"),
  "Browser preview should render a real local URL, open it externally, and collect bounded loopback diagnostics without remote Tauri IPC.",
);

expect(
  appSource.includes("Automation queued") &&
    appSource.includes("onCreateAutomation={createAutomation}") &&
    appSource.includes("onRunAutomation={runAutomation}") &&
    surfaceSource.includes("Create automation") &&
    surfaceSource.includes(
      "onRun={() => onRunAutomation?.(selectedAutomation.id)}",
    ) &&
    surfaceSource.includes('label: "Open providers"') &&
    !surfaceSource.includes('id: "dispatch-agent"') &&
    !surfaceSource.includes('aria-label="Dictate message"') &&
    !surfaceSource.includes("onClick={() => undefined}") &&
    !appSource.includes("Coming soon"),
  "Visible automation, provider, chat, and IDE controls should execute or be omitted instead of acting as placeholders.",
);

if (readinessAuditSource !== undefined) {
  expect(
    readinessAuditSource.includes("Functional Readiness Matrix") &&
      readinessAuditSource.includes("Highest-Risk Gaps"),
    "The product readiness audit should distinguish implemented foundations from private-alpha blockers.",
  );
}
expect(
  surfaceSource.includes('className="gyro-ide-project-empty"') &&
    surfaceSource.includes("Open a project to start coding") &&
    !surfaceSource.includes('className="gyro-ide-project-empty-eyebrow"') &&
    !surfaceSource.includes('className="gyro-ide-project-empty-features"') &&
    /className="gyro-primary-button"\s+onClick=\{onOpenWorkspace\}/.test(
      surfaceSource,
    ) &&
    surfaceSource.includes("if (!workspacePath)") &&
    appSource.includes(
      "workspacePath={activeSession?.workspacePath ?? workspacePath}",
    ) &&
    appSource.includes("onOpenWorkspace={openWorkspace}") &&
    // The bottom drawer is a Workspace surface: the Chat (thread) layout never
    // draws it, and the code layout still waits for a project.
    appSource.includes("const isBottomDrawerAvailable =") &&
    appSource.includes(
      'isBottomDrawerAvailable = workbench.activeWorkspaceLayout !== "thread"',
    ) &&
    appSource.includes(
      'activeWorkspaceLayout === "code" &&\n          Boolean(activeSession?.workspacePath ?? workspacePath)',
    ) &&
    surfaceSource.includes(
      "isDisabled = view.requiresWorkspace && !hasWorkspace",
    ) &&
    surfaceSource.includes("<WorkspaceActivityRail") &&
    appSource.includes('activeWorkspaceLayout === "code" ? (') &&
    styleSource.includes(".gyro-ide-surface.is-project-empty") &&
    styleSource.includes(".gyro-workspace-activity-rail button:disabled") &&
    styleSource.includes(".gyro-ide-project-empty > button:focus-visible"),
  "IDE should lead with one project-opening action and withhold inactive workbench regions until a project exists.",
);
const chatSidebarSource = surfaceSource.slice(
  surfaceSource.indexOf("{isSessionsSidebar ? ("),
  surfaceSource.indexOf("function SidebarSection"),
);
expect(
  cssRules(styleSource, ":where(.gyro-popup)").some(
    (rule) =>
      /border:\s*1px solid var\(--gyro-border/.test(rule) &&
      /box-shadow:\s*var\(--gyro-shadow-popover\)/.test(rule),
  ) &&
    cssRules(styleSource, ".gyro-sidebar-new-session-popup").some((rule) =>
      /min-inline-size:\s*var\(--anchor-width\)/.test(rule),
    ) &&
    surfaceSource.includes('className="gyro-sidebar-new-session-popup"') &&
    surfaceSource.includes('<Menu.Group aria-label="Open CLI sessions">') &&
    !surfaceSource.includes("gyro-sidebar-cli-location") &&
    !surfaceSource.includes("CLI session location"),
  "The Create menu should keep a compact, grouped surface without a project picker.",
);
expect(
  cssRules(styleSource, ":where(.gyro-popup__text)").some(
    (rule) =>
      /white-space:\s*nowrap/.test(rule) &&
      /overflow:\s*hidden/.test(rule) &&
      /text-overflow:\s*ellipsis/.test(rule),
  ),
  "Launcher rows in the Create menu must stay single-line with ellipsis: a wrapped label grows past the row height and collides with the row below it.",
);
expect(
  chatSidebarSource.includes("New Chat") &&
    chatSidebarSource.includes("<Menu.GroupLabel>CLI sessions</Menu.GroupLabel>") &&
    chatSidebarSource.includes("<Menu.SubmenuTrigger") &&
    chatSidebarSource.includes("CLI") &&
    !chatSidebarSource.includes("CLI session location") &&
    !chatSidebarSource.includes("Start in the focused project") &&
    !chatSidebarSource.includes(": profile.command") &&
    chatSidebarSource.includes("readyCommandProfiles.map") &&
    chatSidebarSource.includes("blockedCommandProfiles.map") &&
    chatSidebarSource.includes("More tools") &&
    chatSidebarSource.includes("Search") &&
    chatSidebarSource.includes("gyro-sidebar-project-chat-list") &&
    chatSidebarSource.includes("Pinned") &&
    chatSidebarSource.includes("Projects") &&
    chatSidebarSource.includes("Recents") &&
    chatSidebarSource.includes("gyro-sidebar-recents") &&
    chatSidebarSource.includes("No standalone chats yet") &&
    chatSidebarSource.includes(
      "pinnedSessions.map((session) => renderSessionRow(session))",
    ) &&
    chatSidebarSource.includes("projectGroups.map") &&
    chatSidebarSource.includes("SIDEBAR_INITIAL_PROJECT_SESSION_COUNT") &&
    surfaceSource.includes("const groupKeyForPath = projectGroupKey") &&
    surfaceSource.includes('return normalizeSidebarPath(path) || "gyro"') &&
    chatSidebarSource.includes(
      "const activeProjectSession = project.items.find",
    ) &&
    chatSidebarSource.includes(
      "!collapsedProjectSessions.includes(activeProjectSession)",
    ) &&
    chatSidebarSource.includes("Math.max(0, projectVisibleCount - 1)") &&
    chatSidebarSource.includes("toggleProject(project.key)") &&
    chatSidebarSource.includes("showMoreProjectSessions(") &&
    chatSidebarSource.includes("showLessProjectSessions(project.key)") &&
    surfaceSource.includes("SIDEBAR_PROJECT_SESSION_BATCH_SIZE") &&
    !chatSidebarSource.includes("timeGroupedSessions") &&
    !chatSidebarSource.includes("gyro-sidebar-time-group") &&
    chatSidebarSource.includes("gyro-sidebar-more-actions") &&
    chatSidebarSource.includes("<span>more</span>") &&
    chatSidebarSource.includes("<span>less</span>") &&
    chatSidebarSource.includes("gyro-sidebar-more-button") &&
    chatSidebarSource.includes("No recent sessions") &&
    !chatSidebarSource.includes("Local CLI") &&
    !chatSidebarSource.includes("<small>Start one</small>") &&
    /onClick=\{onOpenWorkspace\}\s*title="Choose where the CLI should run"/.test(
      chatSidebarSource,
    ) &&
    surfaceSource.includes("const unprojectedRecentSessions") &&
    surfaceSource.includes(
      "!isTransientWorkspacePath(session.workspacePath)",
    ) &&
    surfaceSource.includes(
      "!isUserSelectedWorkspacePath(session.workspacePath)",
    ) &&
    styleSource.includes(".gyro-sidebar-recents-empty") &&
    !chatSidebarSource.includes("Scheduled") &&
    !chatSidebarSource.includes("Plugins") &&
    !chatSidebarSource.includes("activeSession.worktreeName") &&
    chatSidebarSource.includes('onSelectDestination("automations")'),
  "Sessions sidebar should combine Chat and CLI rows, merge duplicate Gyro workspace groups, keep the active row visible, and omit unrelated destinations.",
);
expect(
  appSource.includes("const createCliSession = useCallback") &&
    appSource.includes("workspacePathOverride: projectPath") &&
    /workingDirectory: workspacePathOverride[\s\S]{0,80}?\? "Exact workspace"/.test(
      appSource,
    ) &&
    appSource.includes("existingPane?.projectPath") &&
    appSource.includes("selectedPane?.projectPath") &&
    appSource.includes("projectPath: snapshot.workspacePath") &&
    appSource.includes("onCreateCliSession={createCliSession}") &&
    appSource.includes('type: "select-sessions"') &&
    surfaceSource.includes("onCreateCliSession(") &&
    surfaceSource.includes("profile.id,") &&
    surfaceSource.includes(
      'const newCliWorkspacePath = cliProjects[0]?.path ?? "";',
    ) &&
    surfaceSource.includes("!newCliWorkspacePath") &&
    surfaceSource.includes("items: Session[]") &&
    !surfaceSource.includes('kind: "cli"; pane: TerminalPane') &&
    surfaceSource.includes("selectedTerminalPaneId"),
  "New CLI should require a project while sidebar project lists contain only chats.",
);
expect(
  styleSource.includes(".gyro-titlebar-switch-option:hover") &&
    styleSource.includes(".gyro-titlebar-switch-option.is-active") &&
    styleSource.includes(
      "box-shadow: inset 0 0 0 0.5px var(--gyro-border-light)",
    ),
  "Sidebar Sessions/Workspace tabs should keep a quiet active/focus state without the underglow.",
);
expect(
  appSource.includes("REMOVED_PROJECTS_STORAGE_KEY") &&
    appSource.includes("visibleSessionsForProjects") &&
    appSource.includes("requestRemoveProject") &&
    appSource.includes("confirmRemoveProject") &&
    appSource.includes("ProjectRemoveConfirmOverlay") &&
    surfaceSource.includes("onRemoveProject") &&
    surfaceSource.includes("gyro-sidebar-project-remove") &&
    surfaceSource.includes("remove-saved-project:") &&
    surfaceSource.includes("removeAction") &&
    surfaceSource.includes("Trash2") &&
    surfaceSource.includes("Remove from Gyro app?") &&
    surfaceSource.includes("Nothing will be deleted from your Mac.") &&
    surfaceSource.includes("Remove from app") &&
    surfaceSource.includes('<WorkbenchConfirmation') &&
    surfaceSource.includes('cancelLabel="Keep"') &&
    styleSource.includes(".gyro-workbench-confirmation"),
  "Projects should expose a remove-from-app action with a screen-level confirmation that does not imply local deletion.",
);
expect(
  typeSource.includes('| "tools"') &&
    appSource.includes('activeDestination === "tools"') &&
    surfaceSource.includes("ToolsSurface") &&
    surfaceSource.includes("<h1>Tools</h1>") &&
    surfaceSource.includes('onSelectDestination("automations")') &&
    surfaceSource.includes('onSelectDestination("providers")'),
  "Tools destination should route to a hub for automations and providers.",
);
expect(
  sourceIncludes(surfaceSource, "function SettingsSidebarContent") &&
    sourceIncludes(surfaceSource, "settingsSidebarItems") &&
    sourceIncludes(surfaceSource, 'aria-label="Settings navigation"') &&
    sourceIncludes(surfaceSource, 'aria-label="Search settings"') &&
    sourceIncludes(surfaceSource, "settingsSearchEntries") &&
    sourceIncludes(surfaceSource, "settingsSearchResults(settingsQuery)") &&
    sourceIncludes(surfaceSource, 'role="combobox"') &&
    sourceIncludes(surfaceSource, 'role="listbox"') &&
    sourceIncludes(
      surfaceSource,
      "data-setting-key={settingsSearchKey(label)}",
    ) &&
    !sourceIncludes(surfaceSource, 'className="gyro-settings-topbar"') &&
    sourceIncludes(
      surfaceSource,
      'className="gyro-sidebar-windowbar is-settings"',
    ) &&
    sourceIncludes(surfaceSource, 'aria-label="Clear settings search"') &&
    sourceIncludes(surfaceSource, "gyro-settings-sidebar-search") &&
    !sourceIncludes(surfaceSource, "query={settingsQuery}") &&
    styleSource.includes(".gyro-settings-topbar-search:focus-within") &&
    styleSource.includes(".gyro-settings-search-results") &&
    styleSource.includes(".gyro-settings-row.is-search-target") &&
    sourceIncludes(surfaceSource, 'aria-label="Settings pages"') &&
    styleSource.includes(
      ".gyro-main:has(> .gyro-settings-topbar) > .gyro-settings-surface",
    ) &&
    sourceIncludes(surfaceSource, "gyro-settings-sidebar-group") &&
    sourceIncludes(surfaceSource, "aria-label={`Back to ${backLabel}`}") &&
    sourceIncludes(surfaceSource, "gyro-settings-back-button") &&
    sourceIncludes(
      readRepoFile("packages/ui/src/settings-disclosure.tsx"),
      "<h2 ><button",
    ) &&
    sourceIncludes(
      readRepoFile("packages/ui/src/settings-disclosure.tsx"),
      "aria-expanded={open}",
    ) &&
    sourceIncludes(surfaceSource, "aria-pressed={themeMode === mode}") &&
    sourceIncludes(surfaceSource, 'onOpenSettingsSection("general")') &&
    sourceIncludes(surfaceSource, 'activeDestination !== "settings"') &&
    sourceIncludes(surfaceSource, "General") &&
    sourceIncludes(surfaceSource, "Appearance") &&
    sourceIncludes(surfaceSource, 'label: "Workspace"') &&
    sourceIncludes(surfaceSource, 'label: "Tools"') &&
    sourceIncludes(surfaceSource, 'label: "Models & accounts"') &&
    sourceIncludes(surfaceSource, 'id: "usage-limits"') &&
    sourceIncludes(surfaceSource, "CLI Profiles") &&
    sourceIncludes(surfaceSource, "Permissions") &&
    sourceIncludes(surfaceSource, "Updates") &&
    sourceIncludes(surfaceSource, "Keyboard") &&
    sourceIncludes(surfaceSource, "Advanced") &&
    sourceIncludes(surfaceSource, "Help") &&
    sourceIncludes(surfaceSource, 'activeSection === "general"') &&
    sourceIncludes(surfaceSource, 'activeSection === "editor-workspace"') &&
    sourceIncludes(surfaceSource, 'activeSection === "tools-contributions"') &&
    sourceIncludes(surfaceSource, 'activeSection === "providers"') &&
    sourceIncludes(surfaceSource, 'label: "Chat & agents"') &&
    sourceIncludes(surfaceSource, 'activeSection === "efficiency"') &&
    sourceIncludes(surfaceSource, 'title="Chat & agents"') &&
    !sourceIncludes(surfaceSource, "isAccountMenuOpen") &&
    !sourceIncludes(surfaceSource, "gyro-account-menu") &&
    !sourceIncludes(surfaceSource, '<nav className="gyro-settings-nav"') &&
    styleSource.includes("grid-template-columns: minmax(0, 1fr);") &&
    styleSource.includes(".gyro-settings-back-button") &&
    styleSource.includes(".gyro-settings-section > header h1") &&
    sourceIncludes(appSource, "lastNonSettingsDestinationRef") &&
    sourceIncludes(appSource, "returnFromSettings"),
  "Settings should keep grouped page navigation and sidebar search that targets individual settings.",
);
const settingsSidebarSource = surfaceSource.slice(
  surfaceSource.indexOf("function SettingsSidebarContent"),
  surfaceSource.indexOf("function subscribeExplorerAskSend"),
);
expect(
  settingsSidebarSource.includes('aria-label="Hide sidebar"') &&
    settingsSidebarSource.includes("onToggleSidebar") &&
    settingsSidebarSource.includes("aria-label={`Back to ${backLabel}`}") &&
    settingsSidebarSource.includes("<span>Back to {backLabel}</span>") &&
    !settingsSidebarSource.includes('aria-label="Forward"'),
  "Settings should offer Back to app with the originating surface in its accessible label.",
);
expect(
  surfaceSource.includes('onOpenSettingsSection("editor-workspace")') &&
    surfaceSource.includes('view.id === "settings"') &&
    surfaceSource.includes("<WorkspaceSettingsEditor") &&
    surfaceSource.includes('view="editor"') &&
    surfaceSource.includes('view="tools"') &&
    !surfaceSource.includes('activeIdeView === "settings"') &&
    !surfaceSource.includes('ide?.activeView === "settings"') &&
    appSource.includes(
      'activeWorkspaceLayout === "code" ? "Workspace" : "Sessions"',
    ) &&
    appSource.includes("onSettingsBack={returnFromSettings}") &&
    reducerSource.includes(
      'action.view === "settings" ? "explorer" : action.view',
    ),
  "Workspace Settings should open the shared Settings destination and preserve the underlying Workspace view for contextual back navigation.",
);
expect(
  !appSource.includes("WorkspaceToolPanelPeek") &&
    appSource.includes("toolPanelHeight") &&
    appSource.includes("DEFAULT_TOOL_PANEL_HEIGHT = 280") &&
    surfaceSource.includes("TOOL_PANEL_DEFAULT_HEIGHT = 280") &&
    surfaceSource.includes("data-active-tab={activePaneTab}") &&
    surfaceSource.includes(
      'terminalTitle={activeTerminalPane?.title ?? "Shell"}',
    ) &&
    surfaceSource.includes("gyro-tool-panel-resize-handle") &&
    surfaceSource.includes("TOOL_PANEL_COLLAPSE_HEIGHT") &&
    surfaceSource.includes('tab.id === "terminal"') &&
    appSource.includes('openToolPanel("terminal")') &&
    // The drawer is a Workspace surface. A Chat (thread) layout draws it
    // nowhere and offers no control for it, so it never pins the tray to a
    // terminal-only half state either.
    appSource.includes(
      'const isBottomDrawerAvailable = workbench.activeWorkspaceLayout !== "thread"',
    ) &&
    appSource.includes("isToolPanelAvailable={isBottomDrawerAvailable}") &&
    surfaceSource.includes("isToolPanelAvailable = true") &&
    surfaceSource.includes(
      "isToolPanelAvailable && isToolPanelOpen === true",
    ) &&
    surfaceSource.includes("showToolPanel={isToolPanelAvailable}") &&
    !surfaceSource.includes("terminalOnly") &&
    !appSource.includes("terminalOnly") &&
    !styleSource.includes(".gyro-tool-panel-reveal") &&
    styleSource.includes(".gyro-workspace-tool-panel.is-resizable") &&
    styleSource.includes('[data-active-tab="terminal"]') &&
    styleSource.includes(".gyro-terminal-toolbar {\n  display: none;") &&
    !styleSource.includes("button:not(.gyro-pane-add):not(.is-active)"),
  "The bottom drawer should stay a Workspace surface: the Chat layout draws it nowhere and offers no control for it, while the workspace panel keeps its resize handle and terminal tab with no reveal strip.",
);
const chatSurfaceSource = surfaceSource.slice(
  surfaceSource.indexOf("export function ChatSurface"),
  surfaceSource.indexOf("function PlanDocument("),
);
expect(
  typeSource.includes('| "plan-updated"') &&
    typeSource.includes("type SessionPlan") &&
    sourceIncludes(tauriSource, "append_plan_event") &&
    sourceIncludes(tauriSource, "SessionEventKind::PlanUpdated") &&
    sourceIncludes(appSource, "deriveSessionPlan") &&
    sourceIncludes(appSource, "appendPlanEvent") &&
    sourceIncludes(surfaceSource, "ChatSurfaceControls") &&
    sourceIncludes(surfaceSource, "ChatSidePanel") &&
    sourceIncludes(surfaceSource, "function PlanDocument") &&
    planModeSource.includes("export function ImplementPlanDock") &&
    typeSource.includes("content?: string") &&
    sourceIncludes(appSource, "assistantContentByTurnId") &&
    sourceIncludes(surfaceSource, "gyro-plan-inline-editor") &&
    sourceIncludes(surfaceSource, 'aria-label="Plan item title"') &&
    sourceIncludes(surfaceSource, 'aria-label="Save plan item"') &&
    // Goal and plan stay separate: the goal is edited on the composer, never
    // inside the plan panel or the plan approval card.
    !sourceIncludes(surfaceSource, 'aria-label="Save session goal"') &&
    !sourceIncludes(surfaceSource, "gyro-plan-goal-section") &&
    !sourceIncludes(surfaceSource, "gyro-plan-decision-goal") &&
    sourceIncludes(surfaceSource, 'kind: "goal" | "item"') &&
    sourceIncludes(surfaceSource, "editorRequest={planEditorRequest}") &&
    sourceIncludes(surfaceSource, "onEditorRequestHandled?.()") &&
    sourceIncludes(surfaceSource, "handledEditorRequestTokenRef") &&
    sourceIncludes(
      surfaceSource,
      'const railPanel: ChatSidePanelId = activeRailPanel ?? "environment"',
    ) &&
    sourceIncludes(surfaceSource, "const isEnvironmentPopoverOpen =") &&
    sourceIncludes(
      surfaceSource,
      "const isStartEnvironmentRequested = isEmptyStart && isStartEnvironmentOpen",
    ) &&
    sourceIncludes(surfaceSource, "(!isEmptyStart ||") &&
    sourceIncludes(surfaceSource, "isStartEnvironmentRequested) &&") &&
    sourceIncludes(surfaceSource, "const environmentPopover =") &&
    sourceIncludes(surfaceSource, "{sidePanel}") &&
    sourceIncludes(surfaceSource, '"Reopen goal"') &&
    /sessionGoal\.status\s*===\s*"complete"\s*\?\s*"reopen"\s*:\s*"complete"/.test(
      surfaceSource,
    ) &&
    sourceIncludes(appSource, 'action === "set" || action === "reopen"') &&
    sourceIncludes(appSource, "Goal reopened:") &&
    sourceIncludes(surfaceSource, 'event.kind === "goal-updated"') &&
    sourceIncludes(surfaceSource, 'event.kind === "chat-mode-changed"') &&
    sourceIncludes(surfaceSource, 'event.key === "Escape"') &&
    sourceIncludes(appSource, "const title = value?.trim()") &&
    sourceIncludes(appSource, "const appendGoalEvent = useCallback") &&
    sourceIncludes(appSource, 'case "add-goal"') &&
    sourceIncludes(appSource, "setIsGoalComposerActive(true)") &&
    sourceIncludes(surfaceSource, "isGoalComposerActive ?") &&
    sourceIncludes(
      chatSurfaceSource,
      "const [goalDraft, setGoalDraft] = useState<string>();",
    ) &&
    sourceIncludes(chatSurfaceSource, "const composerDraft =") &&
    sourceIncludes(
      chatSurfaceSource,
      "isGoalComposerActive && sessionGoal?.text\n      ? (goalDraft ?? sessionGoal.text)\n      : localDraft",
    ) &&
    sourceIncludes(chatSurfaceSource, "draft={composerDraft}") &&
    sourceIncludes(
      chatSurfaceSource,
      "estimateComposerContextUsage(\n        transcriptEvents,\n        composerDraft,\n        contextModel)",
    ) &&
    sourceIncludes(chatSurfaceSource, "onDraftChange?.(value, reviewer)") &&
    sourceIncludes(chatSurfaceSource, "cancelGoalComposer") &&
    sourceIncludes(chatSurfaceSource, "onStartGoalChat(goal)") &&
    // A new goal is set and sent in one step; editing one only saves it.
    sourceIncludes(
      chatSurfaceSource,
      "startsGoalSession={Boolean(onStartGoalChat) && !sessionGoal?.text}",
    ) &&
    sourceIncludes(
      chatSurfaceSource,
      "if (onStartGoalChat && !sessionGoal?.text)",
    ) &&
    sourceIncludes(
      chatSurfaceSource,
      'if (!onGoalAction) throw new Error("Goal saving unavailable")',
    ) &&
    sourceIncludes(chatSurfaceSource, "const result = await onGoalAction(") &&
    sourceIncludes(
      chatSurfaceSource,
      'if (result === false) throw new Error("Goal was not saved")',
    ) &&
    !sourceIncludes(chatSurfaceSource, 'onDraftChange?.("");') &&
    sourceIncludes(surfaceSource, 'sessionGoal?.text ? "edit" : "set"') &&
    sourceIncludes(appSource, "const changeGoal = useCallback(\n    async (") &&
    sourceIncludes(appSource, "return false;") &&
    sourceIncludes(appSource, "return true;") &&
    sourceIncludes(appSource, 'kind: "item",') &&
    sourceIncludes(appSource, "planEditorRequestTokenRef.current += 1") &&
    !sourceIncludes(appSource, 'window.prompt("Session goal"') &&
    !sourceIncludes(appSource, 'window.prompt("Add plan item"') &&
    sourceIncludes(appSource, "createGoalSessionEvent") &&
    sourceIncludes(appSource, 'kind: "goal-updated"') &&
    styleSource.includes(".gyro-plan-inline-editor") &&
    styleSource.includes('.gyro-composer-chip.is-goal[aria-pressed="true"]') &&
    planModeStyleSource.includes(".gyro-plan-card") &&
    styleSource.includes(".gyro-plan-harness") &&
    styleSource.includes(".gyro-plan-progress") &&
    sourceIncludes(surfaceSource, 'aria-label="Plan harness"') &&
    planModeSource.includes('role="progressbar"') &&
    planModeSource.includes("export function PlanPanelHeader") &&
    sourceIncludes(
      surfaceSource,
      'className="gyro-plan-harness gyro-plan-steps"',
    ) &&
    sourceIncludes(surfaceSource, "<EnvironmentPlanSteps") &&
    planModeSource.includes("export function EnvironmentPlanSteps") &&
    planModeSource.includes("export function PlanStepStatus") &&
    sourceIncludes(
      surfaceSource,
      'activeRailPanel === "plan" && sessionPlan?.content ? "has-plan" : ""',
    ) &&
    styleSource.includes(".gyro-chat-environment-popover {") &&
    styleSource.includes(".gyro-chat-start\n  .gyro-composer-shell") &&
    styleSource.includes("padding-top: calc(var(--gyro-chat-space-1) * 15);") &&
    styleSource.includes("z-index: 71;") &&
    styleSource.includes("cursor: pointer;"),
  "AI model checklist plan events should be typed, persisted, derived, and visible in the right panel.",
);

// The companion dock replaces the old right rail and the Environment launcher,
// so the tools it hosts have to keep reaching their real surfaces rather than
// becoming five empty panels that only look like Codex.
const chatCompanionSource = readRepoFile("packages/ui/src/chat-companion.ts");
expect(
  sourceIncludes(surfaceSource, 'aria-label="Chat companion"') &&
    sourceIncludes(
      surfaceSource,
      'const isCompanionPanel = isChatCompanionTab(railPanel) || railPanel === "tools"',
    ) &&
    sourceIncludes(
      surfaceSource,
      'activePanel={displayedRailPanel === "review" ? "changes" : displayedRailPanel}',
    ) &&
    sourceIncludes(surfaceSource, "chromeless={hasCompanion}") &&
    sourceIncludes(surfaceSource, 'displayedRailPanel === "files" ? (') &&
    sourceIncludes(surfaceSource, "<CompanionFiles") &&
    sourceIncludes(surfaceSource, 'displayedRailPanel === "side-chat" ? (') &&
    sourceIncludes(surfaceSource, "<SideChatPanel") &&
    sourceIncludes(surfaceSource, "onOpenFile={onOpenCompanionFile}") &&
    sourceIncludes(surfaceSource, 'className="gyro-chat-companion-tab-list"') &&
    sourceIncludes(surfaceSource, 'aria-label="Add companion tab"') &&
    sourceIncludes(surfaceSource, 'className="gyro-chat-companion-resizer"') &&
    sourceIncludes(surfaceSource, "clampChatCompanionWidth") &&
    chatCompanionSource.includes('"review"') &&
    chatCompanionSource.includes('"terminal"') &&
    chatCompanionSource.includes('"browser"') &&
    chatCompanionSource.includes('"files"') &&
    chatCompanionSource.includes('"side-chat"') &&
    sourceIncludes(
      appSource,
      "onOpenCompanionTab: (tab: ChatCompanionTabId)",
    ) &&
    sourceIncludes(
      appSource,
      "onCloseCompanionTab: (tab: ChatCompanionTabId)",
    ) &&
    sourceIncludes(
      appSource,
      'dispatchCompanion({ type: "focus-pane", paneId: companionFocusPaneId })',
    ) &&
    styleSource.includes(".gyro-chat-companion {") &&
    styleSource.includes(".gyro-chat-companion-tabs {") &&
    styleSource.includes(
      ".gyro-chat-companion-content > .gyro-environment-rail",
    ) &&
    styleSource.includes(
      ".gyro-chat-surface.is-tiled.has-environment:has(> .gyro-chat-companion)",
    ) &&
    styleSource.includes(':root[data-theme="light"] .gyro-chat-companion {'),
  "The companion dock should host Review, Terminal, Browser, Files, and Side chat against their real surfaces and follow the focused pane.",
);

// Side chat is a throwaway thread: it inherits the focused chat's project and
// model, reads its transcript as background, never reaches the sidebar, and is
// deleted on close and again on the next launch after an unclean exit.
expect(
  appSource.includes('title: "Side chat"') &&
    appSource.includes("sideChatContext: parent") &&
    appSource.includes("...sessionModelSelectionFromSession(parent)") &&
    appSource.includes(
      "const workspace = parent?.workspacePath ?? workspacePath",
    ) &&
    appSource.includes("[paneId]: { messages: [] }") &&
    appSource.includes('type: "register-side-chat-session"') &&
    appSource.includes("staleSideChatSessionIds(") &&
    appSource.includes("discardedSideChatSessionIds(") &&
    appSource.includes("withoutSideChatSessions(") &&
    appSource.includes(
      'await invoke<boolean>("delete_session", { sessionId })',
    ) &&
    workbenchSource.includes("sideChatSessionIds") &&
    surfaceSource.includes("Side chat · Cleared when you close this tab") &&
    !surfaceSource.includes('className="gyro-side-chat-note"') &&
    styleSource.includes(".gyro-side-chat-composer {"),
  "Side chat should inherit project and model without the parent transcript, stay out of history, and be swept on close and relaunch.",
);
expect(
  sourceIncludes(surfaceSource, 'activeRailPanel !== "environment"') &&
    sourceIncludes(surfaceSource, 'aria-label="Environment"') &&
    sourceIncludes(surfaceSource, "function ChatEnvironmentPopover") &&
    !sourceIncludes(surfaceSource, "function ChatCompanionWorkspaceSummary") &&
    sourceIncludes(surfaceSource, 'aria-label="Plan harness"') &&
    sourceIncludes(surfaceSource, "function ChatEnvironmentLauncher") &&
    sourceIncludes(surfaceSource, 'className="gyro-chat-tool-launcher"') &&
    sourceIncludes(surfaceSource, "<span>Changes</span>") &&
    sourceIncludes(surfaceSource, "<span>Terminal</span>") &&
    sourceIncludes(surfaceSource, "<span>Browser</span>") &&
    sourceIncludes(surfaceSource, "<span>Files</span>") &&
    sourceIncludes(surfaceSource, "<span>Plan</span>") &&
    sourceIncludes(surfaceSource, "function chatToolBrowserStatusLabel") &&
    sourceIncludes(surfaceSource, 'return "Idle"') &&
    sourceIncludes(
      surfaceSource,
      "aria-label={`Open Browser, ${browserLabel}`}",
    ) &&
    sourceIncludes(
      surfaceSource,
      "aria-label={`Open Changes, ${changesLabel}`}",
    ) &&
    sourceIncludes(
      surfaceSource,
      "aria-label={`Open Files, ${workspaceName(workspacePath)}`}",
    ) &&
    // Launcher rows spend their detail slot on a state worth knowing and go
    // quiet otherwise. "Open" was neither — it restated the button it sat on.
    sourceIncludes(surfaceSource, 'changesLabel === "No changes" ? null') &&
    sourceIncludes(surfaceSource, 'terminalLabel === "Ready" ? null') &&
    !sourceIncludes(surfaceSource, "<small>Open</small>") &&
    sourceIncludes(surfaceSource, '"has-activity"') &&
    sourceIncludes(surfaceSource, '"has-warning"') &&
    !sourceIncludes(surfaceSource, '(browserPreview?.status ?? "Ready")') &&
    sourceIncludes(surfaceSource, 'onOpenTool("diff")') &&
    sourceIncludes(surfaceSource, 'onOpenTool("terminal")') &&
    sourceIncludes(surfaceSource, 'onOpenTool("browser")') &&
    sourceIncludes(surfaceSource, "onToggleToolPanel={isToolPanelAvailable ? onToggleToolPanel : undefined}") &&
    sourceIncludes(surfaceSource, ">Bottom drawer</Menu.CheckboxItem>") &&
    sourceIncludes(surfaceSource, "aria-pressed={isToolPanelOpen}") &&
    sourceIncludes(appSource, "const toggleChatToolPanel = useCallback") &&
    sourceIncludes(appSource, 'openToolPanel("terminal")') &&
    sourceIncludes(appSource, 'openToolPanel("terminal")') &&
    !sourceIncludes(surfaceSource, '"Open last used panel"') &&
    sourceIncludes(surfaceSource, "onCheckedChange={onToggleToolPanel}") &&
    sourceIncludes(surfaceSource, 'onComposerAction?.("open-files")') &&
    sourceIncludes(appSource, 'case "open-files":') &&
    sourceIncludes(appSource, 'layout: "code"') &&
    styleSource.includes(".gyro-chat-tool-launcher") &&
    styleSource.includes("button.has-activity > small") &&
    styleSource.includes("button.has-warning > small") &&
    styleSource.includes("minmax(260px, 40vh)") &&
    styleSource.includes("min-height: 36px;") &&
    styleSource.includes(".gyro-chat-tool-close") &&
    sourceIncludes(
      appSource,
      'dispatchWorkbench({ type: "set-chat-panel" })',
    ) &&
    sourceIncludes(surfaceSource, 'action: "select-workspace"') &&
    sourceIncludes(surfaceSource, 'action: "set-workspace-mode:local"') &&
    sourceIncludes(surfaceSource, 'action: "set-workspace-mode:worktree"') &&
    sourceIncludes(surfaceSource, 'detail: "Chat without a folder"') &&
    sourceIncludes(
      surfaceSource,
      'hasUserWorkspace ? "Change folder" : "Select folder"',
    ) &&
    !sourceIncludes(
      surfaceSource,
      'onComposerAction?.("show-project-context")',
    ) &&
    !sourceIncludes(
      surfaceSource,
      'onComposerAction?.("select-workspace-mode")',
    ) &&
    sourceIncludes(surfaceSource, 'onAction?.("select-branch")') &&
    sourceIncludes(surfaceSource, "sourceControl?.additions") &&
    sourceIncludes(surfaceSource, "sourceControl?.deletions") &&
    sourceIncludes(surfaceSource, "sourceControl?.files.length") &&
    !sourceIncludes(surfaceSource, "gyro-thread-diff-pill") &&
    timelineSource.includes('kind: "file-summary"') &&
    runViewSource.includes("isRunPhaseLive(model.phase)") &&
    sourceIncludes(surfaceSource, 'onOpenToolPanel?.("diff")') &&
    styleSource.includes(".gyro-thread-diff-pill em.is-added") &&
    styleSource.includes(".gyro-thread-diff-pill em.is-removed") &&
    sourceIncludes(appSource, "savedProjectsFromSessions") &&
    sourceIncludes(
      appSource,
      "!isTransientWorkspacePath(session.workspacePath),\n    )\n    .forEach((session) =>",
    ) &&
    sourceIncludes(
      appSource,
      'activeChatPane?.kind === "draft"\n          ? activeChatPane.workspacePath',
    ) &&
    sourceIncludes(appSource, '"gyro.recent-project-paths"') &&
    sourceIncludes(appSource, "loadRecentProjectPaths") &&
    sourceIncludes(appSource, "setRecentProjectPaths((current)") &&
    sourceIncludes(appSource, '"Recent project"') &&
    sourceIncludes(appSource, "select-saved-project:") &&
    sourceIncludes(surfaceSource, "savedProjectItems") &&
    sourceIncludes(
      surfaceSource,
      "select-saved-project:${encodeURIComponent(project.path)}",
    ) &&
    sourceIncludes(surfaceSource, "if (isHiddenTranscriptEvent(event))") &&
    sourceIncludes(surfaceSource, "gyro-provider-status-row") &&
    sourceIncludes(surfaceSource, "gyro-chat-turn") &&
    sourceIncludes(surfaceSource, "gyro-chat-run") &&
    styleSource.includes(".gyro-thread-topbar-actions") &&
    styleSource.includes(".gyro-chat-composer-dock .gyro-composer-shell") &&
    sourceIncludes(surfaceSource, 'aria-label="Jump to latest message"') &&
    sourceIncludes(surfaceSource, "isTranscriptAwayFromBottom") &&
    sourceIncludes(surfaceSource, "distanceFromBottom <= BOTTOM_SLACK") &&
    sourceIncludes(surfaceSource, "isFollowingBottomRef") &&
    sourceIncludes(surfaceSource, "const pinToBottom") &&
    sourceIncludes(
      surfaceSource,
      "transcript.scrollTop = transcript.scrollHeight",
    ) &&
    styleSource.includes(".gyro-chat-jump-to-bottom") &&
    styleSource.includes("bottom: calc(100% + 10px)") &&
    sourceIncludes(surfaceSource, 'popoverPlacement={composerOnly ? "down" : "up"}') &&
    sourceIncludes(surfaceSource, 'variant="hero"') &&
    sourceIncludes(surfaceSource, "constrainToParent={Boolean(") &&
    sourceIncludes(
      surfaceSource,
      'activeRailPanel && activeRailPanel !== "environment"',
    ) &&
    sourceIncludes(surfaceSource, 'constrainToParent ? "stretch" : "center"') &&
    sourceIncludes(
      surfaceSource,
      'isHero && constrainToParent ? "is-constrained" : ""',
    ) &&
    cssRules(
      styleSource,
      ".gyro-composer-shell",
    ).some(
      (rule) =>
        rule.includes("max-width: var(--gyro-chat-content-width)") && rule.includes("width: min(100%, var(--gyro-chat-content-width))"),
    ) &&
    sourceIncludes(surfaceSource, "function ChatContextSection") &&
    sourceIncludes(surfaceSource, "<ChatContextSection") &&
    sourceIncludes(
      surfaceSource,
      '"gyro-composer-context-row gyro-composer-reveal"',
    ) &&
    !sourceIncludes(surfaceSource, "gyro-chat-context-section") &&
    !styleSource.includes("gyro-chat-context-section") &&
    styleSource.includes(".gyro-composer-shell textarea:focus-visible") &&
    styleSource.includes(
      ".gyro-chat-composer-dock .gyro-composer-shell:focus-within",
    ) &&
    styleSource.includes(
      ".gyro-chat-composer-dock .gyro-composer-shell.is-hero.has-provider",
    ) &&
    /\.gyro-composer-shell\s*\{[\s\S]*?width:\s*min\(100%,\s*var\(--gyro-chat-content-width\)\);[\s\S]*?max-width:\s*var\(--gyro-chat-content-width\);/.test(
      styleSource,
    ) &&
    // Alpha 34.1 / 34.2: dock must stretch (not center) so the shell cannot
    // collapse to a one-character column under size containment.
    cssRules(styleSource, ".gyro-chat-composer-dock").some(
      (rule) =>
        rule.includes("align-items: stretch") && rule.includes("width: 100%"),
    ) &&
    // Definite 280px floor — not min(100%, 280px), which becomes 0 under
    // cyclic percentage resolution and reintroduces the vertical strip.
    styleSource.includes("min-width: 280px") &&
    !styleSource.includes("min-width: min(100%, 280px)") &&
    cssRules(
      styleSource,
      ".gyro-chat-surface.is-thread > .gyro-chat-thread-canvas",
    ).some(
      (rule) =>
        rule.includes("grid-template-rows: minmax(0, 1fr);") &&
        rule.includes("grid-template-columns: minmax(0, 1fr)"),
    ) &&
    // Dock children center via margin, not align-self:center (shrink-to-fit).
    styleSource.includes(".gyro-chat-composer-dock > .gyro-composer-shell") &&
    styleSource.includes("margin-inline: auto") &&
    !/\.gyro-chat-composer-dock\s*>\s*\.gyro-composer-shell[\s\S]{0,400}?align-self:\s*center/.test(
      styleSource,
    ) &&
    sourceIncludes(surfaceSource, "!event.shiftKey") &&
    sourceIncludes(surfaceSource, "event.preventDefault()") &&
    styleSource.includes("--gyro-chat-content-width: 760px") &&
    styleSource.includes("max-width: var(--gyro-chat-content-width)") &&
    cssRules(styleSource, ".gyro-chat-transcript").some(
      (rule) =>
        rule.includes("box-sizing: border-box") &&
        rule.includes("max-width: none") &&
        rule.includes("width: 100%"),
    ) &&
    styleSource.includes("border-radius: var(--gyro-radius-composer)") &&
    styleSource.includes("color: var(--gyro-warn)") &&
    styleSource.includes(
      ".gyro-chat-start .gyro-composer-shell:focus-within .gyro-composer-bar",
    ) &&
    styleSource.includes("border-color: var(--gyro-border)") &&
    styleSource.includes(
      "grid-template-columns: minmax(0, 1fr) minmax(288px, 316px)",
    ) &&
    sourceIncludes(
      surfaceSource,
      '"gyro-chat-surface",\n        "is-thread"',
    ) &&
    styleSource.includes(
      ".gyro-chat-surface.is-thread > .gyro-chat-thread-topbar",
    ) &&
    styleSource.includes("grid-column: 1 / -1") &&
    styleSource.includes("justify-self: stretch") &&
    styleSource.includes("width: 100%") &&
    styleSource.includes(
      ".gyro-chat-surface.is-thread > .gyro-chat-thread-canvas",
    ) &&
    styleSource.includes("grid-template-rows: minmax(0, 1fr) auto") &&
    threadSurfaceRules.some((rule) =>
      rule.includes(
        "grid-template-rows: var(--gyro-chat-header-height, var(--gyro-window-header-height)) minmax(0, 1fr)",
      ),
    ) &&
    threadTopbarRules.some(
      (rule) =>
        rule.includes("grid-column: 1 / -1") &&
        rule.includes("grid-row: 1") &&
        rule.includes("justify-self: stretch") &&
        rule.includes("width: 100%"),
    ) &&
    threadCanvasRules.some(
      (rule) => rule.includes("grid-row: 2") && rule.includes("min-height: 0"),
    ) &&
    threadRailRules.some(
      (rule) => rule.includes("grid-column: 2") && rule.includes("grid-row: 2"),
    ) &&
    sourceIncludes(surfaceSource, "function AssistantResponse") &&
    sourceIncludes(surfaceSource, "gyro-response-body") &&
    sourceIncludes(surfaceSource, '<MessageCopyButton label="Copy response" message={visibleMessage} />') &&
    styleSource.includes(".gyro-chat-transcript .gyro-message.is-user") &&
    styleSource.includes("justify-items: end") &&
    styleSource.includes("width: min(100%, var(--gyro-chat-content-width))") &&
    styleSource.includes("max-width: 100%") &&
    styleSource.includes("pointer-events: none") &&
    sourceIncludes(surfaceSource, "isUser || isAssistant ? null") &&
    !sourceIncludes(surfaceSource, "<strong>Workbench activity</strong>") &&
    !sourceIncludes(surfaceSource, "Open terminal\n          </button>"),
  "First chat should default to a clean Codex-style thread with a fixed full-width topbar, provider status recovery, and matching docked composer.",
);
expect(
  styleSource.includes(
    ".gyro-chat-surface.is-thread .gyro-chat-thread-canvas > .gyro-chat-transcript",
  ) &&
    styleSource.includes("scrollbar-width: none") &&
    styleSource.includes(
      ".gyro-chat-surface.is-thread .gyro-chat-transcript::-webkit-scrollbar",
    ) &&
    cssRules(
      styleSource,
      ".gyro-chat-surface.is-thread .gyro-chat-transcript::-webkit-scrollbar",
    ).some(
      (rule) =>
        rule.includes("display: none") &&
        rule.includes("height: 0") &&
        rule.includes("width: 0"),
    ),
  "Chat transcripts should scroll without a visible scrollbar.",
);
expect(
  surfaceSource.includes("function isLoadedTranscriptClipped") &&
    surfaceSource.includes("OVERFLOW_SLACK") &&
    surfaceSource.includes(
      "hasMoreBefore && onLoadEarlier ? (",
    ) &&
    surfaceSource.includes("setIsLoadedChatClipped(isLoadedTranscriptClipped"),
  "Load earlier messages should remain available whenever older durable history exists, even when the loaded page fits on screen.",
);
expect(
  surfaceSource.includes("function safeAssistantLinkUrl") &&
    surfaceSource.includes("onOpenBrowserUrl={onBrowserNavigate}") &&
    surfaceSource.includes("openReplyLink(event, href, onOpenBrowserUrl)") &&
    surfaceSource.includes("function renderBareReplyUrls") &&
    surfaceSource.includes("title={replyLinkHint}"),
  "Reply links should open Gyro's Browser rail on a click and the device browser on a modifier click, including bare URLs.",
);
expect(
  /:root\[data-theme="dark"\] \.gyro-chat-surface:not\(\.is-empty\),[\s\S]*?\.gyro-chat-composer-dock \{\s*background: var\(--gyro-app\);\s*\}/.test(
    styleSource,
  ),
  "Start-chat and in-chat canvases should share the same dark app background.",
);
expect(
  reducerSource.includes("activeChatPanel: panel") &&
    !reducerSource.includes("chatEnvironmentRailOpen: panel !== undefined") &&
    appSource.includes('dispatchWorkbench({ type: "set-chat-panel" });') &&
    !appSource.includes(
      'panel: "environment" });\n        dispatchWorkbench({\n          type: "select-workspace-layout"',
    ),
  "Opening or selecting a chat should use the standard clean thread layout; the panel on the rail must not decide whether the Environment is withdrawn.",
);
expect(
  packageSource.includes('"desktop:bundle"') &&
    packageSource.includes('"desktop:install-local"') &&
    installLocalSource.includes("isInstalledAppRunning") &&
    installLocalSource.includes("waitForInstalledAppState(false)") &&
    installLocalSource.includes("waitForInstalledAppState(true)") &&
    installLocalSource.includes('application id "dev.gyro.desktop"') &&
    readmeSource.includes("target/debug/gyro-desktop") &&
    launchDocsSource.includes("open target/release/bundle/macos/Gyro.app") &&
    launchDocsSource.includes("~/Applications/Gyro.app") &&
    launchDocsSource.includes("generic `exec` Dock icon"),
  "Local app launch docs and scripts should steer users to Gyro.app instead of the raw debug executable.",
);
const updateControlStart = surfaceSource.indexOf(
  "function SidebarUpdateControl",
);
const updateControlSource = surfaceSource.slice(
  updateControlStart,
  surfaceSource.indexOf("function SettingsSidebarContent", updateControlStart),
);
const sidebarFooterStart = surfaceSource.indexOf(
  'className="gyro-sidebar-footer-row"',
);
const sidebarFooterSource = surfaceSource.slice(
  sidebarFooterStart,
  surfaceSource.indexOf("{isIdeSurface ?", sidebarFooterStart),
);
expect(
  surfaceSource.includes('className="gyro-sidebar-update"') &&
    !surfaceSource.includes("gyro-sidebar-update is-windowbar") &&
    surfaceSource.indexOf("<SidebarUpdateControl") >
      surfaceSource.indexOf('className="gyro-sidebar-footer-row"') &&
    updateControlSource.includes("onClick={() => onAction?.(state)}") &&
    updateControlSource.includes("const actionText") &&
    updateControlSource.includes('className="gyro-sidebar-update-label"') &&
    updateControlSource.includes('data-tip-placement="above"') &&
    updateControlSource.includes('state.status === "ready"') &&
    updateControlSource.includes("<RefreshCw") &&
    updateControlSource.includes('role="tooltip"') &&
    updateControlSource.includes("updateVersionTag(state)") &&
    updateControlSource.includes("updateSizeLabel(state)") &&
    styleSource.includes(".gyro-sidebar-update-tip") &&
    styleSource.includes(
      '.gyro-sidebar-update[data-tip-placement="above"] .gyro-sidebar-update-tip',
    ) &&
    !updateControlSource.includes('aria-haspopup="dialog"') &&
    !surfaceSource.includes("function UpdatePopover") &&
    styleSource.includes(".gyro-sidebar-update-button") &&
    styleSource.includes(".gyro-sidebar-footer-row > .gyro-sidebar-update") &&
    sidebarFooterSource.includes("<WorkspacePreparationControl") &&
    sidebarFooterSource.indexOf("<WorkspacePreparationControl") <
      sidebarFooterSource.indexOf("<SidebarUpdateControl") &&
    (surfaceSource.match(/<WorkspacePreparationControl/g) ?? []).length === 2 &&
    styleSource.includes(
      ".gyro-sidebar-footer-row > .gyro-workspace-preparation",
    ) &&
    styleSource.includes(
      "grid-template-columns: auto minmax(0, 1fr) auto auto;",
    ) &&
    styleSource.includes(
      ".gyro-sidebar-footer-row:has(> .gyro-sidebar-update)",
    ) &&
    styleSource.includes("grid-column: 4;") &&
    styleSource.includes("bottom: calc(100% + 8px);") &&
    styleSource.includes("--gyro-update-blue: #356fd6") &&
    styleSource.includes("background: var(--gyro-update-blue)") &&
    styleSource.includes("display: inline-flex") &&
    styleSource.includes("justify-content: center") &&
    styleSource.includes("grid-template-columns: none") &&
    styleSource.includes("border-radius: var(--gyro-radius-pill)") &&
    styleSource.includes("min-height: 30px") &&
    styleSource.includes(".gyro-sidebar-update-label") &&
    !styleSource.includes(".gyro-sidebar-update-indicator") &&
    !surfaceSource.includes("gyro-sidebar-update-indicator") &&
    !styleSource.includes(".gyro-update-popover") &&
    updateControllerSource.includes("import.meta.env.DEV") &&
    /"allowDowngrades": false/.test(
      readFileSync("apps/desktop/src-tauri/tauri.conf.json", "utf8"),
    ) &&
    updateControllerSource.includes("isUpdateVersionNewer") &&
    updateControllerSource.includes(
      "localStorage.setItem(LAST_UPDATE_CHECK_STORAGE_KEY, checkedAt)",
    ) &&
    !updateControllerSource.includes("X-Gyro-Channel") &&
    updateControllerSource.includes("await update.download") &&
    updateControllerSource.includes("await update.install()") &&
    updateControllerSource.includes('invoke("restart_app")') &&
    !appSource.includes("updateRestartBlockers") &&
    !updateControllerSource.includes("restartBlockers") &&
    !updateControllerSource.includes('status: "restart-blocked"') &&
    !surfaceSource.includes("Finish active work first") &&
    tauriSource.includes("fn restart_app") &&
    tauriConfigSource.includes(
      "https://github.com/wytzeh197/Gyro/releases/latest/download/latest.json",
    ) &&
    !tauriConfigSource.includes("GYRO_DEV_UPDATER_PUBKEY") &&
    releaseWorkflowSource.includes("needs: [signing, macos]") &&
    releaseWorkflowSource.includes("merge-multiple: true") &&
    releaseWorkflowSource.includes("scripts/create-updater-manifest.mjs") &&
    releaseWorkflowSource.includes('gh release create "$RELEASE_TAG"') &&
    !releaseWorkflowSource.includes("tauri-apps/tauri-action") &&
    !tauriConfigSource.includes("updates.gyro.dev") &&
    surfaceSource.includes('title="Updates"') &&
    surfaceSource.includes("Public Beta") &&
    surfaceSource.includes('"Check for updates"') &&
    updateStateSource.includes("formatUpdateCheckedAt") &&
    !surfaceSource.includes('label="Release channel"') &&
    !surfaceSource.includes('value="Valid"') &&
    !surfaceSource.includes('value="Today"'),
  "Workspace preparation should appear before the updater beside Settings while Update keeps the right edge.",
);

// The Updates page itself: one status card built on the shared Settings status
// primitive, colour from the theme and the user's accent, only the facts Gyro
// actually has, and a nav row that says an update is waiting.
const updatesSectionStart = surfaceSource.indexOf(
  "aria-busy={isCheckingUpdate}",
);
const updatesSectionSource = surfaceSource.slice(
  updatesSectionStart,
  surfaceSource.indexOf("What\u2019s new", updatesSectionStart),
);
expect(
  updatesSectionStart > 0 &&
    updatesSectionSource.includes('className="gyro-update-card"') &&
    updatesSectionSource.includes("data-level={updateLevel}") &&
    updatesSectionSource.includes("aria-busy={isCheckingUpdate}") &&
    updatesSectionSource.includes("<SettingsStatus status={updateLevel}>") &&
    updatesSectionSource.includes('className="gyro-update-facts"') &&
    updatesSectionSource.includes("updateFactRows.map") &&
    updatesSectionSource.includes(
      'className="gyro-primary-button gyro-update-card-primary"',
    ) &&
    // .gyro-update-primary and its hardcoded blue are retired; every update
    // action uses the shared primary button.
    !updatesSectionSource.includes("gyro-update-primary") &&
    !styleSource.includes(".gyro-update-primary") &&
    updatesSectionSource.includes('aria-live="polite"') &&
    !updatesSectionSource.includes("Unknown") &&
    !updatesSectionSource.includes("gyro-update-pill") &&
    !updatesSectionSource.includes("gyro-update-blue") &&
    !surfaceSource.includes("gyro-update-hero") &&
    !styleSource.includes(".gyro-update-hero") &&
    !styleSource.includes(".gyro-update-pill") &&
    styleSource.includes(".gyro-update-facts") &&
    styleSource.includes(
      '.gyro-update-card[data-level="critical"] .gyro-update-mark',
    ) &&
    surfaceSource.includes('<StatusChip className="gyro-settings-status" dot tone={tone}>') &&
    styleSource.includes(
      "@media (prefers-reduced-motion: reduce) {\n  .gyro-update-card .is-spinning",
    ) &&
    surfaceSource.includes("pendingUpdate={showSidebarUpdate}") &&
    surfaceSource.includes('className="gyro-settings-page-flag"') &&
    surfaceSource.includes("Update available</span>") &&
    styleSource.includes(".gyro-settings-page-flag") &&
    styleSource.includes(
      ".gyro-sidebar-action.is-settings-page:has(> .gyro-settings-page-flag)",
    ),
  "Updates should read as one status card on the shared status and accent tokens with no empty or placeholder cell, and the Settings navigation should mark the Updates row while an update is waiting.",
);
expect(
  updateControllerSource.includes(
    "const UPDATE_CHECK_INTERVAL_MS = 30 * 60 * 1_000",
  ) &&
    updateControllerSource.includes(
      "const UPDATE_CHECK_POLL_INTERVAL_MS = 60 * 1_000",
    ) &&
    updateControllerSource.includes("stateRef.current.status") &&
    updateControllerSource.includes("updateRef.current !== null") &&
    updateControllerSource.includes(
      '["available", "downloading", "ready", "installing"].includes',
    ) &&
    updateControllerSource.includes("retryTimerRef.current = undefined") &&
    updateControllerSource.includes("Number.isFinite(lastCheckedAt)") &&
    updateControllerSource.includes("window.setInterval(") &&
    updateControllerSource.includes("checkIfDue") &&
    updateControllerSource.includes("window.clearInterval(periodicTimer)"),
  "Automatic update checks should run every 30 minutes while Gyro remains open.",
);
expect(
  sourceIncludes(appSource, "const handleComposerAction") &&
    sourceIncludes(appSource, 'case "select-model"') &&
    sourceIncludes(appSource, 'destination: "providers"') &&
    sourceIncludes(appSource, 'openSettingsSection("permissions")') &&
    sourceIncludes(appSource, "const setComposerWorkspaceMode") &&
    sourceIncludes(appSource, "const selectContextFile") &&
    sourceIncludes(appSource, 'title: "Select file"') &&
    sourceIncludes(appSource, "relativeFilePath") &&
    sourceIncludes(
      appSource,
      "isUserSelectedWorkspacePath(chatWorkspacePath)",
    ) &&
    sourceIncludes(
      appSource,
      '"Council needs a folder before starting a chat."',
    ) &&
    sourceIncludes(appSource, 'case "select-no-folder":') &&
    sourceIncludes(appSource, 'startNewChat({ workspacePath: "", carryDraftFrom: activeDraftKey })') &&
    sourceIncludes(appSource, "void openWorkspace();") &&
    sourceIncludes(
      appSource,
      'void selectChatAttachment("workspace-file", undefined, attachmentTarget);',
    ) &&
    sourceIncludes(appSource, 'action.startsWith("start-new-chat-mode:")') &&
    sourceIncludes(appSource, 'type: "set-workbench-mode"') &&
    sourceIncludes(appSource, 'type: "close-tool-panel"') &&
    sourceIncludes(surfaceSource, "workspaceModeLabel") &&
    sourceIncludes(surfaceSource, "projectLabel") &&
    sourceIncludes(surfaceSource, "composerProjectLabel") &&
    sourceIncludes(surfaceSource, "isGeneratedGyroWorkspace") &&
    sourceIncludes(surfaceSource, "startProjectLabel") &&
    sourceIncludes(surfaceSource, "What should we work on?") &&
    !sourceIncludes(surfaceSource, ': "Gyro";') &&
    sourceIncludes(surfaceSource, "gyro-brand-logo gyro-brand-mark") &&
    sourceIncludes(surfaceSource, "gyroLogoTransparentLight") &&
    sourceIncludes(surfaceSource, "gyro-chat-start-brand-word") &&
    sourceIncludes(surfaceSource, 'style={{ width: composerOnly ? "100%" : "min(860px, 100%)" }}') &&
    // The composer measure lives in one token now, not in an inline style that
    // silently outranked the stylesheet.
    !sourceIncludes(surfaceSource, '"min(820px, 100%)"') &&
    styleSource.includes("--gyro-chat-content-width: 760px") &&
    styleSource.includes("grid-template-columns: minmax(0, 1fr)") &&
    styleSource.includes("width: min(860px, 100%)") &&
    !sourceIncludes(surfaceSource, "calc(100vw - 96px)") &&
    styleSource.includes("width: min(var(--gyro-chat-content-width), 100%)") &&
    sourceIncludes(surfaceSource, "What should we do in ") &&
    sourceIncludes(surfaceSource, "Choose folder") &&
    sourceIncludes(
      surfaceSource,
      "canSendChat(hasReadyProvider, workspacePath)",
    ) &&
    sourceIncludes(
      surfaceSource,
      "isGoalComposerActive && !startsGoalSession ? true : canSubmitChat",
    ) &&
    sourceIncludes(
      surfaceSource,
      "if (canSubmitComposer && plainDraft.trim().length > 0)",
    ) &&
    sourceIncludes(
      surfaceSource,
      "disabled={!canSubmitComposer || plainDraft.trim().length === 0}",
    ) &&
    sourceIncludes(surfaceSource, 'action: "select-no-folder"') &&
    sourceIncludes(surfaceSource, 'label: "No folder"') &&
    sourceIncludes(surfaceSource, "!councilResolution?.error") &&
    sourceIncludes(surfaceSource, "const needsProviderSetup =") &&
    sourceIncludes(surfaceSource, "resolveCleanMachinePath") &&
    sourceIncludes(surfaceSource, "branchLabel") &&
    sourceIncludes(surfaceSource, 'action: "select-file"') &&
    sourceIncludes(surfaceSource, 'action: "select-folder"') &&
    sourceIncludes(surfaceSource, '"set-workspace-mode:worktree"') &&
    sourceIncludes(surfaceSource, "New worktree branch") &&
    sourceIncludes(surfaceSource, "Select folder") &&
    sourceIncludes(surfaceSource, "Change folder") &&
    // Workspace-mode picker: "Recommended" sits in the trailing slot so it
    // never wraps the title, and goes once Agent workspace is chosen.
    // Whitespace-tolerant: Prettier wraps the tuple once it outgrows a line.
    /\[\s*"workspace-mode",[\s\S]{0,120}?\?\s*GitBranch\s*:\s*FolderOpen,\s*modeChipLabel/.test(surfaceSource) &&
    sourceIncludes(surfaceSource, 'kind: "workspace-mode"') &&
    !sourceIncludes(surfaceSource, 'title="Where the agent works"') &&
    sourceIncludes(surfaceSource, "badge:") &&
    sourceIncludes(
      surfaceSource,
      'trailingLabel: hasUserWorkspace && workspaceMode !== "worktree" ? "Recommended" : undefined',
    ) &&
    styleSource.includes(".gyro-workspace-mode-picker") &&
    styleSource.includes(".gyro-composer-menu-badge") &&
    !styleSource.includes(".gyro-composer-menu-icon-tile") &&
    workspaceModeSource.includes('"Agent workspace"') &&
    workspaceModeSource.includes('"This folder"') &&
    !workspaceModeSource.includes('"Shared folder"') &&
    !workspaceModeSource.includes("Work in shared folder") &&
    !workspaceModeSource.includes("Use agent workspace") &&
    sourceIncludes(appSource, 'action === "new-chat-select-workspace"') &&
    sourceIncludes(appSource, 'action === "new-local-chat-select-workspace"') &&
    sourceIncludes(appSource, 'action.startsWith("start-new-chat-mode:")') &&
    sourceIncludes(appSource, "startNewChat();"),
  "Composer controls should route to real workspace, provider, permission, branch, and workspace-mode actions.",
);
expect(
  typeSource.includes("export type GitBranchCatalog") &&
    surfaceSource.includes("function branchPopoverItems") &&
    surfaceSource.includes("select-branch:${encodeURIComponent(branch)}") &&
    surfaceSource.includes(
      "Agent workspace keeps this private branch for the chat",
    ) &&
    appSource.includes('branchAction.startsWith("select-branch:")') &&
    appSource.includes('invoke<GitBranchCatalog>("git_checkout_branch"') &&
    appSource.includes('invoke<Session>("set_session_branch"') &&
    !/case "select-branch":\s*setComposerWorkspaceMode/.test(appSource) &&
    tauriSource.includes("git_branch_catalog_impl") &&
    tauriSource.includes("git_checkout_branch_impl") &&
    tauriSource.includes("git_rename_branch_impl") &&
    !tauriSource.includes(
      "commit or stash workspace changes before switching branches",
    ) &&
    appSource.includes('rename ? "git_rename_branch" : "git_create_branch"') &&
    surfaceSource.includes("Switch branch; keep compatible local changes") &&
    surfaceSource.includes("Rename current branch…") &&
    coreSessionsSource.includes("update_session_branch"),
  "Branch controls should list real local branches, preserve compatible edits, reject Git conflicts, support renaming, preserve worktree branches, and persist the active session branch.",
);
expect(
  appSource.includes("CHAT_DRAFTS_STORAGE_KEY") &&
    appSource.includes('"prepare_chat_attachment"') &&
    appSource.includes('"append_chat_context_event"') &&
    appSource.includes('"stop_provider_chat"') &&
    appSource.includes("deriveSessionGoal") &&
    appSource.includes("deriveChatMode") &&
    surfaceSource.includes('action: "select-image"') &&
    surfaceSource.includes('action: "select-video"') &&
    surfaceSource.includes('command: "/video"') &&
    surfaceSource.includes('action: "add-goal"') &&
    appSource.includes('case "add-plan"') &&
    surfaceSource.includes('"set-chat-mode-plan"') &&
    surfaceSource.includes("gyro-composer-attachments") &&
    surfaceSource.includes("gyro-goal-strip") &&
    tauriSource.includes("MAX_CHAT_IMAGE_BYTES") &&
    tauriSource.includes("MAX_CHAT_VIDEO_BYTES") &&
    tauriSource.includes('attachment.kind == "video"') &&
    tauriSource.includes('args.push("--image".into())') &&
    tauriSource.includes('args.push("plan".into())') &&
    tauriSource.includes("ProviderCancellationManager") &&
    coreSessionsSource.includes("GoalUpdated") &&
    coreSessionsSource.includes("ChatModeChanged"),
  "Chat should persist goals, plans, modes, drafts, attachments, and real provider cancellation.",
);
// A research sub-agent is a real provider run in its own session, and every
// provider run is dispatched against a control in the cancellation manager:
// the capability context is bound through it, the broker checks it before each
// tool call, a waiting approval abandons itself when it stops, and timeline and
// usage events read their sequence from it. Without a control of its own the
// child dies before its first token with "provider run is no longer active".
// The child's control also watches the parent chat's stop token, so stopping
// the chat that asked for research stops the research instead of leaving it
// spending in the background while the parent waits on a tool result nobody is
// waiting for any more.
expect(
  tauriSource.includes(
    "CapabilityId::ResearchRun => subagent_capability::execute",
  ) &&
    delegatedAgentRustSource.includes("ChildRunControl::claim(") &&
    subagentRustSource.includes("claim_child_run_control(") &&
    subagentRustSource.includes("release_child_run_control(") &&
    subagentRustSource.includes("ParentStopWatcher::start_until(") &&
    subagentRustSource.includes("ProviderCancellationManager") &&
    subagentRustSource.includes("MAX_CONCURRENT_PROVIDER_RUNS") &&
    delegatedAgentRustSource.includes("drop(control);"),
  "A research sub-agent should claim its own provider run control, watch its parent chat's stop, and release the control when the child turn ends.",
);
// A sub-agent run belongs to the chat that started it. The child session
// records the chat that started it; the store keeps it out of "the latest
// chat", which is what resume and startup mean, and takes it away when the
// chat is deleted; the chat list leaves it out; the menu bar does not report
// its completion as a chat of its own; and the call card that reports the
// research is the way the transcript is opened.
expect(
  delegatedAgentRustSource.includes("create_subagent_session(") &&
    coreSessionsSource.includes("create_subagent_session(") &&
    coreSessionsSource.includes("parent_session_id") &&
    coreSessionsSource.includes("where parent_session_id = ?1") &&
    coreSessionsSource.includes("where parent_session_id is null") &&
    sessionListingSource.includes("parentSessionId") &&
    sessionListingSource.includes("visibleSessionsForProjects") &&
    appSource.includes('from "./session-listing"') &&
    appSource.includes('activity.resource.kind === "chat"') &&
    menuBarStateSource.includes("session?.parentSessionId"),
  "A research sub-agent should record the chat that started it, stay out of the chat list, the latest-chat lookup and the menu bar, and be opened from the call card.",
);
expect(
  coreSessionsSource.includes(
    "create table if not exists mutation_proposals",
  ) &&
    coreSessionsSource.includes("list_pending_mutation_proposals") &&
    coreMutationsSource.includes("decide_mutation_proposal") &&
    coreMutationsSource.includes("atomic_write_workspace_file") &&
    coreMutationsSource.includes("file changed after approval was requested") &&
    tauriSource.includes("create_file_mutation_proposal") &&
    tauriSource.includes("resolve_file_mutation_proposal") &&
    appSource.includes("handleMutationApprovalAction") &&
    appSource.includes("mutationApprovalStatuses") &&
    appSource.includes("resolvedMutationProposalIds") &&
    surfaceSource.includes("function MutationApprovalCard") &&
    surfaceSource.includes('decision: "approve" | "reject"') &&
    surfaceSource.includes("mutationDecisions") &&
    styleSource.includes(".gyro-mutation-approval"),
  "Chat file changes should use durable typed approvals, guarded atomic writes, and restart-safe decision reconciliation.",
);
expect(
  tauriSource.includes("run_provider_chat_with_retry_using") &&
    tauriSource.includes("provider_failure_recovery") &&
    tauriSource.includes('"recoveryKind"') &&
    surfaceSource.includes("providerStatus.recoveryMessage") &&
    surfaceSource.includes("providerNeedsSignIn(providerStatus.recoveryKind)"),
  "Chat recovery should clear stale resume state and distinguish offline, authentication, and retry guidance.",
);
expect(
  // Claude Code wraps its partial messages in a `stream_event` envelope; the
  // release that introduced it turned every reply into a dump of the stream.
  coreProviderStreamSource.includes("fn stream_event_payload") &&
    coreProviderStreamSource.includes(
      'value.get("type").and_then(Value::as_str) == Some("stream_event")',
    ) &&
    coreProviderStreamSource.includes("fn extract_assistant_message_text") &&
    // A stream Gyro cannot read is version drift, not an answer.
    tauriSource.includes(
      "parsed_response.is_none() && output.parsed_stream_json",
    ) &&
    tauriSource.includes("crate::stream_contract_failure") &&
    coreProviderContractSource.includes("STREAM_CONTRACT_MARKER"),
  "A provider stream Gyro cannot read should be reported as version drift instead of answering with the raw transcript.",
);
expect(
  tauriSource.includes('"login-expired"') &&
    tauriSource.includes("fn claude_login_failure") &&
    surfaceSource.includes('recoveryKind === "login-expired"') &&
    surfaceSource.includes(
      "providerSignInLabel(providerStatus.recoveryKind)",
    ) &&
    /connectProvider\(providerId,\s*\{\s*forceLogin:\s*needsSignIn,\s*importedSessionId:\s*event\.sessionId,\s*\}\)/.test(
      appSource,
    ) &&
    /const retryContext:\s*ChatTurnContextSnapshot\s*=\s*\{\s*sessionId:\s*event\.sessionId,\s*preserveDraft:\s*true,\s*retryTurnId:\s*turnId/.test(
      appSource,
    ) &&
    appSource.includes("retryDispatchRef.current") &&
    /sendDraftRef\.current\(userMessage,\s*\{\s*\.\.\.retryContext,\s*retryDispatchGuard/.test(
      appSource,
    ) &&
    appSource.includes(
      "sessionEventsById[event.sessionId] ?? eventsRef.current",
    ) &&
    appSource.includes("item.sessionId === event.sessionId &&") &&
    appSource.includes("if (connected && needsSignIn) replayFailedTurn();") &&
    appSource.includes("if (!forceLogin && result.connectionStatus"),
  "A send rejected over an expired sign-in should offer sign-in, skip the health shortcut that still passes on a stale token, and resend the message once the login succeeds.",
);
// A rejected send against a CLI whose status command still reports a stored
// login: the exact state where Settings claimed a verified Claude Code sign-in
// while chat could not send at all.
let signInRejectionState = workbenchReducer(createInitialWorkbenchState(), {
  type: "record-provider-sign-in-rejection",
  providerId: "anthropic",
});
const rejectedAnthropic = () =>
  signInRejectionState.providerStatuses.find(
    (provider) => provider.id === "anthropic",
  );
const connectedAnthropic = {
  ...providerCatalog.find((provider) => provider.id === "anthropic"),
  authStatus: "connected",
  enabled: true,
};
expect(
  tauriSource.includes("recovery_kind: error") &&
    appSource.includes(
      "recordProviderSignInRejection(streamEvent.providerId)",
    ) &&
    rejectedAnthropic()?.runtimeStatus === "not-logged-in" &&
    !isProviderRuntimeUsable(connectedAnthropic, rejectedAnthropic()),
  "A send the provider rejected over its own sign-in should demote that provider's health.",
);
signInRejectionState = workbenchReducer(signInRejectionState, {
  type: "record-provider-health",
  providerId: "anthropic",
  status: "connected",
  summary: "claude auth status reports a stored login",
  details: { ...parsedConnectedProvider.healthDetails, runtimeStatus: "ready" },
  output: '{"loggedIn":true,"subscriptionType":"max"}',
});
expect(
  rejectedAnthropic()?.connectionStatus === "not-configured" &&
    rejectedAnthropic()?.healthSummary === PROVIDER_SIGN_IN_REJECTED_SUMMARY &&
    providerNeedsSignInRepair(connectedAnthropic, rejectedAnthropic()) &&
    appSource.includes("providerSignInRejectionsRef.current[providerId]") &&
    surfaceSource.includes('? "Sign in again"'),
  "A status command that cannot see an expired token should not clear the rejection that proved it.",
);
signInRejectionState = workbenchReducer(signInRejectionState, {
  type: "clear-provider-sign-in-rejection",
  providerId: "anthropic",
});
signInRejectionState = workbenchReducer(signInRejectionState, {
  type: "record-provider-health",
  providerId: "anthropic",
  status: "connected",
  summary: "claude auth status reports a stored login",
  details: { ...parsedConnectedProvider.healthDetails, runtimeStatus: "ready" },
  output: '{"loggedIn":true,"subscriptionType":"max"}',
});
expect(
  rejectedAnthropic()?.connectionStatus === "connected" &&
    !rejectedAnthropic()?.signInRejectedAt &&
    isProviderRuntimeUsable(connectedAnthropic, rejectedAnthropic()),
  "A completed sign-in should retire the rejection and let health probes speak again.",
);
expect(
  coreSessionsSource.includes("update_session_summary") &&
    coreSessionsSource.includes("summary_updated_at") &&
    tauriSource.includes("derive_session_summary") &&
    typeSource.includes("summaryUpdatedAt?: string") &&
    surfaceSource.includes('"Set session goal"') &&
    surfaceSource.includes('"Set goal and send"') &&
    surfaceSource.includes('role="log"') &&
    surfaceSource.includes('aria-live="polite"') &&
    surfaceSource.includes("session.summary") &&
    styleSource.includes(
      ".gyro-mutation-approval-actions button:focus-visible",
    ),
  "Chat should persist real-response summaries and expose keyboard and screen-reader timeline semantics.",
);
expect(
  styleSource.includes(".gyro-composer-context-row") &&
    styleSource.includes("flex-wrap: wrap") &&
    styleSource.includes("overflow: visible") &&
    !styleSource.includes(
      ".gyro-composer-context-row {\n  align-items: center;\n  background: #16181b;\n  border-top: 1px solid #262a30;\n  display: flex;\n  gap: 5px;\n  min-height: 34px;\n  overflow-x: auto;",
    ),
  "Start composer context row should wrap without rendering a horizontal scrollbar.",
);
expect(
  [
    ["openai", "codex", ["login", "--device-auth"]],
    ["anthropic", "claude", ["auth", "login"]],
    ["kimi", "kimi", ["login"]],
    ["cursor", "cursor-agent", ["login"]],
    ["opencode", "opencode", ["auth", "login"]],
  ].every(([id, command, args]) => {
    const profile = providerLoginProfile(id);
    return (
      profile.command === command &&
      JSON.stringify(profile.args) === JSON.stringify(args) &&
      providerLoginCommandText(profile) === [command, ...args].join(" ")
    );
  }) &&
    appSource.includes('from "./provider-login-profile"') &&
    appSource.includes("const profile = providerLoginProfile(providerId)") &&
    appSource.includes(
      "const commandText = providerLoginCommandText(profile)",
    ) &&
    appSource.includes('"check_provider_health"') &&
    appSource.includes("providerHealthRequest(provider, providerId)") &&
    appSource.includes("configSaveQueueRef.current") &&
    appSource.includes("PROVIDER_AUTH_POLL_ATTEMPTS") &&
    appSource.includes("Gyro will connect automatically.") &&
    appSource.includes("isProviderExecutable(provider.id)") &&
    appSource.includes("isProviderRuntimeUsable(provider, health)") &&
    appSource.includes('provider?.authStatus === "connected"') &&
    appSource.includes('layout: "terminal-grid"') &&
    appSource.includes('tab: "terminal"') &&
    coreProviderHealthSource.includes("pub struct ProviderHealthService") &&
    /command:\s*"codex",\s*args:\s*&\["login", "status"\]/.test(
      coreProviderHealthSource,
    ) &&
    /command:\s*"claude",\s*args:\s*&\["auth", "status"\]/.test(
      coreProviderHealthSource,
    ) &&
    coreProviderHealthSource.includes('"xai"') &&
    coreProviderHealthSource.includes('"XAI_API_KEY"') &&
    coreProviderHealthSource.includes(
      "should_skip_codex_login_for_external_env",
    ) &&
    coreProviderHealthSource.includes("crate::security::redact_secrets") &&
    (tauriSource.includes("fn augmented_gui_path") ||
      tauriSource.includes("augmented_gui_path")) &&
    tauriSource.includes("user_cli_paths") &&
    tauriSource.includes("command_with_gui_path(") &&
    coreCliPathSource.includes(".grok/bin") &&
    coreCliPathSource.includes(".kimi-code/bin") &&
    coreCliPathSource.includes(".npm-global/bin") &&
    appSource.includes('destination: "providers"') &&
    appSource.includes("completeProviderLogin") &&
    workbenchSource.includes('action.destination === "providers"') &&
    !surfaceSource.includes("export function ProvidersSurface") &&
    surfaceSource.includes("Claude Code login and claude auth status") &&
    surfaceSource.includes("Codex sign-in with ChatGPT") &&
    surfaceSource.includes("XAI_API_KEY") &&
    surfaceSource.includes('provider.authStatus === "connected"') &&
    surfaceSource.includes("onToggleProvider?.(provider.id)") &&
    surfaceSource.includes("function ProviderApiKeyField") &&
    surfaceSource.includes("Paste API key") &&
    surfaceSource.includes("Kept on this Mac.") &&
    providerApiKeysSource.includes("set_provider_api_key") &&
    providerApiKeysSource.includes("clear_provider_api_key") &&
    providerApiKeysSource.includes("provider_api_key_status") &&
    nativeProviderApiKeysSource.includes("async fn set_provider_api_key") &&
    nativeProviderApiKeysSource.includes("async fn clear_provider_api_key") &&
    catalogSource.includes("export function providerSupportsApiKey") &&
    coreCredentialsSource.includes("pub fn set_stored_provider_api_key") &&
    surfaceSource.includes("onTestProvider?.(provider.id)") &&
    surfaceSource.includes("gyro-settings-provider-actions") &&
    surfaceSource.includes("providerNeedsSignInRepair(provider, health)") &&
    !surfaceSource.includes('label="Selected model"') &&
    !surfaceSource.includes('className="gyro-provider-model-picker"') &&
    surfaceSource.includes("Refresh models") &&
    appSource.includes('await connectProvider("ollama")') &&
    appSource.includes("onTestProvider={testProvider}") &&
    styleSource.includes(".gyro-settings-provider-actions") &&
    styleSource.includes("/* Minimal provider settings */") &&
    styleSource.includes(
      ".gyro-providers-surface {\n  align-content: start;",
    ) &&
    styleSource.includes("overflow-y: auto") &&
    styleSource.includes("padding: 24px clamp(24px, 3vw, 44px) 120px") &&
    styleSource.includes(".gyro-provider-boundary {\n  display: none;") &&
    styleSource.includes(
      ".gyro-provider-card-body .gyro-settings-row {\n  background: transparent;",
    ) &&
    styleSource.includes(".gyro-settings-surface .gyro-provider-list") &&
    !surfaceSource.includes(
      "Model-provider OAuth is not wired for this provider yet.",
    ),
  "Provider Connect should launch local CLI auth, poll real provider status, and avoid fake settings toggles.",
);
expect(
  surfaceSource.includes('providerReadiness?.status === "blocked"') &&
    surfaceSource.includes("Provider needs attention") &&
    !surfaceSource.includes(
      "gyro-composer-readiness is-${providerReadiness.status}",
    ) &&
    styleSource.includes(".gyro-composer-menu-item.is-warning"),
  "Provider readiness should stay quiet when ready and show blocked errors inside the provider picker.",
);
expect(
  surfaceSource.includes("const dismissActiveComposerPopover = useCallback") &&
    surfaceSource.includes(
      'document.addEventListener("keydown", handleKeyDown)',
    ) &&
    surfaceSource.includes(
      'document.removeEventListener("keydown", handleKeyDown)',
    ) &&
    surfaceSource.includes('if (event.key === "Escape")') &&
    surfaceSource.includes("openMenus.at(-1) !== menu") &&
    /const focusTarget =\s*triggerRef\?\.current \?\?\s*element\.querySelector<HTMLElement>\(\s*'\[aria-haspopup\]\[aria-expanded="true"\]',?\s*\) \?\?\s*returnFocus;/.test(
      surfaceSource,
    ) &&
    /if \(focusTarget\?\.isConnected\)\s*focusTarget\.focus\(\{ preventScroll: true \}\)/.test(
      surfaceSource,
    ),
  "Open composer menus should close with Escape even when the macOS webview does not retain trigger focus.",
);
// Model rail: provider marks in a horizontal row, the previewed provider's
// models beneath them once a mark is clicked, instead of a drill-down.
expect(
  modelRailSource.includes("export const ComposerModelRail = forwardRef(") &&
    modelRailSource.includes('role="tablist"') &&
    modelRailSource.includes('aria-orientation="horizontal"') &&
    modelRailSource.includes('role="menuitemradio"') &&
    // Models change on click or arrow keys only; hovering a mark is inert.
    modelRailSource.includes("onClick={() => setPreviewId(provider.id)}") &&
    !modelRailSource.includes("onPointerEnter") &&
    // Disconnected providers stay on the rail and offer Connect, never a
    // dead "Unavailable" row.
    modelRailSource.includes("onConnect(preview.id)") &&
    surfaceSource.includes("`connect-provider:${providerId}`") &&
    surfaceSource.includes(
      "`select-provider-model:${providerId}:${modelId}`",
    ) &&
    surfaceSource.includes('onComposerAction?.("open-settings:providers")') &&
    // Every tile keeps its brand mark, connected or not.
    surfaceSource.includes("<ProviderLogo") &&
    surfaceSource.includes("providerId={provider.id as ProviderId}") &&
    // Split-screen: each composer prefers its bound session/draft model over
    // the workbench-wide selectedProviderId so panes can diverge.
    surfaceSource.includes("const effectiveProviderId = boundToSession") &&
    surfaceSource.includes("activeProviderId={effectiveProviderId}") &&
    // Connected providers first (A–Z); disconnected dimmed below a divider.
    surfaceSource.includes(
      "Number(right.connected) - Number(left.connected)",
    ) &&
    surfaceSource.includes("isProviderExecutable(provider.id)") &&
    styleSource.includes(".gyro-model-rail-tile.is-disconnected") &&
    styleSource.includes(".gyro-model-rail-tile.is-in-use::after") &&
    styleSource.includes(".gyro-model-rail-divider") &&
    // Switching providers must not resize the card. The list scrolls instead.
    styleSource.includes("--gyro-model-rail-height:") &&
    styleSource.includes("height: var(--gyro-model-rail-height);") &&
    styleSource.includes("max-height: var(--gyro-model-rail-height);") &&
    /\.gyro-model-rail-list,\s*\.gyro-model-rail-dropdown\s*\{[^}]*overflow-y:\s*auto/.test(
      styleSource,
    ) &&
    !surfaceSource.includes('title="Model & effort"') &&
    !appSource.includes('"Model selected"') &&
    appSource.includes("{ notifySuccess: false }"),
  "The model picker should be a provider rail with in-place model lists and connect actions.",
);

// Split-screen chats each bind their own model. Changing the picker in a new
// draft must not rewrite the model chip on every other open pane.
expect(
  sourceIncludes(surfaceSource, "const boundToSession = Boolean(") &&
    sourceIncludes(surfaceSource, "const rawModelId = boundToSession") &&
    sourceIncludes(
      surfaceSource,
      "const providerModelLabel = boundToSession",
    ) &&
    sourceIncludes(appSource, "chatDraftModels") &&
    sourceIncludes(appSource, "setChatDraftModels") &&
    sourceIncludes(appSource, "sessionModelSelectionFromSession") &&
    sourceIncludes(
      appSource,
      "// Bind the pick to this draft pane so other split chats keep theirs.",
    ) &&
    sourceIncludes(
      appSource,
      "sessionModelSelectionFromSession(paneSession)",
    ) &&
    sourceIncludes(appSource, "chatDraftModels[paneDraftKey]") &&
    sourceIncludes(appSource, "chatDraftModels[activeDraftKey]"),
  "Composer model selection should be per session/draft so split panes stay independent.",
);

// Handing a local chat to another model drops foreign resume cursors and
// injects local history so the new model can continue the same thread.
expect(
  coreSessionsSource.includes("clear_all_provider_session_bindings") &&
    coreSessionsSource.includes(
      "model_handoff_clears_provider_resume_bindings",
    ) &&
    tauriSource.includes("compatible_provider_session_binding") &&
    kimiAcpSource.includes(
      "fresh_session_injects_local_history_for_model_handoff",
    ) &&
    kimiAcpSource.includes(
      "this is a fresh agent session for a local Gyro chat handoff",
    ),
  "Model handoff should clear provider resume bindings and inject local history into a fresh agent session.",
);

// Tool rails need the human specifics (command, skill name, path), not only the
// machine tool id that used to paint "Bash · Bash · Bash".
expect(
  tauriSource.includes("activity_note") &&
    tauriSource.includes("fn tool_use_activity") &&
    tauriSource.includes("fn provider_tool_activity_note") &&
    tauriSource.includes("fn extract_provider_activities") &&
    tauriSource.includes('"note": activity.note') &&
    providerTestsSource.includes(
      "tool_use_activities_carry_specifics_not_just_the_tool_name",
    ) &&
    typeSource.includes("activityNote?: string | null") &&
    providerStreamSource.includes("note: streamEvent.activityNote") &&
    runSource.includes('note: text(payload, "note")') &&
    runSource.includes("item.note") &&
    runSource.includes("toolIdentity"),
  "Provider tool activities should carry a note so the run rail can name what each tool ran on.",
);

// Claude plan windows come from stream-json rate_limit_event frames. Gyro does
// not read Claude Code's OAuth token or the account usage endpoint. The update
// tip still reads the archive size.
expect(
  tauriSource.includes("provider_rate_limit_from_claude_stream") &&
    tauriSource.includes("record_streamed_provider_rate_limits") &&
    tauriSource.includes("usage_poll_replaces_stored_windows") &&
    tauriSource.includes("rate_limit_event") &&
    !tauriSource.includes("fetch_anthropic_provider_usage") &&
    !tauriSource.includes("provider_usage_windows_from_anthropic_usage") &&
    !tauriSource.includes("claude_oauth_access_token") &&
    tauriSource.includes("updater_platform_key") &&
    updateStateSource.includes("formatUpdateSize") &&
    updateStateSource.includes("updateSizeLabel") &&
    updateStateSource.includes("updateVersionTag") &&
    updateControllerSource.includes("updateArchiveSize") &&
    updateControllerSource.includes('invoke<string>("updater_platform_key")'),
  "Claude plan windows should come from stream-json rate_limit_event frames, and the update tip should read archive size.",
);

// The model, provider and provider-model panes all resolve to the one rail.
expect(
  surfaceSource.includes('modelMenuPane === "provider-model"') &&
    surfaceSource.includes('activePopover === "provider" && isModelRailPane') &&
    !surfaceSource.includes("modelFlyoutShiftX"),
  "Every model/provider pane should open the model rail.",
);
// Model and effort have independent composer chips with direct menu access.
expect(
  sourceIncludes(surfaceSource, "const modelChipLabel =hasSelectedProvider") &&
    sourceIncludes(
      surfaceSource,
      "pickerModelLabel(modelProviderId, rawModelId,providerModelLabel)",
    ) &&
    sourceIncludes(surfaceSource, ':"Choose model"') &&
    sourceIncludes(surfaceSource, "sessionModel?.modelLabel") &&
    sourceIncludes(surfaceSource, "{modelChipLabel}") &&
    sourceIncludes(surfaceSource, 'className="gyro-effort-chip-label"') &&
    sourceIncludes(
      surfaceSource,
      "reasoningEffortLabel(providerReasoningEffort)",
    ) &&
    sourceIncludes(
      surfaceSource,
      'className="gyro-composer-chip gyro-model-chip gyro-composer-model-trigger"',
    ) &&
    sourceIncludes(
      surfaceSource,
      'className="gyro-composer-chip gyro-effort-chip gyro-composer-effort-trigger"',
    ) &&
    sourceIncludes(
      surfaceSource,
      'toggleProviderPopover("model", event.currentTarget)',
    ) &&
    sourceIncludes(
      surfaceSource,
      'toggleProviderPopover("root", event.currentTarget)',
    ) &&
    sourceIncludes(
      surfaceSource,
      'className="gyro-composer-control gyro-composer-control-effort"',
    ) &&
    sourceIncludes(
      surfaceSource,
      "<ProviderLogo providerId={displayProvider.id} />",
    ) &&
    styleSource.includes(".gyro-model-chip .gyro-provider-logo") &&
    sourceIncludes(
      surfaceSource,
      "const modelMenuItems: ComposerPopoverItem[]",
    ) &&
    sourceIncludes(surfaceSource, 'menuPane: "effort" as const') &&
    sourceIncludes(surfaceSource, 'kind: "disclosure" as const') &&
    sourceIncludes(surfaceSource, 'modelMenuPane === "provider"') &&
    sourceIncludes(surfaceSource, '"gyro-model-menu gyro-effort-picker"') &&
    !sourceIncludes(
      surfaceSource,
      "`${providerLabel} · ${providerModelLabel}`",
    ) &&
    styleSource.includes(".gyro-composer-menu-item.is-setting") &&
    styleSource.includes(".gyro-composer-menu-item.is-disclosure") &&
    styleSource.includes(".gyro-model-chip-effort") &&
    !styleSource.includes(
      ".gyro-composer-menu-item:has(.gyro-provider-logo.is-anthropic):hover",
    ) &&
    !styleSource.includes(
      ".gyro-model-chip:has(.gyro-provider-logo.is-anthropic):hover",
    ),
  "Composer should expose separate model and effort controls with direct access.",
);

// Drilling should feel like one card changing its mind, not a stack of
// differently sized popovers: every pane holds the chip's width, the panel
// grows from the edge it is anchored to, and the menu measures whether it has
// room below before it commits to opening down. Navigation carets stay quiet so
// the accent belongs to the checkmark alone.
expect(
  styleSource.includes(
    ".gyro-composer-control-model > .gyro-composer-popover",
  ) &&
    styleSource.includes(
      ".gyro-composer-control-model .gyro-provider-picker-menu",
    ) &&
    styleSource.includes("transform-origin: bottom right") &&
    styleSource.includes("@keyframes gyro-model-menu-in-up") &&
    styleSource.includes("@keyframes gyro-model-menu-in-down") &&
    styleSource.includes("@keyframes gyro-model-flyout-in") &&
    styleSource.includes(
      ".gyro-composer-popover .gyro-composer-menu-item > svg.gyro-composer-menu-caret",
    ) &&
    styleSource.includes('.gyro-model-chip[aria-expanded="true"]') &&
    surfaceSource.includes('className="gyro-composer-menu-caret"') &&
    surfaceSource.includes("const preferredProviderPlacement") &&
    surfaceSource.includes("setProviderPopoverPlacement") &&
    !surfaceSource.includes(
      'const providerPopoverPlacement = popoverPlacement ?? (isHero ? "down" : "up")',
    ),
  "The model menu should hold one width, animate from its anchor, keep carets neutral, and flip when it cannot open down.",
);
const modelDefaultAcceptSource = appSource.slice(
  appSource.indexOf("const acceptModelStandardPrompt ="),
  appSource.indexOf("const dismissModelStandardPrompt ="),
);
expect(
  indexSource.includes("ModelStandardPromptOverlay") &&
    surfaceSource.includes("export function ModelStandardPromptOverlay") &&
    surfaceSource.includes("Use {modelLabel} by default?") &&
    surfaceSource.includes("Used successfully {usageCount}") &&
    surfaceSource.includes("onNeverSuggest") &&
    surfaceSource.includes('className="gyro-model-default-suggestion"') &&
    styleSource.includes('@import "./model-default-suggestion.css"') &&
    appSource.includes("isSuccessfulModelUseResponse(response)") &&
    (appSource.match(/recordCompletedModelChoice\(/g)?.length ?? 0) === 2 &&
    !appSource.includes("recordModelSelection") &&
    appSource.includes("modelDefaultSuggestionFor(") &&
    appSource.includes("canShowModelDefaultSuggestion") &&
    appSource.includes("dismissModelDefaultSuggestion(") &&
    modelDefaultAcceptSource.includes("await persistConfig(") &&
    modelDefaultAcceptSource.includes("defaultModelId: model.id") &&
    modelDefaultAcceptSource.includes("if (!saved)") &&
    !modelDefaultAcceptSource.includes("saveSessionModel(") &&
    !modelDefaultAcceptSource.includes("selectedProviderId:") &&
    appSource.includes("<ModelStandardPromptOverlay"),
  "Default suggestions should use completed native chat evidence, support decline, and save future defaults without changing active chats.",
);
expect(
  surfaceSource.includes("function useOutsidePointerDismiss") &&
    surfaceSource.includes('document.addEventListener("pointerdown"') &&
    surfaceSource.includes("const path = event.composedPath()") &&
    surfaceSource.includes("path.includes(element)") &&
    surfaceSource.includes("focused.contains(element)") &&
    surfaceSource.includes("const menuRef = useOutsidePointerDismiss") &&
    surfaceSource.includes("event.target === event.currentTarget") &&
    surfaceSource.includes("ref={detailRef}"),
  "Menus, popovers, command palette, and detail panels should dismiss on outside pointer clicks, but a focus move onto an ancestor that still contains the menu must not close it.",
);
expect(
  surfaceSource.includes("triggerRef?: RefObject<HTMLElement | null>") &&
    surfaceSource.includes("path.includes(triggerRef.current)") &&
    // The dismiss scope is the open control itself, not a whole composer, row,
    // or message, so a press on any neighbouring control still closes it.
    ["context", "approval"].every((popover) =>
      surfaceSource.includes(
        `activePopover === "${popover}" ? popoverScopeRef : undefined`,
      ),
    ) &&
    /activePopover === "provider" && modelMenuPane !== "root"\s*\? popoverScopeRef/.test(
      surfaceSource,
    ) &&
    /activePopover === "provider" && modelMenuPane === "root"\s*\? popoverScopeRef/.test(
      surfaceSource,
    ) &&
    // The slash menu scope is attached through a callback ref because the same
    // node is also the composer shell the goal editor measures.
    surfaceSource.includes("slashMenuScopeRef.current = node;") &&
    surfaceSource.includes("composerShellRef.current = node;") &&
    surfaceSource.includes(
      "const slashMenuScopeRef = useOutsidePointerDismiss",
    ) &&
    // The session row menu is a controlled Base UI Menu, which scopes
    // dismissal to the popup and its trigger.
    /<Menu\.Root\s+open=\{isMenuOpen\}\s+onOpenChange=/.test(surfaceSource) &&
    /<Menu\.Root\s+open=\{menuMessageId === message\.id\}\s+onOpenChange=/.test(surfaceSource) &&
    surfaceSource.includes("ref={popoverScopeRef}"),
  "Dropdown dismissal should be scoped to the open control and its trigger, not the surrounding row.",
);
expect(
  menuBarRustSource.includes("pub fn handle_window_event") &&
    menuBarRustSource.includes("tauri::WindowEvent::Focused(false)") &&
    menuBarRustSource.includes("note_outside_dismiss") &&
    menuBarRustSource.includes("took_recent_outside_dismiss") &&
    desktopRustSource.includes("menu_bar::handle_window_event(window, event)"),
  "The menu bar popover should close when the press lands outside it, while the tray icon still toggles.",
);
expect(
  sourceIncludes(surfaceSource, "const contextItems: ComposerPopoverItem[]") &&
    sourceIncludes(surfaceSource, 'action: "attach-files"') &&
    sourceIncludes(surfaceSource, 'label: "Attach files"') &&
    sourceIncludes(surfaceSource, "...(canAttachEditorSnapshot") &&
    sourceIncludes(surfaceSource, 'label: "Editor"') &&
    sourceIncludes(
      surfaceSource,
      'label: sessionGoal?.text ?"Edit goal" : "Save goal"',
    ) &&
    sourceIncludes(surfaceSource, 'label: "Plan"') &&
    !sourceIncludes(surfaceSource, 'label: "Image"') &&
    !sourceIncludes(surfaceSource, 'label: "File"') &&
    !sourceIncludes(surfaceSource, 'label: "Folder"') &&
    !sourceIncludes(surfaceSource, 'label: "Search"') &&
    sourceIncludes(
      surfaceSource,
      'action: chatMode === "plan" ? "set-chat-mode-normal" : "set-chat-mode-plan"',
    ) &&
    sourceIncludes(surfaceSource, "icon: ListChecks") &&
    sourceIncludes(surfaceSource, 'title="Add"') &&
    !sourceIncludes(surfaceSource, 'label: "Photos"') &&
    !sourceIncludes(surfaceSource, 'label: "Spreadsheet"') &&
    !sourceIncludes(surfaceSource, 'label: "Slides"') &&
    !sourceIncludes(surfaceSource, 'label: "Editor snapshot"') &&
    !sourceIncludes(surfaceSource, 'label: "Media"') &&
    !sourceIncludes(
      surfaceSource,
      'detail: "Capture the current saved or unsaved editor text"',
    ) &&
    !sourceIncludes(surfaceSource, "Attach a folder or file") &&
    !sourceIncludes(surfaceSource, "Find commands and files") &&
    sourceIncludes(appSource, 'case "attach-files":') &&
    sourceIncludes(appSource, 'case "select-file":') &&
    sourceIncludes(appSource, 'case "add-plan":') &&
    !sourceIncludes(appSource, "Coming soon") &&
    sourceIncludes(appSource, 'type: "set-chat-panel", panel: "plan"') &&
    styleSource.includes("min-height: 32px"),
  "Composer add popover should stay compact and expose only working context actions.",
);
expect(
  surfaceSource.includes("const slashCommands: ComposerSlashCommand[]") &&
    [
      "/goal",
      "/plan",
      "/normal",
      "/image",
      "/file",
      "/folder",
      "/search",
      "/model",
      "/permissions",
      "/new",
    ].every((command) => surfaceSource.includes(`command: "${command}"`)) &&
    surfaceSource.includes("const filteredSlashCommands") &&
    surfaceSource.includes("setActiveSlashCommandIndex") &&
    surfaceSource.includes('event.key === "ArrowDown"') &&
    surfaceSource.includes('event.key === "ArrowUp"') &&
    surfaceSource.includes('event.key === "Tab"') &&
    surfaceSource.includes('event.key === "Escape"') &&
    /scrollIntoView\(\{\s*block:\s*"nearest",?\s*\}\)/.test(surfaceSource) &&
    surfaceSource.includes("aria-activedescendant") &&
    surfaceSource.includes("runSlashCommand(command)") &&
    surfaceSource.includes('aria-label="Chat commands"') &&
    appSource.includes('case "new-chat":') &&
    styleSource.includes(".gyro-composer-slash-menu") &&
    /\.gyro-composer-slash-menu\s*\{[\s\S]*?bottom:\s*calc\(100% \+ 8px\);[\s\S]*?position:\s*absolute;/.test(
      styleSource,
    ) &&
    !styleSource.includes('.gyro-composer-slash-menu[data-placement="down"]') &&
    !surfaceSource.includes(
      'className="gyro-composer-slash-menu"\n          data-placement',
    ),
  "Chat composer should expose a filtered, keyboard-accessible slash command menu whose actions are wired.",
);
const completionMenuSource = readRepoFile(
  "packages/ui/src/composer-completion-menu.tsx",
);
const heroCompletionMenu = completionMenuGeometry({
  bounds: { left: 0, right: 860, top: 0, bottom: 620 },
  anchor: { left: 270, right: 790, top: 312, bottom: 400 },
  naturalHeight: 418,
  minimumHeight: 110,
  gap: 8,
});
expect(
  heroCompletionMenu.direction === "up" &&
    heroCompletionMenu.height === 296 &&
    (
      surfaceSource.match(
        /<ComposerCompletionMenu[\s\S]*?className="gyro-composer-slash-menu(?: is-commands)?"/g,
      ) ?? []
    ).length === 2 &&
    completionMenuSource.includes(
      "clippingBounds(panel, popoverViewportRect)",
    ) &&
    completionMenuSource.includes('[role="option"][aria-selected="true"]') &&
    completionMenuSource.includes('scrollIntoView({ block: "nearest" })'),
  "Slash and context completions must stay within the owning pane, with keyboard-selected context options visible.",
);
for (const scale of [0.8, 1, 1.15, 1.5]) {
  for (const height of [180, 260, 620]) {
    for (const anchorTop of [20, 70, 150]) {
      const top = Math.min(anchorTop, height - 100);
      const menu = completionMenuGeometry({
        bounds: { left: 0, right: 320, top: 0, bottom: height },
        anchor: { left: 8, right: 312, top, bottom: top + 90 },
        naturalHeight: 418 * scale,
        minimumHeight: 110 * scale,
        gap: 8 * scale,
      });
      const menuTop =
        menu.direction === "overlay"
          ? menu.top
          : menu.direction === "up"
            ? top - 8 * scale - menu.height
            : top + 90 + 8 * scale;
      expect(
        menuTop >= 8 && menuTop + menu.height <= height - 8 && menu.height > 0,
        `Completion menus must fit a ${height}px pane at ${scale} scale with anchor ${anchorTop}.`,
      );
    }
  }
}
expect(
  ["/help", "/branch", "/review", "/test", "/diff", "/compact"].every(
    (command) => surfaceSource.includes(`command: "${command}"`),
  ) &&
    !surfaceSource.includes("available: canCompactContext") &&
    surfaceSource.indexOf('command: "/help"') <
      surfaceSource.indexOf('command: "/compact"') &&
    surfaceSource.includes("description: string") &&
    surfaceSource.includes("available?: boolean") &&
    surfaceSource.includes("const availableSlashCommands") &&
    surfaceSource.includes("const visibleSlashCommands") &&
    surfaceSource.includes("const [isSlashHelpOpen, setIsSlashHelpOpen]") &&
    surfaceSource.includes('command.command === "/help"') &&
    surfaceSource.includes("canCompactContext = false") &&
    surfaceSource.includes('cursor?.kind === "codex-session"') &&
    surfaceSource.includes('event.key === "Enter" || event.key === "Tab"') &&
    surfaceSource.includes('popover: "branch"') &&
    surfaceSource.includes('title="Branches"') &&
    appSource.includes('case "open-source-control":') &&
    appSource.includes('case "run-workspace-test":') &&
    appSource.includes('case "open-diff":') &&
    appSource.includes('case "compact-context":') &&
    appSource.includes("runIdeTask(testTask)") &&
    desktopRustSource.includes("async fn compact_provider_chat") &&
    desktopRustSource.includes('"thread/compact/start"') &&
    desktopRustSource.includes("run_openai_codex_context_compaction") &&
    desktopRustSource.includes("compact_local_provider_chat") &&
    desktopRustSource.includes("contextSummary"),
  "Slash commands should route compaction through native Codex or a local checkpoint for other providers.",
);
const compactAction = appSource.slice(
  appSource.indexOf('case "compact-context":'),
  appSource.indexOf(
    'case "open-terminal-panel":',
    appSource.indexOf('case "compact-context":'),
  ),
);
expect(
  surfaceSource.includes('draft.trim().toLowerCase() === "/compact"') &&
    compactAction.includes('invoke<SessionEvent>("append_user_message"') &&
    compactAction.includes('message: "/compact"') &&
    compactAction.indexOf('"append_user_message"') <
      compactAction.indexOf('"compact_provider_chat"', compactAction.indexOf("const compactionTurnId")) &&
    compactAction.includes(
      "sessionId: compactSessionId, turnId: compactionTurnId",
    ) &&
    desktopRustSource.includes(
      "compact_provider_chat_blocking(worker_app, worker_session_id, run_id)",
    ),
  "Standalone compaction should persist a user message before running and associate compaction activity with that same turn.",
);
expect(
  compactAction.includes(
    "sendingSessionIdsRef.current.has(compactSessionId)",
  ) &&
    compactAction.indexOf("setSessionSending(compactSessionId, true)") <
      compactAction.indexOf('invoke<SessionEvent>("append_user_message"') &&
    compactAction.includes('settleCompaction("done")') &&
    compactAction.includes('"cancelled" : "failed"') &&
    compactAction.includes("setSessionSending(compactSessionId, false)"),
  "Compaction must claim the send slot synchronously, show its outcome, and release the slot on every outcome so later messages queue instead of colliding.",
);
expect(
  styleSource.includes(".gyro-composer-context-wheel") &&
    /\.gyro-composer-context-wheel\s*\{[\s\S]*?height:\s*18px;[\s\S]*?width:\s*18px;/.test(
      styleSource,
    ) &&
    /\.gyro-composer-context-wheel\s*>\s*svg\s*\{[\s\S]*?height:\s*18px;[\s\S]*?width:\s*18px;/.test(
      styleSource,
    ) &&
    sourceIncludes(surfaceSource, 'r="6.5"') &&
    sourceIncludes(surfaceSource, 'pathLength="100"'),
  "Composer context wheel should stay compact while remaining legible.",
);
// Pane width and gutters are checked in the rendered chat contract at every interface size.

expect(
  styleSource.includes("container-type: inline-size;") &&
    styleSource.includes("@container (max-width: 620px)") &&
    styleSource.includes(".gyro-composer-control-approval") &&
    styleSource.includes("@container (max-width: 470px)"),
  "Composer controls should compact before they can overflow a narrow shell.",
);
expect(
  tauriSource.includes("fn normal_chat_requests_plan(message: &str)") &&
    /let automatically_entered_plan\s*=\s*(?:request\.workflow_run_id\.is_none\(\)\s*&&\s*)?request\.mode == ChatMode::Normal\s*&&\s*lease\.is_none\(\)\s*&&\s*normal_chat_requests_plan\(&request\.message\)/.test(
      tauriSource,
    ) &&
    /if automatically_entered_plan\s*\{[\s\S]*?request\.mode = ChatMode::Plan/.test(
      tauriSource,
    ) &&
    tauriSource.includes('"source": "message-intent"') &&
    tauriSource.includes('"plan-mode-fallback"'),
  "Explicit plan requests in Normal chat should enter the real read-only Plan mode and always produce a plan document.",
);

expect(
  // The decision takes the composer's place, like a question: approve, type a
  // change (which stays in Plan mode), or keep planning.
  planModeSource.includes("export function ImplementPlanDock") &&
    planModeSource.includes('aria-label="Implement this plan?"') &&
    planModeSource.includes('onDecision("reject")') &&
    planModeSource.includes('onDecision("approve")') &&
    planModeSource.includes("Yes, implement this plan") &&
    chatSurfaceSource.includes("<ImplementPlanDock") &&
    chatSurfaceSource.includes(
      "onDecision={(decision) => void handlePlanDecision(decision)}",
    ) &&
    chatSurfaceSource.includes(
      "setDismissedPlanDecisionKey(planDecisionKey);",
    ) &&
    // The plan lands in the transcript as a card holding the same document the
    // panel renders. Clicking the card opens that panel, and the card folds
    // to one line while the panel shows it.
    planModeSource.includes("export function PlanCard") &&
    planModeSource.includes("Showing in panel") &&
    planModeSource.includes("onClick={onOpenInPanel ? openFromCard : undefined}") &&
    chatTurnSource.includes("{isPlanResponseTurn && plan?.content ? (") &&
    chatTurnSource.includes("<PlanCard") &&
    chatTurnSource.includes("isOpenInPanel={isPlanInPanel}") &&
    surfaceSource.includes('isPlanInPanel={activeRailPanel === "plan"}') &&
    !surfaceSource.includes("autoOpenedPlanDecisionKeyRef") &&
    !surfaceSource.includes("function PlanDecisionCard") &&
    surfaceSource.includes("!isPlanResponseTurn && !waitingForOpinion ? (") &&
    /activePanel === "plan" &&\s*sessionPlan\?\.content/.test(surfaceSource) &&
    surfaceSource.includes('planView === "document"') &&
    planModeSource.includes('aria-label="Plan view"') &&
    surfaceSource.includes("<PlanPanelHeader") &&
    surfaceSource.includes("content={sessionPlan.content}") &&
    surfaceSource.includes("title={sessionPlan.title}") &&
    surfaceSource.includes("const isPlanReadyForDecision = Boolean(") &&
    surfaceSource.includes('submittedChatMode === "plan"') &&
    surfaceSource.includes("planDecisionKey !== dismissedPlanDecisionKey") &&
    appSource.includes("const handlePlanDecision = useCallback") &&
    appSource.includes(
      'changeChatMode("plan", target?.draftKey ?? activeDraftKey)',
    ) &&
    appSource.includes('sendDraft("Implement the approved plan."') &&
    appSource.includes('mode: "normal"') &&
    appSource.includes("const plan = target?.plan ?? activeSessionPlan") &&
    appSource.includes("preserveDraft: true") &&
    // Questions arrive one at a time with a recommended pick, and the answers
    // fold into an "Asked N questions" run row.
    tauriSource.includes(
      'const GYRO_QUESTIONS_MARKER: &str = "GYRO_QUESTIONS:";',
    ) &&
    tauriSource.includes('object.insert("questions".into(), questions);') &&
    planModeSource.includes("export function questionsFromPayload") &&
    planModeSource.includes("export function formatChatAnswers") &&
    planModeSource.includes("export function useComposerAnswer") &&
    planModeSource.includes("answerRef.current = handler") &&
    planModeSource.includes("gyro-question-option-badge") &&
    planModeSource.includes("export function ChatQuestionAnswers") &&
    chatTurnSource.includes("<ChatQuestionAnswers {...questionAnswers} />") &&
    planModeStyleSource.includes(".gyro-question-dock") &&
    // The card opens out of the text box and a typed answer goes to it; the
    // bar underneath drops only the add-context and approval controls.
    sourceIncludes(surfaceSource, "{writerPickerOpen ? null : overlay}\n        {attachments.length > 0 ? (") &&
    sourceIncludes(surfaceSource, "answerRef={composerAnswerRef}") &&
    sourceIncludes(surfaceSource, "const answerCard = composerAnswerRef.current;") &&
    styleSource.includes(".gyro-composer-input > .gyro-question-dock {") &&
    styleSource.includes(
      "> :is(.gyro-composer-control-context, .gyro-composer-control-approval) {",
    ) &&
    !styleSource.includes(".gyro-composer-shell.has-overlay > .gyro-composer-bar > *") &&
    !styleSource.includes(".gyro-question-dock-other") &&
    !styleSource.includes(".gyro-plan-decision-card") &&
    !styleSource.includes(".gyro-plan-artifact-card") &&
    styleSource.includes(".gyro-plan-rail.is-document"),
  "Plan mode should ask one question at a time, land the plan as a card in the transcript, and open questions and the implement decision out of the composer's text box, which takes a typed answer.",
);

expect(
  timelineSource.includes("const fileEvents: SessionEvent[] = []") &&
    timelineSource.includes("fileEvents.push(event)") &&
    timelineSource.includes("const firstFileEvent = fileEvents[0]") &&
    runSource.includes('case "file":') &&
    runViewSource.includes("displaySteps.map((step)") &&
    sourceIncludes(surfaceSource, "<ChatRunChangeSummary") &&
    sourceIncludes(
      surfaceSource,
      '!isRunning && runModel.phase.name === "done"',
    ) &&
    sourceIncludes(surfaceSource, "const openTurnChanges = (path?: string) =>") &&
    sourceIncludes(surfaceSource, "onOpenChanges?.(path, changedFiles)") &&
    styleSource.includes(".gyro-composer-image-fallback") &&
    styleSource.includes(
      ':root[data-theme="light"]\n  .gyro-chat-thread-topbar\n  .gyro-thread-pill-button',
    ) &&
    styleSource.includes("backdrop-filter: none") &&
    sourceIncludes(
      surfaceSource,
      ') : chatMode !== "plan" && !hasGoalCaption && sessionGoal?.text ? (',
    ) &&
    sourceIncludes(appSource, "const changeChatMode = useCallback") &&
    // Switching the next-message selection preserves the saved goal, but
    // Plan requests must not also start or continue Goal mode.
    !sourceIncludes(appSource, "shouldClearGoal") &&
    sourceIncludes(
      appSource,
      'const turnGoal = turnMode === "plan" ? undefined :',
    ) &&
    sourceIncludes(appSource, 'overrideContext && "goal" in overrideContext') &&
    sourceIncludes(appSource, "const turnMode =") &&
    /chatDraftModesRef\.current\[draftModeKey\]\s*\?\?\s*"normal"/.test(
      appSource,
    ) &&
    sourceIncludes(
      appSource,
      "submittedChatMode={persistedSessionContext.mode}",
    ),
  "Completion-only edit summaries, composer overlays, light context pills, and exclusive Goal/Plan selection should remain enforced.",
);
expect(
  styleSource.includes(
    ".gyro-composer-shell > .gyro-composer-bar,\n.gyro-chat-start",
  ) &&
    styleSource.includes("z-index: 120") &&
    styleSource.includes(
      ".gyro-composer-control:has(.gyro-composer-popover, .gyro-provider-picker)",
    ) &&
    styleSource.includes(
      ".gyro-app-shell.is-sidebar-hidden.is-thread-layout\n  .gyro-chat-surface.is-thread:not(.is-tiled)\n  > .gyro-chat-thread-topbar",
    ) &&
    styleSource.lastIndexOf("z-index: 120") >
      styleSource.lastIndexOf("/* Ordered chat activity"),
  "Composer menus should stay above the composer and hidden-sidebar chat titles should clear native window controls.",
);
expect(
  styleSource.includes("/* Readable composer popovers in Light mode. */") &&
    styleSource.includes(
      ".gyro-context-picker .gyro-composer-menu-item strong",
    ) &&
    styleSource.includes("color: var(--gyro-text)") &&
    styleSource.includes("color: var(--gyro-muted)") &&
    styleSource.includes("background: var(--gyro-control-bg)"),
  "Light-mode composer popovers should keep labels, icons, details, and hover states comfortably readable.",
);
expect(
  sourceIncludes(surfaceSource, 'gated: "Ask for Approval"') &&
    sourceIncludes(surfaceSource, 'auto: "Approve for Me"') &&
    sourceIncludes(surfaceSource, 'direct: "Full Access"') &&
    sourceIncludes(surfaceSource, "gatedLabel: APPROVAL_MODE_LABELS.gated") &&
    sourceIncludes(surfaceSource, "autoLabel: APPROVAL_MODE_LABELS.auto") &&
    sourceIncludes(surfaceSource, "directLabel: APPROVAL_MODE_LABELS.direct") &&
    sourceIncludes(surfaceSource, "function providerApprovalDetails(") &&
    !sourceIncludes(surfaceSource, "OpenAI permissions") &&
    !sourceIncludes(surfaceSource, '"Workspace access"') &&
    !sourceIncludes(surfaceSource, '"Provider permissions"') &&
    ["openai", "anthropic", "xai", "kimi", "gemini", "cursor", "antigravity", "opencode"].every(
      (providerId) => sourceIncludes(surfaceSource, `case "${providerId}":`),
    ) &&
    sourceIncludes(surfaceSource, "detail: approvalCopy.gatedDetail") &&
    // Approve for Me shows a short line; the per-provider rules sit in its tooltip.
    sourceIncludes(surfaceSource, "tooltip: approvalCopy.autoDetail") &&
    sourceIncludes(surfaceSource, "detail: approvalCopy.directDetail") &&
    sourceIncludes(
      surfaceSource,
      "Ask before commands and file edits in this workspace",
    ) &&
    sourceIncludes(
      surfaceSource,
      "Unrestricted file and network access for this chat until you quit Gyro",
    ) &&
    sourceIncludes(surfaceSource, "icon: Hand") &&
    sourceIncludes(surfaceSource, "icon: Clock") &&
    sourceIncludes(surfaceSource, "ApprovalChipIcon") &&
    !sourceIncludes(surfaceSource, 'action: "toggle-access"') &&
    !sourceIncludes(surfaceSource, "Codex settings") &&
    !sourceIncludes(surfaceSource, "Claude settings") &&
    sourceIncludes(surfaceSource, "Ask before running commands") &&
    sourceIncludes(surfaceSource, "Ask before editing files") &&
    sourceIncludes(surfaceSource, "Default access mode") &&
    sourceIncludes(surfaceSource, "onDefaultApprovalModeChange") &&
    sourceIncludes(appSource, "changeDefaultApprovalMode") &&
    sourceIncludes(
      readRepoFile("apps/desktop/src-tauri/src/chat_permissions.rs"),
      "pub(crate) async fn set_chat_access_mode",
    ) &&
    sourceIncludes(
      readRepoFile("apps/desktop/src-tauri/permissions/main-commands.toml"),
      '"set_chat_access_mode"',
    ) &&
    sourceIncludes(surfaceSource, "approvalChipClassName") &&
    sourceIncludes(surfaceSource, 'approvalMode === "direct"') &&
    sourceIncludes(surfaceSource, 'approvalMode === "auto"') &&
    sourceIncludes(surfaceSource, 'action: "set-approval-auto"') &&
    sourceIncludes(surfaceSource, 'kind: "permission-direct"') &&
    styleSource.includes(".gyro-composer-menu-item.is-permission-direct") &&
    sourceIncludes(surfaceSource, '"gyro-composer-chip is-warning"') &&
    sourceIncludes(surfaceSource, "className={approvalChipClassName}") &&
    sourceIncludes(appSource, "approvalNotificationCopy") &&
    sourceIncludes(appSource, "fullAccess: true") &&
    sourceIncludes(
      desktopRustSource,
      "crate::chat_permissions::bind_execution_access(",
    ) &&
    sourceIncludes(desktopRustSource, "request.full_access = false") &&
    sourceIncludes(readRepoFile("apps/desktop/src-tauri/src/chat_permissions.rs"), "request.full_access = true") &&
    sourceIncludes(desktopRustSource, '"danger-full-access"') &&
    readRepoFile("crates/gyro-core/src/provider_permissions.rs").includes(
      '"type": "dangerFullAccess"',
    ) &&
    sourceIncludes(desktopRustSource, '"on-request"'),
  "Permission controls should expose ask, sandboxed auto-approval, and orange Full Access as distinct backend modes.",
);
expect(
  readRepoFile("packages/ui/src/settings-help.tsx").includes(
    'data-setting-key="version-and-build"',
  ) &&
    readRepoFile("packages/ui/src/settings-help.tsx").includes(
      '{version ? `${version} · Beta` : "Version unavailable"}',
    ) &&
    readRepoFile("packages/ui/src/surfaces.tsx").includes("Public Beta"),
  "The Help footer should show a Beta label next to the installed version, and Updates should keep Public Beta.",
);
expect(
  !styleSource.includes(".gyro-tool-panel-reveal") &&
    styleSource.includes(".gyro-sidebar-footer") &&
    styleSource.includes(".gyro-sidebar-windowbar") &&
    styleSource.includes(".gyro-sidebar-restore-button") &&
    styleSource.includes(".gyro-app-shell.is-sidebar-hidden") &&
    styleSource.includes(".gyro-sidebar-titlebar-drag-region") &&
    styleSource.includes(".gyro-main-titlebar-drag-region") &&
    styleSource.includes(".gyro-chat-empty-drag-region") &&
    styleSource.includes(".gyro-titlebar-switch") &&
    styleSource.includes(".gyro-titlebar-switch-option") &&
    styleSource.includes(
      ".gyro-sidebar-persistent-header > .gyro-sidebar-windowbar",
    ) &&
    cssRules(styleSource, ".gyro-sidebar-persistent-header").some((rule) =>
      rule.includes("background: transparent"),
    ) &&
    styleSource.includes(
      ".gyro-ide-sidebar-resizer:focus-visible:not(:hover)::after",
    ) &&
    !styleSource.includes(
      ".gyro-ide-sidebar-resizer:hover::after,\n.gyro-ide-sidebar-resizer:focus-visible::after",
    ) &&
    surfaceSource.includes(
      'className="gyro-sidebar-persistent-header is-settings"',
    ) &&
    cssRules(styleSource, ".gyro-sidebar-windowbar.is-settings").some((rule) =>
      rule.includes("padding-left: 90px"),
    ) &&
    styleSource.includes(
      ".gyro-app-shell:has(.gyro-chat-surface.is-empty) .gyro-sidebar-windowbar",
    ) &&
    styleSource.includes(
      ".gyro-app-shell:has(.gyro-chat-surface.is-thread) .gyro-sidebar-windowbar",
    ) &&
    styleSource.includes("border-bottom-color: transparent") &&
    // macOS draws its own inactive traffic lights. A painted copy never
    // matched their spacing and showed up as a second, offset set.
    !styleSource.includes(".gyro-sidebar-persistent-header::after") &&
    surfaceSource.includes('className="gyro-composer-branch-picker"') &&
    cssRules(styleSource, ".gyro-composer-branch-picker").some(
      (rule) =>
        rule.includes("grid-auto-rows: 40px") &&
        rule.includes("max-height: 172px") &&
        rule.includes("overflow-y: auto"),
    ) &&
    styleSource.includes("margin-right: -4px") &&
    styleSource.includes("padding: 0 8px") &&
    styleSource.includes("height: 58px") &&
    cssRules(styleSource, ".gyro-sidebar-windowbar").some(
      (rule) =>
        rule.includes("height: 48px") &&
        rule.includes("min-height: 48px") &&
        rule.includes("padding: 0 5px 0 84px"),
    ) &&
    surfaceSource.includes('className="gyro-sidebar-restore-cluster"') &&
    surfaceSource.includes('className="gyro-sidebar-window-actions"') &&
    surfaceSource.includes(
      'className="gyro-sidebar-restore-button gyro-sidebar-toggle-button"',
    ) &&
    cssRules(styleSource, ".gyro-sidebar-restore-cluster").some(
      (rule) =>
        rule.includes("height: 52px") &&
        rule.includes("padding-left: 90px") &&
        rule.includes("position: fixed"),
    ) &&
    cssRules(styleSource, ".gyro-sidebar-restore-button").some(
      (rule) =>
        rule.includes("position: static") &&
        rule.includes("height: 28px") &&
        rule.includes("top: auto"),
    ) &&
    cssRules(styleSource, ".gyro-sidebar-restore-button").every(
      (rule) => !rule.includes("top: 16px"),
    ) &&
    styleSource.includes(".gyro-chat-grid.has-multiple-panes") &&
    styleSource.includes(
      ":root[data-theme] .gyro-app-shell > .gyro-sidebar-restore-cluster {",
    ) &&
    styleSource.includes("padding: 6px 8px 4px") &&
    styleSource.includes("text-align: left") &&
    styleSource.includes("margin: auto -8px 0"),
  "Collapsed panel handle should be minimal and the unified sidebar should keep compact chrome, aligned section labels, mode switcher, and bottom settings.",
);
expect(
  !appSource.includes("workspacePath ?? (await open") &&
    appSource.includes('const workspace = workspacePath ?? "";'),
  "Backed session creation should not open the workspace picker.",
);
expect(
  sourceIncludes(appSource, "const startNewChat") &&
    sourceIncludes(
      appSource,
      "const suppressSessionAutoSelectRef = useRef(true)",
    ) &&
    sourceIncludes(appSource, "suppressSessionAutoSelectRef.current = true") &&
    sourceIncludes(appSource, "setActiveSessionId(undefined)") &&
    sourceIncludes(
      appSource,
      'dispatchWorkbench({ type: "set-workbench-mode", mode: draftWorkspaceMode });',
    ) &&
    sourceIncludes(
      appSource,
      "draftWorkspaceModes.current[draftKey] ?? workbench.preferences.defaultWorkspaceMode",
    ) &&
    sourceIncludes(appSource, "onCreateSession={startNewSessionChat}") &&
    sourceIncludes(surfaceSource, "const transcriptState = useMemo") &&
    sourceIncludes(
      surfaceSource,
      "const isEmptyStart = !hasMoreBefore && turns.length === 0 && looseEvents.length === 0",
    ) &&
    sourceIncludes(surfaceSource, "if (isEmptyStart)") &&
    sourceIncludes(surfaceSource, 'aria-label="New Chat"') &&
    // The top bar carries the Environment before the first prompt too, and the
    // start screen has to route its toggle through `toggleEnvironment`.
    /isEnvironmentOpen=\{isEnvironmentPopoverOpen\}[\s\S]*?onToggleEnvironmentRail=\{toggleEnvironment\}[\s\S]*?planItemCount=\{0\}/.test(
      surfaceSource,
    ) &&
    sourceIncludes(surfaceSource, "const isStartEnvironmentRequested = isEmptyStart && isStartEnvironmentOpen") &&
    sourceIncludes(surfaceSource, "isStartEnvironmentRequested) &&") &&
    sourceIncludes(
      surfaceSource,
      'isCompanionPanel ? environmentOverlayKey === environmentKey : activeRailPanel === "environment"',
    ),
  "Cold launch and New chat should keep recent sessions unselected, honor per-draft workspace defaults, and render the start screen from transcript events.",
);
expect(
  !surfaceSource.includes("pane-shell") &&
    !surfaceSource.includes("VITE ready") &&
    !surfaceSource.includes("3 changed") &&
    surfaceSource.includes('aria-label="No terminal panes"') &&
    surfaceSource.includes("hasPanes ? (") &&
    surfaceSource.includes("TerminalActionsMenu") &&
    surfaceSource.includes("No file selected") &&
    surfaceSource.includes("Loading file preview") &&
    appSource.includes(
      'invoke<WorkspaceFileContent>("read_workspace_file_full"',
    ) &&
    tauriSource.includes("write_workspace_file") &&
    appSource.includes("<MonacoEditorPane") &&
    workspaceCodeEditorSource.includes(
      'lazy(() => import("../monaco-editor"))',
    ) &&
    monacoEditorSource.includes("loader.config({ monaco })") &&
    monacoEditorSource.includes("MonacoEnvironment") &&
    monacoEditorSource.includes("export function disposeMonacoModel") &&
    monacoEditorSource.includes("new EditorWorker()") &&
    monacoEditorSource.includes("new TypeScriptWorker()") &&
    workspaceCodeEditorSource.includes("keepCurrentModel") &&
    appSource.includes("function disposeEditorModels") &&
    surfaceSource.includes("renderEditor") &&
    !surfaceSource.includes("gyro-editor-ai-bar") &&
    !surfaceSource.includes("gyro-editor-contextbar") &&
    !surfaceSource.includes("gyro-editor-workbench-row"),
  "IDE and terminal panels should not seed fake activity or skip real file previews.",
);
expect(
  surfaceSource.includes("function EditorGroupPane") &&
    surfaceSource.includes('aria-label="Split editor"') &&
    surfaceSource.includes("Split down") &&
    surfaceSource.includes('"File actions"') &&
    surfaceSource.includes("Revert unsaved changes") &&
    surfaceSource.includes("onContextMenu") &&
    surfaceSource.includes("gyro-sidebar-explorer-toolbar") &&
    surfaceSource.includes('aria-label="New file"') &&
    surfaceSource.includes('aria-label="Source control message"') &&
    surfaceSource.includes('aria-label="Debug adapter command"') &&
    scmFileActionsSource.includes("Discard all local changes in") &&
    surfaceSource.includes(
      "ide?.taskDefinitions.find((item) => item.id === test.id)",
    ) &&
    appSource.includes("const createWorkspacePath = useCallback") &&
    appSource.includes("const renameWorkspacePath = useCallback") &&
    appSource.includes("const deleteWorkspacePath = useCallback") &&
    appSource.includes("const affectedEditorPaths") &&
    appSource.includes("const openSourceControlDiff = useCallback") &&
    appSource.includes("const startIdeDebugSession = useCallback") &&
    appSource.includes("const sendIdeDebugCommand = useCallback") &&
    appSource.includes("const stopIdeDebugSession = useCallback") &&
    appSource.includes("const closesLastReference") &&
    appSource.includes("Discard unsaved changes in") &&
    appSource.includes("useLanguageSessions({") &&
    languageSessionsHookSource.includes("getManager().reconcile(documents)") &&
    languageSessionsHookSource.includes('"lsp_start"') &&
    languageSessionsHookSource.includes('"lsp_request"') &&
    languageSessionsHookSource.includes('"lsp_stop"') &&
    languageSessionsSource.includes('"textDocument/didOpen"') &&
    languageSessionsSource.includes('"textDocument/didChange"') &&
    languageSessionsSource.includes('"textDocument/didClose"') &&
    reducerSource.includes('case "ide-select-group"') &&
    reducerSource.includes('case "ide-rename-path"') &&
    reducerSource.includes('case "ide-delete-path"') &&
    reducerSource.includes("const pathStillOpen") &&
    reducerSource.includes('case "ide-set-language-server"') &&
    surfaceSource.includes("onCloseEditorTab?.(path, group.id)") &&
    surfaceSource.includes('"application/x-gyro-editor-group"') &&
    surfaceSource.includes("onMoveEditorTab?.(path, group.id, fromGroupId)") &&
    appSource.includes("onMoveEditorTab={(path, toGroupId, fromGroupId)") &&
    languageServerRustSource.includes("impl LanguageServerManager") &&
    languageServerRustSource.includes("spawn_lsp_message_reader") &&
    styleSource.includes(".gyro-editor-groups.is-split-right") &&
    styleSource.includes(".gyro-sidebar-ai-chat") &&
    surfaceSource.includes('role="tree"') &&
    surfaceSource.includes('role="treeitem"') &&
    surfaceSource.includes('event.key === "ArrowRight"') &&
    surfaceSource.includes('event.key === "ArrowLeft"') &&
    surfaceSource.includes('event.key === "Enter"') &&
    surfaceSource.includes('event.key === " "') &&
    surfaceSource.includes("explorerRowRefs") &&
    styleSource.includes(".gyro-sidebar-explorer-tree"),
  "Core IDE controls should operate real editor groups, workspace files, Git review, and language-server lifecycles.",
);
expect(
  !surfaceSource.includes("Keychain ready") &&
    !surfaceSource.includes("Gyro v1 Launch Plan") &&
    surfaceSource.includes("No provider"),
  "Provider and rail labels should not imply configured state before setup.",
);

for (const surface of [
  "ChatSurface",
  "IdeSurface",
  "SettingsSurface",
  "AutomationsSurface",
  "ToolsSurface",
  "WorkspaceToolPanel",
]) {
  expect(appSource.includes(`<${surface}`), `Surface not routed: ${surface}`);
}

expect(
  !appSource.includes("const queueProviderHandoff") &&
    !surfaceSource.includes("onQueueProviderHandoff"),
  "The removed legacy provider screen must not retain its handoff action entry point.",
);

for (const surface of [
  "ProvidersSurface",
  "CliWorkspaceSurface",
  "DiffReviewSurface",
  "BrowserPreviewSurface",
]) {
  expect(
    !appSource.includes(`<${surface}`),
    `Standalone surface should not be routed: ${surface}`,
  );
}

expect(
  surfaceSource.includes(
    "workspaceRelativeFilePath(file.path, workspacePath)",
  ) &&
    surfaceSource.includes("compactDiffTree(root)") &&
    surfaceSource.includes(
      "<strong title={selectedFile?.path}>{selectedDisplayPath}</strong>",
    ) &&
    styleSource.includes(
      ".gyro-diff-file-list .gyro-diff-tree-directory {\n  grid-template-columns: 13px 16px minmax(0, 1fr);",
    ) &&
    styleSource.includes(
      ".gyro-diff-file-list .gyro-diff-tree-directory > small",
    ) &&
    styleSource.includes("flex: 0 0 auto;\n  white-space: nowrap;") &&
    appSource.includes("workspaceRelativeFilePath(rawPath, workspacePath)") &&
    appSource.includes("pathFromSessionEvent(\n            event,"),
  "Diff review should show workspace-relative paths, keep directory names on the name column, and not wrap action labels.",
);

for (const className of [
  "gyro-terminal-pane",
  "gyro-terminal-toolbar",
  "gyro-terminal-drag-handle",
  "gyro-terminal-live-body",
  "gyro-xterm-frame",
  "gyro-xterm-host",
  "gyro-terminal-reconnect",
  "gyro-task-transition-row",
  "gyro-automation-layout",
  "gyro-provider-actions",
  "gyro-provider-health",
  "gyro-empty-action-row",
  "gyro-terminal-empty",
  "gyro-code-empty",
  "gyro-browser-console-pill",
  "gyro-account-button",
  "gyro-sidebar-windowbar",
  "gyro-titlebar-switch",
  "gyro-diff-tree-directory",
  "gyro-git-action-strip",
  "gyro-sidebar-section-toggle",
  "gyro-sidebar-more-button",
  "gyro-session-actions",
  "gyro-session-action is-more",
  "gyro-session-menu",
  "gyro-thread-pill-button",
  "gyro-tool-detail-panel",
  "gyro-tool-detail-trigger",
  "aria-expanded",
  "gyro-composer-blocker",
  "gyro-chat-surface.is-empty",
  "gyro-chat-start",
  "gyro-chat-thread-canvas",
  "gyro-chat-composer-dock",
  "gyro-composer-context-row",
  "gyro-provider-status-row",
  "gyro-provider-status-actions",
  "gyro-chat-surface-controls",
  "gyro-plan-rail",
  "gyro-ide-activitybar",
  "gyro-ide-editor-stack",
  "gyro-workspace-route",
  "gyro-workspace-tool-panel",
  "gyro-workspace-tool-panel-head",
  "gyro-tools-surface",
  "gyro-tools-card",
]) {
  expect(
    surfaceSource.includes(className) || styleSource.includes(className),
    `Workbench class missing: ${className}`,
  );
}

expect(
  liveTerminalPaneSource.includes("drawBoldTextInBrightColors: true") &&
    liveTerminalPaneSource.includes("minimumContrastRatio: 4.5") &&
    liveTerminalPaneSource.includes('brightMagenta: "#d19aff"') &&
    liveTerminalPaneSource.includes('magenta: "#be83ff"') &&
    liveTerminalPaneSource.includes('brightYellow: "#ffd166"'),
  "Embedded CLI terminals should preserve visible ANSI accent colors.",
);

expect(
  !/green|is-green/i.test(surfaceSource) &&
    !/green|is-green/i.test(styleSource.replace(/\/\*[\s\S]*?\*\//g, "")),
  "Gyro design surfaces should not use green palette names or green classes.",
);
expect(
  appSource.includes('activeWorkspaceLayout === "terminal-grid"') &&
    appSource.includes("renderWorkspaceToolPanel(true)") &&
    surfaceSource.includes('aria-label="Workspace tools"') &&
    surfaceSource.includes("{!isPrimary && !compactTerminal ? (") &&
    styleSource.includes(
      ".gyro-workspace-tool-panel.is-primary {\n  border-top: 0;\n  grid-template-rows: minmax(0, 1fr);",
    ),
  "Terminal Grid should use the shared panel body without the IDE tool-tab header.",
);
expect(
  surfaceSource.includes(
    '(compact || activeTab === "terminal") && onAddPane',
  ) &&
    surfaceSource.includes(
      'aria-label={compact ? "Add drawer tab" : "New terminal"}',
    ) &&
    surfaceSource.includes('aria-label="Drawer tools"'),
  "The IDE drawer add control should open its tool picker while other terminal surfaces keep direct creation.",
);
expect(
  surfaceSource.includes("showEmbeddedPanel = true") &&
    appSource.includes("showEmbeddedPanel={false}") &&
    surfaceSource.includes('"is-workspace-shell"') &&
    surfaceSource.includes('"is-editor-only"') &&
    surfaceSource.includes("onOpenWorkspaceFile?.(file.path)") &&
    (appSource.includes("onOpenWorkspaceFile={openEditorFile}") ||
      appSource.includes("onOpenWorkspaceFile={openEditorLocation}")) &&
    !surfaceSource.includes(
      '.filter((file) => file.kind === "file")\n          .slice(0, 3)',
    ) &&
    styleSource.includes(".gyro-ide-surface.is-workspace-shell") &&
    styleSource.includes(".gyro-ide-editor-stack.is-editor-only"),
  "Code layout should preserve the IDE editor while using the shared tool panel.",
);

expect(
  surfaceSource.includes('aria-label="Chat options"') &&
    />\s*Rename\s*</.test(surfaceSource) &&
    />\s*Delete\s*</.test(surfaceSource) &&
    surfaceSource.includes("fill={isPinned ?"),
  "Sidebar chat rows should expose hover pin/options controls with rename/delete actions.",
);

expect(
  sourceIncludes(
    readRepoFile("packages/ui/src/workspace-sidebar.tsx"),
    "export function SessionDeleteConfirmOverlay",
  ) &&
    sourceIncludes(
      readRepoFile("packages/ui/src/workspace-sidebar.tsx"),
      'title="Delete this chat?"',
    ) &&
    sourceIncludes(surfaceSource, "Delete this chat?") &&
    surfaceSource.includes("confirmDisabled={isWorking}") &&
    styleSource.includes(".gyro-workbench-confirmation") &&
    sourceIncludes(surfaceSource, "setSessionDeleteCandidate({") &&
    sourceIncludes(surfaceSource, "<SessionDeleteConfirmOverlay") &&
    sourceIncludes(surfaceSource, "onDeleteSession?.(candidate.id)"),
  "Deleting a sidebar chat should confirm in a styled overlay before the session is removed.",
);

expect(
  appSource.includes('type: "close-tool-panel"'),
  "First send should explicitly keep the shared tool panel closed.",
);

for (const transcriptHelper of [
  "isInspectableEvent",
  "toolDetailTitle",
  "formatEventPayload",
]) {
  expect(
    surfaceSource.includes(`function ${transcriptHelper}`),
    `Transcript helper missing: ${transcriptHelper}`,
  );
}

// Parse JSX attributes: an arrow in onDragStart must not truncate the tag
// before its onClick handler, as a <button...> regular expression would.
const buttonTree = ts.createSourceFile("surfaces.tsx", surfaceSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function checkButtonActions(node) {
  if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText(buttonTree) === "button") {
    const attributes = new Set(node.attributes.properties.filter(ts.isJsxAttribute).map(attribute => attribute.name.getText(buttonTree)));
    if (!["onClick", "disabled", "onPointerDown", "onKeyDown"].some(name => attributes.has(name))) {
      failures.push(`Button has no deterministic action: ${node.getText(buttonTree)}`);
    }
  }
  ts.forEachChild(node, checkButtonActions);
}
checkButtonActions(buttonTree);

for (const secretPattern of [
  /sk-[A-Za-z0-9_-]{20,}/,
  /AIza[0-9A-Za-z_-]{20,}/,
]) {
  expect(
    !secretPattern.test(appSource) && !secretPattern.test(surfaceSource),
    `Potential raw secret found: ${secretPattern}`,
  );
}

expect(
  surfaceSource.includes('value={isIdeSidebar ? "workspace" : "sessions"}') &&
    styleSource.includes(".gyro-titlebar-switch-option.is-active") &&
    styleSource.includes("justify-content: center") &&
    styleSource.includes("font-weight: 400") &&
    styleSource.includes("font-weight: 500") &&
    styleSource.includes("line-height: calc(16px * var(--gyro-ui-scale, 1))") &&
    styleSource.includes("transition: transform var(--gyro-motion)") &&
    styleSource.includes("@keyframes gyro-native-surface-enter"),
  "Sessions and Workspace switching should use centered reference typography, the shared sliding indicator, and restrained surface motion.",
);

expect(
  (styleSource.match(/--gyro-motion:/g) ?? []).length === 1 &&
    styleSource.includes(
      "--gyro-premium-hairline: rgba(255, 255, 255, 0.14)",
    ) &&
    styleSource.includes("--gyro-radius-md: 8px") &&
    styleSource.includes(
      "--gyro-motion: calc(130ms * var(--gyro-motion-factor, 1))",
    ) &&
    styleSource.includes("--gyro-app: #161618") &&
    styleSource.includes("--gyro-pane: var(--gyro-app)") &&
    styleSource.includes("--gyro-hero-composer: var(--gyro-surface)") &&
    styleSource.includes("--gyro-user-main: #ffffff") &&
    styleSource.includes("--gyro-user-secondary: #ffffff") &&
    styleSource.includes("var(--gyro-user-main) 86%") &&
    styleSource.includes(':root[data-theme="light"]') &&
    styleSource.includes("--gyro-app: #f9f8f7") &&
    styleSource.includes("--gyro-sidebar: #f5f4f2") &&
    styleSource.includes("--gyro-premium-hairline: rgba(32, 32, 32, 0.1)") &&
    styleSource.includes("var(--gyro-user-main) 82%") &&
    styleSource.includes("--gyro-secondary-accent") &&
    surfaceSource.includes('label="Primary accent"') &&
    surfaceSource.includes('label="Secondary accent"') &&
    surfaceSource.includes(
      'detail="Supporting icons, badges, and quiet highlights."',
    ) &&
    readRepoFile("packages/ui/src/appearance-runtime.ts").includes('"--gyro-user-main"') &&
    readRepoFile("packages/ui/src/appearance-runtime.ts").includes('"--gyro-user-secondary"') &&
    styleSource.includes("Large surfaces stay neutral") &&
    !styleSource.includes("var(--gyro-secondary-accent) 1.5%") &&
    styleSource.includes("outline: 2px solid var(--gyro-accent)"),
  "The premium graphite system should keep one token authority with thin hairlines, fast motion, and dark/light accent parity.",
);

expect(
  surfaceSource.includes("export function IdeStatusBar") &&
    surfaceSource.includes('aria-label="Workspace status"') &&
    appSource.includes("<IdeStatusBar") &&
    styleSource.includes(
      ".gyro-workspace-route.is-code > .gyro-editor-statusbar",
    ) &&
    styleSource.includes("var(--gyro-ide-status-height)") &&
    styleSource.includes(".gyro-editor-statusbar-group.is-secondary") &&
    styleSource.includes("grid-template-rows: minmax(0, 1fr);") &&
    styleSource.includes(".gyro-code-surface .monaco-editor-background"),
  "Workspace should keep the global status bar below the editor and tool panel with compact left and right metadata groups.",
);

expect(
  new Set(workspaceCommandRegistry.map((command) => command.id)).size ===
    workspaceCommandRegistry.length &&
    new Set(workspaceViewContainers.map((view) => view.id)).size ===
      workspaceViewContainers.length &&
    new Set(workspacePanelContributions.map((panel) => panel.id)).size ===
      workspacePanelContributions.length &&
    workspaceViewContainers.some(
      (view) => view.id === "settings" && view.placement === "secondary",
    ) &&
    surfaceSource.includes("<WorkspaceActivityRail") &&
    surfaceSource.includes("workspaceCommandRegistry.map") &&
    surfaceSource.includes("workspacePanelContributions.map") &&
    styleSource.includes(".gyro-workspace-activity-rail") &&
    styleSource.includes("--gyro-workspace-activity-rail-width: 44px"),
  "Workspace shell views, panels, and palette actions should share registries and render in an independent Activity Rail.",
);

const workspaceRailFoundationStart = styleSource.indexOf(
  "/* Workspace shell foundation: an animated Activity Rail beside shared navigation. */",
);
const workspaceRailFoundationEnd = styleSource.indexOf(
  "/* ==========================================================================\n" +
    "   Split screen: tiled chat panes",
  workspaceRailFoundationStart,
);
// Keep this assertion focused on the Activity Rail section. Other workspace
// refinements legitimately use :has(), so scanning the entire tail of the
// stylesheet turned a later editor-seam rule into a false rail regression.
const workspaceRailFoundation = styleSource.slice(
  workspaceRailFoundationStart,
  workspaceRailFoundationEnd === -1
    ? styleSource.length
    : workspaceRailFoundationEnd,
);
expect(
  surfaceSource.includes(
    'data-workspace-activity-rail={isIdeSurface ? "visible" : "hidden"}',
  ) &&
    surfaceSource.includes(
      'isIdeSurface ? "is-workspace-chrome-active" : ""',
    ) &&
    surfaceSource.includes("aria-hidden={!isVisible}") &&
    surfaceSource.includes("tabIndex={isVisible ? undefined : -1}") &&
    surfaceSource.includes('[data-sidebar-mode="sessions"]') &&
    workspaceRailFoundation.includes(
      "--gyro-workspace-activity-rail-width: 0px",
    ) &&
    workspaceRailFoundation.includes(
      ".gyro-app-shell.is-chat-shell.is-workspace-shell",
    ) &&
    workspaceRailFoundation.includes(
      ".gyro-app-shell.is-workspace-shell.is-workspace-chrome-active",
    ) &&
    workspaceRailFoundation.includes(
      "--gyro-workspace-activity-rail-width: 44px",
    ) &&
    workspaceRailFoundation.includes(
      ".gyro-app-shell.is-workspace-shell.is-sidebar-hidden",
    ) &&
    workspaceRailFoundation.includes(
      "--gyro-workspace-sidebar-column-width: 0px",
    ) &&
    workspaceRailFoundation.includes(
      "grid-template-columns:\n    var(--gyro-workspace-activity-rail-width)\n    var(--gyro-workspace-sidebar-column-width) minmax(0, 1fr)",
    ) &&
    // The rail keeps a cell while the IDE is closed, so it shares the content
    // row: a row of its own pushes the sidebar and the page down the window.
    cssRules(
      styleSource,
      ".gyro-app-shell.is-workspace-shell > .gyro-workspace-activity-rail",
    ).some((rule) => rule.includes("grid-row: 1")) &&
    workspaceRailFoundation.includes(
      '.gyro-workspace-activity-rail[data-visible="true"]',
    ) &&
    surfaceSource.includes(
      'activeDestination !== "settings" && !isIdeSurface',
    ) &&
    workspaceRailFoundation.includes(".gyro-workspace-activity-rail::after") &&
    // The divider still clears the native controls, but now starts below the
    // sidebar panel's rounded corner instead of squaring off against it.
    cssRules(styleSource, ".gyro-workspace-activity-rail::after").some(
      (rule) =>
        rule.includes("top: calc(48px + var(--gyro-workspace-panel-radius))") &&
        rule.includes("right: 0"),
    ) &&
    workspaceRailFoundation.includes("--gyro-workspace-panel-radius: 10px") &&
    // The rail, the titlebar band and the corner must resolve one shared tone.
    workspaceRailFoundation.includes(
      "--gyro-workspace-chrome: color-mix(\n    in srgb,\n    var(--gyro-sidebar) 92%,\n    black 8%\n  )",
    ) &&
    cssRules(styleSource, ".gyro-workspace-activity-rail").some((rule) =>
      rule.includes("background: var(--gyro-workspace-chrome)"),
    ) &&
    cssRules(
      styleSource,
      ".gyro-app-shell.is-workspace-chrome-active > .gyro-sidebar::before",
    ).some(
      (rule) =>
        rule.includes("background: var(--gyro-workspace-chrome)") &&
        !rule.includes("border-bottom:") &&
        rule.includes("height: 48px"),
    ) &&
    cssRules(
      styleSource,
      ".gyro-app-shell.is-workspace-chrome-active > .gyro-sidebar::after",
    ).some(
      (rule) =>
        rule.includes("radial-gradient") &&
        rule.includes("var(--gyro-border-soft)") &&
        rule.includes("top: 48px") &&
        rule.includes("width: var(--gyro-workspace-panel-radius)"),
    ) &&
    workspaceRailFoundation.includes("pointer-events: none") &&
    workspaceRailFoundation.includes(
      "visibility 0s linear var(--gyro-motion-slow)",
    ) &&
    workspaceRailFoundation.includes(
      "@media (prefers-reduced-motion: reduce)",
    ) &&
    !workspaceRailFoundation.includes(":has(.gyro-workspace-route.is-code)"),
  "Workspace and Sessions should share a stable shell while the Workspace-only Activity Rail animates accessibly between 44px and zero, keeps its divider below native window controls, and avoids a duplicate Settings footer.",
);

expect(
  cssRules(
    styleSource,
    ":root[data-theme]\n  .gyro-app-shell.is-workspace-chrome-active\n  .gyro-sidebar-windowbar:not(.is-settings)",
  ).some((rule) => rule.includes("background: transparent")) &&
    styleSource.indexOf(
      ":root[data-theme] .gyro-sidebar .gyro-sidebar-windowbar",
    ) <
      styleSource.indexOf(
        ".gyro-app-shell.is-workspace-chrome-active\n  .gyro-sidebar-windowbar:not(.is-settings)",
      ),
  "Workspace title bar stays clear of the chrome band so the activity rail and the 48px header are one tone behind the traffic lights.",
);

expect(
  workspaceCommandForKeybinding(
    {
      key: "F",
      altKey: false,
      ctrlKey: false,
      metaKey: true,
      shiftKey: true,
    },
    "mac",
  )?.id === "search-files" &&
    workspaceCommandForKeybinding(
      {
        key: "m",
        altKey: false,
        ctrlKey: true,
        metaKey: false,
        shiftKey: true,
      },
      "other",
    )?.id === "show-problems" &&
    workspaceCommandForKeybinding(
      {
        key: "`",
        altKey: false,
        ctrlKey: true,
        metaKey: false,
        shiftKey: true,
      },
      "mac",
    )?.id === "new-terminal" &&
    workspaceCommandForKeybinding(
      {
        key: "f",
        altKey: false,
        ctrlKey: false,
        metaKey: true,
        shiftKey: false,
      },
      "mac",
    ) === undefined &&
    appSource.includes("workspaceCommandForKeybinding(") &&
    appSource.includes("runCommandPaletteCommand(workspaceCommand.id)"),
  "Workspace command keybindings should resolve from the shared registry with exact platform modifiers.",
);

expect(
  typeSource.includes('| { kind: "file"; path: string }') &&
    surfaceSource.includes("const fileEntries = useMemo") &&
    surfaceSource.includes("id: `file:${file.path}`") &&
    surfaceSource.includes('entry.selection.kind === "file"') &&
    surfaceSource.includes('onSelectWorkspaceLayout("code")') &&
    surfaceSource.includes("onSelectFile?.(entry.selection.path)") &&
    appSource.includes("files={visibleWorkspaceFiles}") &&
    appSource.includes("recentFilePaths={paletteFilePaths}") &&
    sourceIncludes(appSource, "useMemo(() => fileTabs.map((tab) => tab.path), [fileTabs])"),
  "Global search should provide a Workspace Quick Open path that prioritizes open files and routes selections into the code surface.",
);

const configuredSearchGlobs = workspaceSearchGlobs(
  "src/**, *.{ts,tsx}, src/**",
  "node_modules/**, dist/**",
);
expect(
  configuredSearchGlobs.join("|") ===
    "src/**|*.{ts,tsx}|!node_modules/**|!dist/**" &&
    workspaceSearchGlobText(configuredSearchGlobs, "include") ===
      "src/**, *.{ts,tsx}" &&
    workspaceSearchGlobText(configuredSearchGlobs, "exclude") ===
      "node_modules/**, dist/**" &&
    surfaceSource.includes('aria-label="Files to include"') &&
    surfaceSource.includes('aria-label="Files to exclude"') &&
    surfaceSource.includes("workspaceSearchGlobs("),
  "Workspace Search should preserve include and exclude glob configuration, including brace patterns.",
);

expect(
  styleSource.includes("@media (prefers-reduced-motion: reduce)") &&
    styleSource.includes("animation-duration: 0.01ms !important") &&
    styleSource.includes("transition-duration: 0s !important"),
  "Premium motion should respect the system reduced-motion preference.",
);

expect(
  appSource.includes("theme={resolvedTheme}") &&
    appSource.includes('themePreference === "system"') &&
    appSource.includes("function storedThemeMode") &&
    /mode:\s*"system",\s*label:\s*"System"/.test(surfaceSource) &&
    surfaceSource.includes('mode: "light", label: "Light"') &&
    surfaceSource.includes('mode: "dark", label: "Dark"') &&
    surfaceSource.includes("onThemeChange(mode)") &&
    liveTerminalPaneSource.includes("function terminalThemeFor") &&
    liveTerminalPaneSource.includes(
      "terminal.options.theme = terminalThemeFor(theme, hostRef.current)",
    ) &&
    liveTerminalPaneSource.includes('background: "#f5f5f5"') &&
    liveTerminalPaneSource.includes('background: "#0f0f10"') &&
    liveTerminalPaneSource.includes('brightMagenta: "#d19aff"') &&
    liveTerminalPaneSource.includes('brightYellow: "#ffd166"'),
  "System, dark, and light preferences should resolve before live terminals update their palette in place.",
);

expect(
  appSource.includes(
    'cleanMachinePath.nextAction === "open-settings:providers"',
  ) && surfaceSource.includes("Run ollama pull <model>, then test Ollama…"),
  "The global readiness notice and composer should give Ollama no-models states the same repair path.",
);

expect(
  captureFixtureSource.includes('command === "create_desktop_session"') &&
    captureFixtureSource.includes('command === "append_user_message"') &&
    captureFixtureSource.includes('command === "run_provider_chat"') &&
    captureFixtureSource.includes('command === "set_session_model"') &&
    captureFixtureSource.includes('command === "delete_session"') &&
    captureFixtureSource.includes('command === "get_session_usage_totals"') &&
    captureFixtureSource.includes("captureEventsBySessionId") &&
    captureFixtureSource.includes("__TAURI_EVENT_PLUGIN_INTERNALS__") &&
    captureFixtureSource.includes(
      "unregisterListener(_event: string, id: number)",
    ) &&
    captureFixtureSource.includes("Capture response:") &&
    captureFixtureSource.includes("no provider was contacted"),
  "The browser capture fixture should exercise a completed local send without contacting a provider or leaving Tauri listener cleanup broken.",
);

expect(
  appSource.includes("const retireSideChatSessions = useCallback") &&
    appSource.includes("deleteSideChatSession(sessionId).then((deleted) =>") &&
    appSource.includes("if (!deleted) return;") &&
    appSource.includes('type: "forget-side-chat-sessions"') &&
    appSource.includes(
      "removing it here would let a failed deletion leak into history",
    ),
  "Temporary Side chats should stay hidden until their backend session deletion succeeds.",
);

expect(
  surfaceSource.includes('aria-label="Resize companion"') &&
    surfaceSource.includes('aria-orientation="vertical"') &&
    surfaceSource.includes("aria-valuenow={resizeWidth}") &&
    surfaceSource.includes("onKeyDown={resizeWithKeyboard}") &&
    surfaceSource.includes('role="separator"') &&
    surfaceSource.includes("keyboardChatCompanionWidth(") &&
    styleSource.includes(".gyro-chat-companion-resizer:focus-visible") &&
    cssRules(styleSource, ".gyro-chat-companion-resizer::after").some((rule) =>
      rule.includes("width: 1px"),
    ),
  "The companion dock resizer should be keyboard-operable with a precise visible seam and a forgiving drag target.",
);

expect(
  appSource.includes(
    'Array.isArray(activeOutput.lines) ? activeOutput.lines : [])\n              .filter((line) => typeof line === "string")',
  ),
  "Workspace context capture should tolerate malformed persisted output channels instead of crashing the app.",
);

expect(
  monacoEditorSource.includes("createMonacoTheme(mode)") &&
    readRepoFile("packages/ui/src/editor/themes/workspace-colors.ts").includes(
      '"editor.background": "#151517"',
    ) &&
    readRepoFile("packages/ui/src/editor/themes/workspace-colors.ts").includes(
      '"editor.lineHighlightBackground": "#1e1e22"',
    ) &&
    appSource.includes(
      "stickyScroll: { enabled: !limited, maxLineCount: 3 }",
    ) &&
    workspaceCodeEditorSource.includes(
      'theme={theme === "light" ? "gyro-light" : "gyro-dark"}',
    ),
  "The IDE editor should match the Sessions neutral palette and retain built-in navigation aids.",
);

expect(
  styleSource.includes(
    ".gyro-chat-start .gyro-composer-shell.is-hero.has-provider",
  ) &&
    styleSource.includes(
      ".gyro-composer-shell.is-hero.has-provider\n  > .gyro-composer-bar",
    ) &&
    styleSource.includes(
      ".gyro-composer-shell.is-hero.has-provider\n  > .gyro-composer-context-row",
    ) &&
    styleSource.includes("Hero composer: one coherent surface") &&
    styleSource.includes(
      "border-top: 1px solid var(--gyro-premium-hairline-soft)",
    ),
  "The hero composer should render as one bordered surface without nested card borders.",
);

for (const heroThemeToken of [
  "--gyro-hero-heading",
  "--gyro-hero-composer",
  "--gyro-hero-context",
  "--gyro-hero-border",
  "--gyro-hero-text",
  "--gyro-hero-muted",
  "--gyro-hero-placeholder",
  "--gyro-hero-send",
  "--gyro-hero-shadow",
]) {
  expect(
    (styleSource.match(new RegExp(heroThemeToken, "g")) ?? []).length >= 3,
    `Hero composer theme token should be defined in both themes and consumed: ${heroThemeToken}`,
  );
}

expect(
  styleSource.includes("color: var(--gyro-hero-heading)") &&
    styleSource.includes("background: var(--gyro-hero-composer)") &&
    styleSource.includes("background: var(--gyro-hero-context)") &&
    styleSource.includes("caret-color: var(--gyro-hero-text)") &&
    styleSource.includes("color: var(--gyro-hero-placeholder)") &&
    styleSource.includes("opacity: 1") &&
    styleSource.includes("background: var(--gyro-hero-send)"),
  "The welcome and in-chat composer text, caret, and placeholder should consume semantic colors in both light and dark mode.",
);

expect(
  styleSource.includes(
    ".gyro-app-shell.is-chat-shell .gyro-account-button:hover",
  ) &&
    styleSource.includes(
      "background: color-mix(in srgb, var(--gyro-text) 5%, transparent)",
    ),
  "The persistent Settings footer should use a subtle theme-aware hover instead of a dark navigation pill.",
);

for (const compactMenuSelector of [
  ".gyro-composer-popover-title",
  ".gyro-composer-menu-item:disabled",
  ".gyro-account-menu-row.is-muted",
  ".gyro-agent-launcher-menu strong",
  '.gyro-popup__item[data-tone="danger"]',
]) {
  expect(
    styleSource.includes(compactMenuSelector),
    `Compact menu state should have explicit theme parity: ${compactMenuSelector}`,
  );
}

expect(
  styleSource.includes(
    "var(--gyro-accent) 12%,\n    var(--gyro-surface-raised) 88%",
  ) &&
    styleSource.includes(
      "color-mix(in srgb, var(--gyro-faint) 82%, var(--gyro-muted) 18%)",
    ),
  "Open menus should keep selected and disabled rows readable in both themes.",
);

expect(
  surfaceSource.includes('kind: "permission-direct"') &&
    styleSource.includes(".gyro-composer-menu-item.is-permission-direct") &&
    styleSource.includes(
      ':root[data-theme="light"] .gyro-chat-start .gyro-composer-chip.is-warning',
    ) &&
    styleSource.includes("color: var(--gyro-warn)") &&
    styleSource.includes("background: transparent") &&
    styleSource.includes("border-color: transparent") &&
    styleSource.includes("color: var(--gyro-warn)"),
  "Full Access should use the theme-aware warning color on a transparent menu and composer control.",
);

const requiredViewports = [
  "860x620 compact",
  "1280x720",
  "1440x900",
  "1728x1117",
];

for (const token of [
  "--gyro-space-compact",
  "--gyro-space-standard",
  "--gyro-space-comfortable",
  "--gyro-space-section",
  "--gyro-status-running",
  "--gyro-status-waiting",
  "--gyro-status-success",
  "--gyro-status-failed",
  "--gyro-status-cancelled",
]) {
  expect(
    styleSource.includes(token),
    `Shared v0.2 design token missing: ${token}`,
  );
}

expect(
  tauriSource.includes("next_provider_event_sequence") &&
    typeSource.includes("sequence: number") &&
    appSource.includes("providerStreamOrderRef") &&
    coreSessionsSource.includes("fn read_recent_event_tail(") &&
    coreSessionsSource.includes("file.sync_data()"),
  "Reliability contract should cover ordered IPC, durable writes, and tail-based recovery.",
);

expect(
  surfaceSource.includes("gyro-usage-provider-select") &&
    surfaceSource.includes('aria-label="Usage provider"') &&
    surfaceSource.includes('aria-label="Refresh provider usage"') &&
    surfaceSource.includes('label="Usage visualization"') &&
    surfaceSource.includes("`${remaining.percentLabel} left`") &&
    surfaceSource.includes("<small>left</small>") &&
    surfaceSource.includes(
      '"--usage": `${(remaining.percent ?? 0) * 3.6}deg`',
    ) &&
    surfaceSource.includes("This provider does not report plan windows. View recorded usage in Tokens.") &&
    surfaceSource.includes("level not reported") &&
    surfaceSource.includes('aria-label="Plan usage limits"') &&
    surfaceSource.includes('className="gyro-composer-limit-summary"') &&
    surfaceSource.includes("limitWindows.map((window)") &&
    styleSource.includes(".gyro-composer-limit-summary"),
  "Usage settings should select a provider, switch bars or wheels, and represent unsupported provider quotas honestly.",
);

const usageHookSource = readRepoFile("apps/desktop/src/use-provider-usage.ts");
expect(
  usageHookSource.includes(
    'invoke<ProviderUsageSnapshot>(\n          "get_provider_usage"',
  ) &&
    appSource.includes("refreshProviderUsage(selectedUsageProviderId)") &&
    usageHookSource.includes("PROVIDER_USAGE_REFRESH_INTERVAL_MS") &&
    usageHookSource.includes("refreshInBackground") &&
    usageHookSource.includes('window.addEventListener("focus"') &&
    usageHookSource.includes('document.addEventListener("visibilitychange"') &&
    usageHookSource.includes("providerUsageInFlightRef") &&
    usageHookSource.includes("providerUsageAfterError(") &&
    readRepoFile("apps/desktop/src/provider-usage-state.ts").includes(
      'status: hasCachedWindows ? "available" : "error"',
    ) &&
    appSource.includes("providerUsageByProvider={providerUsageByProvider}") &&
    tauriSource.includes('"account/rateLimits/read"') &&
    tauriSource.includes("CODEX_USAGE_TIMEOUT") &&
    tauriSource.includes("provider_usage_windows_from_codex") &&
    tauriSource.includes("get_provider_usage,"),
  "Usage limits should refresh in the background, retain cached data, and surface in Settings and the composer.",
);

expect(
  readRepoFile("packages/ui/src/settings-controls.tsx").includes(
    "onCheckedChange={onChange}",
  ) &&
    readRepoFile("packages/ui/src/primitives/controls.tsx").includes(
      "<BaseSwitch.Root",
    ) &&
    surfaceSource.includes("Require command approval") &&
    surfaceSource.includes("Automatic update checks") &&
    surfaceSource.includes('title="Reset UI state?"') &&
    surfaceSource.includes('confirmLabel="Reset UI state"'),
  "Settings should use semantic switches for persisted booleans and confirm destructive resets.",
);

expect(
  surfaceSource.includes(
    "Choose tighter rows or more room between controls.",
  ) &&
    styleSource.includes("Product-wide density contract") &&
    styleSource.includes(
      ':root[data-density="compact"] .gyro-sidebar-action',
    ) &&
    styleSource.includes(
      ':root[data-density="comfortable"] .gyro-sidebar-action',
    ) &&
    styleSource.includes(".gyro-composer-context-row") &&
    styleSource.includes(
      "--gyro-ide-tab-height: calc(28px * var(--gyro-ui-scale, 1))",
    ) &&
    styleSource.includes(
      "--gyro-ide-tab-height: calc(32px * var(--gyro-ui-scale, 1))",
    ) &&
    styleSource.includes(
      ':root[data-density="comfortable"] .gyro-workspace-route.is-code',
    ),
  "Density should apply across navigation, chats, Settings, and editor chrome instead of only enlarging Settings rows.",
);

const windowMaterialSource = readRepoFile(
  "packages/ui/src/window-material.css",
);
expect(
  surfaceSource.includes("key={`rename:${file.path}`}") &&
    surfaceSource.includes("file.path === explorerDraft.renamePath") &&
    surfaceSource.includes("acceptBlur.current") &&
    styleSource.includes(
      "--gyro-ide-tab-control-height: calc(35px * var(--gyro-ui-scale, 1))",
    ) &&
    styleSource.includes(
      "--gyro-ide-tab-control-height: calc(28px * var(--gyro-ui-scale, 1))",
    ) &&
    !windowMaterialSource.includes("--gyro-ide-tab-height: 48px") &&
    windowMaterialSource.includes("compact editor-tab height") &&
    surfaceSource.includes("workspaceCopyAbsolutePath") &&
    surfaceSource.includes("workspaceCopyRelativePath") &&
    surfaceSource.includes("explorerDraft.parentPath === file.path") &&
    surfaceSource.includes('event.key === "F2"') &&
    !surfaceSource.includes("entry?.workspacePath ?? entry?.path") &&
    !appSource.includes("revealItemInDir(`${root}/${path}`)"),
  "Explorer rename should keep a single inline field, workspace file tabs should stay compact inside the title band, and copy/reveal should use the file path.",
);

for (const settingsSelector of [
  ".gyro-settings-group",
  ".gyro-settings-control-column",
  ".gyro-provider-table",
  ".gyro-usage-cards",
  ".gyro-update-facts",
]) {
  expect(
    styleSource.includes(settingsSelector),
    `The line-based settings workspace should include ${settingsSelector}.`,
  );
}

expect(
  tauriSource.includes('"item/commandExecution/requestApproval"') &&
    tauriSource.includes('"item/fileChange/requestApproval"') &&
    tauriSource.includes('"gyro://provider-approval-event"') &&
    tauriSource.includes('"read-only"') &&
    tauriSource.includes("AppliedByGyro") &&
    tauriSource.includes("wait_for_provider_approval") &&
    appSource.includes('"resolve_provider_approval"'),
  "Default Permissions should route gated Codex actions through live Gyro approval decisions and keep file edits read-only until approved.",
);

expect(
  tauriSource.includes('"Gyro has a question"') &&
    tauriSource.includes("notification.summary(&title)") &&
    tauriSource.includes('"gyro://provider-approval-notification-open"') &&
    tauriSource.includes("notify_provider_approval_question") &&
    tauriSource.includes('"developerInstructions": approval_instructions') &&
    tauriSource.includes("!request.require_command_approval") &&
    tauriSource.includes("!request.require_file_edit_approval") &&
    appSource.includes('"gyro://provider-approval-notification-open"') &&
    appSource.includes("selectSession(event.payload.sessionId)"),
  "Approval questions should override full access, notify on macOS, and reopen the exact chat when clicked.",
);

expect(
  tauriSource.includes("run_provider_permission_server") &&
    tauriSource.includes("desktop_claude_permission_mcp_config") &&
    tauriSource.includes('"--strict-mcp-config"') &&
    tauriSource.includes("handle_desktop_provider_approval_request") &&
    tauriSource.includes("wait_for_provider_approval_with_transaction") &&
    coreIpcSource.includes("DesktopProviderApprovalRequest") &&
    coreIpcSource.includes("request_desktop_provider_approval") &&
    coreMutationsSource.includes(
      "prepare_claude_provider_mutation_transaction",
    ),
  "Default Permissions should route desktop Claude callbacks through versioned local IPC and the shared journaled transaction.",
);

expect(
  surfaceSource.includes("ProviderToolApprovalCard") &&
    surfaceSource.includes(
      'approvalType: "command" | "file-change" | "permissions"',
    ) &&
    surfaceSource.includes("providerApprovalDecisions") &&
    surfaceSource.includes('status === "applied"') &&
    surfaceSource.includes("description={approval.reason ?? approval.risk}") &&
    surfaceSource.includes("error={approval.error}") &&
    inlineApprovalSource.includes("aria-labelledby={titleId}") &&
    inlineApprovalSource.includes('role="status"') &&
    inlineApprovalSource.includes('role="alert"') &&
    styleSource.includes(".gyro-inline-approval") &&
    styleSource.includes(".gyro-inline-approval.is-applied") &&
    styleSource.includes(".gyro-inline-approval-actions button:focus-visible"),
  "Provider command, file, and permission requests should render as reconciled accessible transcript cards.",
);

expect(
  sourceIncludes(surfaceSource, "estimateComposerContextUsage") &&
    sourceIncludes(surfaceSource, "contextUsage.usedLabel") &&
    sourceIncludes(surfaceSource, "contextUsage.windowLabel") &&
    sourceIncludes(surfaceSource, "contextUsage.percentLabel") &&
    sourceIncludes(surfaceSource, "composerModelPickerItem") &&
    // Hovering a model in the picker must not open the context card over it.
    !sourceIncludes(surfaceSource, "previewComposerContextModel") &&
    !styleSource.includes(".gyro-composer-context-meter.is-previewing") &&
    // Occupancy survives a model switch; only the window is model-scoped.
    readRepoFile("packages/ui/src/context-usage.ts").includes(
      "eventModelId === model.modelId",
    ) &&
    readRepoFile("packages/ui/src/context-usage.ts").includes(
      "const matchesModel =",
    ) &&
    readRepoFile("packages/ui/src/context-usage.ts").includes(
      "reportedInputTokens + reportedOutputTokens",
    ) &&
    sourceIncludes(surfaceSource, "gyro-composer-context-bar") &&
    styleSource.includes(
      ':root[data-theme="light"] .gyro-composer-context-tooltip',
    ) &&
    styleSource.includes(
      ':root[data-theme="light"] .gyro-composer-context-bar',
    ) &&
    cssRules(styleSource, ".gyro-composer-context-bar").some((rule) =>
      rule.includes("height: 3px"),
    ) &&
    styleSource.includes("var(--gyro-accent-strong)") &&
    styleSource.includes("min-width: 316px") &&
    styleSource.includes("border-radius: 2px") &&
    sourceIncludes(desktopRustSource, '"thread/tokenUsage/updated"') &&
    sourceIncludes(desktopRustSource, '"thread/compacted"') &&
    sourceIncludes(desktopRustSource, 'Some("contextCompaction")') &&
    sourceIncludes(desktopRustSource, "codex_context_compaction_activity") &&
    sourceIncludes(desktopRustSource, 'kind: "context".into()') &&
    sourceIncludes(
      desktopRustSource,
      "provider_context_usage_from_codex_exec",
    ) &&
    sourceIncludes(desktopRustSource, '"contextUsage".into()'),
  "Composer context usage should prefer provider telemetry and render a readable detail card.",
);

expect(
  // Claude Code reports cached input separately from what it re-sent, so a
  // reading that ignores the cache buckets shows a few hundred tokens for a
  // thread holding hundreds of thousands.
  desktopRustSource.includes("provider_context_usage_from_claude_stream") &&
    desktopRustSource.includes("cache_creation_input_tokens") &&
    desktopRustSource.includes("cache_read_input_tokens") &&
    desktopRustSource.includes("claude_stream_context_window") &&
    // The ACP providers report no tokens at all. They still need the window, or
    // the meter measures Grok's 131K against a default it never had.
    desktopRustSource.includes("fn provider_model_context_window") &&
    desktopRustSource.includes("fn provider_context_usage_with_window") &&
    formatCompactTokenCount(999_500) === "1M" &&
    formatCompactTokenCount(13_980_000) === "13.98M" &&
    providerCatalog.every((provider) =>
      provider.models.every((model) =>
        // CLI default aliases resolve the actual model at runtime. They must
        // not advertise a made-up catalog context window.
        (provider.id === "cursor" && model.id === "cursor-default") ||
        (provider.id === "opencode" && model.id === "opencode-default")
          ? model.contextWindowTokens === undefined
          : (model.contextWindowTokens ?? 0) > 0,
      ),
    ),
  "Named models should declare context windows; CLI default aliases should defer to runtime usage.",
);

expect(
  // The sidebar is pinned to the viewport, so a project list longer than the
  // fold needs its own scroll region or it spills past the pinned footer —
  // taking the "less" button that collapses a project with it.
  cssRules(styleSource, ".gyro-sidebar-project-chat-list").some(
    (rule) =>
      rule.includes("overflow-y: auto") && rule.includes("flex: 1 1 auto"),
  ) &&
    cssRules(
      styleSource,
      ".gyro-sidebar-project-chat-list .gyro-sidebar-project-row",
    ).some(
      (rule) =>
        rule.includes("position: sticky") &&
        rule.includes("top: 0") &&
        // A sticky title needs opaque backing, or chats scroll through it.
        rule.includes("background: var(--gyro-sidebar)"),
    ) &&
    styleSource.includes("overscroll-behavior: contain") &&
    surfaceSource.includes('className="gyro-sidebar-more-button"') &&
    surfaceSource.includes("SIDEBAR_PROJECT_SESSION_BATCH_SIZE = 15") &&
    styleSource.includes(".gyro-sidebar-more-actions") &&
    surfaceSource.includes("showLessProjectSessions(project.key)"),
  "The sidebar project list should scroll under a fixed project title and keep the collapse button reachable.",
);

expect(
  // The context popover carries a bar per plan window — 5-hour and weekly for
  // Claude, whatever the provider names for the rest.
  surfaceSource.includes("composerLimitWindows") &&
    surfaceSource.includes("ComposerLimitRow") &&
    surfaceSource.includes("Plan usage limits") &&
    surfaceSource.includes("gyro-composer-limit-bar") &&
    // An unmeasured window must not render as a bar sitting at zero: that
    // reads as a full allowance rather than as an unknown one.
    surfaceSource.includes("is-unmeasured") &&
    styleSource.includes(".gyro-composer-limit-bar.is-unmeasured") &&
    cssRules(styleSource, ".gyro-composer-limit-bar").some((rule) =>
      rule.includes("height: 4px"),
    ) &&
    styleSource.includes(".gyro-composer-limit-row.is-critical") &&
    styleSource.includes(
      ':root[data-theme="light"] .gyro-composer-limit-heading em',
    ) &&
    desktopRustSource.includes("fn provider_rate_limit_from_claude_stream") &&
    desktopRustSource.includes('"rateLimits".into()') &&
    desktopRustSource.includes("fn merge_provider_rate_limit"),
  "The context popover should render a bar per plan limit window, and never fill one the provider did not measure.",
);

expect(
  // `claude --effort <level>` takes low/medium/high/xhigh/max. `ultra` is a
  // GPT-5.6 level the CLI rejects, and passing it through fails the whole run.
  CLAUDE_REASONING_EFFORTS.join(",") === "low,medium,high,xhigh,max" &&
    providerCatalog
      .find((provider) => provider.id === "anthropic")
      ?.models.every((model) =>
        model.id === "claude-haiku-4-5"
          ? model.supportedReasoningEfforts === undefined &&
            model.defaultReasoningEffort === undefined
          : model.supportedReasoningEfforts?.join(",") ===
            CLAUDE_REASONING_EFFORTS.join(","),
      ) === true &&
    desktopRustSource.includes("fn claude_reasoning_effort_arg") &&
    desktopRustSource.includes('args.push("--effort".into())'),
  "Claude models should expose the effort levels Claude Code accepts, and only those.",
);

expect(
  styleSource.includes("Conversation text shares the body scale") &&
    styleSource.includes(
      "--gyro-font-body: calc(14px * var(--gyro-ui-scale, 1));",
    ) &&
    styleSource.includes(
      "font-size: var(--gyro-font-body);\n  line-height: 1.6;",
    ) &&
    styleSource.includes(".gyro-user-message-bubble p") &&
    styleSource.includes(".gyro-run-row-detail") &&
    styleSource.includes(".gyro-run-row-stat") &&
    styleSource.includes(".gyro-run-row.is-actionable") &&
    runViewSource.includes("function RunRow") &&
    runViewSource.includes('aria-label="Work timeline"') &&
    runViewSource.includes("WORK_ICON[item.kind]") &&
    !styleSource.includes(".gyro-run-step-time") &&
    styleSource.includes(".gyro-run-row-icon") &&
    styleSource.includes(".gyro-run-row-detail"),
  "Chat typography should use shared 14px conversation text, 13px controls, and 12px metadata.",
);

expect(
  surfaceSource.includes('className="gyro-chat-run-change-summary-trigger"') &&
    surfaceSource.includes("function LiveFileChanges") &&
    surfaceSource.includes("gyro-composer-live-changes") &&
    surfaceSource.indexOf('className="gyro-composer-live-changes"') <
      surfaceSource.indexOf("queuedMessages.length > 0 ? (\n                <ChatMessageQueue") &&
    cssRules(styleSource, ".gyro-chat-message-queue").every(
      (rule) => !/margin-bottom:\s*-/.test(rule),
    ) &&
    surfaceSource.includes(
      'className="gyro-chat-run-change-summary is-complete"',
    ) &&
    styleSource.includes(".gyro-chat-run-change-summary-trigger") &&
    styleSource.includes(".gyro-change-summary-details"),
  "Live file changes lead the composer dock above queued turns, without negative-margin overlap, and completed edits retain their file review card.",
);

const goalStripSource = surfaceSource.slice(
  surfaceSource.indexOf("function SessionGoalStrip("),
);
const goalWorkingExpression = goalStripSource.match(
  /const isWorking\s*=([\s\S]*?);/,
)?.[1];
const goalWorkingState = goalWorkingExpression
  ? new Function(
      "isActive",
      "isRunning",
      "runStatus",
      `return (${goalWorkingExpression});`,
    )
  : undefined;
const goalWorkingStatesCorrect =
  Boolean(goalWorkingState) &&
  [false, true].every((active) =>
    [false, true].every((running) =>
      [
        undefined,
        "queued",
        "running",
        "waiting-approval",
        "blocked",
        "paused",
        "complete",
      ].every(
        (status) =>
          goalWorkingState(active, running, status) ===
          (active &&
            running &&
            (status === undefined ||
              ["queued", "running", "waiting-approval"].includes(status))),
      ),
    ),
  );
expect(
  // The outcome is drawn on the composer, where the next message is typed,
  // instead of at the top of the transcript where it scrolled out of sight.
  // Nothing announces a save: a saved goal is simply the goal on screen.
  sourceIncludes(surfaceSource, "function SessionGoalStrip") &&
    sourceIncludes(surfaceSource, 'className="gyro-goal-strip"') &&
    goalWorkingStatesCorrect &&
    goalStripSource.includes('data-running={isWorking ? "true" : undefined}') &&
    sourceIncludes(surfaceSource, "isRunning={isSending}") &&
    sourceIncludes(
      surfaceSource,
      'sessionGoal?.status === "active" &&\n      sessionGoal.text &&\n      !isGoalComposerActive',
    ) &&
    !sourceIncludes(surfaceSource, "Send a message to start work") &&
    styleSource.includes(".gyro-goal-strip {") &&
    styleSource.includes(
      '.gyro-goal-strip[data-running="true"] .gyro-goal-strip-mark ',
    ) &&
    styleSource.includes(".gyro-composer-shell.has-goal-caption") &&
    sourceIncludes(
      goalStripSource,
      '<Circle size={8} fill={isWorking ?"currentColor":"none"} />',
    ) &&
    // Opening the editor from `/goal` or the "+" menu puts this chip under
    // the pointer, so a native title surfaces an OS tooltip nobody asked
    // for. The draft promise lives in the accessible name instead.
    sourceIncludes(surfaceSource, ':"Close goal editor — draft is kept"') &&
    !sourceIncludes(surfaceSource, 'title="Close goal editor'),
  "The goal rides on the composer as a one-line strip with its clock and controls, its mark rotates only while a turn is running, no save is announced in prose, and closing the goal editor never fires a stray hover tooltip.",
);

console.log(`Workbench smoke viewports: ${requiredViewports.join(", ")}`);

// Known failures are compared, not counted.
//
// This suite carries long-standing drift. While every failure was equal, a red
// run said nothing about the change that produced it: telling a regression from
// the backlog meant re-running the suite against a clean tree and bisecting by
// file. Recording the accepted failures turns the same checks into a regression
// detector, and leaves the backlog visible as a list that can only shrink.
//
// A failure that is not in the baseline fails the run. A baseline entry that
// now passes does not — good news should not block anyone — but it is reported,
// because a baseline that keeps entries the code has already fixed decays back
// into noise.
const baselinePath = resolve(repoRoot, "scripts/workbench-smoke-baseline.json");
const baseline = existsSync(baselinePath)
  ? JSON.parse(readFileSync(baselinePath, "utf8")).knownFailures
  : [];

if (process.argv.includes("--update-baseline")) {
  writeFileSync(
    baselinePath,
    `${JSON.stringify({ knownFailures: [...failures].sort() }, null, 2)}\n`,
  );
  console.log(
    `Workbench smoke baseline updated: ${failures.length} known failure(s) recorded.`,
  );
  process.exit(0);
}

const baselineSet = new Set(baseline);
const failureSet = new Set(failures);
const newFailures = failures.filter((failure) => !baselineSet.has(failure));
const nowPassing = baseline.filter((failure) => !failureSet.has(failure));

if (nowPassing.length > 0) {
  console.log(
    `\n${nowPassing.length} baseline check(s) now pass. Re-record with \`pnpm smoke:workbench --update-baseline\`:`,
  );
  for (const failure of nowPassing) {
    console.log(`+ ${failure}`);
  }
}

if (newFailures.length > 0) {
  console.error(
    `\nGyro workbench smoke checks failed: ${newFailures.length} new failure(s).\n`,
  );
  for (const failure of newFailures) {
    console.error(`- ${failure}`);
  }
  console.error(
    "\nThese are not in scripts/workbench-smoke-baseline.json, so they are new since it was recorded.",
  );
  process.exit(1);
}

const remaining = failures.length - newFailures.length;
console.log(
  remaining > 0
    ? `Gyro workbench smoke checks passed (${remaining} known failure(s) still in the baseline).`
    : "Gyro workbench smoke checks passed.",
);

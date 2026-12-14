import { retainGitSnapshot } from "./workspace-preparation.ts";
import { normalizePlugins, updatePlugin } from "./plugin-catalog.ts";
import {
  coreIdeContributionId,
  isIdeViewId,
  readLocalContribution,
  restoreIdeContributions,
} from "./local-contribution.ts";
import { normalizedInterfaceSize, normalizedMotionSpeed } from "./appearance.ts";
import { normalizeThemePreferences, type ThemePreferences } from "./theme/theme-engine.ts";
import {
  mergeDiscoveredTaskRuns,
  rememberTaskRun,
  sanitizeTaskRunRecords,
} from "./task-run-records.ts";
import { automaticBrowserDevice } from "./browser-viewport.ts";
import { addNotification } from "./failure-notifications.ts";
import type {
  DesktopNotificationPreferences,
  DocumentSymbolsState,
  AppDestination,
  Automation,
  AutomationStatus,
  AutomationTriageState,
  BrowserPreview,
  BrowserViewportMode,
  BrowserViewportState,
  BrowserPreviewStatus,
  ChatSidePanelId,
  ChatGridArrangement,
  ChatGridState,
  ChatPaneRef,
  ChatProjectLayout,
  CliLaunchPreset,
  CommandProfile,
  DiffApprovalState,
  DiffFileState,
  DiffLine,
  DiffSource,
  DebugSessionState,
  EditorBuffer,
  EditorGroup,
  EditorSelection,
  EditorTab,
  IdeAiToolCall,
  IdeAssistantRequest,
  IdeCommand,
  IdeContribution,
  IdeViewId,
  LanguageServerState,
  LaunchView,
  ModelFocus,
  ModelFollowMode,
  OutputChannel,
  ProblemDiagnostic,
  SourceControlState,
  TaskDefinition,
  TestTreeItem,
  WorkspaceSearchQuery,
  WorkspaceSearchResult,
  GitReviewAction,
  GitReviewActionId,
  GithubAvailability,
  GithubPullRequest,
  GithubState,
  GithubWorkflowRun,
  GithubWorkflowRunDetail,
  Notification,
  NotificationKind,
  OnboardingStepId,
  ProviderConnectionStatus,
  ProviderHealthDetails,
  ProviderHandoff,
  ProviderId,
  ProviderSession,
  ProviderSessionStatus,
  ProviderStatus,
  ProviderReadinessStatus,
  SettingsSectionId,
  SessionsLayoutId,
  SurfaceId,
  Task,
  TaskStatus,
  TerminalKeepAlive,
  TerminalPane,
  TerminalPaneLayout,
  TerminalPaneStatus,
  TerminalTemplate,
  ThemeMode,
  WorkbenchDensity,
  InterfaceSize,
  MotionSpeed,
  WorkbenchMode,
  WorkbenchPaneTab,
  WorkbenchState,
  WorkbenchPreferences,
  WorkbenchTurn,
  WorkspaceLayoutId,
  WorkspaceKeybinding,
  WorkspaceScopedSettings,
  WorkspaceSettingScope,
} from "./types";
import {
  defaultProviderStatuses as catalogDefaultProviderStatuses,
  providerHealthAfterSignInRejection,
} from "./provider-catalog.ts";
import {
  clampBrowserCompanionWidth,
  clampChatCompanionWidth,
  clampChatPanelWidth,
} from "./chat-companion.ts";
import { normalizedWorkspaceTrustPath } from "./workspace-trust.ts";
import {
  normalizedWorkspaceFolderList,
  normalizedWorkspaceFolderPath,
} from "./workspace-project.ts";
import { relocateWorkspaceFolderPreferences } from "./workspace-roots.ts";
import {
  MAX_PROJECTS,
  normalizeProjects,
  type GyroProject,
} from "./projects/model.ts";
import {
  defaultWorkspaceUserSettings,
  normalizedWorkspaceUserSettings,
  normalizedWorkspaceScopedSettings,
} from "./workspace-settings.ts";

export const CLI_LAUNCH_PRESET_MAX_PANES = 8;
export const CHAT_GRID_MAX_SLOTS = 4;
export const CHAT_GRID_ARRANGEMENTS = [
  "grid",
  "columns",
  "rows",
] as const satisfies readonly ChatGridArrangement[];

function normalizedChatArrangement(
  value: unknown,
): ChatGridArrangement | undefined {
  return (CHAT_GRID_ARRANGEMENTS as readonly string[]).includes(value as string)
    ? (value as ChatGridArrangement)
    : undefined;
}
const MAX_RESTORED_EDITOR_TABS = 100;
const MAX_RESTORED_EDITOR_GROUPS = 8;

export const EDITOR_RECOVERY_MAX_BUFFERS = 30;
export const EDITOR_RECOVERY_MAX_BUFFER_CHARS = 500_000;
export const EDITOR_RECOVERY_MAX_TOTAL_CHARS = 1_000_000;

export type EditorBufferBatchUpdate = {
  path: string;
  /** Omit only when the buffer must not exist yet. */
  expectedContent?: string;
  /** An explicitly present undefined value requires an absent disk hash. */
  expectedHash?: string;
  expectedSavedContent?: string;
  /** null removes a buffer introduced by a transaction when undoing it. */
  buffer: EditorBuffer | null;
};

/** Transactions must fit recovery in full; no file is silently excluded. */
export function editorBufferRecoveryCapacity(
  buffers: WorkbenchState["ide"]["buffers"],
): { ok: boolean; count: number; totalChars: number; reason?: string } {
  const dirty = Object.values(buffers).filter(
    (buffer) => buffer.content !== buffer.savedContent,
  );
  const count = dirty.length;
  const totalChars = dirty.reduce(
    (sum, buffer) => sum + buffer.content.length + buffer.savedContent.length,
    0,
  );
  const oversized = dirty.find(
    (buffer) =>
      buffer.content.length + buffer.savedContent.length >
      EDITOR_RECOVERY_MAX_BUFFER_CHARS,
  );
  const reason = oversized
    ? `Unsaved recovery is too large for ${oversized.path}. Save it before applying a workspace edit.`
    : count > EDITOR_RECOVERY_MAX_BUFFERS
      ? `Workspace edits support recovery for up to ${EDITOR_RECOVERY_MAX_BUFFERS} unsaved files. Save existing changes or narrow the edit.`
      : totalChars > EDITOR_RECOVERY_MAX_TOTAL_CHARS
        ? "Unsaved recovery exceeds the workspace edit limit. Save existing changes or narrow the edit."
        : undefined;
  return { ok: !reason, count, totalChars, ...(reason ? { reason } : {}) };
}

export function persistableDirtyEditorBuffers(
  buffers: WorkbenchState["ide"]["buffers"],
): WorkbenchState["ide"]["buffers"] {
  const capacity = editorBufferRecoveryCapacity(buffers);
  if (!capacity.ok) throw new Error(capacity.reason);
  return Object.fromEntries(
    Object.entries(buffers)
      .filter(([, buffer]) => buffer.content !== buffer.savedContent)
      .map(([path, buffer]) => [path, { ...buffer, status: "dirty" as const }]),
  );
}

/** Validate every precondition before returning any changed buffer. */
export function prepareEditorBufferBatch(
  buffers: WorkbenchState["ide"]["buffers"],
  updates: readonly EditorBufferBatchUpdate[],
): WorkbenchState["ide"]["buffers"] {
  const paths = new Set<string>();
  for (const update of updates) {
    if (
      storedRelativeEditorPath(update.path) !== update.path ||
      paths.has(update.path)
    ) {
      throw new Error(
        "A workspace edit contains an invalid or duplicate buffer path.",
      );
    }
    paths.add(update.path);
    const current = buffers[update.path];
    if (
      (update.expectedContent === undefined
        ? current !== undefined
        : !current || current.content !== update.expectedContent) ||
      (Object.hasOwn(update, "expectedHash") &&
        current?.contentHash !== update.expectedHash) ||
      (update.expectedSavedContent !== undefined &&
        current?.savedContent !== update.expectedSavedContent)
    )
      throw new Error(
        `The buffer changed while preparing edits: ${update.path}`,
      );
    if (update.buffer && update.buffer.path !== update.path) {
      throw new Error(
        "A workspace edit buffer does not match its target path.",
      );
    }
  }
  const next = { ...buffers };
  for (const update of updates) {
    if (!update.buffer) {
      delete next[update.path];
      continue;
    }
    const dirty = update.buffer.content !== update.buffer.savedContent;
    next[update.path] = {
      ...update.buffer,
      status: dirty
        ? "dirty"
        : update.buffer.status === "dirty"
          ? "ready"
          : update.buffer.status,
    };
  }
  const capacity = editorBufferRecoveryCapacity(next);
  if (!capacity.ok) throw new Error(capacity.reason);
  return next;
}

export type ChatGridAction =
  | { type: "activate-project"; projectKey: string }
  | {
      type: "select-pane";
      projectKey: string;
      pane: ChatPaneRef;
      mode: "replace" | "drop";
      slotIndex?: number;
      insertPosition?: "before" | "after";
      splitDirection?: "horizontal" | "vertical";
      arrangement?: ChatGridArrangement;
    }
  | {
      type: "set-arrangement";
      projectKey: string;
      arrangement: ChatGridArrangement;
    }
  | { type: "focus-pane"; projectKey: string; paneId: string }
  | { type: "close-pane"; projectKey: string; paneId: string }
  | {
      type: "move-pane";
      projectKey: string;
      paneId: string;
      slotIndex: number;
      insertPosition?: "before" | "after";
      splitDirection?: "horizontal" | "vertical";
      arrangement?: ChatGridArrangement;
    }
  | { type: "toggle-maximize-pane"; paneId: string }
  | {
      type: "migrate-draft-pane";
      draftKey: string;
      sessionId: string;
      workspacePath: string;
    }
  | {
      type: "rekey-session-pane";
      fromSessionId: string;
      toSessionId: string;
      workspacePath: string;
    }
  | { type: "remove-session-pane"; sessionId: string }
  | { type: "clear-project-layout"; projectKey: string };

export function normalizedChatProjectKey(path?: string) {
  return path?.trim().replaceAll("\\", "/").replace(/\/+$/, "") ?? "";
}

/**
 * Chat layouts need a durable key even when a conversation deliberately has
 * no project. Keep that sentinel separate from a session's empty
 * `workspacePath`, which means "no folder" to the provider.
 */
export function chatProjectKey(path?: string) {
  return normalizedChatProjectKey(path) || "__gyro-no-folder__";
}

export function chatPaneIdentity(pane: ChatPaneRef) {
  return pane.kind === "session"
    ? `session:${pane.sessionId}`
    : `draft:${pane.draftKey}`;
}

export function createInitialChatGridState(): ChatGridState {
  return { layouts: {} };
}

export function createChatProjectLayout(
  projectKey: string,
  pane?: ChatPaneRef,
): ChatProjectLayout {
  return {
    projectKey,
    slots: [pane ?? null, null, null, null],
    focusedPaneId: pane?.paneId,
  };
}

export function sanitizeStoredChatGridState(value: unknown): ChatGridState {
  const stored = storedRecord(value);
  const rawLayouts = storedRecord(stored?.layouts);
  const layouts: Record<string, ChatProjectLayout> = {};
  if (rawLayouts) {
    for (const [rawKey, rawLayout] of Object.entries(rawLayouts)) {
      const projectKey = chatProjectKey(rawKey);
      const layout = storedRecord(rawLayout);
      if (!layout || !Array.isArray(layout.slots)) continue;
      const seen = new Set<string>();
      const seenPaneIds = new Set<string>();
      const slots = layout.slots.slice(0, CHAT_GRID_MAX_SLOTS).map((raw) => {
        const pane = storedRecord(raw);
        const paneId = storedChatGridText(pane?.paneId, 160);
        const workspacePath = normalizedChatProjectKey(
          storedChatGridText(pane?.workspacePath, 4096),
        );
        if (!paneId || seenPaneIds.has(paneId)) return null;
        let result: ChatPaneRef | null = null;
        if (pane?.kind === "session") {
          const sessionId = storedChatGridText(pane.sessionId, 160);
          if (sessionId) {
            result = { paneId, kind: "session", sessionId, workspacePath };
          }
        } else if (pane?.kind === "draft") {
          const draftKey = storedChatGridText(pane.draftKey, 240);
          if (draftKey) {
            result = { paneId, kind: "draft", draftKey, workspacePath };
          }
        }
        if (!result) return null;
        const identity = chatPaneIdentity(result);
        if (seen.has(identity)) return null;
        seen.add(identity);
        seenPaneIds.add(paneId);
        return result;
      });
      while (slots.length < CHAT_GRID_MAX_SLOTS) slots.push(null);
      const focusedPaneId = storedChatGridText(layout.focusedPaneId, 160);
      const fallbackFocus = slots.find(Boolean)?.paneId;
      layouts[projectKey] = chatLayoutWithUniquePanes({
        projectKey,
        slots,
        focusedPaneId: slots.some((pane) => pane?.paneId === focusedPaneId)
          ? focusedPaneId
          : fallbackFocus,
        splitDirection:
          layout.splitDirection === "vertical" ? "vertical" : "horizontal",
        arrangement: normalizedChatArrangement(layout.arrangement),
      });
    }
  }
  const requestedProjectKey = chatProjectKey(
    storedChatGridText(stored?.activeProjectKey, 4096),
  );
  return {
    layouts,
    activeProjectKey:
      requestedProjectKey in layouts ? requestedProjectKey : undefined,
  };
}

export function persistableChatGridState(state: ChatGridState): ChatGridState {
  return sanitizeStoredChatGridState({
    activeProjectKey: state.activeProjectKey,
    layouts: state.layouts,
  });
}

/**
 * Resolve which slot a 2×2 grid-position drop lands in.
 *
 * A pane whose column partner is empty stretches across both rows, so the
 * quadrant under the pointer can read as occupied even though its own cell is
 * free. That pane steps aside into its partner cell and the new chat takes the
 * half the pointer was actually over. Only when the whole column is taken does
 * the drop fall back to the first free slot. A full grid or invalid position
 * rejects the drop so no open chat can be silently replaced.
 */
export function resolveChatGridDropSlot(
  slots: Array<ChatPaneRef | null>,
  slotIndex: number,
): { displacedIndex?: number; targetIndex: number } | undefined {
  if (normalizedChatSlotIndex(slotIndex) === undefined) return undefined;
  if (!slots[slotIndex]) return { targetIndex: slotIndex };
  const partnerIndex = slotIndex < 2 ? slotIndex + 2 : slotIndex - 2;
  if (!slots[partnerIndex]) {
    return { displacedIndex: partnerIndex, targetIndex: slotIndex };
  }
  const emptyIndex = Array.from(
    { length: CHAT_GRID_MAX_SLOTS },
    (_, index) => index,
  ).find((index) => !slots[index]);
  return emptyIndex === undefined ? undefined : { targetIndex: emptyIndex };
}

export function chatGridReducer(
  state: ChatGridState,
  action: ChatGridAction,
): ChatGridState {
  if (action.type === "toggle-maximize-pane") {
    const activeLayout = state.activeProjectKey
      ? state.layouts[state.activeProjectKey]
      : undefined;
    if (!activeLayout?.slots.some((pane) => pane?.paneId === action.paneId)) {
      return state;
    }
    return {
      ...state,
      maximizedPaneId:
        state.maximizedPaneId === action.paneId ? undefined : action.paneId,
    };
  }
  if (action.type === "migrate-draft-pane") {
    const layouts = Object.fromEntries(
      Object.entries(state.layouts).map(([key, layout]) => [
        key,
        chatLayoutWithUniquePanes({
          ...layout,
          slots: layout.slots.map((pane) => {
            if (pane?.kind !== "draft" || pane.draftKey !== action.draftKey) {
              return pane;
            }
            return {
              paneId: pane.paneId,
              kind: "session" as const,
              sessionId: action.sessionId,
              workspacePath: action.workspacePath,
            };
          }),
        }),
      ]),
    );
    return chatGridWithValidMaximize({
      ...state,
      layouts,
    });
  }
  if (action.type === "rekey-session-pane") {
    const layouts = Object.fromEntries(
      Object.entries(state.layouts).map(([key, layout]) => [
        key,
        chatLayoutWithUniquePanes({
          ...layout,
          slots: layout.slots.map((pane) =>
            pane?.kind === "session" && pane.sessionId === action.fromSessionId
              ? {
                  ...pane,
                  sessionId: action.toSessionId,
                  workspacePath: action.workspacePath,
                }
              : pane,
          ),
        }),
      ]),
    );
    return chatGridWithValidMaximize({
      ...state,
      layouts,
    });
  }
  if (action.type === "remove-session-pane") {
    const layouts = Object.fromEntries(
      Object.entries(state.layouts).map(([key, layout]) => {
        if (
          !layout.slots.some(
            (pane) =>
              pane?.kind === "session" && pane.sessionId === action.sessionId,
          )
        ) {
          return [key, layout];
        }
        const slots = layout.slots.filter(
          (pane) =>
            pane &&
            !(pane.kind === "session" && pane.sessionId === action.sessionId),
        );
        while (slots.length < CHAT_GRID_MAX_SLOTS) slots.push(null);
        return [key, chatLayoutWithUniquePanes({ ...layout, slots })];
      }),
    );
    return chatGridWithValidMaximize({
      ...state,
      layouts,
    });
  }
  if (action.type === "clear-project-layout") {
    const projectKey = chatProjectKey(action.projectKey);
    const layouts = { ...state.layouts };
    const removed = layouts[projectKey];
    delete layouts[projectKey];
    return {
      layouts,
      activeProjectKey:
        state.activeProjectKey === projectKey
          ? Object.keys(layouts)[0]
          : state.activeProjectKey,
      maximizedPaneId: removed?.slots.some(
        (pane) => pane?.paneId === state.maximizedPaneId,
      )
        ? undefined
        : state.maximizedPaneId,
    };
  }

  const projectKey = chatProjectKey(action.projectKey);
  if (action.type === "set-arrangement") {
    const layout = state.layouts[projectKey];
    if (!layout) return state;
    return chatGridWithValidMaximize({
      ...state,
      activeProjectKey: projectKey,
      layouts: {
        ...state.layouts,
        [projectKey]: { ...layout, arrangement: action.arrangement },
      },
    });
  }
  if (action.type === "activate-project") {
    return {
      ...state,
      activeProjectKey: projectKey,
      maximizedPaneId: undefined,
    };
  }
  const current =
    state.layouts[projectKey] ?? createChatProjectLayout(projectKey);
  let next = current;
  if (action.type === "select-pane") {
    // The layout owns placement; each pane retains its own workspace.
    const requestedIndex = normalizedChatSlotIndex(action.slotIndex);
    // An invalid explicit position is a rejected gesture, not an invitation
    // to insert at the focused pane or another fallback position.
    if (
      action.mode === "drop" &&
      ((action.slotIndex !== undefined && requestedIndex === undefined) ||
        !validChatInsertPosition(action.insertPosition) ||
        (action.insertPosition &&
          current.slots.some(Boolean) &&
          (requestedIndex === undefined || !current.slots[requestedIndex])))
    ) {
      return state;
    }
    const existingIndex = current.slots.findIndex(
      (pane) =>
        pane && chatPaneIdentity(pane) === chatPaneIdentity(action.pane),
    );
    if (existingIndex >= 0) {
      const existing = current.slots[existingIndex]!;
      if (action.mode === "drop" && requestedIndex !== undefined) {
        next = chatLayoutWithMovedPane(
          current,
          existingIndex,
          requestedIndex,
          action,
        );
        if (next === current) return state;
      } else {
        next = { ...current, focusedPaneId: existing.paneId };
      }
    } else {
      // At capacity, only an already-open chat can move. A stale overlay or
      // synthetic drop must never silently evict any open conversation.
      if (
        action.mode === "drop" &&
        current.slots.filter(Boolean).length >= CHAT_GRID_MAX_SLOTS
      ) {
        return state;
      }
      // Pane ids are React keys and the focus handle. An incoming pane that
      // reuses an id already on screen — a sent draft keeps its draft pane id —
      // would either merge into the chat it replaces or share focus with
      // another cell, so give it an id nothing in the layout uses.
      const incoming = chatPaneWithFreeId(
        action.pane,
        Object.values(state.layouts).flatMap((layout) => layout.slots),
      );
      const focusedIndex = current.slots.findIndex(
        (pane) => pane?.paneId === current.focusedPaneId,
      );
      const emptyIndex = current.slots.findIndex((pane) => pane === null);
      if (action.mode === "drop" && action.insertPosition) {
        const occupied = current.slots.filter((pane): pane is ChatPaneRef =>
          Boolean(pane),
        );
        const targetPane =
          requestedIndex === undefined
            ? undefined
            : current.slots[requestedIndex];
        const targetPosition = targetPane
          ? occupied.findIndex((pane) => pane.paneId === targetPane.paneId)
          : occupied.length - 1;
        const insertionIndex = Math.max(
          0,
          Math.min(
            occupied.length,
            targetPosition + (action.insertPosition === "after" ? 1 : 0),
          ),
        );
        occupied.splice(insertionIndex, 0, incoming);
        const slots: Array<ChatPaneRef | null> = occupied.slice(
          0,
          CHAT_GRID_MAX_SLOTS,
        );
        while (slots.length < CHAT_GRID_MAX_SLOTS) slots.push(null);
        next = {
          ...current,
          slots,
          focusedPaneId: incoming.paneId,
          splitDirection:
            occupied.length === 2
              ? (action.splitDirection ??
                ((action.arrangement ?? current.arrangement) === "rows"
                  ? "vertical"
                  : "horizontal"))
              : undefined,
          // An explicit drop arrangement wins; otherwise keep whatever the
          // user last chose so a row/stack survives adding more panes.
          arrangement: action.arrangement ?? current.arrangement,
        };
      } else {
        let targetIndex =
          requestedIndex ??
          (action.mode === "drop" && emptyIndex >= 0
            ? emptyIndex
            : focusedIndex >= 0
              ? focusedIndex
              : 0);
        const slots = current.slots.slice(0, CHAT_GRID_MAX_SLOTS);
        while (slots.length < CHAT_GRID_MAX_SLOTS) slots.push(null);
        // A grid-position drop belongs in the quadrant the pointer was over,
        // never clobbering an existing chat while the grid still has room.
        let displacedIndex: number | undefined;
        if (action.mode === "drop") {
          const resolved = resolveChatGridDropSlot(slots, targetIndex);
          if (!resolved) return state;
          displacedIndex = resolved.displacedIndex;
          targetIndex = resolved.targetIndex;
        }
        if (displacedIndex !== undefined) {
          slots[displacedIndex] = slots[targetIndex] ?? null;
        }
        slots[targetIndex] = incoming;
        next = {
          ...current,
          slots,
          focusedPaneId: incoming.paneId,
          arrangement: action.arrangement ?? current.arrangement,
        };
      }
    }
  } else if (action.type === "focus-pane") {
    // No-op when the pane is already focused. Grid slots focus on pointerdown
    // for every press inside the chat, including empty margin; re-emitting the
    // same focusedPaneId re-rendered the surface mid-gesture and could move the
    // stop control under the finger ("click empty margin → stop").
    if (
      current.focusedPaneId !== action.paneId &&
      current.slots.some((pane) => pane?.paneId === action.paneId)
    ) {
      next = { ...current, focusedPaneId: action.paneId };
    }
  } else if (action.type === "close-pane") {
    // Confirmation can resolve after the user navigated elsewhere. An old
    // close must neither create a layout nor move focus back to its project.
    if (!current.slots.some((pane) => pane?.paneId === action.paneId)) {
      return state;
    }
    // Compact so a single remaining pane sits in the first cell. Leaving a
    // hole after unsplit made some layouts look empty even though a chat was
    // still open.
    const remaining = current.slots.filter(
      (pane): pane is ChatPaneRef =>
        Boolean(pane) && pane?.paneId !== action.paneId,
    );
    const slots: Array<ChatPaneRef | null> = remaining.slice(
      0,
      CHAT_GRID_MAX_SLOTS,
    );
    while (slots.length < CHAT_GRID_MAX_SLOTS) slots.push(null);
    next = chatLayoutWithValidFocus({
      ...current,
      slots,
      // A lone pane is no longer a split — clear the two-pane direction so a
      // later drop can establish a fresh Left/Right arrangement.
      splitDirection:
        remaining.length === 2 ? current.splitDirection : undefined,
      arrangement: remaining.length <= 1 ? undefined : current.arrangement,
    });
  } else if (action.type === "move-pane") {
    const fromIndex = current.slots.findIndex(
      (pane) => pane?.paneId === action.paneId,
    );
    const toIndex = normalizedChatSlotIndex(action.slotIndex);
    if (
      fromIndex < 0 ||
      toIndex === undefined ||
      !validChatInsertPosition(action.insertPosition) ||
      (action.insertPosition && !current.slots[toIndex])
    ) {
      return state;
    }
    next = chatLayoutWithMovedPane(current, fromIndex, toIndex, action);
    if (next === current) return state;
  }
  // Keep state identity stable when nothing about the layout changed. Grid
  // slots dispatch focus on every pointerdown; a fresh object forced the chat
  // to re-render mid-gesture even when the focused pane was already current.
  if (
    next === current &&
    state.activeProjectKey === projectKey &&
    state.layouts[projectKey] === current
  ) {
    return state;
  }
  return chatGridWithValidMaximize({
    ...state,
    activeProjectKey:
      action.type === "close-pane" ? state.activeProjectKey : projectKey,
    layouts: { ...state.layouts, [projectKey]: next },
    maximizedPaneId:
      action.type === "close-pane" && state.maximizedPaneId === action.paneId
        ? undefined
        : state.maximizedPaneId,
  });
}

function validChatInsertPosition(value?: "before" | "after") {
  return value === undefined || value === "before" || value === "after";
}

/** Sidebar and pane-header drags share the same insertion/swap semantics. */
function chatLayoutWithMovedPane(
  layout: ChatProjectLayout,
  fromIndex: number,
  toIndex: number,
  placement: {
    insertPosition?: "before" | "after";
    splitDirection?: "horizontal" | "vertical";
    arrangement?: ChatGridArrangement;
  },
): ChatProjectLayout {
  if (fromIndex === toIndex) {
    if (
      placement.insertPosition ||
      !placement.arrangement ||
      placement.arrangement === layout.arrangement
    ) return layout;
    return { ...layout, arrangement: placement.arrangement };
  }
  const moving = layout.slots[fromIndex];
  if (!moving) return layout;
  let slots: Array<ChatPaneRef | null>;
  if (placement.insertPosition) {
    const target = layout.slots[toIndex];
    if (!target) return layout;
    const occupied = layout.slots.filter((pane): pane is ChatPaneRef =>
      Boolean(pane),
    );
    const fromPosition = occupied.indexOf(moving);
    const targetPosition = occupied.indexOf(target);
    let insertionIndex =
      targetPosition + (placement.insertPosition === "after" ? 1 : 0);
    if (fromPosition < insertionIndex) insertionIndex -= 1;
    // A boundary immediately before/after the source is a cancelled move.
    // Keep focus, maximization and the slots array untouched in this case.
    if (insertionIndex === fromPosition) return layout;
    occupied.splice(fromPosition, 1);
    occupied.splice(insertionIndex, 0, moving);
    slots = occupied;
    while (slots.length < CHAT_GRID_MAX_SLOTS) slots.push(null);
  } else {
    slots = layout.slots.slice();
    slots[fromIndex] = slots[toIndex] ?? null;
    slots[toIndex] = moving;
  }
  return {
    ...layout,
    slots,
    focusedPaneId: moving.paneId,
    arrangement: placement.arrangement ?? layout.arrangement,
    splitDirection:
      slots.filter(Boolean).length === 2
        ? (placement.splitDirection ??
          (placement.arrangement === "rows"
            ? "vertical"
            : placement.arrangement === "columns"
              ? "horizontal"
              : layout.splitDirection))
        : undefined,
  };
}

/** A removed/replaced pane cannot keep every pane in the active grid hidden. */
function chatGridWithValidMaximize(state: ChatGridState): ChatGridState {
  const layout = state.activeProjectKey
    ? state.layouts[state.activeProjectKey]
    : undefined;
  if (
    state.maximizedPaneId &&
    !layout?.slots.some((pane) => pane?.paneId === state.maximizedPaneId)
  ) {
    return { ...state, maximizedPaneId: undefined };
  }
  return state;
}

/**
 * A draft/session can be selected while its persisted identity is resolving.
 * Merging those identities must keep a single pane, preferring the one the
 * user is interacting with, and discard the split when only that pane remains.
 */
function chatLayoutWithUniquePanes(
  layout: ChatProjectLayout,
): ChatProjectLayout {
  const focusedIndex = layout.slots.findIndex(
    (pane) => pane?.paneId === layout.focusedPaneId,
  );
  const identities = new Set<string>();
  const paneIds = new Set<string>();
  const survivors = new Set<number>();
  for (const index of [focusedIndex, ...layout.slots.keys()]) {
    const pane = layout.slots[index];
    if (!pane) continue;
    const identity = chatPaneIdentity(pane);
    if (identities.has(identity) || paneIds.has(pane.paneId)) continue;
    identities.add(identity);
    paneIds.add(pane.paneId);
    survivors.add(index);
  }
  let slots = layout.slots.map((pane, index) =>
    pane && survivors.has(index) ? pane : null,
  );
  const occupied = slots.filter((pane): pane is ChatPaneRef => Boolean(pane));
  if (occupied.length <= 1) {
    slots = [...occupied];
    while (slots.length < CHAT_GRID_MAX_SLOTS) slots.push(null);
  }
  return chatLayoutWithValidFocus({
    ...layout,
    slots,
    splitDirection: occupied.length === 2 ? layout.splitDirection : undefined,
    arrangement: occupied.length > 1 ? layout.arrangement : undefined,
  });
}

function chatPaneWithFreeId(
  pane: ChatPaneRef,
  slots: Array<ChatPaneRef | null>,
): ChatPaneRef {
  const taken = new Set(
    slots
      .filter((slot): slot is ChatPaneRef => Boolean(slot))
      .map((slot) => slot.paneId),
  );
  if (!taken.has(pane.paneId)) return pane;
  let suffix = 2;
  while (taken.has(`${pane.paneId}:${suffix}`)) suffix += 1;
  return { ...pane, paneId: `${pane.paneId}:${suffix}` };
}

function normalizedChatSlotIndex(value?: number) {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value < CHAT_GRID_MAX_SLOTS
    ? value
    : undefined;
}

function chatLayoutWithValidFocus(
  layout: ChatProjectLayout,
): ChatProjectLayout {
  return {
    ...layout,
    focusedPaneId: layout.slots.some(
      (pane) => pane?.paneId === layout.focusedPaneId,
    )
      ? layout.focusedPaneId
      : layout.slots.find(Boolean)?.paneId,
  };
}

function storedChatGridText(value: unknown, maxLength: number) {
  return typeof value === "string" && value.trim()
    ? value.trim().slice(0, maxLength)
    : undefined;
}

function createEditorGroup(
  id: string,
  title: string,
  activePath?: string,
): EditorGroup {
  const tabs =
    activePath !== undefined
      ? [
          {
            path: activePath,
            title: workspaceNameFromPath(activePath),
            dirty: false,
          },
        ]
      : [];
  return {
    id,
    title,
    activePath,
    tabs,
    panes: [{ id: `${id}-pane`, path: activePath }],
  };
}

function defaultIdeLayout(): WorkbenchState["ide"]["layout"] {
  return {
    groups: [createEditorGroup("group-main", "Main")],
    activeGroupId: "group-main",
    splitDirection: "right",
    minimapEnabled: true,
    restoreOnLaunch: true,
  };
}

export function sanitizeStoredIdeState(
  value: unknown,
  base: WorkbenchState["ide"],
): WorkbenchState["ide"] {
  const ide = storedRecord(value);
  if (!ide) {
    return base;
  }
  const storedLayout = storedRecord(ide.layout);
  const restoreOnLaunch = storedBoolean(
    storedLayout?.restoreOnLaunch,
    base.layout.restoreOnLaunch,
  );
  const layoutPreferences = {
    splitDirection:
      storedLayout?.splitDirection === "down" ||
      storedLayout?.splitDirection === "right"
        ? storedLayout.splitDirection
        : base.layout.splitDirection,
    minimapEnabled: storedBoolean(
      storedLayout?.minimapEnabled,
      base.layout.minimapEnabled,
    ),
    restoreOnLaunch,
  };
  const activeView =
    isIdeViewId(ide.activeView) && ide.activeView !== "settings"
      ? ide.activeView
      : base.activeView === "settings"
        ? "explorer"
        : base.activeView;

  // Recovery belongs to buffers, including files edited in the background.
  // Turning off layout restoration must not discard their unsaved text.
  const buffers = restoredDirtyEditorBuffers(ide.buffers);
  const taskRunRecords = sanitizeTaskRunRecords(ide.taskRunRecords);
  const contributions = restoreIdeContributions(
    ide.contributions,
    base.contributions,
  );

  if (!restoreOnLaunch) {
    return {
      ...base,
      activePath: undefined,
      activeView,
      tabs: [],
      buffers,
      taskRunRecords,
      contributions,
      layout: {
        ...base.layout,
        ...layoutPreferences,
        groups: [createEditorGroup("group-main", "Main")],
        activeGroupId: "group-main",
      },
    };
  }

  const tabs: EditorTab[] = [];
  const seenPaths = new Set<string>();
  const rawTabs = Array.isArray(ide.tabs) ? ide.tabs : [];
  for (const rawTab of rawTabs.slice(0, MAX_RESTORED_EDITOR_TABS)) {
    const tab = storedRecord(rawTab);
    const path = storedRelativeEditorPath(tab?.path);
    if (!path || seenPaths.has(path)) {
      continue;
    }
    seenPaths.add(path);
    const storedTitle =
      typeof tab?.title === "string" ? tab.title.trim().slice(0, 256) : "";
    tabs.push({
      path,
      title: storedTitle || workspaceNameFromPath(path),
      dirty: false,
      pinned: tab?.pinned === true,
      preview: false,
      groupId:
        typeof tab?.groupId === "string" && storedEditorGroupId(tab.groupId)
          ? tab.groupId
          : undefined,
    });
  }
  const tabByPath = new Map(tabs.map((tab) => [tab.path, tab]));
  const seenGroupIds = new Set<string>();
  const rawGroups = Array.isArray(storedLayout?.groups)
    ? storedLayout.groups
    : [];
  let groups: EditorGroup[] = [];
  for (const rawGroup of rawGroups.slice(0, MAX_RESTORED_EDITOR_GROUPS)) {
    const group = storedRecord(rawGroup);
    const id = storedEditorGroupId(group?.id);
    if (!id || seenGroupIds.has(id)) {
      continue;
    }
    seenGroupIds.add(id);
    const groupTabs: EditorTab[] = [];
    const groupPaths = new Set<string>();
    const rawGroupTabs = Array.isArray(group?.tabs) ? group.tabs : [];
    for (const rawGroupTab of rawGroupTabs) {
      const path = storedRelativeEditorPath(storedRecord(rawGroupTab)?.path);
      const tab = path ? tabByPath.get(path) : undefined;
      if (!tab || groupPaths.has(tab.path)) {
        continue;
      }
      groupPaths.add(tab.path);
      groupTabs.push({ ...tab, groupId: id });
    }
    const requestedActivePath = storedRelativeEditorPath(group?.activePath);
    const activePath = groupTabs.some((tab) => tab.path === requestedActivePath)
      ? requestedActivePath
      : groupTabs[0]?.path;
    const storedTitle =
      typeof group?.title === "string" ? group.title.trim().slice(0, 80) : "";
    groups.push({
      id,
      title: storedTitle || `Group ${groups.length + 1}`,
      activePath,
      tabs: groupTabs,
      panes: [{ id: `${id}-pane`, path: activePath }],
    });
  }

  if (groups.length === 0) {
    groups = [
      {
        ...createEditorGroup("group-main", "Main"),
        activePath: tabs[0]?.path,
        tabs: tabs.map((tab) => ({ ...tab, groupId: "group-main" })),
        panes: [{ id: "group-main-pane", path: tabs[0]?.path }],
      },
    ];
  } else {
    const representedPaths = new Set(
      groups.flatMap((group) => group.tabs.map((tab) => tab.path)),
    );
    const unassignedTabs = tabs.filter(
      (tab) => !representedPaths.has(tab.path),
    );
    if (unassignedTabs.length > 0) {
      const firstGroup = groups[0];
      if (firstGroup) {
        const firstTabs = [
          ...firstGroup.tabs,
          ...unassignedTabs.map((tab) => ({
            ...tab,
            groupId: firstGroup.id,
          })),
        ];
        groups = [
          {
            ...firstGroup,
            activePath: firstGroup.activePath ?? firstTabs[0]?.path,
            tabs: firstTabs,
            panes: [
              {
                id: `${firstGroup.id}-pane`,
                path: firstGroup.activePath ?? firstTabs[0]?.path,
              },
            ],
          },
          ...groups.slice(1),
        ];
      }
    }
  }

  const requestedGroupId = storedEditorGroupId(storedLayout?.activeGroupId);
  let activeGroupId = groups.some((group) => group.id === requestedGroupId)
    ? requestedGroupId
    : groups[0]?.id;
  const requestedActivePath = storedRelativeEditorPath(ide.activePath);
  let activePath = requestedActivePath
    ? tabByPath.get(requestedActivePath)?.path
    : undefined;
  if (activePath) {
    const requestedGroup = groups.find((group) => group.id === activeGroupId);
    const containingGroup = requestedGroup?.tabs.some(
      (tab) => tab.path === activePath,
    )
      ? requestedGroup
      : groups.find((group) =>
          group.tabs.some((tab) => tab.path === activePath),
        );
    if (containingGroup) {
      activeGroupId = containingGroup.id;
    }
  } else {
    activePath =
      groups.find((group) => group.id === activeGroupId)?.activePath ??
      tabs[0]?.path;
  }
  activeGroupId = activeGroupId ?? "group-main";
  const restoredTabs = tabs.map((tab) => {
    const requestedGroup = groups.find(
      (group) =>
        group.id === tab.groupId &&
        group.tabs.some((groupTab) => groupTab.path === tab.path),
    );
    const ownerGroup =
      requestedGroup ??
      groups.find((group) =>
        group.tabs.some((groupTab) => groupTab.path === tab.path),
      );
    return { ...tab, groupId: ownerGroup?.id };
  });
  const dirtyPaths = new Set(Object.keys(buffers));
  const tabsWithRecovery = restoredTabs.map((tab) => ({
    ...tab,
    dirty: dirtyPaths.has(tab.path),
  }));

  return {
    ...base,
    activePath,
    activeView,
    tabs: tabsWithRecovery,
    buffers,
    taskRunRecords,
    contributions,
    layout: {
      ...base.layout,
      ...layoutPreferences,
      groups: groups.map((group) => ({
        ...group,
        tabs: group.tabs.map((tab) => ({
          ...tab,
          dirty: dirtyPaths.has(tab.path),
        })),
      })),
      activeGroupId,
    },
  };
}

function restoredDirtyEditorBuffers(
  value: unknown,
): Record<string, EditorBuffer> {
  const rawBuffers = storedRecord(value);
  const buffers: Record<string, EditorBuffer> = {};
  if (!rawBuffers) return buffers;
  for (const [storedPath, value] of Object.entries(rawBuffers)) {
    const buffer = storedRecord(value);
    const path = storedRelativeEditorPath(buffer?.path ?? storedPath);
    if (
      !path ||
      path !== storedRelativeEditorPath(storedPath) ||
      buffer?.status !== "dirty" ||
      typeof buffer.content !== "string" ||
      typeof buffer.savedContent !== "string" ||
      buffer.content === buffer.savedContent
    )
      continue;
    buffers[path] = {
      path,
      content: buffer.content,
      savedContent: buffer.savedContent,
      contentHash:
        typeof buffer.contentHash === "string"
          ? buffer.contentHash.slice(0, 256)
          : undefined,
      sizeBytes:
        typeof buffer.sizeBytes === "number" &&
        Number.isFinite(buffer.sizeBytes)
          ? Math.max(0, Math.round(buffer.sizeBytes))
          : buffer.content.length,
      truncated: buffer.truncated === true,
      status: "dirty",
      updatedAt:
        typeof buffer.updatedAt === "string"
          ? buffer.updatedAt.slice(0, 64)
          : new Date(0).toISOString(),
    };
  }
  const capacity = editorBufferRecoveryCapacity(buffers);
  if (!capacity.ok) throw new Error(capacity.reason);
  return buffers;
}

function storedRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function storedBoolean(value: unknown, fallback: boolean) {
  return typeof value === "boolean" ? value : fallback;
}

function storedRelativeEditorPath(value: unknown) {
  if (typeof value !== "string") {
    return undefined;
  }
  const path = value.trim().replaceAll("\\", "/");
  if (
    !path ||
    path.startsWith("gyro-diff:") ||
    path.length > 4_096 ||
    path.includes("\0") ||
    path.split("/").some((segment) => segment === "..")
  ) {
    return undefined;
  }
  return path;
}

function storedEditorGroupId(value: unknown) {
  return typeof value === "string" && /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(value)
    ? value
    : undefined;
}

function defaultGithubState(): GithubState {
  return {
    availability: undefined,
    runs: [],
    pullRequests: [],
    loading: false,
  };
}

function defaultSourceControlState(): SourceControlState {
  return {
    provider: "git",
    available: false,
    ahead: 0,
    behind: 0,
    additions: 0,
    deletions: 0,
    statsPartial: false,
    files: [],
  };
}

function defaultOutputChannels(): OutputChannel[] {
  return [
    {
      id: "system",
      label: "System",
      kind: "system",
      lines: [],
    },
  ];
}

function defaultIdeContributions(): IdeContribution[] {
  const commands: IdeCommand[] = [
    {
      id: "workbench.files.open",
      label: "Open file",
      category: "file",
      viewId: "explorer",
    },
    {
      id: "workbench.files.search",
      label: "Search workspace",
      category: "view",
      viewId: "search",
    },
    {
      id: "workbench.scm.refresh",
      label: "Refresh source control",
      category: "source-control",
      viewId: "source-control",
    },
    {
      id: "workbench.tasks.run",
      label: "Run task",
      category: "run",
      viewId: "run-test",
    },
    {
      id: "workbench.ai.askEditor",
      label: "Ask about editor context",
      category: "ai",
      viewId: "ai",
    },
  ];
  return [
    {
      id: coreIdeContributionId,
      label: "Gyro Core Workspace",
      version: "1",
      publisher: "Gyro",
      source: "core",
      enabled: true,
      permissions: ["commands", "views", "tasks", "debug", "languages"],
      views: [
        "explorer",
        "search",
        "source-control",
        "run-test",
        "ai",
        "settings",
      ],
      commands,
    },
  ];
}

function syncEditorGroupsForActivePath(
  layout: WorkbenchState["ide"]["layout"],
  path?: string,
): WorkbenchState["ide"]["layout"] {
  if (!path) {
    return layout;
  }
  const groups =
    layout.groups.length > 0 ? layout.groups : defaultIdeLayout().groups;
  const fallbackGroup = groups[0] ?? createEditorGroup("group-main", "Main");
  const activeGroupId = layout.activeGroupId || fallbackGroup.id;
  return {
    ...layout,
    activeGroupId,
    groups: groups.map((group, index) => {
      if (group.id !== activeGroupId && !(index === 0 && !activeGroupId)) {
        return group;
      }
      const hasTab = group.tabs.some((tab) => tab.path === path);
      const tabs = hasTab
        ? group.tabs
        : [
            ...group.tabs,
            { path, title: workspaceNameFromPath(path), dirty: false },
          ];
      return {
        ...group,
        activePath: path,
        panes:
          group.panes.length > 0 ? group.panes : [{ id: `${group.id}-pane` }],
        tabs,
      };
    }),
  };
}

function upsertPathInActiveEditorGroup(
  layout: WorkbenchState["ide"]["layout"],
  path: string,
): WorkbenchState["ide"]["layout"] {
  return syncEditorGroupsForActivePath(layout, path);
}

/**
 * Adds the path to the active group's tab strip without making it the group's
 * active tab, so a background open never changes what the editor is showing.
 * A group with nothing open yet still adopts it, since there is no view to take.
 */
function appendPathToActiveEditorGroup(
  layout: WorkbenchState["ide"]["layout"],
  path: string,
): WorkbenchState["ide"]["layout"] {
  const groups =
    layout.groups.length > 0 ? layout.groups : defaultIdeLayout().groups;
  const fallbackGroup = groups[0] ?? createEditorGroup("group-main", "Main");
  const activeGroupId = layout.activeGroupId || fallbackGroup.id;
  return {
    ...layout,
    activeGroupId,
    groups: groups.map((group) => {
      if (group.id !== activeGroupId) {
        return group;
      }
      const hasTab = group.tabs.some((tab) => tab.path === path);
      return {
        ...group,
        activePath: group.activePath ?? path,
        panes:
          group.panes.length > 0 ? group.panes : [{ id: `${group.id}-pane` }],
        tabs: hasTab
          ? group.tabs
          : [
              ...group.tabs,
              { path, title: workspaceNameFromPath(path), dirty: false },
            ],
      };
    }),
  };
}

function syncEditorTabInLayout(
  layout: WorkbenchState["ide"]["layout"],
  tab: EditorTab,
): WorkbenchState["ide"]["layout"] {
  return {
    ...layout,
    groups: layout.groups.map((group) => ({
      ...group,
      tabs: group.tabs.map((groupTab) =>
        groupTab.path === tab.path ? { ...groupTab, ...tab } : groupTab,
      ),
    })),
  };
}

function updateEditorTabInLayout(
  layout: WorkbenchState["ide"]["layout"],
  path: string,
  updates: Partial<EditorTab>,
): WorkbenchState["ide"]["layout"] {
  return {
    ...layout,
    groups: layout.groups.map((group) => ({
      ...group,
      tabs: group.tabs.map((tab) =>
        tab.path === path ? { ...tab, ...updates } : tab,
      ),
    })),
  };
}

function removeEditorTabFromLayout(
  layout: WorkbenchState["ide"]["layout"],
  path: string,
  groupId?: string,
): WorkbenchState["ide"]["layout"] {
  return {
    ...layout,
    groups: layout.groups.map((group) => {
      if (groupId && group.id !== groupId) return group;
      const tabs = group.tabs.filter((tab) => tab.path !== path);
      const activePath =
        group.activePath === path
          ? tabs[tabs.length - 1]?.path
          : group.activePath;
      return {
        ...group,
        activePath,
        tabs,
        panes: group.panes.map((pane) =>
          pane.path === path ? { ...pane, path: activePath } : pane,
        ),
      };
    }),
  };
}

function editorPathMatches(path: string, root: string) {
  return path === root || path.startsWith(`${root}/`);
}

function renameEditorPath(path: string, fromPath: string, toPath: string) {
  return editorPathMatches(path, fromPath)
    ? `${toPath}${path.slice(fromPath.length)}`
    : path;
}

function moveTabToEditorGroup(
  layout: WorkbenchState["ide"]["layout"],
  path: string,
  toGroupId: string,
  fromGroupId?: string,
): WorkbenchState["ide"]["layout"] {
  if (!layout.groups.some((group) => group.id === toGroupId)) {
    return layout;
  }
  let movedTab: EditorTab | undefined;
  const groupsWithoutTab = layout.groups.map((group) => {
    if (fromGroupId && group.id !== fromGroupId) {
      return group;
    }
    const tab = group.tabs.find((item) => item.path === path);
    if (tab) {
      movedTab = { ...tab, groupId: toGroupId };
    }
    return {
      ...group,
      tabs: group.tabs.filter((item) => item.path !== path),
      activePath: group.activePath === path ? undefined : group.activePath,
    };
  });
  if (!movedTab) {
    movedTab = {
      path,
      title: workspaceNameFromPath(path),
      dirty: false,
      groupId: toGroupId,
    };
  }
  const tabToMove = movedTab;
  return {
    ...layout,
    activeGroupId: toGroupId,
    groups: groupsWithoutTab.map((group) =>
      group.id === toGroupId
        ? {
            ...group,
            activePath: path,
            tabs: group.tabs.some((tab) => tab.path === path)
              ? group.tabs
              : [...group.tabs, tabToMove],
            panes:
              group.panes.length > 0
                ? group.panes
                : [{ id: `${group.id}-pane` }],
          }
        : group,
    ),
  };
}

function nextEditorGroupId(layout: WorkbenchState["ide"]["layout"]) {
  let index = layout.groups.length + 1;
  while (layout.groups.some((group) => group.id === `group-${index}`)) {
    index += 1;
  }
  return `group-${index}`;
}

/**
 * One decoration per path. Git reports the index and the working tree
 * separately, so a partly staged file arrives twice; the Explorer shows a
 * single badge, and the working-tree side is the one the user is editing.
 */
function decorationsFromSourceControl(
  sourceControl: SourceControlState,
): WorkbenchState["ide"]["fileDecorations"] {
  const byPath = new Map<string, SourceControlState["files"][number]>();
  for (const file of sourceControl.files) {
    const existing = byPath.get(file.path);
    if (!existing || (existing.staged && !file.staged)) {
      byPath.set(file.path, file);
    }
  }
  return [...byPath.values()].map((file) => ({
    path: file.path,
    badge:
      file.state === "modified"
        ? "M"
        : file.state === "added" || file.state === "untracked"
          ? "A"
          : file.state === "deleted"
            ? "D"
            : file.state === "renamed"
              ? "R"
              : file.state === "conflicted"
                ? "!"
                : "S",
    color:
      file.state === "modified"
        ? "modified"
        : file.state === "added" || file.state === "untracked"
          ? "added"
          : file.state === "deleted"
            ? "deleted"
            : file.state === "conflicted"
              ? "warning"
              : "modified",
    tooltip: file.staged ? `${file.state}, staged` : file.state,
  }));
}

function upsertOutputChannel(
  channels: OutputChannel[],
  channel: OutputChannel,
): OutputChannel[] {
  return channels.some((item) => item.id === channel.id)
    ? channels.map((item) => (item.id === channel.id ? channel : item))
    : [...channels, channel];
}

function appendOutputLines(
  channels: OutputChannel[],
  channelId: string,
  lines: string[],
): OutputChannel[] {
  const updatedAt = new Date().toISOString();
  if (!channels.some((channel) => channel.id === channelId)) {
    return [
      ...channels,
      {
        id: channelId,
        label: channelId,
        kind: "system",
        lines,
        updatedAt,
      },
    ];
  }
  return channels.map((channel) =>
    channel.id === channelId
      ? { ...channel, lines: [...channel.lines, ...lines], updatedAt }
      : channel,
  );
}

export type WorkbenchAction =
  | { type: "reset-state"; state?: WorkbenchState }
  | { type: "reset-ui-preferences" }
  | { type: "select-destination"; destination: AppDestination }
  | { type: "select-surface"; surface: SurfaceId }
  | { type: "select-sessions" }
  | { type: "select-workspace-layout"; layout: WorkspaceLayoutId }
  | { type: "set-pane-tab"; tab: WorkbenchPaneTab }
  | { type: "open-tool-panel"; tab?: WorkbenchPaneTab }
  | { type: "close-tool-panel" }
  | { type: "set-workbench-mode"; mode: WorkbenchMode }
  | { type: "set-settings-preferences"; patch: Partial<Pick<WorkbenchPreferences, "settingsSections" | "plugins" | "defaultChatProviderId" | "defaultChatEffort" | "checkReminders">> & ThemePreferences }
  | { type: "import-portable-settings"; settings: Partial<import("./settings-transfer").PortableSettings> }
  | { type: "set-default-workspace-mode"; mode: WorkbenchMode }
  | { type: "set-theme"; theme: ThemeMode }
  | {
      type: "set-appearance-colors";
      mainColor: string;
      secondaryColor: string;
    }
  | { type: "set-density"; density: WorkbenchDensity }
  | { type: "set-interface-size"; interfaceSize: InterfaceSize }
  | { type: "set-motion-speed"; motionSpeed: MotionSpeed }
  | { type: "set-menu-bar-visible"; visible: boolean }
  | {
      type: "set-desktop-notifications";
      notifications: Partial<DesktopNotificationPreferences>;
    }
  | { type: "set-workspace-sidebar-hidden"; hidden: boolean }
  | { type: "set-workspace-sidebar-width"; width?: number }
  | { type: "set-chat-sidebar-width"; width?: number }
  | { type: "set-workspace-panel-height"; height: number }
  | {
      type: "set-workspace-trust";
      path: string;
      decision: "trusted" | "restricted";
    }
  | { type: "add-workspace-folder"; workspacePath: string; path: string }
  | {
      type: "set-project-details";
      path: string;
      name: string;
      pinned: boolean;
      primaryFolder?: string;
      allowNestedFolders?: boolean;
    }
  | { type: "set-workspace-folders"; workspacePath: string; paths: string[] }
  | { type: "save-project"; project: GyroProject }
  | { type: "delete-project"; id: string }
  | { type: "link-project-session"; projectId: string; sessionId: string }
  | { type: "remove-workspace-folder"; workspacePath: string; path: string }
  | {
      type: "canonicalize-workspace-folders";
      workspacePath: string;
      replacements: Record<string, string>;
    }
  | {
      type: "relocate-workspace-folder";
      workspacePath: string;
      from: string;
      to: string;
    }
  | {
      type: "set-workspace-settings";
      scope: WorkspaceSettingScope;
      path?: string;
      settings: WorkspaceScopedSettings;
    }
  | {
      type: "set-workspace-keybinding";
      commandId: string;
      keybinding?: WorkspaceKeybinding | null;
    }
  | { type: "set-settings-section"; section: SettingsSectionId }
  | { type: "set-launch-view"; view: LaunchView }
  | { type: "set-usage-provider"; providerId?: ProviderId }
  | { type: "set-usage-visualization"; visualization: "bars" | "wheels" }
  | { type: "set-daily-pace-warning"; enabled: boolean }
  | { type: "set-cli-launch-preset"; preset: CliLaunchPreset }
  | { type: "register-mission-session"; sessionId: string }
  | { type: "set-mission-default-profile"; profileId?: string }
  | { type: "toggle-sidebar-chats" }
  | { type: "toggle-chat-environment-rail" }
  | { type: "set-chat-environment-rail"; open: boolean }
  | { type: "toggle-chat-plan" }
  | { type: "toggle-chat-browser" }
  | { type: "set-chat-panel"; panel?: ChatSidePanelId }
  /**
   * `background` opens the tab without moving the user: the app stays on its
   * current destination and layout, and whatever tab was active stays active.
   * Model-driven reads use it; anything the user clicked does not.
   */
  | { type: "ide-open-tab"; tab: EditorTab; background?: boolean }
  | { type: "ide-close-tab"; path: string; groupId?: string }
  | { type: "ide-rename-path"; fromPath: string; toPath: string }
  | { type: "ide-delete-path"; path: string }
  | { type: "ide-pin-tab"; path: string }
  | { type: "ide-select-tab"; path: string }
  | { type: "ide-select-group"; groupId: string }
  | { type: "ide-split-group"; direction: "right" | "down" }
  | { type: "ide-close-group"; groupId: string }
  | {
      type: "ide-move-tab";
      path: string;
      toGroupId: string;
      fromGroupId?: string;
    }
  /** The user moving to the Workspace tab, as opposed to a file or tool opening it. */
  | { type: "enter-workspace" }
  | { type: "ide-select-view"; view: IdeViewId }
  | { type: "ide-toggle-minimap" }
  | { type: "ide-toggle-assistant" }
  | { type: "ide-upsert-buffer"; buffer: EditorBuffer }
  | { type: "ide-refresh-buffer"; before: EditorBuffer; buffer: EditorBuffer }
  | { type: "ide-apply-buffer-batch"; updates: EditorBufferBatchUpdate[] }
  | { type: "ide-update-buffer"; path: string; content: string }
  | {
      type: "ide-mark-buffer-saved";
      path: string;
      content: string;
      contentHash?: string;
      sizeBytes: number;
    }
  | { type: "ide-mark-buffer-error"; path: string; error: string }
  | { type: "ide-replace-buffer-saved"; path: string; before: string; beforeHash?: string; buffer: EditorBuffer }
  | { type: "ide-set-selection"; selection?: EditorSelection }
  | { type: "ide-record-assistant-request"; request: IdeAssistantRequest }
  | { type: "ide-set-search-query"; query: WorkspaceSearchQuery }
  | {
      type: "ide-set-search-results";
      query: WorkspaceSearchQuery;
      results: WorkspaceSearchResult[];
    }
  | { type: "ide-set-diagnostics"; diagnostics: ProblemDiagnostic[] }
  | { type: "ide-publish-lsp-diagnostics"; paths: string[]; diagnostics: ProblemDiagnostic[] }
  | { type: "ide-set-task-diagnostics"; workspacePath: string; taskId: string; diagnostics: ProblemDiagnostic[] }
  | { type: "ide-set-document-symbols"; documentSymbols?: DocumentSymbolsState }
  | { type: "ide-set-source-control"; sourceControl: SourceControlState }
  | { type: "github-reset" }
  | { type: "github-loading"; loading: boolean }
  | { type: "github-set-availability"; availability: GithubAvailability }
  | { type: "github-set-runs"; runs: GithubWorkflowRun[] }
  | { type: "github-select-run"; runId?: number }
  | { type: "github-set-run-detail"; detail: GithubWorkflowRunDetail }
  | { type: "github-set-run-logs"; logs?: string; runId?: number }
  | { type: "github-set-pull-requests"; pullRequests: GithubPullRequest[] }
  | { type: "github-error"; error?: string }
  | { type: "ide-set-tasks"; tasks: TaskDefinition[]; workspacePath?: string }
  | {
      type: "ide-set-task-status";
      taskId: string;
      status: TaskDefinition["status"];
      lastRunAt?: string;
      workspacePath?: string;
      commandLine?: string;
      durationMs?: number;
    }
  | { type: "ide-set-test-tree"; tests: TestTreeItem[] }
  | { type: "ide-set-debug-session"; session: DebugSessionState }
  | { type: "ide-remove-debug-session"; sessionId: string }
  | { type: "ide-set-language-server"; server: LanguageServerState }
  | { type: "ide-remove-language-server"; serverId: string }
  | { type: "ide-upsert-output-channel"; channel: OutputChannel }
  | { type: "ide-append-output"; channelId: string; lines: string[] }
  | { type: "ide-select-output-channel"; channelId: string }
  | { type: "ide-register-contribution"; contribution: IdeContribution }
  | { type: "ide-set-contribution-enabled"; id: string; enabled: boolean }
  | { type: "ide-remove-contribution"; id: string }
  | { type: "ide-record-ai-tool-call"; toolCall: IdeAiToolCall }
  | { type: "register-side-chat-session"; sessionId: string }
  | { type: "forget-side-chat-sessions"; sessionIds: string[] }
  | { type: "set-chat-companion-width"; width: number }
  | { type: "set-chat-panel-width"; width: number }
  | { type: "set-browser-companion-width"; width: number }
  | { type: "set-model-focus"; focus: ModelFocus }
  | { type: "clear-model-focus" }
  | { type: "set-model-follow"; mode: ModelFollowMode }
  | { type: "record-command"; commandId: string }
  | { type: "add-notification"; notification: Notification }
  | { type: "dismiss-notification"; id: string }
  | { type: "resolve-notification"; correlationKey: string }
  | { type: "clear-notifications" }
  | { type: "select-terminal-pane"; paneId: string }
  | { type: "add-terminal-pane"; pane: TerminalPane }
  | { type: "upsert-background-terminal-pane"; pane: TerminalPane }
  | {
      type: "split-terminal-pane";
      pane: TerminalPane;
      template: TerminalTemplate;
    }
  | { type: "set-terminal-template"; template: TerminalTemplate }
  | {
      type: "set-terminal-pane-status";
      paneId: string;
      status: TerminalPaneStatus;
      event: string;
    }
  | {
      type: "sync-terminal-pane-snapshot";
      outputCursor?: TerminalPane["outputCursor"];
      outputComplete?: boolean;
      paneId: string;
      output: string;
      status: TerminalPaneStatus;
      event: string;
      hasForegroundJob?: boolean;
      command?: string;
      projectPath?: string;
      workingDirectory?: string;
      governedSessionId?: string;
      governedProviderId?: string;
      exitCode?: number | null;
    }
  | {
      type: "set-terminal-pane-keep-alive";
      paneId: string;
      keepAlive?: TerminalKeepAlive;
    }
  | {
      type: "set-terminal-pane-attention";
      paneId: string;
      attention?: "waiting" | "failed";
    }
  | {
      type: "upsert-restored-terminal-pane";
      pane: TerminalPane;
    }
  | {
      type: "move-terminal-pane";
      sourcePaneId: string;
      targetPaneId: string;
    }
  | {
      type: "set-terminal-pane-layout";
      paneId: string;
      layout: TerminalPaneLayout;
    }
  | { type: "remove-terminal-pane"; paneId: string }
  | {
      type: "run-terminal-pane";
      paneId: string;
      profileId: string;
      command: string;
      output: string;
      /** Explicit terminal actions reveal the pane; background work does not. */
      reveal?: boolean;
    }
  | { type: "rename-terminal-pane"; paneId: string; title: string }
  | { type: "select-task"; taskId: string }
  | { type: "create-task"; task: Task; replaces?: string }
  | { type: "move-task"; taskId: string; status: TaskStatus; event: string }
  | { type: "dispatch-task"; taskId: string; pane: TerminalPane }
  | { type: "set-automations"; automations: Automation[] }
  | { type: "upsert-automation"; automation: Automation }
  | { type: "select-automation"; automationId: string }
  | { type: "create-automation"; automation: Automation }
  | {
      type: "set-automation-status";
      automationId: string;
      status: AutomationStatus;
    }
  | { type: "run-automation"; automationId: string; summary: string }
  | {
      type: "triage-automation";
      automationId: string;
      triageState: AutomationTriageState;
    }
  | {
      type: "sync-diff-event";
      proposalId?: string;
      lines?: DiffLine[];
      path: string;
      message: string;
      source?: DiffSource;
      turnId?: string;
    }
  | { type: "set-diff-preview"; proposalId: string; path: string; lines: DiffLine[] }
  | { type: "select-diff-file"; path: string }
  | { type: "toggle-diff-directory"; directory: string }
  | { type: "start-git-review-action"; actionId: GitReviewActionId }
  | {
      type: "settle-git-review-action";
      actionId: GitReviewActionId;
      outcome: "done" | "failed";
      message: string;
    }
  | {
      type: "set-diff-file-state";
      path: string;
      state: DiffFileState;
      action: string;
    }
  | { type: "set-diff-review-state"; state: DiffApprovalState; action: string }
  | { type: "undo-diff-action"; action: string }
  | { type: "add-diff-comment"; path: string }
  | { type: "browser-session"; sessionId: string; action: WorkbenchAction }
  | { type: "browser-close" }
  | { type: "set-browser-url"; url: string }
  /**
   * `background` records the navigation without taking a surface for it: the
   * page, history and status update, but no panel opens. Model-driven browsing
   * in a split layout uses it; anything the user asked for does not.
   */
  | {
      type: "browser-navigate";
      url: string;
      status?: BrowserPreviewStatus;
      background?: boolean;
    }
  | { type: "browser-back" }
  | { type: "browser-forward" }
  | { type: "browser-reload" }
  | { type: "browser-loaded"; url: string }
  | {
      type: "browser-native-state";
      resourceId: string;
      navigationId: number;
      navigationError?: { kind: string; message: string; code: number } | null;
      loading: boolean;
      url: string;
      title: string;
      viewport: BrowserViewportState;
    }
  | { type: "browser-device"; device: BrowserViewportMode }
  | { type: "browser-viewport"; viewport: BrowserViewportState }
  | { type: "browser-capture-start" }
  | {
      type: "browser-capture-success";
      capture: NonNullable<BrowserPreview["latestCapture"]>;
    }
  | { type: "browser-capture-failure"; error: string }
  | { type: "browser-title"; title?: string }
  | {
      type: "browser-status";
      status: BrowserPreviewStatus;
      message: string;
      consoleErrors?: number;
      diagnostics?: BrowserPreview["diagnostics"];
      diagnosticsSupported?: boolean;
      diagnosticsCaptured?: boolean;
      title?: string;
      nativeHost?: boolean;
    }
  | {
      type: "set-provider-status";
      providerId: string;
      status: ProviderConnectionStatus;
    }
  | {
      type: "record-provider-health";
      providerId: string;
      status: ProviderConnectionStatus;
      summary: string;
      output: string;
      details?: ProviderHealthDetails;
    }
  | { type: "record-provider-sign-in-rejection"; providerId: string }
  | { type: "clear-provider-sign-in-rejection"; providerId: string }
  | {
      type: "set-provider-readiness";
      status: ProviderReadinessStatus;
      message: string;
      providerId?: string;
    }
  | { type: "set-provider-model"; providerId: string; model: string }
  | {
      type: "queue-provider-handoff";
      handoff: ProviderHandoff;
      session: ProviderSession;
    }
  | {
      type: "set-provider-session-status";
      sessionId: string;
      status: ProviderSessionStatus;
      event: string;
    }
  | { type: "reconcile-active-turn"; turn?: WorkbenchTurn }
  | { type: "reconcile-active-turn-timeout"; now: string; idleMs: number }
  | { type: "set-onboarding-step"; step: OnboardingStepId }
  | { type: "complete-onboarding-step"; step: OnboardingStepId };

export function createInitialWorkbenchState(
  overrides: Partial<WorkbenchState> = {},
): WorkbenchState {
  const terminalPanes = (overrides.terminalPanes ?? defaultTerminalPanes()).map(
    normalizeTerminalPane,
  );
  const tasks = (overrides.tasks ?? defaultTasks()).map(normalizeTask);
  const automations = (overrides.automations ?? defaultAutomations()).map(
    normalizeAutomation,
  );
  const providerSessions = (overrides.providerSessions ?? []).map(
    normalizeProviderSession,
  );
  const providerHandoffs = (overrides.providerHandoffs ?? []).map(
    normalizeProviderHandoff,
  );
  const diffReview = normalizeDiffReview(
    overrides.diffReview ?? defaultDiffReview(),
  );
  const ideDefaults: WorkbenchState["ide"] = {
    tabs: [],
    activePath: undefined,
    buffers: {},
    selection: undefined,
    lastAssistantRequest: undefined,
    activeView: "explorer",
    layout: defaultIdeLayout(),
    searchQuery: { query: "", maxResults: 200 },
    searchResults: [],
    fileDecorations: [],
    diagnostics: [],
    sourceControl: defaultSourceControlState(),
    taskDefinitions: [],
    taskRunRecords: {},
    testTree: [],
    debugSessions: [],
    languageServers: [],
    outputChannels: defaultOutputChannels(),
    activeOutputChannelId: "system",
    contributions: defaultIdeContributions(),
    aiToolCalls: [],
    github: defaultGithubState(),
  };

  const preferences = normalizeWorkbenchPreferences(overrides.preferences);
  return {
    activeDestination: "workspace",
    activeWorkspaceLayout: "thread",
    lastSessionsLayout: "thread",
    activePaneTab: "terminal",
    isToolPanelOpen: false,
    terminalTemplate: 4,
    selectedTaskId: undefined,
    diffReview,
    browserPreview: defaultBrowserPreview(),
    notifications: defaultNotifications(),
    providerStatuses: defaultProviderStatuses(),
    providerSessions,
    providerHandoffs,
    providerReadiness: defaultProviderReadiness(),
    activeTurn: overrides.activeTurn,
    modelFocus: overrides.modelFocus,
    modelFocusHistory: overrides.modelFocusHistory ?? [],
    onboarding: {
      activeStep: "account",
      completedSteps: [],
    },
    ...overrides,
    ide: {
      ...ideDefaults,
      ...overrides.ide,
      layout: {
        ...ideDefaults.layout,
        ...overrides.ide?.layout,
        groups: overrides.ide?.layout?.groups ?? ideDefaults.layout.groups,
      },
      languageServers: overrides.ide?.languageServers ?? [],
    },
    preferences,
    // Prefer an explicit override; otherwise honor the saved new-chat default.
    workspaceMode: overrides.workspaceMode ?? preferences.defaultWorkspaceMode,
    selectedTerminalPaneId:
      overrides.selectedTerminalPaneId ?? terminalPanes[0]?.id ?? "",
    terminalPanes,
    tasks,
    automations,
    selectedProviderSessionId:
      overrides.selectedProviderSessionId &&
      providerSessions.some(
        (session) => session.id === overrides.selectedProviderSessionId,
      )
        ? overrides.selectedProviderSessionId
        : providerSessions[0]?.id,
  };
}

/**
 * Applies the launch-view preference to a restored state.
 *
 * It runs once, while persisted state is being read, so the preference decides
 * the first frame instead of fighting the user's navigation afterwards. `last`
 * returns the state untouched, which is the restore-where-you-left-off default;
 * the other three land on the same view `select-workspace-layout` produces, so
 * a launch looks exactly like switching there by hand.
 */
export function applyLaunchView(
  state: WorkbenchState,
  view: LaunchView = state.preferences.launchView,
): WorkbenchState {
  switch (view) {
    case "workspace":
      return {
        ...state,
        activeDestination: "workspace",
        activeWorkspaceLayout: "code",
        // Leaving the sidebar's AI view open would greet a code launch with a
        // chat rail, so the explorer is what Workspace opens on.
        ide: state.ide.activeView === "ai" ? { ...state.ide, activeView: "explorer" } : state.ide,
      };
    case "sessions":
      return {
        ...state,
        activeDestination: "workspace",
        activeWorkspaceLayout: "thread",
        lastSessionsLayout: "thread",
        isToolPanelOpen: false,
      };
    case "terminals":
      return {
        ...state,
        activeDestination: "workspace",
        activeWorkspaceLayout: "terminal-grid",
        lastSessionsLayout: "terminal-grid",
        activePaneTab: "terminal",
        isToolPanelOpen: true,
      };
    default:
      return state;
  }
}

export function workbenchReducer(
  state: WorkbenchState,
  action: WorkbenchAction,
): WorkbenchState {
  switch (action.type) {
    case "browser-session": {
      // Reuse browser transitions while keeping async events bound to their owner.
      if (
        !action.action.type.startsWith("browser-") &&
        action.action.type !== "set-browser-url"
      )
        return state;
      if (action.action.type === "browser-session") return state;
      const scoped = workbenchReducer(
        {
          ...state,
          browserPreview:
            state.browserPreviewsBySession?.[action.sessionId] ??
            defaultBrowserPreview(),
        },
        action.action,
      );
      return {
        ...scoped,
        browserPreview: state.browserPreview,
        browserPreviewsBySession: {
          ...state.browserPreviewsBySession,
          [action.sessionId]: scoped.browserPreview,
        },
      };
    }
    case "reset-state":
      return action.state ?? createInitialWorkbenchState();
    case "reset-ui-preferences": {
      const defaults = normalizeWorkbenchPreferences(undefined);
      return {
        ...state,
        preferences: {
          ...state.preferences,
          theme: defaults.theme,
          ...normalizeThemePreferences(undefined),
          themePreset: state.preferences.themePreset ? "gyro" : undefined,
          mainColor: defaults.mainColor,
          secondaryColor: defaults.secondaryColor,
          density: defaults.density,
          interfaceSize: defaults.interfaceSize,
          motionSpeed: defaults.motionSpeed,
          sidebarChatsCollapsed: defaults.sidebarChatsCollapsed,
          chatEnvironmentRailOpen: defaults.chatEnvironmentRailOpen,
          activeChatPanel: defaults.activeChatPanel,
          chatCompanionWidth: defaults.chatCompanionWidth,
          browserCompanionWidth: defaults.browserCompanionWidth,
          chatPanelWidth: defaults.chatPanelWidth,
          usageVisualization: defaults.usageVisualization,
          workspaceSidebarHidden: defaults.workspaceSidebarHidden,
          workspaceSidebarWidth: defaults.workspaceSidebarWidth,
          chatSidebarWidth: defaults.chatSidebarWidth,
          workspacePanelHeight: defaults.workspacePanelHeight,
        },
      };
    }
    case "select-destination":
      return action.destination === "providers"
        ? {
            ...state,
            activeDestination: "settings",
            preferences: { ...state.preferences, lastSettingsSection: "providers" },
          }
        : { ...state, activeDestination: action.destination };
    case "select-surface": {
      const layout = workspaceLayoutForLegacySurface(action.surface);
      return {
        ...state,
        activeDestination: "workspace",
        activeWorkspaceLayout: layout,
        lastSessionsLayout: isSessionsLayout(layout)
          ? layout
          : state.lastSessionsLayout,
        activePaneTab:
          layout === "terminal-grid" ? "terminal" : state.activePaneTab,
        isToolPanelOpen:
          layout === "terminal-grid"
            ? true
            : layout === "thread"
              ? false
              : state.isToolPanelOpen,
      };
    }
    case "select-sessions":
      return {
        ...state,
        activeDestination: "workspace",
        activeWorkspaceLayout: state.lastSessionsLayout,
        activePaneTab:
          state.lastSessionsLayout === "terminal-grid"
            ? "terminal"
            : state.activePaneTab,
        isToolPanelOpen: state.lastSessionsLayout === "terminal-grid",
      };
    case "select-workspace-layout":
      return {
        ...state,
        activeDestination: "workspace",
        activeWorkspaceLayout: action.layout,
        lastSessionsLayout: isSessionsLayout(action.layout)
          ? action.layout
          : state.lastSessionsLayout,
        activePaneTab:
          action.layout === "terminal-grid" ? "terminal" : state.activePaneTab,
        isToolPanelOpen:
          action.layout === "terminal-grid"
            ? true
            : action.layout === "thread"
              ? false
              : state.isToolPanelOpen,
      };
    // The Workspace tab is a place, not a chat. Entering it from elsewhere must
    // not carry the open session into the AI side chat, so a sidebar left on the
    // AI view comes back to the explorer; the AI view stays one click away.
    case "enter-workspace": {
      const isInWorkspace =
        state.activeDestination === "workspace" &&
        state.activeWorkspaceLayout === "code";
      return {
        ...state,
        activeDestination: "workspace",
        activeWorkspaceLayout: "code",
        ide:
          !isInWorkspace && state.ide.activeView === "ai"
            ? { ...state.ide, activeView: "explorer" }
            : state.ide,
      };
    }
    case "set-pane-tab":
      return { ...state, activePaneTab: action.tab };
    case "open-tool-panel": {
      const tab = action.tab ?? "terminal";
      if (tab === "browser") {
        return { ...state, ...browserRevealState(state) };
      }
      return {
        ...state,
        activeDestination: "workspace",
        activePaneTab: tab,
        isToolPanelOpen: true,
      };
    }
    case "close-tool-panel":
      return { ...state, isToolPanelOpen: false };
    case "set-workbench-mode":
      return {
        ...state,
        workspaceMode: action.mode,
        isToolPanelOpen:
          state.activeWorkspaceLayout === "thread"
            ? false
            : state.isToolPanelOpen,
      };
    case "set-settings-preferences": {
      const preferences = { ...state.preferences, ...action.patch };
      return { ...state, preferences: { ...preferences, ...normalizeThemePreferences(preferences) } };
    }
    case "import-portable-settings":
      return { ...state, preferences: { ...state.preferences, ...action.settings, desktopNotifications: { ...state.preferences.desktopNotifications, ...action.settings.desktopNotifications } } };
    case "set-default-workspace-mode":
      return {
        ...state,
        preferences: {
          ...state.preferences,
          defaultWorkspaceMode: action.mode,
        },
      };
    case "set-theme":
      return {
        ...state,
        preferences: { ...state.preferences, theme: action.theme },
      };
    case "set-appearance-colors":
      return {
        ...state,
        preferences: {
          ...state.preferences,
          mainColor: normalizeAppearanceColor(action.mainColor, "#ffffff"),
          secondaryColor: normalizeAppearanceColor(
            action.secondaryColor,
            "#ffffff",
          ),
        },
      };
    case "set-interface-size":
      return { ...state, preferences: { ...state.preferences, interfaceSize: normalizedInterfaceSize(action.interfaceSize) } };
    case "set-motion-speed":
      return { ...state, preferences: { ...state.preferences, motionSpeed: normalizedMotionSpeed(action.motionSpeed) } };
    case "set-density":
      return {
        ...state,
        preferences: { ...state.preferences, density: action.density },
      };
    case "set-menu-bar-visible":
      return {
        ...state,
        preferences: {
          ...state.preferences,
          showMenuBarIcon: action.visible,
        },
      };
    case "set-desktop-notifications":
      return {
        ...state,
        preferences: {
          ...state.preferences,
          desktopNotifications: {
            ...state.preferences.desktopNotifications,
            ...action.notifications,
          },
        },
      };
    case "set-workspace-sidebar-hidden":
      return {
        ...state,
        preferences: {
          ...state.preferences,
          workspaceSidebarHidden: action.hidden,
        },
      };
    case "set-workspace-sidebar-width":
      return {
        ...state,
        preferences: {
          ...state.preferences,
          workspaceSidebarWidth:
            typeof action.width === "number" && Number.isFinite(action.width)
              ? Math.min(520, Math.max(180, Math.round(action.width)))
              : undefined,
        },
      };
    case "set-chat-sidebar-width":
      return {
        ...state,
        preferences: {
          ...state.preferences,
          chatSidebarWidth: normalizedChatSidebarWidth(action.width),
        },
      };
    case "set-workspace-panel-height":
      return {
        ...state,
        preferences: {
          ...state.preferences,
          workspacePanelHeight: Math.min(
            4_000,
            Math.max(140, Math.round(action.height)),
          ),
        },
      };
    case "set-workspace-trust": {
      const path = normalizedWorkspaceTrustPath(action.path);
      return {
        ...state,
        preferences: {
          ...state.preferences,
          workspaceTrust: {
            ...state.preferences.workspaceTrust,
            [path]: action.decision,
          },
        },
      };
    }
    case "add-workspace-folder": {
      const workspacePath = normalizedWorkspaceFolderPath(action.workspacePath);
      const path = normalizedWorkspaceFolderPath(action.path);
      const current = state.preferences.workspaceFolders[workspacePath] ?? [];
      if (path === workspacePath || current.includes(path)) return state;
      return {
        ...state,
        preferences: {
          ...state.preferences,
          workspaceFolders: {
            ...state.preferences.workspaceFolders,
            [workspacePath]: normalizedWorkspaceFolderList(workspacePath, [
              ...current,
              path,
            ]),
          },
        },
      };
    }
    case "set-project-details": {
      return {
        ...state,
        preferences: {
          ...state.preferences,
          projectDetails: {
            ...state.preferences.projectDetails,
            [action.path]: {
              name: action.name.trim().slice(0, 120),
              pinned: action.pinned,
              primaryFolder: action.primaryFolder,
              ...(action.allowNestedFolders
                ? { allowNestedFolders: true }
                : {}),
            },
          },
        },
      };
    }
    case "save-project": {
      const [project] = normalizeProjects([action.project]);
      if (!project) return state;
      const current = state.preferences.projects ?? [];
      const exists = current.some((item) => item.id === project.id);
      if (!exists && current.length >= MAX_PROJECTS) return state;
      return {
        ...state,
        preferences: {
          ...state.preferences,
          projects: exists
            ? current.map((item) => (item.id === project.id ? project : item))
            : [...current, project],
        },
      };
    }
    case "link-project-session": {
      const current = state.preferences.projects ?? [];
      const target = current.find((item) => item.id === action.projectId);
      if (!target || target.sessionIds.includes(action.sessionId)) return state;
      const [linked] = normalizeProjects([
        { ...target, sessionIds: [...target.sessionIds, action.sessionId] },
      ]);
      if (!linked) return state;
      return {
        ...state,
        preferences: {
          ...state.preferences,
          projects: current.map((item) => (item.id === linked.id ? linked : item)),
        },
      };
    }
    case "delete-project": {
      return {
        ...state,
        preferences: {
          ...state.preferences,
          projects: (state.preferences.projects ?? []).filter(
            (item) => item.id !== action.id,
          ),
        },
      };
    }
    case "set-workspace-folders": {
      const workspacePath = normalizedWorkspaceFolderPath(action.workspacePath);
      const paths = normalizedWorkspaceFolderList(workspacePath, action.paths);
      return {
        ...state,
        preferences: {
          ...state.preferences,
          workspaceFolders: {
            ...state.preferences.workspaceFolders,
            [workspacePath]: paths,
          },
        },
      };
    }
    case "remove-workspace-folder": {
      const workspacePath = normalizedWorkspaceFolderPath(action.workspacePath);
      const path = normalizedWorkspaceFolderPath(action.path);
      const current = state.preferences.workspaceFolders[workspacePath] ?? [];
      return {
        ...state,
        preferences: {
          ...state.preferences,
          workspaceFolders: {
            ...state.preferences.workspaceFolders,
            [workspacePath]: current.filter(
              (candidate) => normalizedWorkspaceFolderPath(candidate) !== path,
            ),
          },
        },
      };
    }
    case "canonicalize-workspace-folders": {
      const workspacePath = normalizedWorkspaceFolderPath(action.workspacePath);
      const current = state.preferences.workspaceFolders[workspacePath];
      if (!current) return state;
      const next = normalizedWorkspaceFolderList(
        workspacePath,
        current.map(
          (folder) =>
            action.replacements[normalizedWorkspaceFolderPath(folder)] ??
            folder,
        ),
      );
      if (next.join("\n") === current.join("\n")) return state;
      return {
        ...state,
        preferences: {
          ...state.preferences,
          workspaceFolders: {
            ...state.preferences.workspaceFolders,
            [workspacePath]: next,
          },
        },
      };
    }
    case "relocate-workspace-folder":
      return {
        ...state,
        preferences: relocateWorkspaceFolderPreferences(
          state.preferences,
          action.workspacePath,
          action.from,
          action.to,
        ),
      };
    case "set-workspace-settings": {
      const settings = normalizedWorkspaceScopedSettings(action.settings);
      if (action.scope === "user") {
        return {
          ...state,
          preferences: {
            ...state.preferences,
            workspaceUserSettings: settings,
          },
        };
      }
      if (!action.path) return state;
      const path = normalizedWorkspaceFolderPath(action.path);
      const key =
        action.scope === "workspace"
          ? "workspaceSettingsByWorkspace"
          : "workspaceSettingsByFolder";
      return {
        ...state,
        preferences: {
          ...state.preferences,
          [key]: {
            ...state.preferences[key],
            [path]: settings,
          },
        },
      };
    }
    case "set-workspace-keybinding": {
      const next = { ...state.preferences.workspaceKeybindings };
      if (action.keybinding === undefined) delete next[action.commandId];
      else next[action.commandId] = action.keybinding;
      return {
        ...state,
        preferences: { ...state.preferences, workspaceKeybindings: next },
      };
    }
    case "set-settings-section":
      return {
        ...state,
        preferences: {
          ...state.preferences,
          lastSettingsSection: action.section,
        },
      };
    case "set-launch-view":
      return {
        ...state,
        preferences: {
          ...state.preferences,
          launchView: normalizedLaunchView(action.view),
        },
      };
    case "set-usage-provider":
      return {
        ...state,
        preferences: {
          ...state.preferences,
          usageProviderId: action.providerId,
        },
      };
    case "set-usage-visualization":
      return {
        ...state,
        preferences: {
          ...state.preferences,
          usageVisualization: action.visualization,
        },
      };
    case "set-daily-pace-warning":
      return {
        ...state,
        preferences: {
          ...state.preferences,
          dailyPaceWarning: action.enabled,
        },
      };
    case "set-cli-launch-preset":
      return {
        ...state,
        preferences: {
          ...state.preferences,
          cliLaunchPreset: normalizeCliLaunchPreset(action.preset),
        },
      };
    case "register-mission-session": {
      const sessionId = action.sessionId.trim();
      if (!sessionId) {
        return state;
      }
      const existing = state.preferences.missionSessionIds ?? [];
      if (existing.includes(sessionId)) {
        return state;
      }
      return {
        ...state,
        preferences: {
          ...state.preferences,
          missionSessionIds: [...existing, sessionId].slice(-500),
        },
      };
    }
    case "register-side-chat-session": {
      const sessionId = action.sessionId.trim();
      const existing = state.preferences.sideChatSessionIds ?? [];
      if (!sessionId || existing.includes(sessionId)) {
        return state;
      }
      return {
        ...state,
        preferences: {
          ...state.preferences,
          sideChatSessionIds: [...existing, sessionId].slice(-100),
        },
      };
    }
    case "forget-side-chat-sessions": {
      const discarded = new Set(action.sessionIds);
      const existing = state.preferences.sideChatSessionIds ?? [];
      const next = existing.filter((id) => !discarded.has(id));
      if (next.length === existing.length) {
        return state;
      }
      return {
        ...state,
        preferences: { ...state.preferences, sideChatSessionIds: next },
      };
    }
    case "set-chat-companion-width": {
      const width = clampChatCompanionWidth(action.width);
      if (state.preferences.chatCompanionWidth === width) {
        return state;
      }
      return {
        ...state,
        preferences: { ...state.preferences, chatCompanionWidth: width },
      };
    }
    case "set-chat-panel-width":
      return {
        ...state,
        preferences: {
          ...state.preferences,
          chatPanelWidth: clampChatPanelWidth(action.width),
        },
      };
    case "set-browser-companion-width": {
      const width = clampBrowserCompanionWidth(action.width);
      if (state.preferences.browserCompanionWidth === width) {
        return state;
      }
      return {
        ...state,
        preferences: { ...state.preferences, browserCompanionWidth: width },
      };
    }
    case "set-mission-default-profile":
      return {
        ...state,
        preferences: {
          ...state.preferences,
          missionDefaultProfileId: action.profileId?.trim() || undefined,
        },
      };
    case "toggle-sidebar-chats":
      return {
        ...state,
        preferences: {
          ...state.preferences,
          sidebarChatsCollapsed: !state.preferences.sidebarChatsCollapsed,
        },
      };
    case "toggle-chat-environment-rail":
      return chatEnvironmentState(
        state,
        !state.preferences.chatEnvironmentRailOpen,
      );
    case "set-chat-environment-rail":
      return chatEnvironmentState(state, action.open);
    case "toggle-chat-plan":
      return chatPanelState(
        state,
        state.preferences.activeChatPanel === "plan" ? undefined : "plan",
      );
    case "toggle-chat-browser":
      return chatPanelState(
        state,
        state.preferences.activeChatPanel === "browser" ? undefined : "browser",
      );
    case "set-chat-panel":
      return chatPanelState(state, action.panel);
    case "ide-open-tab": {
      const existingTab = state.ide.tabs.find(
        (item) => item.path === action.tab.path,
      );
      const tab = normalizeEditorTab({
        ...existingTab,
        ...action.tab,
        dirty: existingTab?.dirty ?? action.tab.dirty,
        pinned: existingTab?.pinned || action.tab.pinned,
        preview: existingTab?.pinned ? false : action.tab.preview,
      });
      const activeGroup = state.ide.layout.groups.find(
        (group) => group.id === state.ide.layout.activeGroupId,
      );
      const background = action.background === true;
      // A background open may recycle a stale preview tab, but never the one
      // the user is looking at.
      const previewPath =
        tab.preview && !tab.pinned
          ? activeGroup?.tabs.find((item) => {
              const buffer = state.ide.buffers[item.path];
              return (
                item.path !== tab.path &&
                item.preview &&
                !item.pinned &&
                !item.dirty &&
                (!buffer ||
                  (buffer.content === buffer.savedContent &&
                    buffer.status !== "saving" &&
                    buffer.status !== "error")) &&
                !(
                  background &&
                  (item.path === state.ide.activePath ||
                    item.path === activeGroup.activePath)
                )
              );
            })?.path
          : undefined;
      const baseLayout = previewPath
        ? removeEditorTabFromLayout(
            state.ide.layout, previewPath, activeGroup?.id,
          )
        : state.ide.layout;
      const remainingPreviewGroup = previewPath
        ? baseLayout.groups.find((group) =>
            group.tabs.some((item) => item.path === previewPath),
          )
        : undefined;
      const previewStillOpen = Boolean(remainingPreviewGroup);
      const baseTabs = !previewPath
        ? state.ide.tabs
        : !previewStillOpen
          ? state.ide.tabs.filter((item) => item.path !== previewPath)
          : state.ide.tabs.map((item) =>
              item.path === previewPath
                ? { ...item, groupId: remainingPreviewGroup?.id }
                : item,
            );
      const tabs = baseTabs.some((item) => item.path === tab.path)
        ? baseTabs.map((item) =>
            item.path === tab.path ? { ...item, ...tab } : item,
          )
        : [...baseTabs, tab];
      // Replaced previews are closed files. Their clean text must not remain
      // in the editor/LSP buffer map after hundreds of Explorer selections.
      let buffers = state.ide.buffers;
      if (previewPath && !previewStillOpen && buffers[previewPath]) {
        const { [previewPath]: _retired, ...remaining } = buffers;
        buffers = remaining;
      }
      return {
        ...state,
        ...(background
          ? {}
          : {
              activeDestination: "workspace" as const,
              activeWorkspaceLayout: "code" as const,
            }),
        ide: {
          ...state.ide,
          tabs,
          buffers,
          selection:
            previewPath && !previewStillOpen && state.ide.selection?.path === previewPath
              ? undefined
              : state.ide.selection,
          activePath: background
            ? (state.ide.activePath ?? tab.path)
            : tab.path,
          layout: syncEditorTabInLayout(
            background
              ? appendPathToActiveEditorGroup(baseLayout, tab.path)
              : upsertPathInActiveEditorGroup(baseLayout, tab.path),
            tab,
          ),
        },
      };
    }
    case "ide-pin-tab": {
      const existingTab = state.ide.tabs.find(
        (tab) => tab.path === action.path,
      );
      if (!existingTab) {
        return state;
      }
      const updates = { pinned: true, preview: false };
      return {
        ...state,
        ide: {
          ...state.ide,
          tabs: state.ide.tabs.map((tab) =>
            tab.path === action.path ? { ...tab, ...updates } : tab,
          ),
          layout: updateEditorTabInLayout(
            state.ide.layout,
            action.path,
            updates,
          ),
        },
      };
    }
    case "ide-rename-path": {
      if (
        !action.fromPath ||
        !action.toPath ||
        action.fromPath === action.toPath
      ) {
        return state;
      }
      const remap = (path: string) =>
        renameEditorPath(path, action.fromPath, action.toPath);
      const tabs = state.ide.tabs.map((tab) => {
        const path = remap(tab.path);
        return path === tab.path
          ? tab
          : { ...tab, path, title: workspaceNameFromPath(path) };
      });
      const buffers = Object.fromEntries(
        Object.entries(state.ide.buffers).map(([path, buffer]) => {
          const nextPath = remap(path);
          return [nextPath, { ...buffer, path: nextPath }];
        }),
      );
      const groups = state.ide.layout.groups.map((group) => ({
        ...group,
        activePath: group.activePath ? remap(group.activePath) : undefined,
        tabs: group.tabs.map((tab) => {
          const path = remap(tab.path);
          return path === tab.path
            ? tab
            : { ...tab, path, title: workspaceNameFromPath(path) };
        }),
        panes: group.panes.map((pane) => ({
          ...pane,
          path: pane.path ? remap(pane.path) : undefined,
        })),
      }));
      const selection = state.ide.selection
        ? { ...state.ide.selection, path: remap(state.ide.selection.path) }
        : undefined;
      const lastAssistantRequest = state.ide.lastAssistantRequest
        ? {
            ...state.ide.lastAssistantRequest,
            path: state.ide.lastAssistantRequest.path
              ? remap(state.ide.lastAssistantRequest.path)
              : undefined,
            selection: state.ide.lastAssistantRequest.selection
              ? {
                  ...state.ide.lastAssistantRequest.selection,
                  path: remap(state.ide.lastAssistantRequest.selection.path),
                }
              : undefined,
            visibleTabs: state.ide.lastAssistantRequest.visibleTabs.map(remap),
          }
        : undefined;
      return {
        ...state,
        ide: {
          ...state.ide,
          activePath: state.ide.activePath
            ? remap(state.ide.activePath)
            : undefined,
          buffers,
          diagnostics: state.ide.diagnostics.map((diagnostic) => ({
            ...diagnostic,
            path: remap(diagnostic.path),
          })),
          fileDecorations: state.ide.fileDecorations.map((decoration) => ({
            ...decoration,
            path: remap(decoration.path),
          })),
          languageServers: state.ide.languageServers.map((server) => ({
            ...server,
            activePath: server.activePath
              ? remap(server.activePath)
              : undefined,
          })),
          lastAssistantRequest,
          searchResults: state.ide.searchResults.map((result) => ({
            ...result,
            path: remap(result.path),
          })),
          selection,
          tabs,
          layout: { ...state.ide.layout, groups },
        },
      };
    }
    case "ide-delete-path": {
      if (!action.path) {
        return state;
      }
      // A backend deletion is not permission to discard text that only exists in memory.
      const keepPath = (path: string) => !editorPathMatches(path, action.path) ||
        Boolean(state.ide.buffers[path] && state.ide.buffers[path]!.content !== state.ide.buffers[path]!.savedContent);
      const groups = state.ide.layout.groups.map((group) => {
        const tabs = group.tabs.filter((tab) => keepPath(tab.path));
        const activePath =
          group.activePath && keepPath(group.activePath)
            ? group.activePath
            : tabs.at(-1)?.path;
        return {
          ...group,
          activePath,
          tabs,
          panes: group.panes.map((pane) => ({
            ...pane,
            path: pane.path && keepPath(pane.path) ? pane.path : activePath,
          })),
        };
      });
      let activeGroupId = state.ide.layout.activeGroupId;
      let activePath = groups.find(
        (group) => group.id === activeGroupId,
      )?.activePath;
      if (!activePath) {
        const populatedGroup = groups.find((group) => group.activePath);
        if (populatedGroup) {
          activeGroupId = populatedGroup.id;
          activePath = populatedGroup.activePath;
        }
      }
      const tabs = state.ide.tabs.filter((tab) => keepPath(tab.path));
      const buffers = Object.fromEntries(
        Object.entries(state.ide.buffers).filter(([path]) => keepPath(path)).map(([path, buffer]) => [path,
          editorPathMatches(path, action.path) ? { ...buffer, status: "error" as const,
            error: "File was removed from disk. Your unsaved text has been retained." } : buffer,
        ]),
      );
      return {
        ...state,
        ide: {
          ...state.ide,
          activePath,
          buffers,
          diagnostics: state.ide.diagnostics.filter((diagnostic) =>
            keepPath(diagnostic.path),
          ),
          fileDecorations: state.ide.fileDecorations.filter((decoration) =>
            keepPath(decoration.path),
          ),
          languageServers: state.ide.languageServers.filter(
            (server) => !server.activePath || keepPath(server.activePath),
          ),
          lastAssistantRequest:
            state.ide.lastAssistantRequest?.path &&
            !keepPath(state.ide.lastAssistantRequest.path)
              ? undefined
              : state.ide.lastAssistantRequest,
          searchResults: state.ide.searchResults.filter((result) =>
            keepPath(result.path),
          ),
          selection:
            state.ide.selection && keepPath(state.ide.selection.path)
              ? state.ide.selection
              : undefined,
          tabs,
          layout: { ...state.ide.layout, activeGroupId, groups },
        },
      };
    }
    case "ide-close-tab": {
      if (
        action.groupId &&
        !state.ide.layout.groups.some((group) => group.id === action.groupId)
      ) {
        return state;
      }
      const groups = state.ide.layout.groups.map((group) => {
        if (action.groupId && group.id !== action.groupId) {
          return group;
        }
        const groupTabs = group.tabs.filter((tab) => tab.path !== action.path);
        const activePath =
          group.activePath === action.path
            ? groupTabs[groupTabs.length - 1]?.path
            : group.activePath;
        return {
          ...group,
          activePath,
          tabs: groupTabs,
          panes: group.panes.map((pane) =>
            pane.path === action.path ? { ...pane, path: activePath } : pane,
          ),
        };
      });
      const pathStillOpen = groups.some((group) =>
        group.tabs.some((tab) => tab.path === action.path),
      );
      const tabs = (
        pathStillOpen
          ? state.ide.tabs
          : state.ide.tabs.filter((tab) => tab.path !== action.path)
      ).map((tab) => {
        if (tab.path !== action.path) {
          return tab;
        }
        const ownerGroup = groups.find((group) =>
          group.tabs.some((groupTab) => groupTab.path === tab.path),
        );
        return { ...tab, groupId: ownerGroup?.id };
      });
      let buffers = state.ide.buffers;
      if (!pathStillOpen) {
        const { [action.path]: _closedBuffer, ...remainingBuffers } =
          state.ide.buffers;
        buffers = remainingBuffers;
      }
      const closesActiveGroup =
        !action.groupId || action.groupId === state.ide.layout.activeGroupId;
      let activeGroupId = state.ide.layout.activeGroupId;
      let activePath =
        state.ide.activePath === action.path && closesActiveGroup
          ? (groups.find((group) => group.id === state.ide.layout.activeGroupId)
              ?.activePath ?? (!action.groupId ? tabs.at(-1)?.path : undefined))
          : state.ide.activePath;
      if (!activePath && pathStillOpen && closesActiveGroup) {
        const ownerGroup = groups.find((group) =>
          group.tabs.some((tab) => tab.path === action.path),
        );
        if (ownerGroup) {
          activeGroupId = ownerGroup.id;
          activePath = ownerGroup.activePath ?? action.path;
        }
      }
      return {
        ...state,
        ide: {
          ...state.ide,
          activePath,
          buffers,
          selection:
            state.ide.selection?.path === action.path &&
            activePath !== action.path
              ? undefined
              : state.ide.selection,
          tabs,
          layout: { ...state.ide.layout, activeGroupId, groups },
        },
      };
    }
    case "ide-select-tab":
      return {
        ...state,
        activeDestination: "workspace",
        activeWorkspaceLayout: "code",
        ide: {
          ...state.ide,
          activePath: action.path,
          layout: syncEditorGroupsForActivePath(state.ide.layout, action.path),
        },
      };
    case "ide-select-group": {
      const group = state.ide.layout.groups.find(
        (item) => item.id === action.groupId,
      );
      if (!group) {
        return state;
      }
      return {
        ...state,
        activeDestination: "workspace",
        activeWorkspaceLayout: "code",
        ide: {
          ...state.ide,
          activePath: group.activePath ?? state.ide.activePath,
          layout: {
            ...state.ide.layout,
            activeGroupId: group.id,
          },
        },
      };
    }
    case "ide-split-group": {
      let group = createEditorGroup(
        nextEditorGroupId(state.ide.layout),
        action.direction === "right" ? "Side" : "Below",
        state.ide.activePath,
      );
      const activeTab = state.ide.tabs.find(
        (tab) => tab.path === state.ide.activePath,
      );
      if (activeTab) {
        group = {
          ...group,
          tabs: group.tabs.map((tab) =>
            tab.path === activeTab.path
              ? { ...tab, ...activeTab, groupId: group.id }
              : tab,
          ),
        };
      }
      return {
        ...state,
        activeDestination: "workspace",
        activeWorkspaceLayout: "code",
        ide: {
          ...state.ide,
          layout: {
            ...state.ide.layout,
            activeGroupId: group.id,
            splitDirection: action.direction,
            groups: [...state.ide.layout.groups, group],
          },
        },
      };
    }
    case "ide-close-group": {
      const closingGroup = state.ide.layout.groups.find(
        (group) => group.id === action.groupId,
      );
      if (!closingGroup) {
        return state;
      }
      const closingPaths = new Set(closingGroup.tabs.map((tab) => tab.path));
      const remainingGroups = state.ide.layout.groups.filter(
        (group) => group.id !== action.groupId,
      );
      const groups =
        remainingGroups.length > 0
          ? remainingGroups
          : [createEditorGroup("group-main", "Main")];
      const activeGroupId = groups.some(
        (group) => group.id === state.ide.layout.activeGroupId,
      )
        ? state.ide.layout.activeGroupId
        : (groups[0]?.id ?? "group-main");
      const openPaths = new Set(
        groups.flatMap((group) => group.tabs.map((tab) => tab.path)),
      );
      const tabs = state.ide.tabs
        .filter((tab) => openPaths.has(tab.path))
        .map((tab) => {
          const ownerGroup = groups.find((group) =>
            group.tabs.some((groupTab) => groupTab.path === tab.path),
          );
          return { ...tab, groupId: ownerGroup?.id };
        });
      const buffers = Object.fromEntries(
        Object.entries(state.ide.buffers).filter(
          ([path]) => openPaths.has(path) || !closingPaths.has(path),
        ),
      );
      const activePath = groups.find(
        (group) => group.id === activeGroupId,
      )?.activePath;
      return {
        ...state,
        ide: {
          ...state.ide,
          activePath,
          buffers,
          selection:
            state.ide.selection?.path === activePath
              ? state.ide.selection
              : undefined,
          tabs,
          layout: {
            ...state.ide.layout,
            activeGroupId,
            groups,
          },
        },
      };
    }
    case "ide-move-tab": {
      if (
        !state.ide.layout.groups.some((group) => group.id === action.toGroupId)
      ) {
        return state;
      }
      return {
        ...state,
        ide: {
          ...state.ide,
          activePath: action.path,
          tabs: state.ide.tabs.map((tab) =>
            tab.path === action.path
              ? { ...tab, groupId: action.toGroupId }
              : tab,
          ),
          layout: moveTabToEditorGroup(
            state.ide.layout,
            action.path,
            action.toGroupId,
            action.fromGroupId,
          ),
        },
      };
    }
    case "ide-select-view":
      return {
        ...state,
        activeDestination: "workspace",
        activeWorkspaceLayout: "code",
        ide: {
          ...state.ide,
          activeView: action.view === "settings" ? "explorer" : action.view,
        },
      };
    case "ide-toggle-minimap":
      return {
        ...state,
        ide: {
          ...state.ide,
          layout: {
            ...state.ide.layout,
            minimapEnabled: !state.ide.layout.minimapEnabled,
          },
        },
      };
    // The AI view is the chat. Toggling from the editor selects it rather
    // than opening a second surface beside the one already on screen.
    case "ide-toggle-assistant":
      return {
        ...state,
        ide: {
          ...state.ide,
          activeView: state.ide.activeView === "ai" ? "explorer" : "ai",
        },
      };
    case "ide-refresh-buffer": {
      const existing = state.ide.buffers[action.before.path];
      if (!existing || existing.status === "saving" || existing.content !== action.before.content ||
          existing.contentHash !== action.before.contentHash || existing.content !== existing.savedContent) return state;
      return { ...state, ide: { ...state.ide,
        buffers: { ...state.ide.buffers, [action.before.path]: action.buffer },
      }};
    }
    case "ide-upsert-buffer": {
      const buffer = action.buffer;
      const dirty = buffer.status === "dirty";
      const tabs = state.ide.tabs.some((tab) => tab.path === buffer.path)
        ? state.ide.tabs.map((tab) =>
            tab.path === buffer.path ? { ...tab, dirty } : tab,
          )
        : [
            ...state.ide.tabs,
            {
              path: buffer.path,
              title: workspaceNameFromPath(buffer.path),
              dirty,
            },
          ];
      const layout = updateEditorTabInLayout(
        upsertPathInActiveEditorGroup(state.ide.layout, buffer.path),
        buffer.path,
        { dirty },
      );
      return {
        ...state,
        ide: {
          ...state.ide,
          activePath: buffer.path,
          buffers: {
            ...state.ide.buffers,
            [buffer.path]: buffer,
          },
          layout,
          tabs,
        },
      };
    }
    case "ide-apply-buffer-batch": {
      let buffers: WorkbenchState["ide"]["buffers"];
      try {
        buffers = prepareEditorBufferBatch(state.ide.buffers, action.updates);
      } catch {
        return state;
      }
      const changedPaths = new Set(action.updates.map((update) => update.path));
      const updateTab = (tab: EditorTab): EditorTab => {
        if (!changedPaths.has(tab.path)) return tab;
        const buffer = buffers[tab.path];
        const dirty = Boolean(buffer && buffer.content !== buffer.savedContent);
        return {
          ...tab,
          dirty,
          ...(dirty ? { pinned: true, preview: false } : {}),
        };
      };
      return {
        ...state,
        ide: {
          ...state.ide,
          buffers,
          tabs: state.ide.tabs.map(updateTab),
          layout: {
            ...state.ide.layout,
            groups: state.ide.layout.groups.map((group) => ({
              ...group,
              tabs: group.tabs.map(updateTab),
            })),
          },
        },
      };
    }
    case "ide-update-buffer": {
      const existing = state.ide.buffers[action.path];
      if (!existing) {
        return state;
      }
      const dirty = action.content !== existing.savedContent;
      return {
        ...state,
        ide: {
          ...state.ide,
          buffers: {
            ...state.ide.buffers,
            [action.path]: {
              ...existing,
              content: action.content,
              status: existing.error ? existing.status : dirty ? "dirty" : "ready",
              updatedAt: new Date().toISOString(),
            },
          },
          tabs: state.ide.tabs.map((tab) =>
            tab.path === action.path
              ? {
                  ...tab,
                  dirty,
                  pinned: dirty ? true : tab.pinned,
                  preview: dirty ? false : tab.preview,
                }
              : tab,
          ),
          layout: updateEditorTabInLayout(state.ide.layout, action.path, {
            dirty,
            ...(dirty ? { pinned: true, preview: false } : {}),
          }),
        },
      };
    }
    case "ide-replace-buffer-saved": {
      const existing = state.ide.buffers[action.path];
      if (!existing) return state;
      if (existing.content !== action.before || existing.contentHash !== action.beforeHash) {
        return workbenchReducer(state, { type: "ide-mark-buffer-error", path: action.path,
          error: "File changed on disk during replacement. Your newer edits have been retained." });
      }
      return workbenchReducer(state, { type: "ide-refresh-buffer", before: existing, buffer: action.buffer });
    }
    case "ide-mark-buffer-saved": {
      const existing = state.ide.buffers[action.path];
      if (!existing) {
        return state;
      }
      // A save writes its captured snapshot. Keystrokes made while it was
      // pending belong to the current buffer and must remain unsaved.
      const dirty = existing.content !== action.content;
      return {
        ...state,
        ide: {
          ...state.ide,
          buffers: {
            ...state.ide.buffers,
            [action.path]: {
              ...existing,
              content: existing.content,
              savedContent: action.content,
              contentHash: action.contentHash,
              error: undefined,
              sizeBytes: action.sizeBytes,
              status: dirty ? "dirty" : "saved",
              updatedAt: new Date().toISOString(),
            },
          },
          tabs: state.ide.tabs.map((tab) =>
            tab.path === action.path
              ? {
                  ...tab,
                  dirty,
                  ...(dirty ? { pinned: true, preview: false } : {}),
                }
              : tab,
          ),
          layout: updateEditorTabInLayout(state.ide.layout, action.path, {
            dirty,
            ...(dirty ? { pinned: true, preview: false } : {}),
          }),
        },
      };
    }
    case "ide-mark-buffer-error": {
      const existing = state.ide.buffers[action.path];
      if (!existing) {
        return state;
      }
      return {
        ...state,
        ide: {
          ...state.ide,
          buffers: {
            ...state.ide.buffers,
            [action.path]: {
              ...existing,
              error: action.error,
              status: action.error.includes("changed on disk")
                ? "conflict"
                : "error",
              updatedAt: new Date().toISOString(),
            },
          },
        },
      };
    }
    case "ide-set-selection":
      return {
        ...state,
        ide: {
          ...state.ide,
          selection: action.selection,
        },
      };
    case "ide-record-assistant-request":
      return {
        ...state,
        ide: {
          ...state.ide,
          lastAssistantRequest: action.request,
          activeView: "ai",
        },
      };
    case "ide-set-search-query":
      return {
        ...state,
        ide: { ...state.ide, activeView: "search", searchQuery: action.query },
      };
    case "ide-set-search-results":
      return {
        ...state,
        ide: {
          ...state.ide,
          activeView: "search",
          searchQuery: action.query,
          searchResults: action.results,
        },
      };
    case "ide-set-document-symbols":
      return state.ide.documentSymbols === action.documentSymbols
        ? state
        : {
            ...state,
            ide: { ...state.ide, documentSymbols: action.documentSymbols },
          };
    case "ide-publish-lsp-diagnostics": {
      const paths = new Set(action.paths);
      return {
        ...state,
        ide: { ...state.ide, diagnostics: [
          ...state.ide.diagnostics.filter((problem) =>
            problem.source?.startsWith("task:") || !paths.has(problem.path)),
          ...action.diagnostics,
        ] },
      };
    }
    case "ide-set-task-diagnostics": {
      const root = action.workspacePath.replace(/\/+$/, "") + "/";
      const source = `task:${action.taskId}`;
      return {
        ...state,
        ide: {
          ...state.ide,
          diagnostics: [
            ...state.ide.diagnostics.filter((problem) =>
              problem.source !== source || !problem.path.startsWith(root)),
            ...action.diagnostics.filter((problem) =>
              problem.source === source && problem.path.startsWith(root)),
          ],
        },
      };
    }
    case "ide-set-diagnostics":
      return {
        ...state,
        ide: { ...state.ide, diagnostics: action.diagnostics },
      };
    case "ide-set-source-control": {
      const sourceControl = retainGitSnapshot(state.ide.sourceControl, action.sourceControl);
      // Status polls return a fresh object every few seconds; an identical
      // snapshot must not re-render the workbench. Git stamps `lastCheckedAt`
      // on every read, so it is left out of the comparison: counting it made
      // every poll re-render the app and reload the open diff, which showed up
      // as a hitch every few seconds while scrolling an editor.
      if (
        state.ide.sourceControl === sourceControl ||
        JSON.stringify({
          ...state.ide.sourceControl,
          lastCheckedAt: undefined,
        }) === JSON.stringify({ ...sourceControl, lastCheckedAt: undefined })
      ) {
        return state;
      }
      return {
        ...state,
        ide: {
          ...state.ide,
          sourceControl,
          fileDecorations: decorationsFromSourceControl(sourceControl),
        },
        // Push/commit availability is derived from source control, so a fresh
        // status has to re-settle the action bar.
        diffReview: normalizeDiffReview(state.diffReview, sourceControl),
      };
    }
    case "github-reset":
      return { ...state, ide: { ...state.ide, github: defaultGithubState() } };
    case "github-loading":
      return {
        ...state,
        ide: {
          ...state.ide,
          github: { ...state.ide.github, loading: action.loading },
        },
      };
    case "github-set-availability":
      return {
        ...state,
        ide: {
          ...state.ide,
          github: {
            ...state.ide.github,
            availability: action.availability,
            lastCheckedAt: new Date().toISOString(),
            error: action.availability.error,
          },
        },
      };
    case "github-set-runs":
      return {
        ...state,
        ide: {
          ...state.ide,
          github: {
            ...state.ide.github,
            runs: action.runs,
            lastCheckedAt: new Date().toISOString(),
            error: undefined,
          },
        },
      };
    case "github-select-run":
      return {
        ...state,
        ide: {
          ...state.ide,
          github: {
            ...state.ide.github,
            selectedRunId: action.runId,
            // Detail and logs belong to the previous run; drop them so the UI
            // never shows one run's jobs under another run's heading.
            runDetail: undefined,
            runLogs: undefined,
          },
        },
      };
    case "github-set-run-detail":
      if (state.ide.github.selectedRunId !== action.detail.run.id) return state;
      return {
        ...state,
        ide: {
          ...state.ide,
          github: {
            ...state.ide.github,
            runDetail: action.detail,
          },
        },
      };
    case "github-set-run-logs":
      if (
        action.runId !== undefined &&
        state.ide.github.selectedRunId !== action.runId
      )
        return state;
      return {
        ...state,
        ide: {
          ...state.ide,
          github: { ...state.ide.github, runLogs: action.logs },
        },
      };
    case "github-set-pull-requests":
      return {
        ...state,
        ide: {
          ...state.ide,
          github: {
            ...state.ide.github,
            pullRequests: action.pullRequests,
            error: undefined,
          },
        },
      };
    case "github-error":
      return {
        ...state,
        ide: {
          ...state.ide,
          github: { ...state.ide.github, error: action.error },
        },
      };
    case "ide-set-tasks": {
      const workspacePath = action.workspacePath?.trim();
      if (!workspacePath) {
        return {
          ...state,
          ide: { ...state.ide, taskDefinitions: action.tasks },
        };
      }
      const key = normalizedWorkspaceFolderPath(workspacePath);
      const storedRecords = state.ide.taskRunRecords ?? {};
      const merged = mergeDiscoveredTaskRuns(
        state.ide.taskDefinitions,
        action.tasks,
        storedRecords[key],
      );
      return {
        ...state,
        ide: {
          ...state.ide,
          taskDefinitions: merged.tasks,
          taskRunRecords: {
            ...storedRecords,
            [key]: merged.records,
          },
        },
      };
    }
    case "ide-set-task-status": {
      const taskDefinitions = state.ide.taskDefinitions.map((task) =>
        task.id === action.taskId
          ? {
              ...task,
              status: action.status,
              lastRunAt: action.lastRunAt ?? task.lastRunAt,
              durationMs:
                action.durationMs === undefined
                  ? task.durationMs
                  : action.durationMs,
            }
          : task,
      );
      const commandLine = action.commandLine?.trim();
      const workspacePath = action.workspacePath?.trim();
      const status = action.status;
      const taskRunRecords =
        (status === "done" || status === "failed" || status === "cancelled") &&
        workspacePath &&
        commandLine &&
        action.lastRunAt
          ? rememberTaskRun(
              state.ide.taskRunRecords ?? {},
              workspacePath,
              action.taskId,
              {
                status,
                lastRunAt: action.lastRunAt,
                commandLine,
                ...(action.durationMs === undefined
                  ? {}
                  : { durationMs: action.durationMs }),
              },
            )
          : (state.ide.taskRunRecords ?? {});
      return {
        ...state,
        ide: { ...state.ide, taskDefinitions, taskRunRecords },
      };
    }
    case "ide-set-test-tree":
      return {
        ...state,
        ide: { ...state.ide, testTree: action.tests },
      };
    case "ide-set-debug-session":
      return {
        ...state,
        ide: {
          ...state.ide,
          activeView: "run-test",
          debugSessions: state.ide.debugSessions.some(
            (session) => session.id === action.session.id,
          )
            ? state.ide.debugSessions.map((session) =>
                session.id === action.session.id ? action.session : session,
              )
            : [...state.ide.debugSessions, action.session],
        },
      };
    case "ide-remove-debug-session":
      return {
        ...state,
        ide: {
          ...state.ide,
          debugSessions: state.ide.debugSessions.filter(
            (session) => session.id !== action.sessionId,
          ),
        },
      };
    case "ide-set-language-server":
      return {
        ...state,
        ide: {
          ...state.ide,
          languageServers: state.ide.languageServers.some(
            (server) => server.id === action.server.id,
          )
            ? state.ide.languageServers.map((server) =>
                server.id === action.server.id ? action.server : server,
              )
            : [...state.ide.languageServers, action.server],
        },
      };
    case "ide-remove-language-server":
      return {
        ...state,
        ide: {
          ...state.ide,
          languageServers: state.ide.languageServers.filter(
            (server) => server.serverId !== action.serverId,
          ),
        },
      };
    case "ide-upsert-output-channel":
      return {
        ...state,
        ide: {
          ...state.ide,
          outputChannels: upsertOutputChannel(
            state.ide.outputChannels,
            action.channel,
          ),
          activeOutputChannelId: action.channel.id,
        },
      };
    case "ide-append-output":
      return {
        ...state,
        ide: {
          ...state.ide,
          outputChannels: appendOutputLines(
            state.ide.outputChannels,
            action.channelId,
            action.lines,
          ),
          activeOutputChannelId: action.channelId,
        },
      };
    case "ide-select-output-channel":
      return {
        ...state,
        activePaneTab: "output",
        isToolPanelOpen: true,
        ide: {
          ...state.ide,
          activeOutputChannelId: action.channelId,
        },
      };
    case "ide-register-contribution": {
      const local = readLocalContribution(action.contribution);
      if (!local) return state;
      const existing = state.ide.contributions.find(
        (item) => item.id === local.id,
      );
      if (existing?.source === "core") return state;
      return {
        ...state,
        ide: {
          ...state.ide,
          contributions: existing
            ? state.ide.contributions.map((item) =>
                item.id === local.id ? local : item,
              )
            : [...state.ide.contributions, local],
        },
      };
    }
    case "ide-set-contribution-enabled":
      return {
        ...state,
        ide: {
          ...state.ide,
          contributions: state.ide.contributions.map((contribution) =>
            contribution.source === "local" && contribution.id === action.id
              ? { ...contribution, enabled: action.enabled }
              : contribution,
          ),
        },
      };
    case "ide-remove-contribution":
      return {
        ...state,
        preferences: state.preferences.plugins
          ? {
              ...state.preferences,
              plugins: updatePlugin(
                state.preferences.plugins,
                `local:${action.id}`,
                "remove",
              ),
            }
          : state.preferences,
        ide: {
          ...state.ide,
          contributions: state.ide.contributions.filter(
            (contribution) =>
              contribution.source === "core" || contribution.id !== action.id,
          ),
        },
      };
    case "ide-record-ai-tool-call":
      return {
        ...state,
        ide: {
          ...state.ide,
          // Recording a call never switches the sidebar: a session working in
          // the background would otherwise pull the AI chat open in Workspace.
          aiToolCalls: state.ide.aiToolCalls.some(
            (toolCall) => toolCall.id === action.toolCall.id,
          )
            ? state.ide.aiToolCalls.map((toolCall) =>
                toolCall.id === action.toolCall.id ? action.toolCall : toolCall,
              )
            : [action.toolCall, ...state.ide.aiToolCalls].slice(0, 50),
        },
      };
    case "set-model-focus":
      // Deliberately leaves activeDestination, activeWorkspaceLayout and
      // isToolPanelOpen alone: the model reports where it works, it does not
      // steer the window.
      return {
        ...state,
        modelFocus: action.focus,
        modelFocusHistory: [
          action.focus,
          ...state.modelFocusHistory.filter(
            (focus) => focus.callId !== action.focus.callId,
          ),
        ].slice(0, 20),
      };
    case "clear-model-focus":
      return { ...state, modelFocus: undefined };
    case "set-model-follow":
      return {
        ...state,
        preferences: { ...state.preferences, modelFollow: action.mode },
      };
    case "record-command":
      return {
        ...state,
        preferences: {
          ...state.preferences,
          commandPaletteRecents: [
            action.commandId,
            ...state.preferences.commandPaletteRecents.filter(
              (commandId) => commandId !== action.commandId,
            ),
          ].slice(0, 6),
        },
      };
    case "add-notification":
      return {
        ...state,
        notifications: addNotification(
          state.notifications,
          action.notification,
        ),
      };
    case "resolve-notification":
      return { ...state, notifications: state.notifications.map((notification) =>
        notification.correlationKey === action.correlationKey ? { ...notification, read: true } : notification) };
    case "dismiss-notification":
      return {
        ...state,
        notifications: state.notifications.map((notification) =>
          notification.id === action.id
            ? { ...notification, read: true }
            : notification,
        ),
      };
    case "clear-notifications":
      return {
        ...state,
        notifications: state.notifications.map((notification) => ({
          ...notification,
          read: true,
        })),
      };
    case "select-terminal-pane":
      return {
        ...state,
        selectedTerminalPaneId: action.paneId,
        terminalPanes: state.terminalPanes.map((pane) =>
          pane.id === action.paneId && pane.attention === "waiting"
            ? { ...pane, attention: undefined }
            : pane,
        ),
      };
    case "add-terminal-pane":
      return {
        ...state,
        activeDestination: "workspace",
        activePaneTab: "terminal",
        isToolPanelOpen: true,
        selectedTerminalPaneId: action.pane.id,
        terminalPanes: [...state.terminalPanes, action.pane],
      };
    case "upsert-background-terminal-pane": {
      const exists = state.terminalPanes.some(
        (pane) => pane.id === action.pane.id,
      );
      return {
        ...state,
        terminalPanes: exists
          ? state.terminalPanes.map((pane) =>
              pane.id === action.pane.id
                ? {
                    ...action.pane,
                    keepAlive: action.pane.keepAlive ?? pane.keepAlive,
                    layout: action.pane.layout ?? pane.layout,
                  }
                : pane,
            )
          : [...state.terminalPanes, action.pane],
      };
    }
    case "split-terminal-pane":
      return {
        ...state,
        activeDestination: "workspace",
        activePaneTab: "terminal",
        isToolPanelOpen: true,
        selectedTerminalPaneId: action.pane.id,
        terminalTemplate: action.template,
        terminalPanes: [...state.terminalPanes, action.pane],
      };
    case "set-terminal-template":
      return { ...state, terminalTemplate: action.template };
    case "set-terminal-pane-status": {
      if (
        state.terminalPanes.some(
          (pane) =>
            pane.id === action.paneId &&
            pane.status === action.status &&
            pane.lastEvent === action.event,
        )
      ) {
        return state;
      }
      return {
        ...state,
        terminalPanes: state.terminalPanes.map((pane) =>
          pane.id === action.paneId
            ? {
                ...pane,
                status: action.status,
                hasForegroundJob:
                  action.status === "running" || action.status === "waiting"
                    ? pane.status === action.status
                      ? pane.hasForegroundJob
                      : undefined
                    : false,
                lastEvent: action.event,
                attention:
                  action.status === "failed" ? "failed" : pane.attention,
              }
            : pane,
        ),
      };
    }
    case "sync-terminal-pane-snapshot": {
      const existingPane = state.terminalPanes.find(
        (pane) => pane.id === action.paneId,
      );
      const nextCommand = action.command ?? existingPane?.command;
      const nextProjectPath = action.projectPath ?? existingPane?.projectPath;
      const nextWorkingDirectory =
        action.workingDirectory ?? existingPane?.workingDirectory;
      const nextHasForegroundJob =
        action.hasForegroundJob ??
        (action.status === "running" || action.status === "waiting"
          ? existingPane?.hasForegroundJob
          : false);
      // Governance is decided at launch. A later poll that omits it must not
      // silently downgrade a governed pane to looking ungoverned.
      const nextGovernedSessionId =
        action.governedSessionId ?? existingPane?.governedSessionId;
      const nextGovernedProviderId =
        action.governedProviderId ?? existingPane?.governedProviderId;
      const nextExitCode =
        action.status === "running" || action.status === "waiting"
          ? null
          : (action.exitCode ?? existingPane?.exitCode);
      if (
        existingPane &&
        existingPane.command === nextCommand &&
        existingPane.projectPath === nextProjectPath &&
        existingPane.workingDirectory === nextWorkingDirectory &&
        existingPane.hasForegroundJob === nextHasForegroundJob &&
        existingPane.lastEvent === action.event &&
        existingPane.outputComplete === action.outputComplete &&
        existingPane.outputCursor?.generation === action.outputCursor?.generation &&
        existingPane.outputCursor?.end === action.outputCursor?.end &&
        existingPane.outputCursor?.start === action.outputCursor?.start &&
        existingPane.output === action.output &&
        existingPane.status === action.status &&
        existingPane.governedSessionId === nextGovernedSessionId &&
        existingPane.governedProviderId === nextGovernedProviderId &&
        existingPane.exitCode === nextExitCode
      ) {
        return state;
      }
      return {
        ...state,
        terminalPanes: state.terminalPanes.map((pane) =>
          pane.id === action.paneId
            ? {
                ...pane,
                command: action.command ?? pane.command,
                lastEvent: action.event,
                output: action.output,
                outputCursor: action.outputCursor,
                outputComplete: action.outputComplete,
                status: action.status,
                hasForegroundJob: nextHasForegroundJob,
                attention:
                  action.status === "failed" ? "failed" : pane.attention,
                projectPath: nextProjectPath,
                workingDirectory: nextWorkingDirectory,
                governedSessionId: nextGovernedSessionId,
                governedProviderId: nextGovernedProviderId,
                exitCode: nextExitCode,
              }
            : pane,
        ),
      };
    }
    case "set-terminal-pane-keep-alive": {
      if (
        state.terminalPanes.some(
          (pane) =>
            pane.id === action.paneId && pane.keepAlive === action.keepAlive,
        )
      ) {
        return state;
      }
      return {
        ...state,
        terminalPanes: state.terminalPanes.map((pane) =>
          pane.id === action.paneId
            ? { ...pane, keepAlive: action.keepAlive }
            : pane,
        ),
      };
    }
    case "upsert-restored-terminal-pane": {
      const pane = normalizeTerminalPane(action.pane);
      const exists = state.terminalPanes.some((item) => item.id === pane.id);
      return {
        ...state,
        selectedTerminalPaneId: state.selectedTerminalPaneId || pane.id,
        terminalPanes: exists
          ? state.terminalPanes.map((item) =>
              item.id === pane.id
                ? { ...item, ...pane, layout: pane.layout ?? item.layout }
                : item,
            )
          : [...state.terminalPanes, pane],
      };
    }
    case "set-terminal-pane-attention":
      return {
        ...state,
        terminalPanes: state.terminalPanes.map((pane) =>
          pane.id === action.paneId
            ? { ...pane, attention: action.attention }
            : pane,
        ),
      };
    case "move-terminal-pane":
      return {
        ...state,
        selectedTerminalPaneId: action.sourcePaneId,
        terminalPanes: moveTerminalPane(
          state.terminalPanes,
          action.sourcePaneId,
          action.targetPaneId,
        ),
      };
    case "set-terminal-pane-layout":
      return {
        ...state,
        selectedTerminalPaneId: action.paneId,
        terminalPanes: state.terminalPanes.map((pane) =>
          pane.id === action.paneId ? { ...pane, layout: action.layout } : pane,
        ),
      };
    case "remove-terminal-pane": {
      const nextPanes = state.terminalPanes.filter(
        (pane) => pane.id !== action.paneId,
      );
      return {
        ...state,
        selectedTerminalPaneId:
          state.selectedTerminalPaneId === action.paneId
            ? (nextPanes[0]?.id ?? "")
            : state.selectedTerminalPaneId,
        terminalPanes: nextPanes,
      };
    }
    case "run-terminal-pane":
      return {
        ...state,
        ...(action.reveal === false
          ? {}
          : {
              activeDestination: "workspace" as const,
              activePaneTab: "terminal" as const,
              isToolPanelOpen: true,
            }),
        terminalPanes: state.terminalPanes.map((pane) =>
          pane.id === action.paneId
            ? {
                ...pane,
                command: action.command,
                lastEvent: "command queued",
                output: action.output,
                outputCursor: undefined,
                outputComplete: undefined,
                profileId: action.profileId,
                status: "waiting",
                hasForegroundJob: undefined,
                attention: undefined,
              }
            : pane,
        ),
      };
    case "rename-terminal-pane":
      return {
        ...state,
        terminalPanes: state.terminalPanes.map((pane) =>
          pane.id === action.paneId ? { ...pane, title: action.title } : pane,
        ),
      };
    case "select-task":
      return { ...state, selectedTaskId: action.taskId };
    case "create-task":
      return {
        ...state,
        selectedTaskId: action.task.id,
        tasks: [
          action.task,
          ...state.tasks.filter(
            (task) => task.id !== action.task.id && task.id !== action.replaces,
          ),
        ],
      };
    case "move-task":
      return {
        ...state,
        tasks: state.tasks.map((task) =>
          task.id === action.taskId
            ? {
                ...task,
                lastEvent: action.event,
                status: action.status,
                completedAt:
                  action.status === "complete"
                    ? new Date().toISOString()
                    : undefined,
              }
            : task,
        ),
      };
    case "dispatch-task":
      return {
        ...workbenchReducer(state, {
          type: "upsert-background-terminal-pane",
          pane: action.pane,
        }),
        selectedTaskId: action.taskId,
        tasks: state.tasks.map((task) =>
          task.id === action.taskId
            ? {
                ...task,
                attentionNeeded: true,
                lastEvent:
                  action.pane.workspaceMode === "worktree" &&
                  action.pane.worktreeName
                    ? `dispatched to ${action.pane.worktreeName}`
                    : "dispatched to terminal pane",
                status: "in-progress",
                terminalPaneId: action.pane.id,
              }
            : task,
        ),
      };
    case "set-automations": {
      const automations = action.automations.map(normalizeAutomation);
      return {
        ...state,
        automations,
        selectedAutomationId:
          state.selectedAutomationId &&
          automations.some(
            (automation) => automation.id === state.selectedAutomationId,
          )
            ? state.selectedAutomationId
            : automations[0]?.id,
      };
    }
    case "upsert-automation": {
      const automation = normalizeAutomation(action.automation);
      const exists = state.automations.some(
        (item) => item.id === automation.id,
      );
      return {
        ...state,
        selectedAutomationId: automation.id,
        automations: exists
          ? state.automations.map((item) =>
              item.id === automation.id ? automation : item,
            )
          : [automation, ...state.automations],
      };
    }
    case "select-automation":
      return {
        ...state,
        activeDestination: "automations",
        selectedAutomationId: action.automationId,
      };
    case "create-automation":
      return {
        ...state,
        activeDestination: "automations",
        selectedAutomationId: action.automation.id,
        automations: [action.automation, ...state.automations],
      };
    case "set-automation-status":
      return {
        ...state,
        automations: state.automations.map((automation) =>
          automation.id === action.automationId
            ? {
                ...automation,
                status: action.status,
                nextRunAt:
                  action.status === "paused" || action.status === "completed"
                    ? undefined
                    : (automation.nextRunAt ?? nextAutomationRunAt()),
              }
            : automation,
        ),
      };
    case "run-automation": {
      const now = new Date().toISOString();
      return {
        ...state,
        activeDestination: "automations",
        selectedAutomationId: action.automationId,
        automations: state.automations.map((automation) =>
          automation.id === action.automationId
            ? {
                ...automation,
                lastRunAt: now,
                lastResult: action.summary,
                nextRunAt:
                  automation.status === "current"
                    ? nextAutomationRunAt()
                    : automation.nextRunAt,
                triageState: "needs-review",
                unreadResults: automation.unreadResults + 1,
                runHistory: [
                  {
                    id: `run-${Date.now()}`,
                    status: "passed" as const,
                    startedAt: now,
                    finishedAt: now,
                    summary: action.summary,
                  },
                  ...automation.runHistory,
                ].slice(0, 8),
              }
            : automation,
        ),
      };
    }
    case "triage-automation":
      return {
        ...state,
        automations: state.automations.map((automation) =>
          automation.id === action.automationId
            ? {
                ...automation,
                triageState: action.triageState,
                unreadResults:
                  action.triageState === "archived"
                    ? 0
                    : automation.unreadResults,
              }
            : automation,
        ),
      };
    case "set-diff-preview":
      return { ...state, diffReview: { ...state.diffReview,
        files: state.diffReview.files.map(file => file.path === action.path && file.proposalId === action.proposalId
          ? { ...file, lines: action.lines, countsKnown: true,
              additions: action.lines.filter(line => line.kind === "added").length,
              deletions: action.lines.filter(line => line.kind === "removed").length } : file),
      }};
    case "sync-diff-event": {
      if (
        state.activeTurn?.id &&
        action.turnId &&
        action.turnId !== state.activeTurn.id
      ) {
        return state;
      }
      const existing = state.diffReview.files.find(
        (file) => file.path === action.path,
      );
      const files = existing
        ? state.diffReview.files.map((file) =>
            file.path === action.path
              ? {
                  ...file,
                  source: action.source ?? file.source,
                  lines: action.lines ?? [],
                  proposalId: action.proposalId,
                  additions: 0,
                  deletions: 0,
                  countsKnown: false,
                  state: "pending" as const,
                  turnId: action.turnId ?? file.turnId,
                }
              : file,
          )
        : [
            ...state.diffReview.files,
            {
              path: action.path,
              additions: 0,
              deletions: 0,
              countsKnown: false,
              source: action.source ?? "agent-generated",
              state: "pending" as const,
              turnId: action.turnId,
              comments: 0,
              lines: action.lines ?? [],
              proposalId: action.proposalId,
            },
          ];

      return {
        ...state,
        activeDestination: "workspace",
        activePaneTab: "diff",
        isToolPanelOpen: true,
        diffReview: {
          ...normalizeDiffReview(state.diffReview, state.ide.sourceControl),
          activeTurnId: action.turnId ?? state.diffReview.activeTurnId,
          approvalState: "pending",
          files,
          lastAction: action.message,
          selectedPath: action.path,
        },
        activeTurn: state.activeTurn
          ? {
              ...state.activeTurn,
              changedFiles: files.filter(
                (file) =>
                  !action.turnId ||
                  file.turnId === action.turnId ||
                  file.path === action.path,
              ).length,
              lastEvent: action.message,
              status: "waiting",
              updatedAt: new Date().toISOString(),
            }
          : state.activeTurn,
      };
    }
    case "select-diff-file":
      return {
        ...state,
        activeDestination: "workspace",
        activePaneTab: "diff",
        isToolPanelOpen: true,
        diffReview: {
          ...state.diffReview,
          collapsedDirectories: expandedParentDirectories(
            state.diffReview.collapsedDirectories,
            action.path,
          ),
          selectedPath: action.path,
        },
      };
    case "toggle-diff-directory": {
      const collapsed = new Set(state.diffReview.collapsedDirectories);
      if (collapsed.has(action.directory)) {
        collapsed.delete(action.directory);
      } else {
        collapsed.add(action.directory);
      }
      return {
        ...state,
        diffReview: {
          ...state.diffReview,
          collapsedDirectories: [...collapsed],
        },
      };
    }
    case "start-git-review-action": {
      const review = normalizeDiffReview(
        state.diffReview,
        state.ide.sourceControl,
      );
      const actionToRun = review.gitActions.find(
        (gitAction) => gitAction.id === action.actionId,
      );
      if (!actionToRun || actionToRun.status === "blocked") {
        return {
          ...state,
          diffReview: {
            ...review,
            lastAction: actionToRun
              ? `${actionToRun.label} is blocked`
              : "Git action unavailable",
          },
        };
      }
      return {
        ...state,
        diffReview: {
          ...review,
          gitActions: review.gitActions.map((gitAction) =>
            gitAction.id === action.actionId
              ? {
                  ...gitAction,
                  status: "running" as const,
                  error: undefined,
                }
              : gitAction,
          ),
          lastAction: `${actionToRun.label}…`,
        },
      };
    }
    case "settle-git-review-action": {
      // Records what the backend actually did; the caller only dispatches this
      // once the underlying git or gh command has returned.
      const review = normalizeDiffReview(
        state.diffReview,
        state.ide.sourceControl,
      );
      const now = new Date().toISOString();
      const settled = {
        ...review,
        gitActions: review.gitActions.map((gitAction) =>
          gitAction.id === action.actionId
            ? {
                ...gitAction,
                status: action.outcome,
                lastRunAt: now,
                error: action.outcome === "failed" ? action.message : undefined,
              }
            : gitAction,
        ),
        lastAction: action.message,
      };
      return {
        ...state,
        diffReview: normalizeDiffReview(settled, state.ide.sourceControl),
      };
    }
    case "set-diff-file-state": {
      const files = state.diffReview.files.map((file) =>
        file.path === action.path ? { ...file, state: action.state } : file,
      );
      const accepted = files.filter((file) => file.state === "accepted").length;
      const rejected = files.filter((file) => file.state === "rejected").length;
      return {
        ...state,
        diffReview: normalizeDiffReview(
          {
            ...state.diffReview,
            approvalState:
              accepted === files.length
                ? "approved"
                : rejected === files.length
                  ? "rejected"
                  : accepted > 0 || rejected > 0
                    ? "partially-approved"
                    : "pending",
            files,
            lastAction: action.action,
          },
          state.ide.sourceControl,
        ),
      };
    }
    case "set-diff-review-state":
      return {
        ...state,
        diffReview: normalizeDiffReview(
          {
            ...state.diffReview,
            approvalState: action.state,
            files: state.diffReview.files.map((file) => ({
              ...file,
              state:
                action.state === "approved"
                  ? "accepted"
                  : action.state === "rejected"
                    ? "rejected"
                    : file.state,
            })),
            lastAction: action.action,
          },
          state.ide.sourceControl,
        ),
      };
    case "undo-diff-action":
      return {
        ...state,
        diffReview: {
          ...state.diffReview,
          approvalState: "pending",
          gitActions: defaultGitReviewActions(),
          files: state.diffReview.files.map((file) => ({
            ...file,
            state: "pending",
          })),
          lastAction: action.action,
        },
      };
    case "add-diff-comment":
      return {
        ...state,
        diffReview: {
          ...state.diffReview,
          files: state.diffReview.files.map((file) =>
            file.path === action.path
              ? { ...file, comments: file.comments + 1 }
              : file,
          ),
          lastAction: "comment added",
        },
      };
    case "browser-close":
      return {
        ...state,
        browserPreview: {
          ...state.browserPreview,
          url: "",
          device: "responsive",
          deviceOverride: false,
          viewport: undefined,
          nativeHost: false,
          nativeResourceId: undefined,
          nativeNavigationId: undefined,
          nativeLoading: undefined,
          title: undefined,
          status: "idle",
          history: [],
          historyIndex: -1,
          consoleErrors: 0,
          diagnostics: [],
          diagnosticsCaptured: false,
          captureStatus: "idle",
          captureError: undefined,
          latestCapture: undefined,
          verificationMessage: "",
        },
      };
    case "set-browser-url":
      return {
        ...state,
        browserPreview: { ...state.browserPreview, url: action.url },
      };
    case "browser-navigate": {
      const nextHistory = [
        ...state.browserPreview.history.slice(
          0,
          state.browserPreview.historyIndex + 1,
        ),
        action.url,
      ];
      return {
        ...state,
        ...(action.background ? undefined : browserRevealState(state)),
        browserPreview: {
          ...state.browserPreview,
          history: nextHistory,
          historyIndex: nextHistory.length - 1,
          status: action.status ?? "loading",
          url: action.url,
          device: state.browserPreview.deviceOverride ? state.browserPreview.device : automaticBrowserDevice(action.url),
          viewport: undefined,
          title: undefined,
          consoleErrors: 0,
          diagnostics: [],
          diagnosticsSupported: false,
          diagnosticsCaptured: false,
          captureStatus: "idle",
          captureError: undefined,
          latestCapture: undefined,
          verificationMessage: "Loading…",
        },
      };
    }
    case "browser-native-state": {
      const preview = state.browserPreview;
      if (preview.nativeResourceId === action.resourceId &&
          (preview.nativeNavigationId ?? -1) > action.navigationId) return state;
      // Back/Forward/Reload update the UI before WebKit starts the request.
      // A queued observation of the previous finished document must not undo it.
      if (preview.status === "loading" && preview.nativeLoading === false &&
          !action.loading && preview.nativeResourceId === action.resourceId &&
          preview.nativeNavigationId === action.navigationId) return state;
      const history = [...preview.history];
      let historyIndex = preview.historyIndex;
      if (historyIndex >= 0 && preview.status === "loading") {
        // Preserve the pending entry for submitted URLs, redirects and history.
        history[historyIndex] = action.url;
      } else if (history[historyIndex] !== action.url) {
        history.splice(historyIndex + 1);
        history.push(action.url);
        historyIndex = history.length - 1;
      }
      const documentChanged = preview.nativeResourceId !== action.resourceId ||
        preview.nativeNavigationId !== action.navigationId || preview.url !== action.url;
      const resized = preview.viewport?.width !== action.viewport.width ||
        preview.viewport?.height !== action.viewport.height;
      return {
        ...state,
        browserPreview: {
          ...preview,
          url: action.url,
          title: action.title.trim() || undefined,
          nativeResourceId: action.resourceId,
          nativeNavigationId: action.navigationId,
          nativeLoading: action.loading,
          navigationError: action.navigationError ?? undefined,
          nativeHost: true,
          viewport: action.viewport,
          device: action.viewport.device,
          deviceOverride: action.viewport.mode !== "auto",
          history,
          historyIndex,
          status: action.navigationError ? "verification-failed" : action.loading ? "loading" : "ready",
          verificationMessage: action.navigationError?.message ?? (action.loading ? "Loading…" : `Native · ${action.url}`),
          ...(documentChanged ? {
            consoleErrors: 0, diagnostics: [], diagnosticsCaptured: false,
          } : {}),
          ...(documentChanged || resized || action.navigationError ? {
            captureStatus: "idle", captureError: undefined, latestCapture: undefined,
          } : {}),
        },
      };
    }
    case "browser-loaded": {
      const preview = state.browserPreview;
      const history = [...preview.history];
      let historyIndex = preview.historyIndex;
      if (historyIndex >= 0 && preview.status === "loading") {
        // A submitted navigation or history step may finish at a redirect URL.
        history[historyIndex] = action.url;
      } else if (history[historyIndex] !== action.url) {
        // A link followed inside the native page is also a history entry.
        history.splice(historyIndex + 1);
        history.push(action.url);
        historyIndex = history.length - 1;
      }
      return {
        ...state,
        browserPreview: {
          ...preview,
          url: action.url,
          device: preview.deviceOverride ? preview.device : automaticBrowserDevice(action.url),
          history,
          historyIndex,
          status: "ready",
          nativeHost: true,
          verificationMessage: `Native · ${action.url}`,
        },
      };
    }
    case "browser-back": {
      if (state.browserPreview.historyIndex <= 0) return state;
      const historyIndex = Math.max(0, state.browserPreview.historyIndex - 1);
      return browserHistoryState(state, historyIndex);
    }
    case "browser-forward": {
      if (
        state.browserPreview.historyIndex >=
        state.browserPreview.history.length - 1
      )
        return state;
      const historyIndex = Math.min(
        state.browserPreview.history.length - 1,
        state.browserPreview.historyIndex + 1,
      );
      return browserHistoryState(state, historyIndex);
    }
    case "browser-reload":
      if (!state.browserPreview.url.trim()) return state;
      return {
        ...state,
        browserPreview: {
          ...state.browserPreview,
          status: "loading",
          consoleErrors: 0,
          diagnostics: [],
          diagnosticsCaptured: false,
          captureStatus: "idle",
          captureError: undefined,
          latestCapture: undefined,
          verificationMessage: "Loading…",
        },
      };
    case "browser-device":
      return {
        ...state,
        browserPreview: {
          ...state.browserPreview,
          device: action.device === "auto" ? automaticBrowserDevice(state.browserPreview.url) : action.device,
          deviceOverride: action.device !== "auto",
          viewport: undefined,
          captureStatus: "idle",
          captureError: undefined,
          latestCapture: undefined,
        },
      };
    case "browser-viewport": {
      const preview = state.browserPreview;
      if (JSON.stringify(preview.viewport) === JSON.stringify(action.viewport)) return state;
      const resized = preview.viewport?.width !== action.viewport.width ||
        preview.viewport?.height !== action.viewport.height;
      return {
        ...state,
        browserPreview: {
          ...preview, viewport: action.viewport, device: action.viewport.device,
          deviceOverride: action.viewport.mode !== "auto",
          ...(resized ? { captureStatus: "idle", captureError: undefined, latestCapture: undefined } : {}),
        },
      };
    }
    case "browser-capture-start":
      return {
        ...state,
        browserPreview: {
          ...state.browserPreview,
          captureStatus: "capturing",
          captureError: undefined,
        },
      };
    case "browser-capture-success":
      return {
        ...state,
        browserPreview: {
          ...state.browserPreview,
          captureStatus: "captured",
          captureError: undefined,
          latestCapture: action.capture,
        },
      };
    case "browser-capture-failure":
      return {
        ...state,
        browserPreview: {
          ...state.browserPreview,
          captureStatus: "failed",
          captureError: action.error,
        },
      };
    case "browser-title":
      return {
        ...state,
        browserPreview: {
          ...state.browserPreview,
          title: action.title?.trim() || undefined,
        },
      };
    case "browser-status":
      return {
        ...state,
        browserPreview: {
          ...state.browserPreview,
          consoleErrors:
            action.consoleErrors ?? state.browserPreview.consoleErrors,
          diagnostics: action.diagnostics ?? state.browserPreview.diagnostics,
          diagnosticsSupported:
            action.diagnosticsSupported ??
            state.browserPreview.diagnosticsSupported,
          diagnosticsCaptured:
            action.diagnosticsCaptured ??
            state.browserPreview.diagnosticsCaptured,
          status: action.status,
          verificationMessage: action.message,
          title: action.title ?? state.browserPreview.title,
          nativeHost: action.nativeHost ?? state.browserPreview.nativeHost,
        },
      };
    case "set-provider-status":
      return {
        ...state,
        providerStatuses: state.providerStatuses.map((provider) =>
          provider.id === action.providerId
            ? { ...provider, connectionStatus: action.status }
            : provider,
        ),
      };
    case "record-provider-health":
      return {
        ...state,
        providerStatuses: state.providerStatuses.map((provider) => {
          if (provider.id !== action.providerId) {
            return provider;
          }
          const probed = {
            ...provider,
            connectionStatus: action.status,
            authOwner: action.details?.authOwner ?? provider.authOwner,
            healthDetails: action.details ?? provider.healthDetails,
            healthCheckedAt: new Date().toISOString(),
            healthOutput: action.output,
            healthSummary: action.summary,
            runtimeStatus:
              action.details?.runtimeStatus ?? provider.runtimeStatus,
          };
          // A status command cannot clear a rejection it is incapable of
          // seeing, so the probe reports around the rejection until a sign-in
          // clears it.
          return provider.signInRejectedAt
            ? providerHealthAfterSignInRejection(
                probed,
                provider.signInRejectedAt,
              )
            : probed;
        }),
      };
    case "record-provider-sign-in-rejection":
      return {
        ...state,
        providerStatuses: state.providerStatuses.map((provider) =>
          provider.id === action.providerId
            ? providerHealthAfterSignInRejection(
                { ...provider, healthCheckedAt: new Date().toISOString() },
                new Date().toISOString(),
              )
            : provider,
        ),
      };
    case "clear-provider-sign-in-rejection":
      return {
        ...state,
        providerStatuses: state.providerStatuses.map((provider) =>
          provider.id === action.providerId && provider.signInRejectedAt
            ? { ...provider, signInRejectedAt: undefined }
            : provider,
        ),
      };
    case "set-provider-readiness":
      return {
        ...state,
        providerReadiness: {
          checkedAt: new Date().toISOString(),
          message: action.message,
          providerId: action.providerId,
          status: action.status,
        },
      };
    case "set-provider-model":
      return {
        ...state,
        providerStatuses: state.providerStatuses.map((provider) =>
          provider.id === action.providerId
            ? { ...provider, defaultModel: action.model }
            : provider,
        ),
      };
    case "queue-provider-handoff": {
      const session = normalizeProviderSession(action.session);
      const handoff = normalizeProviderHandoff(action.handoff);
      const existingSession = state.providerSessions.some(
        (item) => item.id === session.id,
      );
      return {
        ...state,
        activeDestination: "settings",
        preferences: { ...state.preferences, lastSettingsSection: "providers" },
        selectedProviderSessionId: session.id,
        providerSessions: existingSession
          ? state.providerSessions.map((item) =>
              item.id === session.id ? session : item,
            )
          : [session, ...state.providerSessions],
        providerHandoffs: [handoff, ...state.providerHandoffs].slice(0, 12),
      };
    }
    case "set-provider-session-status":
      return {
        ...state,
        selectedProviderSessionId: action.sessionId,
        providerSessions: state.providerSessions.map((session) =>
          session.id === action.sessionId
            ? {
                ...session,
                status: action.status,
                lastEvent: action.event,
                updatedAt: new Date().toISOString(),
              }
            : session,
        ),
      };
    case "reconcile-active-turn":
      return {
        ...state,
        activeTurn: action.turn,
        diffReview: {
          ...state.diffReview,
          activeTurnId: action.turn?.id ?? state.diffReview.activeTurnId,
        },
      };
    case "reconcile-active-turn-timeout": {
      const turn = state.activeTurn;
      if (!turn || turn.status === "done" || turn.status === "failed") {
        return state;
      }
      if (turn.status === "waiting" && turn.approvalsPending > 0) {
        return state;
      }
      const updatedAt = new Date(turn.updatedAt).getTime();
      const now = new Date(action.now).getTime();
      if (
        Number.isNaN(updatedAt) ||
        Number.isNaN(now) ||
        now - updatedAt < action.idleMs
      ) {
        return state;
      }
      return {
        ...state,
        activeTurn: {
          ...turn,
          status: "failed",
          lastEvent: "Idle watchdog marked turn stale",
          reconciledAt: action.now,
          updatedAt: action.now,
        },
      };
    }
    case "set-onboarding-step":
      return {
        ...state,
        activeDestination: "onboarding",
        onboarding: { ...state.onboarding, activeStep: action.step },
      };
    case "complete-onboarding-step":
      return {
        ...state,
        onboarding: {
          ...state.onboarding,
          activeStep: nextOnboardingStep(action.step),
          completedSteps: state.onboarding.completedSteps.includes(action.step)
            ? state.onboarding.completedSteps
            : [...state.onboarding.completedSteps, action.step],
        },
      };
  }
}

function moveTerminalPane(
  panes: TerminalPane[],
  sourcePaneId: string,
  targetPaneId: string,
): TerminalPane[] {
  if (sourcePaneId === targetPaneId) {
    return panes;
  }
  const sourceIndex = panes.findIndex((pane) => pane.id === sourcePaneId);
  const targetIndex = panes.findIndex((pane) => pane.id === targetPaneId);
  if (sourceIndex < 0 || targetIndex < 0) {
    return panes;
  }
  const next = [...panes];
  const [source] = next.splice(sourceIndex, 1);
  if (!source) {
    return panes;
  }
  next.splice(targetIndex, 0, source);
  return next;
}

/** True when the session is a mission goal chat (kind or client-side registry). */
export function isMissionSession(
  session: { id: string; kind?: string } | undefined,
  missionSessionIds?: string[],
): boolean {
  if (!session) {
    return false;
  }
  if (session.kind === "mission") {
    return true;
  }
  return (missionSessionIds ?? []).includes(session.id);
}

/** CLI panes owned by a mission, newest first. */
export function missionWorkerPanes(
  panes: TerminalPane[],
  missionSessionId: string,
): TerminalPane[] {
  return panes
    .filter((pane) => pane.missionSessionId === missionSessionId)
    .slice()
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/**
 * Default command profile for mission workers: explicit preference, else first
 * ready non-shell profile (same-runtime fan-out), else shell.
 */
export function missionDefaultProfile(
  profiles: CommandProfile[],
  preferredProfileId?: string,
): CommandProfile {
  const ready = profiles.filter((profile) => profile.readiness !== "blocked");
  const preferred =
    preferredProfileId &&
    ready.find((profile) => profile.id === preferredProfileId);
  if (preferred) {
    return preferred;
  }
  const nonShell = ready.find((profile) => profile.id !== "shell");
  return nonShell ?? ready[0] ?? profiles[0]!;
}

export function createTerminalPane(
  id: string,
  profile: CommandProfile,
  status: TerminalPaneStatus = "restored",
  options: {
    workspaceMode?: WorkbenchMode;
    branch?: string;
    worktreeName?: string;
    projectPath?: string;
    workingDirectory?: string;
    missionSessionId?: string;
    taskTitle?: string;
    workspaceTaskId?: string;
  } = {},
): TerminalPane {
  const workspaceMode = options.workspaceMode ?? "local";
  const taskTitle =
    typeof options.taskTitle === "string" && options.taskTitle.trim()
      ? options.taskTitle.trim()
      : undefined;
  return {
    id,
    title: taskTitle ?? profile.displayName,
    profileId: profile.id,
    command: [profile.command, ...profile.args].filter(Boolean).join(" "),
    output: defaultTerminalOutput(profile.displayName),
    status,
    lastEvent: status === "running" ? "running command" : "restored",
    workspaceMode,
    branch:
      options.branch ??
      (workspaceMode === "worktree" ? "gyro/worktree" : "main"),
    worktreeName: options.worktreeName,
    projectPath: options.projectPath,
    workingDirectory: options.workingDirectory,
    missionSessionId: options.missionSessionId,
    taskTitle,
    workspaceTaskId: options.workspaceTaskId,
    createdAt: new Date().toISOString(),
  };
}

function normalizeTerminalPane(pane: TerminalPane): TerminalPane {
  const workspaceMode = pane.workspaceMode ?? "local";
  const layout = ["auto", "wide", "compact"].includes(pane.layout ?? "")
    ? pane.layout
    : undefined;
  return {
    ...pane,
    workspaceMode,
    branch:
      pane.branch ?? (workspaceMode === "worktree" ? "gyro/worktree" : "main"),
    worktreeName: pane.worktreeName,
    projectPath: pane.projectPath,
    workingDirectory: pane.workingDirectory,
    missionSessionId:
      typeof pane.missionSessionId === "string" && pane.missionSessionId.trim()
        ? pane.missionSessionId.trim()
        : undefined,
    taskTitle:
      typeof pane.taskTitle === "string" && pane.taskTitle.trim()
        ? pane.taskTitle.trim()
        : undefined,
    workspaceTaskId:
      typeof pane.workspaceTaskId === "string" && pane.workspaceTaskId.trim()
        ? pane.workspaceTaskId.trim()
        : undefined,
    hasForegroundJob:
      typeof pane.hasForegroundJob === "boolean"
        ? pane.hasForegroundJob
        : undefined,
    attention:
      pane.attention === "waiting" || pane.attention === "failed"
        ? pane.attention
        : undefined,
    layout,
  };
}

export function defaultCliLaunchPreset(): CliLaunchPreset {
  return {
    entries: [{ profileId: "shell", count: 1 }],
    focus: "first",
  };
}

export function normalizeCliLaunchPreset(
  preset?: Partial<CliLaunchPreset>,
  profiles: CommandProfile[] = defaultCommandProfiles(),
): CliLaunchPreset {
  const allowedProfileIds = new Set(profiles.map((profile) => profile.id));
  const entries = Array.isArray(preset?.entries)
    ? preset.entries
        .map((entry) => ({
          count: Math.max(
            1,
            Math.min(
              CLI_LAUNCH_PRESET_MAX_PANES,
              Number.isFinite(entry?.count) ? Math.floor(entry.count) : 1,
            ),
          ),
          profileId:
            typeof entry?.profileId === "string" ? entry.profileId : "",
        }))
        .filter((entry) => allowedProfileIds.has(entry.profileId))
    : [];

  const cappedEntries: CliLaunchPreset["entries"] = [];
  let total = 0;
  for (const entry of entries) {
    const remaining = CLI_LAUNCH_PRESET_MAX_PANES - total;
    if (remaining <= 0) {
      break;
    }
    const count = Math.min(entry.count, remaining);
    cappedEntries.push({ ...entry, count });
    total += count;
  }

  const fallback = defaultCliLaunchPreset();
  if (cappedEntries.length === 0) {
    return fallback;
  }
  return {
    label:
      typeof preset?.label === "string" && preset.label.trim()
        ? preset.label.trim()
        : undefined,
    entries: cappedEntries,
    focus: preset?.focus === "last" ? "last" : "first",
  };
}

function normalizedSettingsSection(
  value: SettingsSectionId | undefined,
): SettingsSectionId {
  switch (value) {
    case "general":
    case "remote-access":
    case "import-projects":
    case "editor-workspace":
    case "tools-contributions":
    case "plugins":
      return value;
    case "usage-limits":
    case "account":
    case "billing":
    case "cloud":
    case "providers":
    case "efficiency":
    case "cli-profiles":
    case "appearance":
    case "permissions":
    case "updates":
    case "keyboard":
    case "advanced":
    case "about":
      return value;
    default:
      return "general";
  }
}

function normalizedModelFollowMode(value: unknown): ModelFollowMode {
  return value === "off" || value === "follow" ? value : "peek";
}

/**
 * The launch view is a closed set, so an unknown or missing value falls back to
 * restoring the previous view rather than promising a destination it cannot
 * render.
 */
function normalizedLaunchView(value: unknown): LaunchView {
  return value === "workspace" || value === "sessions" || value === "terminals"
    ? value
    : "last";
}

function normalizeAppearanceColor(value: unknown, fallback: string) {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value)
    ? value.toLowerCase()
    : fallback;
}

/** Every notification kind starts on; macOS permission is the real gate. */
export function normalizedDesktopNotifications(
  value: Partial<DesktopNotificationPreferences> | undefined,
): DesktopNotificationPreferences {
  return {
    showNames: value?.showNames !== false,
    enabled: value?.enabled !== false,
    approvals: value?.approvals !== false,
    finished: value?.finished !== false,
    failed: value?.failed !== false,
  };
}

/** Drag range for the Sessions sidebar outside the code view. */
export const CHAT_SIDEBAR_MIN_WIDTH = 200;
export const CHAT_SIDEBAR_MAX_WIDTH = 400;

/**
 * The handle may go below CHAT_SIDEBAR_MIN_WIDTH when the window's own default
 * is narrower (190px), so storage accepts a little less than the drag minimum.
 */
function normalizedChatSidebarWidth(width: unknown): number | undefined {
  return typeof width === "number" && Number.isFinite(width)
    ? Math.min(CHAT_SIDEBAR_MAX_WIDTH, Math.max(180, Math.round(width)))
    : undefined;
}

function normalizeWorkbenchPreferences(
  preferences?: Partial<WorkbenchPreferences>,
): WorkbenchPreferences {
  return {
    plugins: normalizePlugins(preferences?.plugins),
    activeChatPanel: preferences?.activeChatPanel,
    // The Environment is the chat rail's resting state, so it is on unless it
    // was explicitly withdrawn.
    chatEnvironmentRailOpen: preferences?.chatEnvironmentRailOpen !== false,
    cliLaunchPreset: normalizeCliLaunchPreset(preferences?.cliLaunchPreset),
    commandPaletteRecents: Array.isArray(preferences?.commandPaletteRecents)
      ? preferences.commandPaletteRecents.filter(
          (commandId): commandId is string => typeof commandId === "string",
        )
      : [],
    density: preferences?.density === "compact" || preferences?.density === "spacious"
      ? preferences.density
      : "comfortable",
    interfaceSize: normalizedInterfaceSize(preferences?.interfaceSize),
    motionSpeed: normalizedMotionSpeed(preferences?.motionSpeed),
    lastSettingsSection: normalizedSettingsSection(
      preferences?.lastSettingsSection,
    ),
    launchView: normalizedLaunchView(preferences?.launchView),
    missionSessionIds: Array.isArray(preferences?.missionSessionIds)
      ? [
          ...new Set(
            preferences.missionSessionIds.filter(
              (id): id is string =>
                typeof id === "string" && id.trim().length > 0,
            ),
          ),
        ].slice(0, 500)
      : [],
    missionDefaultProfileId:
      typeof preferences?.missionDefaultProfileId === "string" &&
      preferences.missionDefaultProfileId.trim()
        ? preferences.missionDefaultProfileId.trim()
        : undefined,
    sideChatSessionIds: Array.isArray(preferences?.sideChatSessionIds)
      ? [
          ...new Set(
            preferences.sideChatSessionIds.filter(
              (id): id is string =>
                typeof id === "string" && id.trim().length > 0,
            ),
          ),
        ].slice(0, 100)
      : [],
    chatCompanionWidth:
      typeof preferences?.chatCompanionWidth === "number" &&
      Number.isFinite(preferences.chatCompanionWidth)
        ? clampChatCompanionWidth(preferences.chatCompanionWidth)
        : undefined,
    chatPanelWidth:
      typeof preferences?.chatPanelWidth === "number" &&
      Number.isFinite(preferences.chatPanelWidth)
        ? clampChatPanelWidth(preferences.chatPanelWidth)
        : undefined,
    browserCompanionWidth:
      typeof preferences?.browserCompanionWidth === "number" &&
      Number.isFinite(preferences.browserCompanionWidth)
        ? clampBrowserCompanionWidth(preferences.browserCompanionWidth)
        : undefined,
    settingsSections: Object.fromEntries(Object.entries(preferences?.settingsSections ?? {}).filter(([key, value]) => /^[a-z0-9/-]{1,120}$/.test(key) && typeof value === "boolean").slice(0, 200)),
    defaultChatProviderId: typeof preferences?.defaultChatProviderId === "string" && /^[a-z0-9][a-z0-9_:-]{0,100}$/.test(preferences.defaultChatProviderId) ? preferences.defaultChatProviderId : undefined,
    defaultChatEffort: typeof preferences?.defaultChatEffort === "string" && ["minimal", "low", "medium", "high", "xhigh", "max", "ultra", "none"].includes(preferences.defaultChatEffort) ? preferences.defaultChatEffort : undefined,
    checkReminders: preferences?.checkReminders === true,
    modelFollow: normalizedModelFollowMode(preferences?.modelFollow),
    sidebarChatsCollapsed: preferences?.sidebarChatsCollapsed === true,
    theme:
      preferences?.theme === "dark" ||
      preferences?.theme === "light" ||
      preferences?.theme === "system"
        ? preferences.theme
        : "system",
    ...normalizeThemePreferences(preferences),
    mainColor: normalizeAppearanceColor(preferences?.mainColor, "#ffffff"),
    secondaryColor: normalizeAppearanceColor(
      preferences?.secondaryColor,
      "#ffffff",
    ),
    usageProviderId: preferences?.usageProviderId,
    usageVisualization:
      preferences?.usageVisualization === "wheels" ? "wheels" : "bars",
    dailyPaceWarning: preferences?.dailyPaceWarning !== false,
    defaultWorkspaceMode:
      preferences?.defaultWorkspaceMode === "worktree" ? "worktree" : "local",
    showMenuBarIcon: preferences?.showMenuBarIcon !== false,
    desktopNotifications: normalizedDesktopNotifications(
      preferences?.desktopNotifications,
    ),
    workspaceSidebarHidden: preferences?.workspaceSidebarHidden === true,
    workspaceSidebarWidth:
      typeof preferences?.workspaceSidebarWidth === "number" &&
      Number.isFinite(preferences.workspaceSidebarWidth)
        ? Math.min(
            520,
            Math.max(180, Math.round(preferences.workspaceSidebarWidth)),
          )
        : undefined,
    chatSidebarWidth: normalizedChatSidebarWidth(preferences?.chatSidebarWidth),
    workspacePanelHeight:
      typeof preferences?.workspacePanelHeight === "number" &&
      Number.isFinite(preferences.workspacePanelHeight)
        ? Math.min(
            4_000,
            Math.max(140, Math.round(preferences.workspacePanelHeight)),
          )
        : 280,
    workspaceTrust:
      preferences?.workspaceTrust &&
      typeof preferences.workspaceTrust === "object" &&
      !Array.isArray(preferences.workspaceTrust)
        ? Object.fromEntries(
            Object.entries(preferences.workspaceTrust)
              .filter(
                ([path, decision]) =>
                  path.length > 0 &&
                  path.length <= 4096 &&
                  (decision === "trusted" || decision === "restricted"),
              )
              .slice(0, 500)
              .map(([path, decision]) => [
                normalizedWorkspaceTrustPath(path),
                decision,
              ]),
          )
        : {},
    projectDetails: Object.fromEntries(
      Object.entries(preferences?.projectDetails ?? {})
        .filter(
          ([path, detail]) =>
            path.length > 0 &&
            detail &&
            typeof detail.name === "string" &&
            typeof detail.pinned === "boolean",
        )
        .map(([path, detail]) => [
          path,
          {
            name: detail.name.slice(0, 120),
            pinned: detail.pinned,
            primaryFolder:
              typeof detail.primaryFolder === "string"
                ? detail.primaryFolder
                : undefined,
            ...(detail.allowNestedFolders === true
              ? { allowNestedFolders: true }
              : {}),
          },
        ]),
    ),
    workspaceFolders:
      preferences?.workspaceFolders &&
      typeof preferences.workspaceFolders === "object" &&
      !Array.isArray(preferences.workspaceFolders)
        ? Object.fromEntries(
            Object.entries(preferences.workspaceFolders)
              .filter(
                ([workspacePath, folders]) =>
                  workspacePath.length > 0 &&
                  workspacePath.length <= 4096 &&
                  Array.isArray(folders),
              )
              .slice(0, 100)
              .map(([workspacePath, folders]) => [
                normalizedWorkspaceFolderPath(workspacePath),
                normalizedWorkspaceFolderList(
                  workspacePath,
                  folders as unknown[],
                ),
              ]),
          )
        : {},
    projects: normalizeProjects(preferences?.projects),
    workspaceUserSettings: {
      ...defaultWorkspaceUserSettings,
      ...normalizedWorkspaceUserSettings(preferences?.workspaceUserSettings),
    },
    workspaceSettingsByWorkspace: normalizedWorkspaceSettingsMap(
      preferences?.workspaceSettingsByWorkspace,
    ),
    workspaceSettingsByFolder: normalizedWorkspaceSettingsMap(
      preferences?.workspaceSettingsByFolder,
    ),
    workspaceKeybindings: normalizedWorkspaceKeybindings(
      preferences?.workspaceKeybindings,
    ),
  };
}

function normalizedWorkspaceKeybindings(
  value: Record<string, WorkspaceKeybinding | null> | undefined,
) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const normalized: Record<string, WorkspaceKeybinding | null> = {};
  for (const [commandId, binding] of Object.entries(value).slice(0, 500)) {
    if (!commandId || commandId.length > 200) continue;
    if (binding === null) {
      normalized[commandId] = null;
      continue;
    }
    if (
      !binding ||
      typeof binding !== "object" ||
      typeof binding.key !== "string" ||
      !binding.key.trim() ||
      binding.key.length > 40
    ) {
      continue;
    }
    normalized[commandId] = {
      key: binding.key.toLowerCase(),
      ...(binding.primary ? { primary: true } : {}),
      ...(binding.control ? { control: true } : {}),
      ...(binding.shift ? { shift: true } : {}),
      ...(binding.alt ? { alt: true } : {}),
    };
  }
  return normalized;
}

function normalizedWorkspaceSettingsMap(
  value: Record<string, WorkspaceScopedSettings> | undefined,
) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value)
      .filter(([path]) => path.length > 0 && path.length <= 4096)
      .slice(0, 500)
      .map(([path, settings]) => [
        normalizedWorkspaceFolderPath(path),
        normalizedWorkspaceScopedSettings(settings),
      ]),
  );
}

function normalizeTask(task: Task): Task {
  const workspaceMode = task.workspaceMode ?? "local";
  return {
    ...task,
    workspaceMode,
    branch:
      task.branch ?? (workspaceMode === "worktree" ? "gyro/worktree" : "main"),
    worktreeName: task.worktreeName,
  };
}

function normalizeAutomation(automation: Automation): Automation {
  const workspaceMode = automation.workspaceMode ?? "local";
  return {
    ...automation,
    branch:
      automation.branch ??
      (workspaceMode === "worktree" ? "gyro/worktree" : "main"),
    runHistory: Array.isArray(automation.runHistory)
      ? automation.runHistory
      : [],
    triageState: automation.triageState ?? "none",
    unreadResults: automation.unreadResults ?? 0,
    workspaceMode,
    worktreeName: automation.worktreeName,
  };
}

function normalizeProviderSession(session: ProviderSession): ProviderSession {
  const now = new Date().toISOString();
  return {
    ...session,
    branch: session.branch ?? "main",
    createdAt: session.createdAt ?? now,
    displayName: session.displayName ?? session.providerId,
    lastEvent: session.lastEvent ?? "ready",
    model: session.model ?? "Default",
    sessionTitle: session.sessionTitle ?? "Provider session",
    status: session.status ?? "ready",
    updatedAt: session.updatedAt ?? now,
    workspaceMode: session.workspaceMode ?? "local",
    worktreeName: session.worktreeName,
  };
}

function normalizeProviderHandoff(handoff: ProviderHandoff): ProviderHandoff {
  const now = new Date().toISOString();
  return {
    ...handoff,
    contextSummary: handoff.contextSummary ?? "Current thread context",
    createdAt: handoff.createdAt ?? now,
    fromLabel: handoff.fromLabel ?? handoff.fromProviderId,
    sessionTitle: handoff.sessionTitle ?? "Chat handoff",
    status: handoff.status ?? "queued",
    toLabel: handoff.toLabel ?? handoff.toProviderId,
    updatedAt: handoff.updatedAt ?? now,
  };
}

export function createNotification(
  id: string,
  kind: NotificationKind,
  title: string,
  detail: string,
): Notification {
  return {
    id,
    kind,
    title,
    detail,
    createdAt: new Date().toISOString(),
    read: false,
  };
}

export function defaultCommandProfiles(): CommandProfile[] {
  return [
    {
      id: "shell",
      displayName: "Shell",
      command: "zsh",
      args: ["-il"],
      workingDirectory: "Workspace",
    },
    {
      id: "codex",
      displayName: "Codex",
      command: "codex",
      args: ["--sandbox", "workspace-write"],
      workingDirectory: "Workspace",
    },
    {
      id: "claude",
      displayName: "Claude Code",
      command: "claude",
      args: ["--continue"],
      workingDirectory: "Workspace",
    },
    {
      id: "kimi-code",
      displayName: "Kimi Code",
      command: "kimi",
      args: [],
      workingDirectory: "Workspace",
      providerId: "kimi",
      defaultModel: "k3",
    },
    {
      id: "opencode",
      displayName: "OpenCode",
      command: "opencode",
      args: [],
      workingDirectory: "Workspace",
      providerId: "opencode",
      defaultModel: "opencode-default",
    },
    {
      id: "custom",
      displayName: "Custom",
      command: "./agent.sh",
      args: [],
      workingDirectory: "Workspace",
    },
  ];
}

export function defaultProviderStatuses(): ProviderStatus[] {
  return catalogDefaultProviderStatuses();
}

export function parseProviderHealthOutput(
  providerId: string,
  output: string,
): Pick<
  ProviderStatus,
  "connectionStatus" | "healthSummary" | "runtimeStatus" | "authOwner"
> & {
  healthDetails: ProviderHealthDetails;
} {
  const normalized = output.trim().toLowerCase();
  const providerLabel = providerId === "custom" ? "Custom command" : providerId;
  const authOwner = inferProviderAuthOwner(providerId, normalized);
  const secretStorage =
    authOwner === "provider-env"
      ? "Environment variable or provider SDK store"
      : authOwner === "provider-sdk"
        ? "Provider SDK or OS credential store"
        : "Provider CLI, OS Keychain, or provider-owned files";
  const baseDetails: ProviderHealthDetails = {
    authOwner,
    diagnosticsOptIn: false,
    privacyNote:
      "Gyro stores readiness summaries only; provider tokens stay outside Gyro.",
    runtimeStatus: "unknown",
    secretStorage,
    ...extractProviderHealthMetadata(normalized),
  };

  if (!normalized) {
    return {
      authOwner,
      connectionStatus: "disconnected",
      healthDetails: {
        ...baseDetails,
        runtimeStatus: "unknown",
      },
      healthSummary: "No health output returned.",
      runtimeStatus: "unknown",
    };
  }

  if (
    /\b(command not found|not installed|no such file or directory|cannot find|not recognized)\b/.test(
      normalized,
    )
  ) {
    return {
      authOwner,
      connectionStatus: "not-configured",
      healthDetails: {
        ...baseDetails,
        runtimeStatus: "not-installed",
      },
      healthSummary: `${providerLabel} is not installed on this device.`,
      runtimeStatus: "not-installed",
    };
  }

  if (
    /\b(not configured|missing|no api key|no credential|credential missing|unauthenticated|not authenticated|logged out|not logged in|auth required|setup required)\b/.test(
      normalized,
    ) ||
    /"loggedin"\s*:\s*false/.test(normalized)
  ) {
    return {
      authOwner,
      connectionStatus: "not-configured",
      healthDetails: {
        ...baseDetails,
        runtimeStatus: "not-logged-in",
      },
      healthSummary: "Credentials or local login are not configured.",
      runtimeStatus: "not-logged-in",
    };
  }

  if (
    /\b(error|failed|failure|timeout|timed out|unreachable|denied|invalid|crashed|not found|warning)\b/.test(
      normalized,
    )
  ) {
    return {
      authOwner,
      connectionStatus: "failed",
      healthDetails: {
        ...baseDetails,
        runtimeStatus: "warning",
      },
      healthSummary: "Health check failed. Inspect the provider setup.",
      runtimeStatus: "warning",
    };
  }

  if (
    /\b(authenticated|logged in|ready|healthy|ok|connected|verified|available)\b/.test(
      normalized,
    ) ||
    /"loggedin"\s*:\s*true/.test(normalized)
  ) {
    return {
      authOwner,
      connectionStatus: "connected",
      healthDetails: {
        ...baseDetails,
        runtimeStatus: "ready",
      },
      healthSummary: `${providerLabel} is ready for local handoff.`,
      runtimeStatus: "ready",
    };
  }

  return {
    authOwner,
    connectionStatus: "disconnected",
    healthDetails: {
      ...baseDetails,
      runtimeStatus: "unknown",
    },
    healthSummary: "Health output was inconclusive.",
    runtimeStatus: "unknown",
  };
}

function inferProviderAuthOwner(
  providerId: string,
  output: string,
): ProviderHealthDetails["authOwner"] {
  if (
    providerId === "xai" ||
    providerId === "gemini" ||
    /\b(provider-env|environment|env auth|env-owned)\b/.test(output)
  ) {
    return "provider-env";
  }
  if (/\b(provider-sdk|sdk-owned)\b/.test(output)) {
    return "provider-sdk";
  }
  return "provider-cli";
}

function extractProviderHealthMetadata(
  output: string,
): Partial<ProviderHealthDetails> {
  const metadata: Partial<ProviderHealthDetails> = {};
  const subscription = output.match(
    /"subscription(?:type|tier|label)"\s*:\s*"([^"]+)"/,
  );
  const account = output.match(/"(?:account|email|user)"\s*:\s*"([^"]+)"/);
  const mode = output.match(
    /"(?:mode|authmode|provider_mode)"\s*:\s*"([^"]+)"/,
  );
  if (subscription?.[1]) {
    metadata.subscriptionLabel = subscription[1];
  }
  if (account?.[1]) {
    metadata.accountLabel = account[1];
  }
  if (mode?.[1]) {
    metadata.providerMode = mode[1];
  }
  return metadata;
}

function defaultTerminalPanes(): TerminalPane[] {
  return [];
}

function defaultTasks(): Task[] {
  return [];
}

function defaultAutomations(): Automation[] {
  return [];
}

function nextAutomationRunAt() {
  return new Date(Date.now() + 60 * 60 * 1000).toISOString();
}

function defaultDiffReview() {
  return {
    files: [],
    selectedPath: "",
    approvalState: "pending" as const,
    commitMessage: "",
    collapsedDirectories: [],
    gitActions: defaultGitReviewActions(),
    lastAction: "No changes proposed",
  };
}

function normalizeDiffReview(
  diffReview: WorkbenchState["diffReview"],
  sourceControl?: SourceControlState,
): WorkbenchState["diffReview"] {
  const normalized = {
    ...diffReview,
    collapsedDirectories: Array.isArray(diffReview.collapsedDirectories)
      ? diffReview.collapsedDirectories
      : [],
    gitActions: Array.isArray(diffReview.gitActions)
      ? diffReview.gitActions
      : defaultGitReviewActions(),
  };
  return {
    ...normalized,
    gitActions: normalizeGitReviewActions(normalized, sourceControl),
  };
}

function defaultGitReviewActions(): GitReviewAction[] {
  return [
    {
      id: "create-branch",
      label: "Create branch",
      detail: "Prepare an isolated review branch",
      status: "ready",
    },
    {
      id: "commit",
      label: "Commit",
      detail: "Commit staged files",
      status: "blocked",
    },
    {
      id: "push",
      label: "Push",
      detail: "Publish the branch",
      status: "blocked",
    },
    {
      id: "open-pr",
      label: "Open PR",
      detail: "Create a pull request",
      status: "blocked",
    },
  ];
}

/**
 * Derive which git actions can run right now.
 *
 * Availability follows the repository's real state where we know it — staged
 * files make a commit possible, unpushed commits make a push possible — and
 * falls back to the completed-action chain when source control has not reported
 * yet. A `running` action stays put, and a `failed` one becomes available again
 * so the user can retry after fixing the cause.
 */
function normalizeGitReviewActions(
  diffReview: Pick<
    WorkbenchState["diffReview"],
    "approvalState" | "gitActions"
  >,
  sourceControl?: SourceControlState,
): GitReviewAction[] {
  const existing = new Map(
    diffReview.gitActions.map((action) => [action.id, action]),
  );
  const actions: GitReviewAction[] = defaultGitReviewActions().map(
    (action) => ({
      ...action,
      ...existing.get(action.id),
    }),
  );
  const statusOf = (id: GitReviewActionId) =>
    actions.find((action) => action.id === id)?.status;
  const commitDone = statusOf("commit") === "done";
  const pushDone = statusOf("push") === "done";
  const approved = diffReview.approvalState === "approved";

  const repoKnown = sourceControl?.available === true;
  const hasStagedChanges = repoKnown
    ? sourceControl.files.some((file) => file.staged)
    : undefined;
  const hasUpstream = repoKnown ? Boolean(sourceControl.upstream) : undefined;
  // A branch with no upstream reports no ahead count at all — git has nothing
  // to count against — so it would read as "nothing to push" precisely when
  // pushing is the whole point. An unpublished branch is always publishable.
  const hasUnpushedCommits = repoKnown
    ? sourceControl.ahead > 0 || !hasUpstream
    : undefined;

  return actions.map((action) => {
    if (action.status === "running" || action.status === "done") {
      return action;
    }
    const ready = (value: boolean): GitReviewAction => ({
      ...action,
      status: value ? ("ready" as const) : ("blocked" as const),
    });
    if (action.id === "create-branch") {
      return ready(true);
    }
    if (action.id === "commit") {
      return ready(hasStagedChanges ?? approved);
    }
    if (action.id === "push") {
      return ready(hasUnpushedCommits ?? commitDone);
    }
    // A pull request needs a branch that exists on the remote.
    return ready((hasUpstream && !hasUnpushedCommits) ?? pushDone);
  });
}

function expandedParentDirectories(collapsed: string[], filePath: string) {
  const parentDirectories = new Set(parentDirectoriesForPath(filePath));
  return collapsed.filter((directory) => !parentDirectories.has(directory));
}

function parentDirectoriesForPath(filePath: string) {
  const parts = filePath.split("/").filter(Boolean);
  return parts
    .slice(0, -1)
    .map((_, index) => parts.slice(0, index + 1).join("/"));
}

function defaultBrowserPreview() {
  return {
    url: "",
    history: [] as string[],
    historyIndex: -1,
    device: "responsive" as const,
    deviceOverride: false,
    consoleErrors: 0,
    diagnostics: [],
    diagnosticsSupported: false,
    diagnosticsCaptured: false,
    captureStatus: "idle" as const,
    captureError: undefined,
    latestCapture: undefined,
    status: "idle" as const,
    verificationMessage: "Idle",
  };
}

function defaultNotifications(): Notification[] {
  return [];
}

function defaultProviderReadiness() {
  return {
    status: "idle" as const,
    message: "Provider readiness has not been checked yet",
  };
}

function workspaceLayoutForLegacySurface(
  surface: SurfaceId,
): WorkspaceLayoutId {
  if (surface === "cli") {
    return "terminal-grid";
  }
  if (surface === "ide") {
    return "code";
  }
  return "thread";
}

function isSessionsLayout(
  layout: WorkspaceLayoutId,
): layout is SessionsLayoutId {
  return layout === "thread" || layout === "terminal-grid";
}

/**
 * Reveal the browser on the surface that can actually draw it.
 *
 * A chat shows the browser in its side rail: the bottom drawer is a Workspace
 * surface, so forcing it open for a browser navigation left the page nowhere to
 * be seen.
 */
function browserRevealState(state: WorkbenchState): Partial<WorkbenchState> {
  if (state.activeWorkspaceLayout === "thread") {
    return {
      preferences: {
        ...state.preferences,
        activeChatPanel: "browser",
      },
    };
  }
  return {
    activeDestination: "workspace",
    activePaneTab: "browser",
    isToolPanelOpen: true,
  };
}

/**
 * The rail's occupant, which the Environment is not: it sits underneath as the
 * resting state, so closing a panel here uncovers it again rather than leaving
 * the rail blank. See `resolveChatRailPanel`.
 */
function chatPanelState(
  state: WorkbenchState,
  panel?: ChatSidePanelId,
): WorkbenchState {
  return {
    ...state,
    preferences: {
      ...state.preferences,
      activeChatPanel: panel,
    },
  };
}

/**
 * Showing the Environment means handing the rail back, so the panel holding it
 * clears with the same action. Hiding it only withdraws the resting state and
 * leaves whatever else is on the rail alone.
 */
function chatEnvironmentState(
  state: WorkbenchState,
  open: boolean,
): WorkbenchState {
  return {
    ...state,
    preferences: {
      ...state.preferences,
      activeChatPanel: open ? undefined : state.preferences.activeChatPanel,
      chatEnvironmentRailOpen: open,
    },
  };
}

function normalizeEditorTab(tab: EditorTab): EditorTab {
  return {
    ...tab,
    title: tab.title || workspaceNameFromPath(tab.path),
    dirty: tab.dirty === true,
  };
}

function workspaceNameFromPath(path: string) {
  return path.split("/").filter(Boolean).at(-1) ?? path;
}

/**
 * A folder the user chose, as opposed to a Gyro-generated scratch directory.
 *
 * Scratch names end in a compact stamp (`gyro-live-provider-20260713`) or an
 * ISO date (`gyro-luna-benchmark-2026-11-04`). A real project such as
 * `gyro-cloud` stays.
 */
export function isUserSelectedWorkspacePath(path?: string) {
  if (!path?.trim()) {
    return false;
  }
  const name = path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
  return !/^gyro-.+-(?:\d{8,}|\d{4}-\d{2}-\d{2})$/i.test(name);
}

/**
 * System temporary workspaces are useful for smoke tests and short-lived CLI
 * runs, but they are not durable projects. Keep their persisted sessions out
 * of the normal sidebar so an old validation run cannot leak into Recents.
 */
export function isTransientWorkspacePath(path?: string) {
  const normalized = path?.trim().replaceAll("\\", "/").replace(/\/+$/, "");
  if (!normalized) {
    return false;
  }

  return (
    normalized === "/tmp" ||
    normalized.startsWith("/tmp/") ||
    normalized === "/private/tmp" ||
    normalized.startsWith("/private/tmp/") ||
    /^\/(?:private\/)?var\/folders\/[^/]+\/[^/]+\/t(?:\/|$)/i.test(normalized)
  );
}

export function canSendChat(providerReady: boolean, _workspacePath?: string) {
  return providerReady;
}

function browserHistoryState(
  state: WorkbenchState,
  historyIndex: number,
): WorkbenchState {
  const url =
    state.browserPreview.history[historyIndex] ?? state.browserPreview.url;

  return {
    ...state,
    ...browserRevealState(state),
    browserPreview: {
      ...state.browserPreview,
      historyIndex,
      status: "loading",
      url,
      device: state.browserPreview.deviceOverride ? state.browserPreview.device : automaticBrowserDevice(url),
      viewport: undefined,
      consoleErrors: 0,
      diagnostics: [],
      diagnosticsSupported: false,
      diagnosticsCaptured: false,
      captureStatus: "idle",
      captureError: undefined,
      latestCapture: undefined,
      verificationMessage: "Loading…",
    },
  };
}

function nextOnboardingStep(step: OnboardingStepId): OnboardingStepId {
  const order: OnboardingStepId[] = [
    "account",
    "welcome",
    "theme",
    "system-access",
    "workspace",
    "provider",
    "approval",
    "first-session",
  ];
  const index = order.indexOf(step);
  return order[Math.min(index + 1, order.length - 1)] ?? "welcome";
}

function defaultTerminalOutput(profileName?: string) {
  return `Gyro ${profileName ?? "Shell"}\n~/Documents/Gyro\n\n$ gyro doctor\nworkspace store ready\nCLI attach socket ready\napprovals required\n\n$ gyro run "inspect this repo"\nWorking locally. Command execution will require approval.`;
}

import { useInactiveCachePressure } from "./use-inactive-cache-pressure";
import { watchWorkspaceTrees } from "./resource-workspace";
import { adaptiveRender, backgroundReads, macSnapshot, onWorkbenchReturn, observeMacResources, outputPacer, routineRefresh } from "./mac-resources";
import { browserTraceRuntime } from "./browser-trace";
import { useProviderCapabilityEvents } from "./use-provider-capability-events";
import { refreshOpenEditorBuffers } from "./refresh-open-editor-buffers";
import { ConfigRecoveryDialog } from "./config-recovery-dialog";
import { ServerRunsDialog } from "./server-runs-dialog";
import { Terminal as TerminalIcon } from "@gyro-dev/ui/icons";
import { useTerminalLaunch } from "./use-terminal-launch";
import { mergeTerminalOutput } from "./terminal-output";
import { watchTerminalOutput } from "./terminal-output-updates";
import { clearFocusedTerminal } from "./terminal-shortcuts";
import {
  createChatSendLifecycle,
  waitForChatConfigSave,
} from "./chat-send-lifecycle";
import {
  mergeCompletedChatSession,
  forgetChatResourcePayloads,
  forgetChatSessionResources,
  type ChatResourcePayload,
  readChatSessionList,
} from "./chat-session-updates";
import { createIdeTaskStatusUpdater } from "./ide-task-status";
import { useRemoteWorkspaceSlots } from "../../../packages/ui/src/remote-access-context";
import { CloudV3Settings, cloudV3Enabled } from "./cloud-v3-settings";
import { CloudV3Navigation } from "./cloud-v3-navigation";
import type { BrowserViewportMode } from "@gyro-dev/ui";
import { useChatCouncilPresets } from "./chat-council-presets";
import type { GithubSetupAction } from "@gyro-dev/ui";
import type { GyroProject } from "@gyro-dev/ui";
import {
  askTextValue,
  reconcileGitPreparation,
  hasOnlyGitWarnings,
  askConfirmation,
  ChatFileActionsContext,
  ChatFileScopeContext,
  ChatRetryContext,
  ComposerContextCandidates,
  confirmAction,
  fastModeConfigFromAction,
  FirstRunTour,
  isSplitChatLayout,
  ProviderSignInContext,
  PullRequestForm,
  registerExternalLinkOpener,
  resolveLanguage,
  restoreCompanionPanes,
  sessionApprovalCounts,
  sessionQuestionCounts,
  chatQuestionDismissalVersion,
  subscribeChatQuestionDismissals,
  setConfirmActionHandler,
  setChatMediaUrlDownloader,
  setOpenDroppedWorkspaceHandler,
  terminalLaunchProfiles,
  validateWorkspaceEntryName,
  WorkspaceEditBar,
  workspaceEntryName,
  type DocumentSymbol,
  workspaceSearchRequestFlags,
  WorkspacePathUndoContext,
  WorkspaceRenameDialog,
  type PullRequestDraft,
  type WorkspacePathUndoOffer,
} from "@gyro-dev/ui";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  open,
  save as saveDialog,
} from "@tauri-apps/plugin-dialog";
import { flushSync } from "react-dom";
import { reviewedCloudContinuation } from "../../../packages/ui/src/cloud-chat-continuation";
import { CloudSettings } from "../../../packages/ui/src/cloud-settings";
import { appPreviewClient } from "./app-preview-client";
import { listenForCanvasAgent } from "./canvas-agent-client";
import {
  ACTIVE_TURN_IDLE_MS,
  applyProviderChatStreamEvent,
  AppNotification,
  areWorkbenchTurnsEqual,
  AUTOMATION_SCHEDULER_COMMANDS,
  base64Utf8,
  BROWSER_FOCUS_PANEL_HEIGHT_RATIO,
  BROWSER_TOOL_PANEL_HEIGHT,
  BrowserOwner,
  BrowserPreviewCheck,
  cancelPersistedWorkbenchStateFlush,
  capabilityActivityFromSessionEvent,
  capabilityApprovalFromSessionEvent,
  CHAT_ATTACHMENTS_STORAGE_KEY,
  CHAT_DRAFT_MODES_STORAGE_KEY,
  CHAT_GRID_STORAGE_KEY,
  CHAT_TASK_METADATA_KEY,
  chatMessageLength,
  chatPaneForSession,
  ChatTurnContextSnapshot,
  CouncilChatInvokeResponse,
  createAutomationDraft,
  createOptimisticTurnEvents,
  createPreviewAutomation,
  createProviderHealthOutput,
  createTurnId,
  DEFAULT_TOOL_PANEL_HEIGHT,
  deriveActiveTurn,
  DiagnosticsExportResult,
  diagnosticsFromLspMessages,
  disposeEditorModels,
  editorBufferHasUnsavedChanges,
  editorPathMatches,
  EMPTY_BROWSER_PREVIEW,
  EMPTY_CONFIG,
  flushPersistedWorkbenchState,
  getCommandProfile,
  gitOutputDetail,
  GitSyncResult,
  GYRO_PROPOSE_EDIT_TOOL,
  IdeCommandOutput,
  isPlainShellTerminal,
  isProviderStop,
  isRecord,
  loadChatAttachments,
  loadChatDraftModes,
  loadChatDrafts,
  loadChatGridState,
  loadChatTaskMetadata,
  loadInitialWorkbenchState,
  loadInitialWorkspacePath,
  loadModelDefaultSuggestionState,
  loadPinnedSessionIds,
  loadPreviewConfig,
  loadRecentProjectPaths,
  loadRemovedProjectPaths,
  lspRelativePath,
  markInactiveCapabilityResources,
  MAX_CHAT_IMAGE_BYTES,
  MAX_CHAT_IMAGES_PER_MESSAGE,
  MAX_CHAT_MESSAGE_CHARS,
  MAX_CHAT_VIDEO_BYTES,
  MAX_CHAT_VIDEOS_PER_MESSAGE,
  MAX_PINNED_SESSIONS,
  MAX_QUEUED_CHAT_MESSAGES_PER_SESSION,
  MAX_QUEUED_CHAT_MESSAGES_TOTAL,
  MAX_RECENT_PROJECTS,
  MAX_REMOVED_PROJECTS,
  ModelStandardPrompt,
  normalizeChatMessage,
  OllamaDiscovery,
  OptimisticProviderStatus,
  parentDirectory,
  pathFromSessionEvent,
  persistableWorkbenchState,
  persistChatDrafts,
  PINNED_SESSIONS_STORAGE_KEY,
  PREVIEW_CONFIG_STORAGE_KEY,
  PREVIEW_WORKSPACE_PATH,
  PROVIDER_AUTH_POLL_ATTEMPTS,
  PROVIDER_AUTH_POLL_INTERVAL_MS,
  PROVIDER_INSTALL_POLL_ATTEMPTS,
  PROVIDER_SIGN_IN_FAST_POLL_ATTEMPTS,
  PROVIDER_SIGN_IN_FAST_POLL_MS,
  PROVIDER_SIGN_IN_POLL_ATTEMPTS,
  PROVIDER_STREAM_FLUSH_MS,
  ProviderCapabilityResourceEvent,
  ProviderChatResponse,
  ProviderContextCompactionResponse,
  providerLabelForId,
  providerFailureNotice,
  providerFailureBlocksReadiness,
  ProviderStreamBatch,
  providerStreamBatchKey,
  QueuedChatMessage,
  RECENT_PROJECTS_STORAGE_KEY,
  rekeySessionEvents,
  relativeFilePath,
  REMOVED_PROJECTS_STORAGE_KEY,
  renameEditorPath,
  SavedProject,
  savedProjectsFromSessions,
  schedulePersistedWorkbenchStateFlush,
  sessionTitleFromMessage,
  shouldSuggestSessionTitle,
  SOLO_CHAT_PANE_ID,
  sourceControlLineStats,
  suggestedBranchName,
  SYSTEM_ACCESS_PROMPTED_STORAGE_KEY,
  terminalCommandLine,
  terminalPaneFromSnapshot,
  terminalPaneProcessIsMissing,
  TerminalPaneSnapshot,
  terminalProcessForProfile,
  terminalSizeForTemplate,
  terminalSnapshotFromCapabilityData,
  terminalStatusFromSnapshot,
  TurnSourceControlBaselines,
  untrackedWorkspaceFileDiff,
  updateOptimisticProviderStatus,
  waitFor,
  waitForNextPaint,
  withCouncilConfig,
  WORKBENCH_PERSIST_DEBOUNCE_MS,
  workspaceContentToEditorBuffer,
  workspaceFailedTests,
  WorkspaceFileWriteRequest,
  workspaceName,
  workspaceTaskTerminalPaneId,
  workspaceTreeSignature,
} from "./app-state";
import { persistAutoCompactPercent } from "./auto-compaction";
import { BranchNameDialog } from "./branch-name-dialog";
import {
  appendFeedback,
  browserFeedbackDraft,
  captureChatBrowserPage,
  revealBrowserCapture,
} from "./browser-capture";
import { createBrowserHostVisibility } from "./browser-host-visibility";
import { sessionBrowserNative } from "./session-browser-native";
import { prepareNativeAppAnnotation, requestBrowserAnnotation } from "./browser-annotations";
import type { SessionBrowserSnapshot } from "./session-browser-queue";
import {
  browserLiveStatusMessage,
  browserUnreachableMessage,
  normalizedPreviewUrl,
} from "./browser-preview-text";
import {
  chatAttachmentKindForPath,
  chatAttachmentPickerFilters,
  chatAttachmentPickerTitle,
  isSupportedChatVideoPath,
  type ChatAttachmentPickerKind,
} from "./chat-attachment-picker";
import { createChatFileActions } from "./chat-file-actions";
import { useChatAccessMode } from "./use-chat-access-mode";
import { resolveChatPaneClose } from "./chat-pane-close";
import {
  createChatRetryDispatcher,
  isChatRetryCurrent,
} from "./chat-retry-dispatch";
import { isComposerCliUpdating } from "./cli-update-scope";
import { canonicalFileUri, filePathFromUri } from "./editor/document-uri";
import { hasEditRecovery, writeEditRecovery } from "./editor/edit-recovery";
import { persistDurableEditRecovery } from "./editor/durable-edit-recovery";
import { useLanguageSessions } from "./editor/use-language-sessions";
import {
  editorBufferFromFile,
  useWorkspaceRename,
} from "./editor/use-workspace-rename";
import { applyTextEdits } from "./editor/workspace-edits";
import { useDocumentSymbols } from "./editor/use-document-symbols";
import { useAutoSave } from "./editor/use-auto-save";
import { useEditorSave } from "./editor/use-editor-save";
import {
  editorCommandWouldStealTyping,
  runEditorCommandLater,
} from "./editor/editor-commands";
import {
  MonacoEditorPane,
  type WorkspaceNavigationSource,
} from "./editor/workspace-code-editor";
import {
  createGithubRefreshController,
  GITHUB_ACTIVE_RUN_INTERVAL_MS,
  GITHUB_IDLE_INTERVAL_MS,
  type GithubRefreshOptions,
} from "./github-refresh";
import {
  createIdeEvidenceScheduler,
  type IdeEvidenceScheduler,
} from "./ide-evidence-push";
import { LiveTerminalPaneBody } from "./live-terminal-pane";
import { loadGitComparisonDiff } from "./load-comparison-diff";
import { LocalCheckHost } from "./local-check";
import { ManagedDiffEditor } from "./managed-diff-editor";
import { useModelBrowserReveal } from "./model-browser-reveal";
import { useEditorModelLifecycle } from "./editor/use-editor-model-lifecycle";
import {
  dismissModelDefaultSuggestion,
  isSuccessfulModelUseResponse,
  markModelDefaultSuggestionShown,
  MODEL_DEFAULT_SUGGESTION_STORAGE_KEY,
  modelDefaultSuggestionFor,
  recordCompletedModelUse,
  snoozeProviderDefaultSuggestions,
  type ModelDefaultSuggestionState,
} from "./model-default-suggestion";
import { AccountNavigation, AccountSettings } from "./native-account-settings";
import {
  carryDraftModelSelection,
  newChatDefaultSelection,
} from "./new-chat-defaults";
import {
  downloadDroppedMediaUrl,
  pendingMediaAttachment,
  queueMediaUpload,
  settlePendingMedia,
  trackPendingMedia,
  withMediaUploadTimeout,
  withoutPendingMedia,
} from "./pending-media-attachments";
import { useProviderApiKeys } from "./provider-api-keys";
import {
  useProviderConnectionGuard,
  type ProviderConnectionOptions,
} from "./provider-connection-guard";
import {
  providerHealthDetailsFromCheck,
  providerHealthRequest,
  providerProbeKeyFor,
  type ProviderHealthCheck,
} from "./provider-health-probes";
import {
  providerCliName,
  providerInstallProfile,
  providerLoginCommandText,
  providerLoginProfile,
  type CliInstallPlanReport,
} from "./provider-login-profile";
import { githubSetupProfile } from "./github-setup-profile";
import { parseProviderLoginProgress } from "./provider-login-progress";
import { QuitConfirmDialog } from "./quit-confirm-dialog";
import { useSourceControlOrigin } from "./use-source-control-origin";
import { useWorkbenchNavigation } from "./use-workbench-navigation";
import {
  sameSessionEvents,
  useCoalescedByKey,
  useDebouncedPersist,
} from "./responsiveness";
import {
  chatModeEventMessage,
  createChatModeSessionEvent,
  createEditorSessionEvent,
  createGoalSessionEvent,
  createPlanSessionEvent,
  numberFromUnknown,
  planStatusVerb,
  recordFromUnknown,
  stringFromRecord,
  turnIdFromSessionEvent,
} from "./session-context-events";
import {
  createPreviewSession,
  createPreviewWorkspaceFileContent,
  createTauriThreadSession,
  newSessionModelFromConfig,
  normalizeSessionTitleInput,
  previewFiles,
  selectedSessionModelFromConfig,
  sessionModelSelectionFromSession,
  isPreviewSessionId,
  workspaceRunMetadata,
} from "./session-creation";
import {
  compareSessionEventsForHistory,
  mergeSessionHistoryPages,
} from "./session-event-order";
import {
  normalizeProjectPath,
  visibleSessionsForProjects,
} from "./session-listing";
import {
  sourceControlForWorkspace,
  useScopedIdeState,
} from "./source-control-scope";
import {
  parseSystemAccessSnapshot,
  SYSTEM_ACCESS_STATUS_STORAGE_KEY,
} from "./system-access-state";
import { isTauriRuntime } from "./tauri-runtime";
import { useSessionCreatedEvents } from "./use-session-created-events";
import {
  readTerminalAttachmentSource,
  rememberTerminalAttachmentSource,
  useTerminalAttachmentController,
} from "./terminal-attachment";
import * as turnTiming from "./turn-timing";
import { markJourney, noteJourneyGitStatus } from "./journey-report";
import { useJourneyShell } from "./use-journey-shell";
import { readBoundedLocalStorage, safeSetLocalStorage } from "./ui-storage";
import { useUsageActions } from "./usage-actions";
import { useAppearanceSaveFeedback } from "./use-appearance-save-feedback";
import { useAutomaticChatBackup } from "./use-automatic-chat-backup";
import { chatSendAccepted, queuedDeliveryDisposition, shouldPauseQueueAfterSendError, type ChatSendOutcome } from "./chat-send-outcome";
import { useChatAutoRetry } from "./use-chat-auto-retry";
import { useChatKeepAliveSupervisor } from "./use-chat-keep-alive";
import { useCheckReminders } from "./use-check-reminders";
import { useCloudConnection } from "./use-cloud-connection";
import { useGoogleModels } from "./use-google-models";
import { useLiveModelContext } from "./use-live-model-context";
import { useMeasuredWorkbenchReducer } from "./use-measured-workbench";
import { restoreModelCatalog, useModelCatalog } from "./use-model-catalog";
import { useProjectImport } from "./use-project-import";
import {
  useInlineSignInRunner,
  useProviderSignIn,
  useProviderSignInActions,
} from "./use-provider-sign-in";
import { useProviderUsage } from "./use-provider-usage";
import { useQuitConfirmation } from "./use-quit-confirmation";
import { useRemoteCheck } from "./use-remote-check";
import {
  changeSessionBrowserViewport,
  useSessionBrowserEvents,
} from "./use-session-browser-events";
import {
  deriveSessionContext,
  useDerivedSessionContext,
  useSessionContextEvents,
} from "./use-session-context-events";
import {
  useSessionModelSave,
  type SessionModelSelection,
} from "./use-session-model-save";
import { useSubagents } from "./use-subagents";
import { artifactsClient } from "./artifacts-client";
import { projectMemoryClient } from "./project-memory-client";
import { codeReviewClient } from "./code-review-client";
import { parseAdvisorCommand, runAdvisorConsult } from "./advisor-client";
import { workflowClient } from "./workflow-client";
import { useTaskHandoff } from "./use-task-handoff";
import { useWorkbenchAppearance } from "./use-workbench-appearance";
import {
  admitWorkspaceFile,
  admitWorkspaceFolders,
  useWorkspaceRootHealth,
  useWorkspaceRootRecovery,
  workspaceRootRejectionNotice,
} from "./use-workspace-roots";
import {
  workspaceContextRelativePath,
  workspaceContextWithLiveEditor,
} from "./workspace-context-bridge";

import {
  absoluteWorkspaceFilePath,
  activeChatCompanionPanel,
  AppChrome,
  PluginProvider,
  ArtifactsPage,
  ProjectsPage,
  projectDraftKey,
  projectFolderForPath,
  projectForChat,
  projectForSession,
  projectForStartedSession,
  projectIdFromDraftKey,
  projectSessionRoots,
  normalizedWorkspaceFolderPath,
  artifactsTabPath,
  artifactsTabWorkspace,
  AppearanceContext,
  applyProviderCapabilityManifest,
  askAboutFilePrompt,
  AutomationsSurface,
  WorkflowDestination,
  type WorkflowExtractionRequest,
  CHAT_GRID_MAX_SLOTS,
  ChatCloseConfirmOverlay,
  chatCompanionPane,
  chatCompanionReducer,
  chatGridReducer,
  ChatGridSurface,
  chatProjectKey,
  ChatSurface,
  CLI_LAUNCH_PRESET_MAX_PANES,
  cliUpdateDismissKey,
  CommandPaletteOverlay,
  createChatProjectLayout,
  createInitialChatCompanionState,
  createNotification,
  createTerminalPane,
  defaultCommandProfiles,
  discardedSideChatSessionIds,
  formatExplorerAskListing,
  getProviderModel,
  IdeStatusBar,
  IdeSurface,
  isChatCompanionTabId,
  isProviderExecutable,
  isProviderId,
  isProviderRuntimeUsable,
  isUserSelectedWorkspacePath,
  isWorkspaceTrusted,
  latestFileReviewTurn,
  mergeWorkspaceRootFiles,
  ModelStandardPromptOverlay,
  NEW_CHAT_DRAFT_KEY,
  normalizeCliLaunchPreset,
  normalizedCouncilConfig,
  normalizedWorkspaceTrustPath,
  parseGyroWorkspaceFile,
  parseProviderHealthOutput,
  persistableChatGridState,
  planWorkspaceMove,
  ProjectRemoveConfirmOverlay,
  promoteQueuedMessage,
  providerAuthStatusAfterHealth,
  providerConnectionStatusFromRuntime,
  providerDefaultModelId,
  providerHealthAfterSignInRejection,
  providerNeedsSignIn,
  providersForConfig,
  providerSupportsUsage,
  readyCouncilProviders,
  resolveChatRailPanel,
  resolveCleanMachinePath,
  resolveCouncilSeatRequests,
  parseCouncilSynthesizerAction,
  resolvedWorkspaceSettings,
  selectedReasoningEffort,
  selectQueuedMessageDelivery,
  sendableChatImage,
  serializeGyroWorkspaceFile,
  SettingsSurface,
  staleSideChatSessionIds,
  TerminalAttachmentActionsContext,
  TerminalTerminateConfirmOverlay,
  ToolsSurface,
  updateSendingSessions,
  withoutSideChatSessions,
  workspaceCommandForKeybinding,
  workspaceFilesForRoot,
  workspaceFolderPaths,
  workspacePathExcluded,
  workspaceRootForPath,
  WorkspaceToolPanel,
  type AppDestination,
  type Automation,
  type BrowserFeedback,
  type BrowserScreenshotAction,
  type BrowserPreviewCapture,
  type CapabilityActivity,
  type CapabilityApprovalDecision,
  problemAttachmentName,
  problemAttachmentText,
  type ProblemDragPayload,
  type ChatAttachment,
  type ChatBrowserResource,
  type ChatCompanionTabId,
  type ChatCompanionWidthMode,
  type ChatMode,
  type ChatPaneRef,
  type ChatRailDiffTools,
  type ChatRailTerminalTools,
  type ChatSidePanelId,
  type CliLaunchPreset,
  type CliUpdateApplyResult,
  type CliUpdateCheckReport,
  type CliUpdateOffer,
  type CliUpdatePhase,
  type CommandProfile,
  type CouncilActionRequest,
  type CustomTaskDraft,
  type DebugSessionState,
  type EditorRevealTarget,
  type EditorSelection,
  type FileReviewSummary,
  type GitBranchCatalog,
  type GitProjectBranchHeads,
  type GithubPullRequest,
  type GithubWorkflowRunDetail,
  type GitReviewActionId,
  type GyroConfig,
  type IdeAssistantAction,
  type IdeAssistantRequest,
  type MenuBarOutcome,
  type MenuBarSnapshot,
  type ModelFollowMode,
  type ModelProviderConfig,
  type NotificationPermissionState,
  type OutputChannel,
  type ProjectCapabilityPolicy,
  type ProviderCapabilitySupport,
  type ProviderChatStreamEvent,
  type ProviderHealthDetails,
  type ProviderId,
  type ComposerReviewer,
  type ProviderLedgerSummary,
  type ReasoningEffort,
  type Session,
  type SessionEvent,
  type SessionGoal,
  type SessionPlan,
  type SessionPlanItemStatus,
  type SessionUsageTotals,
  type SettingsSectionId,
  type SideChatMessage,
  type SideChatState,
  type SourceControlState,
  type SystemAccessScope,
  type SystemAccessScopeId,
  type TaskDefinition,
  type TerminalPane,
  type TerminalTemplate,
  type TestTreeItem,
  type UpdateState,
  type UsageSafetySnapshot,
  type WorkbenchAction,
  type WorkbenchPaneTab,
  type WorkbenchState,
  type WorkspaceChangedEvent,
  type WorkspaceContextSnapshot,
  type WorkspaceFile,
  type WorkspaceFileContent,
  type WorkspaceFileStat,
  type WorkspaceLayoutId,
  type WorkspacePreparationProgress,
  type WorkspacePreparationSnapshot,
  type WorkspaceSearchQuery,
  type WorkspaceSearchResult,
} from "@gyro-dev/ui";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import "@xterm/xterm/css/xterm.css";
import {
  Suspense,
  lazy,
  startTransition,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type DragEvent as ReactDragEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  chatPaneEnvironmentControls,
  useChatEnvironmentVisibility,
  useSoloChatEnvironmentControls,
} from "./chat-environment-rail";
import {
  deriveLatestMenuBarOutcome,
  deriveMenuBarSnapshot,
} from "./menu-bar-state";
import {
  applyProviderChatStreamDeltas,
  applyProviderChatStreamPresentation,
  limitOptimisticSessionEvents,
  limitSessionEventsForUi,
  MAX_CHAT_EVENT_RENDER_COUNT,
  mergePersistedAndOptimisticEvents,
  mergeProviderResponseEvents,
  preserveDeliveredResponses,
  resetStreamingAssistantForRetry,
  settleOpenProviderActivitiesForTurn,
  type ProviderStreamOrderState,
} from "./provider-stream-events";
import { useUnreadCompletedChats } from "./unread-completed-chats";
import { useGyroUpdater } from "./update-controller";
import { useWorkspaceExplorerFiles } from "./workspace-explorer";
import { normalizeThemePreferences } from "@gyro-dev/ui/theme";
import { runWorkspaceSearchRoots } from "./workspace-search-run";

// GitHub setup polls its terminal for up to 15 minutes: long enough for a
// browser sign-in or a Homebrew install, short enough not to leak forever.
const GITHUB_SETUP_POLL_MS = 1000;
const GITHUB_SETUP_POLL_ATTEMPTS = 900;

const SourceControlDiffEditor = lazy(
  () => import("./source-control-diff-editor"),
);

/** Keep a full branch catalog. A head-only read fills a folder that has none. */
function mergeProjectFolderHeads(
  current: ReadonlyMap<string, GitBranchCatalog>,
  folders: GitProjectBranchHeads["folders"],
): ReadonlyMap<string, GitBranchCatalog> {
  let next: Map<string, GitBranchCatalog> | undefined;
  for (const head of folders) {
    const key = normalizeProjectPath(head.path);
    if (!key) continue;
    const previous = (next ?? current).get(key);
    const currentBranch = head.current ?? undefined;
    const worktrees = head.worktrees ?? [];
    if (previous?.tips) {
      const sameBranch = (previous.current ?? undefined) === currentBranch;
      const previousTrees = previous.worktrees ?? [];
      const sameTrees =
        previousTrees.length === worktrees.length &&
        previousTrees.every(
          (tree, index) =>
            tree.branch === worktrees[index]?.branch &&
            tree.path === worktrees[index]?.path,
        );
      if (sameBranch && sameTrees) continue;
      next ??= new Map(current);
      next.set(key, {
        ...previous,
        available: head.available || previous.available,
        current: currentBranch ?? previous.current,
        worktrees,
      });
      continue;
    }
    const previousTrees = previous?.worktrees ?? [];
    const sameTrees =
      previousTrees.length === worktrees.length &&
      previousTrees.every(
        (tree, index) =>
          tree.branch === worktrees[index]?.branch &&
          tree.path === worktrees[index]?.path,
      );
    if (
      previous &&
      !previous.tips &&
      previous.available === head.available &&
      (previous.current ?? undefined) === currentBranch &&
      sameTrees
    ) {
      continue;
    }
    next ??= new Map(current);
    next.set(key, {
      available: head.available,
      branches: currentBranch ? [currentBranch] : [],
      current: currentBranch,
      error: head.error ?? undefined,
      readState: head.readState,
      worktrees,
    });
  }
  if (!next) return current;
  const keep = new Set(folders.map((folder) => normalizeProjectPath(folder.path)));
  for (const key of [...next.keys()]) {
    if (next.size <= 24) break;
    if (!keep.has(key)) next.delete(key);
  }
  return next;
}

export function App() {
  useEffect(observeMacResources, []);
  const remoteSlots = useRemoteWorkspaceSlots();
  const remoteWorkspaceVisible = useRef(false);
  remoteWorkspaceVisible.current = Boolean(remoteSlots.content);
  const [workbench, dispatchWorkbench] = useMeasuredWorkbenchReducer(
    loadInitialWorkbenchState,
  );
  const continueCloudChatRef = useRef<(context: string) => Promise<boolean>>();
  const cloudConnection = useCloudConnection(
    workbench.preferences,
    (settings) => {
      if (["system", "light", "dark"].includes(String(settings.theme)))
        dispatchWorkbench({
          type: "set-theme",
          theme: settings.theme as "system" | "light" | "dark",
        });
      if (settings.density === "compact" || settings.density === "comfortable" || settings.density === "spacious")
        dispatchWorkbench({
          type: "set-density",
          density: settings.density,
        });
      const themePatch = Object.fromEntries(Object.entries(normalizeThemePreferences(settings))
        .filter(([, value]) => value !== undefined));
      if (Object.keys(themePatch).length) {
        dispatchWorkbench({ type: "set-settings-preferences", patch: themePatch });
      }
      if (
        ["small", "default", "large"].includes(String(settings.interfaceSize))
      )
        dispatchWorkbench({
          type: "set-interface-size",
          interfaceSize: settings.interfaceSize as
            "small" | "default" | "large",
        });
      if (
        ["slower", "default", "faster"].includes(String(settings.motionSpeed))
      )
        dispatchWorkbench({
          type: "set-motion-speed",
          motionSpeed: settings.motionSpeed as "slower" | "default" | "faster",
        });
    },
    async (context) => {
      if (!continueCloudChatRef.current)
        throw new Error("The local chat workspace is still loading.");
      return continueCloudChatRef.current(context);
    },
  );
  const { appearanceSaveStatus, onAppearancePersisted: reportAppearancePersisted, retryAppearanceSave } =
    useAppearanceSaveFeedback(workbench.preferences);
  const [workbenchSaveError, setWorkbenchSaveError] = useState(false);
  const onAppearancePersisted = useCallback((preferences: WorkbenchState["preferences"], saved: boolean) => {
    reportAppearancePersisted(preferences, saved);
    setWorkbenchSaveError(!saved);
  }, [reportAppearancePersisted]);
  const { resolvedTheme, reduceMotion, appearance } = useWorkbenchAppearance(
    workbench.preferences,
  );
  const [sessions, setSessions] = useState<Session[]>([]);
  // Session persistence and title updates must not interrupt live tool events.
  const sessionsRef = useRef(sessions);
  const sessionsLoadedRef = useRef(false);
  const sessionListReadRef = useRef<Map<string, Session>>();
  sessionsRef.current = sessions;
  const [activeSessionId, setActiveSessionId] = useState<string>();
  const reportHostFocus = remoteSlots.focusSession;
  const showingRemote = Boolean(remoteSlots.content);
  useEffect(() => {
    if (!showingRemote) reportHostFocus?.(activeSessionId);
  }, [activeSessionId, showingRemote, reportHostFocus]);
  const activeSessionIdRef = useRef(activeSessionId);
  activeSessionIdRef.current = activeSessionId;
  // Read inside capability listeners, which must not resubscribe whenever the
  // user changes surface or follow preference.
  const modelFollowRef = useRef(workbench.preferences.modelFollow);
  modelFollowRef.current = workbench.preferences.modelFollow;
  // Assigned once the workspace handlers exist, further down this component.
  const openWorkspaceFolderRef = useRef<(path: string) => Promise<void>>();
  const activeWorkspaceLayoutRef = useRef(workbench.activeWorkspaceLayout);
  activeWorkspaceLayoutRef.current = workbench.activeWorkspaceLayout;
  const [sessionEventsById, setSessionEventsById] = useState<
    Record<string, SessionEvent[]>
  >({});
  const {
    eventsBySession: sessionContextEventsById,
    replace: replaceSessionContextEvents,
    forget: forgetSessionContextEvents,
    forgetMany: forgetManySessionContextEvents,
  } = useSessionContextEvents();
  const [capabilityRunsBySessionId, setCapabilityRunsBySessionId] = useState<
    Record<string, Record<string, CapabilityActivity>>
  >({});
  const [capabilityPoliciesByProject, setCapabilityPoliciesByProject] =
    useState<Record<string, ProjectCapabilityPolicy>>({});
  const [browserResourcesBySessionId, setBrowserResourcesBySessionId] =
    useState<Record<string, ChatBrowserResource>>({});
  const [capabilityResourceDataByCallId, setCapabilityResourceDataByCallId] =
    useState<Record<string, ChatResourcePayload>>({});
  const [chatGrid, reduceChatGrid] = useReducer(
    chatGridReducer,
    undefined,
    loadChatGridState,
  );
  const chatGridRef = useRef(chatGrid);
  chatGridRef.current = chatGrid;
  // Keep acceptance and queued layout updates on the same state, including
  // multiple drops dispatched before React commits another render.
  const dispatchChatGrid = useCallback(
    (action: Parameters<typeof chatGridReducer>[1]) => {
      const current = chatGridRef.current;
      const next = chatGridReducer(current, action);
      if (next === current) return false;
      chatGridRef.current = next;
      reduceChatGrid(action);
      return true;
    },
    [],
  );
  const events = activeSessionId
    ? (sessionEventsById[activeSessionId] ?? [])
    : [];
  const limitEventsForSession = useCallback(
    (_sessionId: string, events: SessionEvent[]) => events,
    [],
  );
  const setEventsForSession = useCallback(
    (
      sessionId: string,
      value: SessionEvent[] | ((current: SessionEvent[]) => SessionEvent[]),
    ) => {
      setSessionEventsById((current) => {
        const previous = current[sessionId] ?? [];
        const resolved = typeof value === "function" ? value(previous) : value;
        const next = limitEventsForSession(sessionId, resolved);
        return previous === next ? current : { ...current, [sessionId]: next };
      });
    },
    [limitEventsForSession],
  );
  const setEvents = useCallback(
    (value: SessionEvent[] | ((current: SessionEvent[]) => SessionEvent[])) => {
      const sessionId = activeSessionIdRef.current;
      if (sessionId) setEventsForSession(sessionId, value);
    },
    [setEventsForSession],
  );
  const eventsRef = useRef<SessionEvent[]>([]);
  const sessionEventsByIdRef = useRef(sessionEventsById);
  sessionEventsByIdRef.current = sessionEventsById;
  const optimisticEventsRef = useRef(new Map<string, SessionEvent[]>());
  const [workspacePath, setWorkspacePath] = useState<string | undefined>(
    loadInitialWorkspacePath,
  );
  const [branchCatalogs, setBranchCatalogs] = useState<ReadonlyMap<string, GitBranchCatalog>>(
    () => new Map(),
  );
  const [projectBranchHeads, setProjectBranchHeads] = useState<GitProjectBranchHeads>();
  const setBranchCatalog = useCallback((root: string, catalog: GitBranchCatalog) => {
    setBranchCatalogs((current) => {
      const key = normalizeProjectPath(root);
      const previous = current.get(key);
      if (previous?.checkedAt && catalog.checkedAt &&
          Date.parse(previous.checkedAt) > Date.parse(catalog.checkedAt)) return current;
      const next = new Map(current);
      next.delete(key);
      next.set(key, catalog);
      if (next.size > 24) {
        const oldest = next.keys().next().value;
        if (oldest !== undefined) next.delete(oldest);
      }
      return next;
    });
  }, []);
  const [isBranchLoading, setIsBranchLoading] = useState(false);
  /** A push or pull is in flight, so the sync control stays a single press. */
  const [sourceControlSyncing, setSourceControlSyncing] = useState(false);
  const [files, setWorkspaceFiles] = useState<WorkspaceFile[]>([]);
  const workspaceFilesVersionRef = useRef(0);
  const setFiles = useCallback((update: React.SetStateAction<WorkspaceFile[]>) => {
    workspaceFilesVersionRef.current += 1;
    setWorkspaceFiles(update);
  }, []);
  const [selectedEditorPath, setSelectedFile] = useState<string>();
  const selectedFile = artifactsTabWorkspace(selectedEditorPath) ? undefined : selectedEditorPath;
  const fileTabs = useMemo(
    () => workbench.ide.tabs.filter((tab) => !artifactsTabWorkspace(tab.path)),
    [workbench.ide.tabs],
  );
  const paletteFilePaths = useMemo(() => fileTabs.map((tab) => tab.path), [fileTabs]);
  const selectedFileRef = useRef(selectedFile);
  selectedFileRef.current = selectedFile;
  const editorBuffersRef = useRef(workbench.ide.buffers);
  editorBuffersRef.current = workbench.ide.buffers;
  useEditorModelLifecycle(workbench.ide);
  const navigationRequestRef = useRef(0);
  const [navigationHistory, setNavigationHistory] = useState<{
    entries: WorkspaceNavigationSource[];
    index: number;
  }>({ entries: [], index: -1 });
  const [languageOverrides, setLanguageOverrides] = useState<
    Record<string, string>
  >({});
  const [detectedDiffLanguages, setDetectedDiffLanguages] = useState<
    Record<string, string>
  >({});
  const [selectedWorkspaceRoot, setSelectedWorkspaceRoot] = useState<string>();
  const [workspaceConfigurationFile, setWorkspaceConfigurationFile] =
    useState<string>();
  const workspaceConfigurationHash = useRef<string>();
  const [editorRevealTarget, setEditorRevealTarget] =
    useState<EditorRevealTarget>();
  const [selectedFileContent, setSelectedFileContent] =
    useState<WorkspaceFileContent>();
  const [selectedFileError, setSelectedFileError] = useState("");
  const [selectedFileLoadState, setSelectedFileLoadState] = useState<
    "idle" | "loading" | "ready" | "error"
  >("idle");
  const [draftResetToken, setDraftResetToken] = useState(0);
  const [workflowExtractionRequest,setWorkflowExtractionRequest]=useState<WorkflowExtractionRequest>();
  const [artifactsSelection, setArtifactsSelection] = useState<{ sessionId: string; artifactId: string }>();
  const [workspaceReviewEntry,setWorkspaceReviewEntry]=useState<{sessionId:string;token:number;rootId?:string;scope:{kind:"uncommitted"};paths?:string[]}>();
  const [automationCreateRequestToken, setAutomationCreateRequestToken] =
    useState(0);
  const [composerDrafts, setComposerDrafts] = useState(loadChatDrafts);
  const { drafts: chatDrafts, reviewers: draftReviewers } = composerDrafts;
  const setChatDrafts = useCallback((update: React.SetStateAction<Record<string, string>>) => {
    setComposerDrafts(current => {
      const drafts = typeof update === "function" ? update(current.drafts) : update;
      if (drafts === current.drafts) return current;
      const reviewers = Object.fromEntries(Object.entries(current.reviewers).filter(
        ([key]) => key in drafts && drafts[key] === current.drafts[key],
      ));
      return { drafts, reviewers };
    });
  }, []);
  const updateComposerDraft = useCallback((key: string, text: string, reviewer?: ComposerReviewer) => {
    // The composer paints its own copy first; App's copy (persistence, other
    // panes) can follow without blocking the keystroke.
    startTransition(() => setComposerDrafts(current => {
      const reviewers = { ...current.reviewers };
      if (reviewer) reviewers[key] = reviewer;
      else delete reviewers[key];
      return { drafts: { ...current.drafts, [key]: text }, reviewers };
    }));
  }, []);
  const [chatDraftModes, setChatDraftModes] = useState<
    Record<string, ChatMode>
  >(() => loadChatDraftModes());
  const chatDraftModesRef = useRef(chatDraftModes);
  const chatCouncilPresets = useChatCouncilPresets();
  const chatDraftModeRevisionsRef = useRef<Record<string, number>>({});
  /**
   * Goal mode is a selection, not a one-shot editor: it outlives the message
   * that sets the goal, so the chip stays with the chat until removed.
   */
  const [chatDraftGoalModes, setChatDraftGoalModes] = useState<
    Record<string, boolean>
  >({});
  /** Draft key whose Goal mode should follow a newly started goal chat. */
  const goalModeCarryRef = useRef<string>();
  const draftWorkspaceModes = useRef<
    Record<string, WorkbenchState["workspaceMode"]>
  >({});
  /** Per-draft model picks so split-screen new chats don't share the global model. */
  const [chatDraftModels, setChatDraftModels] = useState<
    Record<string, SessionModelSelection>
  >({});
  const [chatAttachments, setChatAttachments] = useState<
    Record<string, ChatAttachment[]>
  >(() => loadChatAttachments());
  const chatAttachmentsRef = useRef(chatAttachments);
  chatAttachmentsRef.current = chatAttachments;
  const [chatMessageQueues, setChatMessageQueues] = useState<
    Record<string, QueuedChatMessage[]>
  >({});
  const [pendingNewChatGoal, setPendingNewChatGoal] = useState<SessionGoal>();
  const [isGoalComposerActive, setIsGoalComposerActive] = useState(false);
  const [pendingNewChatPlan, setPendingNewChatPlan] = useState<SessionPlan>({
    title: "Plan",
    items: [],
  });
  const [terminalOutput, setTerminalOutput] = useState("");
  const [terminalSourceControlByPane, setTerminalSourceControlByPane] =
    useState<Record<string, SourceControlState>>({});
  const [turnSourceControlBaselines, setTurnSourceControlBaselines] =
    useState<TurnSourceControlBaselines>({});
  const [
    terminalSourceControlLoadingPaneId,
    setTerminalSourceControlLoadingPaneId,
  ] = useState<string>();
  const [config, setConfig] = useState<GyroConfig>(loadPreviewConfig);
  const [configLoaded, setConfigLoaded] = useState(false);
  const [configError, setConfigError] = useState(false);
  const configRefreshGenerationRef = useRef(0);
  const configRef = useRef(config);
  const automaticUpdateChecks =
    configLoaded && config.automaticUpdateChecks !== false;
  const automaticUpdates =
    automaticUpdateChecks && config.automaticUpdates === true;
  const updater = useGyroUpdater({
    automaticChecks: automaticUpdateChecks,
    automaticUpdates,
  });
  const quitConfirmation = useQuitConfirmation(async () => {
    let saved;
    do {
      saved = editorBuffersRef.current;
      await persistDurableEditRecovery(saved);
    } while (saved !== editorBuffersRef.current);
    pendingWorkbenchPersistRef.current = persistableWorkbenchState(workbench);
    flushPersistedWorkbenchState(pendingWorkbenchPersistRef, onAppearancePersisted);
    await updater.installUpdateOnQuit();
  });
  const [notificationPermission, setNotificationPermission] =
    useState<NotificationPermissionState>("prompt");
  const [isTestingNotification, setIsTestingNotification] = useState(false);
  const [systemAccess, setSystemAccess] = useState<SystemAccessScope[]>(() =>
    parseSystemAccessSnapshot(
      readBoundedLocalStorage(SYSTEM_ACCESS_STATUS_STORAGE_KEY, 16_000),
    ),
  );
  const [isCheckingSystemAccess, setIsCheckingSystemAccess] = useState(false);
  const systemAccessBootstrapRef = useRef(false);
  const systemAccessCheckRef = useRef<Promise<SystemAccessScope[]> | null>(
    null,
  );
  // What each chat has spent, read from Gyro's usage ledger. Unlike the
  // provider quota windows above, this covers every provider, including the
  // ones whose CLIs report no token counts at all.
  const [sessionUsageById, setSessionUsageById] = useState<
    Record<string, SessionUsageTotals>
  >({});
  // Whether runs are held, and how close each budget is to its cap.
  const [usageSafety, setUsageSafety] = useState<UsageSafetySnapshot>();
  // Gyro's own per-provider measurements, keyed by provider. These exist for
  // every provider, unlike the reported allowance only Codex publishes.
  const [providerLedgerById, setProviderLedgerById] = useState<
    Partial<Record<ProviderId, ProviderLedgerSummary>>
  >({});
  const configSaveQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const chatSendLifecycleRef = useRef(createChatSendLifecycle());
  const firstTextTurnRef = useRef(new Map<string, string>());
  const providerStreamBatchRef = useRef(new Map<string, ProviderStreamBatch>());
  const providerStreamOrderRef = useRef<ProviderStreamOrderState>(new Map());
  const providerStreamFlushTimerRef = useRef<number>();
  const sessionEventsRequestRef = useRef<Record<string, number>>({});
  const liveCapabilityResourceIdsRef = useRef(new Set<string>());
  const pendingWorkbenchPersistRef = useRef<WorkbenchState>();
  const workbenchPersistTimerRef = useRef<number>();
  const workbenchPersistIdleRef = useRef<number>();
  const selectedTerminalPaneIdRef = useRef(workbench.selectedTerminalPaneId);
  const terminalPanesRef = useRef(workbench.terminalPanes);
  const terminalOutputRevisionRef = useRef<Record<string, number>>({});
  // Each native write runs on its own worker, so two in flight can swap
  // keystrokes. Send one at a time per pane; typing meanwhile is coalesced.
  const terminalInputQueueRef = useRef(new Map<string, string>());
  const terminalReadInFlightRef = useRef(new Set<string>());
  const terminalReadQueuedRef = useRef(new Set<string>());
  const terminalSourceControlRequestRef = useRef<Record<string, number>>({});
  const branchCatalogRequestsRef = useRef(new Map<string, symbol>());
  const branchLoadingRequestRef = useRef<symbol>();
  // Source Control shows the status of the root the workspace surface asked for
  // last. A read that finishes after the user moved on must not publish, while a
  // read for the root still on screen always must: a dropped result used to
  // leave the panel on a stale change list with nothing left to correct it.
  const ideSourceControlRootRef = useRef<string | undefined>(undefined);
  const ideSourceControlInFlightRef = useRef(new Set<string>());
  const ideSourceControlQueuedRef = useRef(new Set<string>());
  const ideSourceControlPromiseRef = useRef(new Map<string, Promise<void>>());
  const ideServicesRequestRef = useRef(0);
  const workspaceSearchRequestRef = useRef(0);
  const workspaceTreeRequestRef = useRef(0);
  const [activeProfileId, setActiveProfileId] = useState("shell");
  const [isLaunchingCliPreset, setIsLaunchingCliPreset] = useState(false);
  const [pinnedSessionIds, setPinnedSessionIds] =
    useState<string[]>(loadPinnedSessionIds);
  const [removedProjectPaths, setRemovedProjectPaths] = useState<string[]>(
    loadRemovedProjectPaths,
  );
  const [recentProjectPaths, setRecentProjectPaths] = useState<string[]>(
    loadRecentProjectPaths,
  );
  const [projectRemoveCandidate, setProjectRemoveCandidate] =
    useState<SavedProject>();
  const [sendingSessionIds, setSendingSessionIds] = useState<string[]>([]);
  const [stoppingSessionIds, setStoppingSessionIds] = useState<string[]>([]);
  const automaticBackup = useAutomaticChatBackup(
    cloudConnection.snapshot,
    cloudConnection.actions,
    sendingSessionIds,
    (id) =>
      !workbench.preferences.sideChatSessionIds.includes(id) &&
      sessionsRef.current.some(
        (session) => session.id === id && !session.parentSessionId,
      ),
  );
  const sendingSessionIdsRef = useRef(new Set<string>());
  const approvalCountsBySessionId = useMemo(
    () => sessionApprovalCounts(sessions, sessionEventsById),
    [sessions, sessionEventsById],
  );
  const [resolvedQuestionIdsBySessionId, setResolvedQuestionIdsBySessionId] =
    useState<Record<string, string>>({});
  const questionStateForSession = (sessionId?: string) =>
    sessionId
      ? {
          resolvedId: resolvedQuestionIdsBySessionId[sessionId],
          onResolve: (questionId: string) =>
            setResolvedQuestionIdsBySessionId((current) =>
              current[sessionId] === questionId
                ? current
                : { ...current, [sessionId]: questionId },
            ),
        }
      : undefined;
  // Skipping a question card clears its sidebar badge as well.
  const questionDismissals = useSyncExternalStore(
    subscribeChatQuestionDismissals,
    chatQuestionDismissalVersion,
    () => 0,
  );
  const questionCountsBySessionId = useMemo(
    () =>
      sessionQuestionCounts(
        sessions,
        sessionEventsById,
        sendingSessionIds,
        resolvedQuestionIdsBySessionId,
      ),
    [
      sessions,
      sessionEventsById,
      sendingSessionIds,
      resolvedQuestionIdsBySessionId,
      questionDismissals,
    ],
  );
  const queuedDeliveryNotBeforeRef = useRef(new Map<string, number>());
  const {
    unreadCompletedSessionIds,
    acknowledgeFinishedChat: acknowledgeUnreadCompletedChat,
    markUnreadCompletedChatIfNeeded,
    forgetUnreadCompletedChat,
    clearUnreadCompletedChat,
  } = useUnreadCompletedChats(sessionEventsById);
  const [menuBarOutcome, setMenuBarOutcome] = useState<MenuBarOutcome>();
  const [finishedMenuBarOutcomes, setFinishedMenuBarOutcomes] = useState<
    MenuBarOutcome[]
  >([]);
  const menuBarOutcomeInitializedRef = useRef(false);
  const latestMenuBarOutcomeIdRef = useRef<string>();
  const queuedChatDispatchesRef = useRef(new Set<string>());
  const stoppedChatSessionsRef = useRef(new Set<string>());
  const steeringChatSessionsRef = useRef(new Set<string>());
  const pendingSteerStopsRef = useRef(new Set<string>());
  const queuedChatDispatchMessageIdsRef = useRef(new Map<string, string>());
  const persistedChatTurnIdsRef = useRef(new Set<string>());
  const [queueRetryTick, setQueueRetryTick] = useState(0);
  const retryProviderStatusRef = useRef<(event: SessionEvent) => void>(
    () => {},
  );
  const retryDispatchRef = useRef(createChatRetryDispatcher());
  useEffect(() => () => retryDispatchRef.current.cancelAll(), []);
  const chatAutoRetry = useChatAutoRetry({
    // Native workers own recovery, including pre-output failures. A browser
    // timer must never turn a terminal failure into a fresh backend budget.
    enabled: false,
    eventsBySessionId: sessionEventsById,
    sendingSessionIds,
    queueVersion: chatMessageQueues,
    pauseVersion: queueRetryTick,
    blockedSessionIds: () =>
      new Set([
        ...sendingSessionIdsRef.current,
        ...stoppedChatSessionsRef.current,
        ...queuedChatDispatchesRef.current,
      ]),
    onRetry: (event) => retryProviderStatusRef.current(event),
  });
  const pendingPaneSendRef = useRef<{
    paneId: string;
    message: string;
    context?: ChatTurnContextSnapshot;
  }>();
  // A decision option chosen on the Artifacts page waits for its chat to be
  // active, so the turn carries that chat's goal, plan and model.
  const pendingArtifactSendRef = useRef<{ sessionId: string; message: string }>();
  // The companion dock: one strip of tool tabs per chat pane, following
  // whichever pane has focus. The solo chat surfaces (workspace AI view, empty
  // grid, onboarding) all share one pane key, since only one of them is ever on
  // screen at a time.
  // Plan is not a companion tab — it still takes a pane's rail on its own, so
  // each pane keeps its own toggle alongside the dock.
  const [paneLegacyPanelByPaneId, setPaneLegacyPanelByPaneId] = useState<
    Record<string, ChatSidePanelId | undefined>
  >({});
  const paneEnvironment = useChatEnvironmentVisibility();
  const clearPaneLegacyPanel = useCallback((paneId: string) => {
    setPaneLegacyPanelByPaneId((current) => ({
      ...current,
      [paneId]: undefined,
    }));
  }, []);
  const [companion, dispatchCompanion] = useReducer(
    chatCompanionReducer,
    {
      browserWidth: workbench.preferences.browserCompanionWidth,
      toolWidth: workbench.preferences.chatCompanionWidth,
      panelWidth: workbench.preferences.chatPanelWidth,
    },
    (widths) => ({
      ...createInitialChatCompanionState(
        widths.toolWidth,
        widths.browserWidth,
        widths.panelWidth,
      ),
      focusedPaneId: SOLO_CHAT_PANE_ID,
      panes: restoreCompanionPanes(
        readBoundedLocalStorage("gyro.companion-layout.v1", 100_000),
      ),
    }),
  );
  useEffect(() => {
    safeSetLocalStorage(
      "gyro.companion-layout.v1",
      JSON.stringify(restoreCompanionPanes(JSON.stringify(companion.panes))),
    );
  }, [companion.panes]);
  const [pullRequestDraft, setPullRequestDraft] = useState<PullRequestDraft>();
  const pullRequestResolver =
    useRef<(draft: PullRequestDraft | undefined) => void>();
  const requestPullRequest = useCallback(
    (draft: PullRequestDraft) =>
      new Promise<PullRequestDraft | undefined>((resolve) => {
        pullRequestResolver.current = resolve;
        setPullRequestDraft(draft);
      }),
    [],
  );
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);
  const [serverRunsWorkspace, setServerRunsWorkspace] = useState<string>();
  const [commandPaletteQuery, setCommandPaletteQuery] = useState("");
  const [commandPaletteMode, setCommandPaletteMode] = useState<
    "commands" | "files" | "global"
  >("global");
  const [workspacePreparation, setWorkspacePreparation] =
    useState<WorkspacePreparationProgress>();
  const [watchedWorkspaceRoots, setWatchedWorkspaceRoots] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const refreshEditorFilesRef = useRef<((root: string, paths?: readonly string[]) => void) | undefined>();
  const workspacePreparationRunRef = useRef("");
  const workspacePreparationPathRef = useRef("");
  const openGlobalSearch = useCallback(
    (mode: "commands" | "files" | "global" = "global", query = "") => {
      setCommandPaletteMode(mode);
      setCommandPaletteQuery(query);
      setIsCommandPaletteOpen(true);
    },
    [],
  );
  const closeGlobalSearch = useCallback(() => {
    setIsCommandPaletteOpen(false);
    setCommandPaletteQuery("");
  }, []);
  const [planEditorRequest, setPlanEditorRequest] = useState<{
    kind: "goal" | "item";
    token: number;
  }>();
  const planEditorRequestTokenRef = useRef(0);
  const [modelStandardPrompt, setModelStandardPrompt] =
    useState<ModelStandardPrompt>();
  const [pendingModelDefaultCandidate, setPendingModelDefaultCandidate] =
    useState<{ providerId: ProviderId; modelId: string }>();
  const [isModelDefaultSaving, setIsModelDefaultSaving] = useState(false);
  const [modelDefaultSaveError, setModelDefaultSaveError] = useState<string>();
  const modelDefaultSavingRef = useRef(false);
  const modelSuggestionShownRef = useRef(false);
  const modelSuggestionStateRef = useRef<ModelDefaultSuggestionState>();
  if (!modelSuggestionStateRef.current) {
    modelSuggestionStateRef.current = loadModelDefaultSuggestionState();
  }
  const saveModelSuggestionState = useCallback(
    (next: ModelDefaultSuggestionState) => {
      modelSuggestionStateRef.current = next;
      safeSetLocalStorage(
        MODEL_DEFAULT_SUGGESTION_STORAGE_KEY,
        JSON.stringify(next),
      );
    },
    [],
  );
  const clearModelDefaultSuggestion = useCallback(() => {
    setPendingModelDefaultCandidate(undefined);
    setModelStandardPrompt(undefined);
    setModelDefaultSaveError(undefined);
  }, []);

  const [terminalTerminateCandidate, setTerminalTerminateCandidate] =
    useState<TerminalPane>();
  const [chatCloseCandidate, setChatCloseCandidate] = useState<{
    paneId: string;
    sessionId?: string;
    workspacePath?: string;
    label: string;
    isSending: boolean;
    hasModelTerminal: boolean;
  }>();
  const [hasMoreBeforeBySession, setHasMoreBeforeBySession] = useState<
    Record<string, boolean>
  >({});
  const [loadingEarlierSessionIds, setLoadingEarlierSessionIds] = useState<
    string[]
  >([]);
  const completeHistorySessionsRef = useRef(new Set<string>());
  const historyRevisionsRef = useRef<Record<string, string | undefined>>({});
  const toolPanelHeight = workbench.preferences.workspacePanelHeight;
  const [isStartingFirstTurn, setIsStartingFirstTurn] = useState(false);
  // Chat UI paints immediately; non-essential actions stay gated until the
  // native shell finishes warm-up (paths, config, session store).
  const [isShellOptimizing, setIsShellOptimizing] = useState(() =>
    isTauriRuntime(),
  );
  const { refresh: refreshModelContexts, observe: observeModelContext } = useLiveModelContext(
    config,
    setConfig,
    isShellOptimizing,
  );
  const refreshGoogleModels = useGoogleModels(
    config,
    setConfig,
    isShellOptimizing,
  );
  const suppressSessionAutoSelectRef = useRef(true);
  // Sessions whose chat pane the user closed.
  //
  // Closing a pane is otherwise undone the moment anything makes that session
  // active again: the pane-sync effect below treats "the active session has a
  // pane" as an invariant and re-creates one, which is why a closed chat
  // disappears and then reappears on its own. A session leaves this set as soon
  // as a pane for it exists again, so the mark never outlives the next
  // deliberate open.
  const closedChatPaneSessionsRef = useRef(new Set<string>());
  const ingestedSessionEventIds = useRef(new Set<string>());
  const refreshedFileActivityKeysRef = useRef(new Set<string>());
  const lastNonSettingsDestinationRef = useRef<AppDestination>("workspace");
  const initialTerminalRestoreModeRef = useRef(workbench.workspaceMode);
  // Providers that rejected the sign-in Gyro sent with, mirrored into a ref so
  // the stream and health callbacks read the live set without re-subscribing.
  // The writers below update it eagerly: a sign-in and the health check that
  // follows it happen inside one callback, before any re-render.
  const providerSignInRejectionsRef = useRef<Record<string, string>>({});
  providerSignInRejectionsRef.current = Object.fromEntries(
    workbench.providerStatuses.flatMap((status) =>
      status.signInRejectedAt ? [[status.id, status.signInRejectedAt]] : [],
    ),
  );
  const recordProviderSignInRejection = useCallback((providerId: string) => {
    providerSignInRejectionsRef.current = {
      ...providerSignInRejectionsRef.current,
      [providerId]: new Date().toISOString(),
    };
    dispatchWorkbench({
      type: "record-provider-sign-in-rejection",
      providerId,
    });
  }, []);
  const clearProviderSignInRejection = useCallback((providerId: string) => {
    if (!providerSignInRejectionsRef.current[providerId]) {
      return;
    }
    const { [providerId]: _cleared, ...remaining } =
      providerSignInRejectionsRef.current;
    providerSignInRejectionsRef.current = remaining;
    dispatchWorkbench({ type: "clear-provider-sign-in-rejection", providerId });
  }, []);

  const activeDestination = workbench.activeDestination;
  const activeWorkspaceLayout = workbench.activeWorkspaceLayout;
  const selectedUsageProviderId = useMemo(() => {
    const providers = providersForConfig(config);
    return (
      workbench.preferences.usageProviderId ??
      providers.find((provider) => provider.authStatus === "connected")?.id ??
      providers[0]?.id
    );
  }, [config, workbench.preferences.usageProviderId]);
  const backgroundUsageProviderIds = useMemo(
    () =>
      providersForConfig(config)
        .filter(
          (provider) =>
            provider.authStatus === "connected" &&
            providerSupportsUsage(provider.id),
        )
        .map((provider) => provider.id),
    [config],
  );
  // The ledger is local, so every connected provider has spend to read —
  // including the ones with no plan-window API to poll.
  const backgroundLedgerProviderIds = useMemo(
    () =>
      providersForConfig(config)
        .filter((provider) => provider.authStatus === "connected")
        .map((provider) => provider.id),
    [config],
  );
  // Plan is not a companion tab: it still takes the rail on its own, and takes
  // precedence while open so the toggle that opened it has a visible effect.
  // Closing it hands the rail back to the dock, and the dock's absence hands it
  // back to the Environment.
  const legacyRailPanel: ChatSidePanelId | undefined =
    workbench.preferences.activeChatPanel &&
    workbench.preferences.activeChatPanel !== "environment" &&
    !isChatCompanionTabId(workbench.preferences.activeChatPanel)
      ? workbench.preferences.activeChatPanel
      : undefined;
  const soloCompanionPanel = activeChatCompanionPanel(
    companion,
    SOLO_CHAT_PANE_ID,
  );
  const activeChatPanel: ChatSidePanelId | undefined = resolveChatRailPanel({
    companionPanel: soloCompanionPanel,
    // A solo chat is never tiled, so the Environment is on unless withdrawn.
    isEnvironmentVisible: workbench.preferences.chatEnvironmentRailOpen,
    legacyPanel: legacyRailPanel,
  });
  const commandProfiles = useMemo(
    () => terminalLaunchProfiles(config.commandProfiles, providersForConfig(config), workbench.providerStatuses),
    [config, workbench.providerStatuses],
  );
  const activeSession = useMemo(
    () => sessions.find((session) => session.id === activeSessionId),
    [activeSessionId, sessions],
  );
  const activeWorkspaceRoot = activeSession?.workspacePath ?? workspacePath;
  const sessionBrowserKey =
    activeSessionId ??
    (activeWorkspaceRoot ? `workbench:${activeWorkspaceRoot}` : "workbench");
  const browserPreview = {
    ...(workbench.browserPreviewsBySession?.[sessionBrowserKey] ??
      EMPTY_BROWSER_PREVIEW),
    runtime: isTauriRuntime()
      ? appPreviewClient(sessionBrowserKey, activeWorkspaceRoot ?? "")
      : undefined,
  };
  // Each render captures its browser owner, including callbacks completing after
  // a chat switch. Native events explicitly supply the originating session.
  const dispatchActiveBrowser = useCallback(
    (action: WorkbenchAction) => {
      if (
        action.type !== "browser-session" &&
        (action.type.startsWith("browser-") ||
          action.type === "set-browser-url")
      ) {
        dispatchWorkbench({
          type: "browser-session",
          sessionId: sessionBrowserKey,
          action,
        });
      } else {
        dispatchWorkbench(action);
      }
    },
    [sessionBrowserKey],
  );

  // The bottom drawer belongs to the Workspace layouts. A Chat (thread) surface
  // never draws it, so its chats must not offer the control either.
  const isBottomDrawerAvailable = workbench.activeWorkspaceLayout !== "thread";
  // Browser focus splits the code route into editor + preview rows. It has to
  // track whether the preview panel is actually rendered: leaving the pane tab
  // on "browser" after closing the panel used to keep the split, so the editor
  // stayed pinned at ~32% height with an empty gap where the preview would be.
  const isBrowserFocusLayout =
    workbench.activeWorkspaceLayout === "code" &&
    workbench.activePaneTab === "browser" &&
    workbench.isToolPanelOpen &&
    Boolean(activeWorkspaceRoot);
  const configuredWorkspaceRoots = useMemo(() => {
    // A project chat works in every project folder, whatever the folder's own
    // saved roots say. Once created, its persisted (canonical) roots win.
    const projects = workbench.preferences.projects ?? [];
    const linkedProject = projectForSession(projects, activeSession?.id);
    const gridLayout =
      chatGrid.layouts[
        chatGrid.activeProjectKey ??
          chatProjectKey(activeSession?.workspacePath ?? workspacePath)
      ];
    const focusedPane = gridLayout?.slots.find(
      (pane) => pane?.paneId === gridLayout.focusedPaneId,
    );
    const draftProjectId =
      focusedPane?.kind === "draft"
        ? projectIdFromDraftKey(focusedPane.draftKey)
        : undefined;
    const project =
      linkedProject ??
      (draftProjectId
        ? projects.find((item) => item.id === draftProjectId)
        : undefined);
    if (project && activeWorkspaceRoot) {
      const persisted = linkedProject
        ? activeSession?.workspaceIdentity?.roots.map((root) => root.path)
        : undefined;
      const projectRoots = projectSessionRoots(project, activeWorkspaceRoot);
      if (persisted?.[0] !== activeWorkspaceRoot) return projectRoots;
      // Folders added to the project later join the chat; a symlinked one that
      // is already persisted under its canonical path is dropped as a duplicate.
      // shortcut: removed project folders stay in the chat, sync removals if asked.
      const have = new Set(persisted.map(normalizedWorkspaceFolderPath));
      return [
        ...persisted,
        ...projectRoots.filter(
          (root) => !have.has(normalizedWorkspaceFolderPath(root)),
        ),
      ];
    }
    const configured = workspaceFolderPaths(
      activeWorkspaceRoot,
      workbench.preferences.workspaceFolders,
      activeWorkspaceRoot
        ? workbench.preferences.projectDetails?.[activeWorkspaceRoot]
            ?.primaryFolder
        : undefined,
    );
    if (
      !activeWorkspaceRoot ||
      activeWorkspaceRoot in workbench.preferences.workspaceFolders
    ) {
      return configured;
    }
    const persisted = activeSession?.workspaceIdentity?.roots.map(
      (root) => root.path,
    );
    return persisted?.[0] === activeWorkspaceRoot ? persisted : configured;
  }, [
    activeSession?.id,
    activeSession?.workspaceIdentity,
    activeSession?.workspacePath,
    activeWorkspaceRoot,
    chatGrid,
    workspacePath,
    workbench.preferences.workspaceFolders,
    workbench.preferences.projectDetails,
    workbench.preferences.projects,
  ]);
  // Unavailable roots stay configured but leave the session, Explorer, and agent.
  const workspaceRootHealth = useWorkspaceRootHealth(
    configuredWorkspaceRoots,
    activeWorkspaceRoot,
    dispatchWorkbench,
  );
  const workspaceRoots = workspaceRootHealth.roots;
  const workspaceWatchMode = workspaceRoots.every((root) => watchedWorkspaceRoots.has(root))
    ? "event" : "polling";
  const workspaceActionRoot =
    workspaceRootForPath(workspaceRoots, selectedWorkspaceRoot) ??
    workspaceRootForPath(workspaceRoots, selectedFile) ??
    activeWorkspaceRoot;
  const composerBranchRoot = activeSession?.workspacePath ?? workspacePath;
  const refreshTreePriorityRef = useRef<() => void>();
  const priorityRoot = workspaceRootForPath(workspaceRoots, selectedFile) ??
    workspaceRootForPath(workspaceRoots, composerBranchRoot);
  useEffect(() => {
    if (macSnapshot()?.stages.includes("workspace")) refreshTreePriorityRef.current?.();
  }, [priorityRoot]);
  const readPriorityRef = useRef<string[]>([]);
  readPriorityRef.current = [
    workspaceRootForPath(workspaceRoots, selectedFile),
    workspaceRootForPath(workspaceRoots, composerBranchRoot),
  ].filter((root): root is string => Boolean(root));
  useInactiveCachePressure(workspaceRoots, setBranchCatalogs, normalizeProjectPath);
  const branchCatalog = branchCatalogs.get(normalizeProjectPath(composerBranchRoot));
  const workspaceBranchCatalog = branchCatalogs.get(normalizeProjectPath(workspaceActionRoot));
  const scopedIde = useScopedIdeState(workbench.ide, workspaceActionRoot);
  useEffect(() => {
    const identity = activeSession?.workspaceIdentity;
    const active = identity?.roots.find(
      (root) => root.id === identity.activeRootId,
    );
    if (active) setSelectedWorkspaceRoot(active.path);
  }, [activeSession?.id, activeSession?.workspaceIdentity?.activeRootId]);

  const workspaceTrusted = isWorkspaceTrusted(
    workbench.preferences.workspaceTrust,
    workspaceActionRoot,
  );
  const settingsForFolder = useMemo(() => {
    const cache = new Map<string | undefined, ReturnType<typeof resolvedWorkspaceSettings>>();
    return (root?: string) => {
      const cached = cache.get(root);
      if (cached) return cached;
      const settings = resolvedWorkspaceSettings(
        workbench.preferences.workspaceUserSettings,
        workbench.preferences.workspaceSettingsByWorkspace,
        workbench.preferences.workspaceSettingsByFolder,
        activeWorkspaceRoot,
        root,
      );
      cache.set(root, settings);
      return settings;
    };
  }, [
    activeWorkspaceRoot,
    workbench.preferences.workspaceSettingsByFolder,
    workbench.preferences.workspaceSettingsByWorkspace,
    workbench.preferences.workspaceUserSettings,
  ]);
  const settingsForEditor = useCallback((path: string) => {
    const root = workspaceRootForPath(workspaceRoots, path);
    return root ? settingsForFolder(root) : undefined;
  }, [settingsForFolder, workspaceRoots]);
  const effectiveWorkspaceSettings = settingsForFolder(workspaceActionRoot);
  const activeCapabilityPolicy =
    capabilityPoliciesByProject[
      normalizeProjectPath(activeSession?.workspacePath ?? workspacePath)
    ];
  const currentChatProjectKey =
    chatGrid.activeProjectKey ??
    chatProjectKey(activeSession?.workspacePath ?? workspacePath);
  const activeChatLayout = chatGrid.layouts[currentChatProjectKey];
  const displayedChatLayout =
    activeChatLayout ?? createChatProjectLayout(currentChatProjectKey);
  const visibleChatSessionIdsRef = useRef(new Set<string>());
  visibleChatSessionIdsRef.current = new Set(
    activeDestination === "workspace" && activeWorkspaceLayout !== "terminal-grid"
      ? [activeSessionId, ...displayedChatLayout.slots.flatMap((pane) => pane?.kind === "session" ? [pane.sessionId] : [])].filter((id): id is string => Boolean(id))
      : [],
  );
  const activeChatPane = activeChatLayout?.slots.find(
    (pane) => pane?.paneId === activeChatLayout.focusedPaneId,
  );
  // The project the chat in front belongs to: the session's own project, or
  // the project its unsent draft was typed for. New session keeps it, so a
  // chat sent to a project comes back as a project chat, not a folder chat.
  const activeChatProject = projectForChat(
    workbench.preferences.projects,
    activeSessionId,
    activeChatPane?.kind === "draft" ? activeChatPane.draftKey : undefined,
  );
  // The branch chip's +N is read here, not when the menu opens. Shell warm-up
  // used to drop that menu request, so the count waited until the branch was opened.
  const projectFolderList =
    activeChatProject && activeChatProject.folders.length > 1
      ? activeChatProject.folders
      : [];
  const projectFolderKey = projectFolderList.join("\0");
  const projectOpenPath = activeSession?.workspacePath ?? workspacePath;
  const projectCurrentKey = projectFolderList
    .map((folder) => branchCatalogs.get(normalizeProjectPath(folder))?.current ?? "")
    .join("\0");
  useEffect(() => {
    if (isShellOptimizing) return;
    if (!projectFolderKey || !isTauriRuntime()) {
      setProjectBranchHeads(undefined);
      return;
    }
    let cancelled = false;
    const folders = projectFolderKey.split("\0");
    void invoke<GitProjectBranchHeads>("git_project_folder_heads", {
      request: { folders, openPath: projectOpenPath },
    })
      .then((summary) => {
        if (cancelled) return;
        setProjectBranchHeads(summary);
        setBranchCatalogs((current) => mergeProjectFolderHeads(current, summary.folders));
      })
      .catch(() => {
        // The last heads stay. Opening the branch menu still loads a full catalog.
      });
    return () => {
      cancelled = true;
    };
  }, [isShellOptimizing, projectCurrentKey, projectFolderKey, projectOpenPath]);
  const companionFocusPaneId =
    activeChatLayout?.focusedPaneId ?? SOLO_CHAT_PANE_ID;
  // The companion Terminal is a complete terminal surface beside the chat.
  // Do not leave the workspace drawer showing the same pane when the user
  // selects it from the chat, including through a restored legacy panel.
  const openCompanionTab = useCallback(
    (tab: ChatCompanionTabId, paneId?: string) => {
      if (tab === "terminal") {
        dispatchWorkbench({ type: "close-tool-panel" });
      }
      dispatchCompanion({ type: "open-tab", tab, paneId });
    },
    [],
  );
  // The dock speaks for whichever chat pane has focus, including the solo
  // surfaces outside the grid.
  useEffect(() => {
    dispatchCompanion({ type: "focus-pane", paneId: companionFocusPaneId });
  }, [companionFocusPaneId]);
  // Model "follow" reports arrive through a long-lived listener; it reads the
  // split through this ref so a browser the model drives stays on the backend
  // instead of covering the transcript of a tiled pane.
  const isSplitChatViewRef = useRef(false);
  isSplitChatViewRef.current = isSplitChatLayout({
    occupiedPaneCount: (activeChatLayout?.slots ?? []).filter(Boolean).length,
    hasMaximizedPane: Boolean(chatGrid.maximizedPaneId),
  });
  useModelBrowserReveal({
    activeSessionId,
    dispatch: dispatchWorkbench,
    hasMaximizedPane: Boolean(chatGrid.maximizedPaneId),
    isBrowserVisible:
      activeChatPanel === "browser" ||
      activeChatCompanionPanel(companion, companionFocusPaneId) === "browser",
    isTauriRuntime: isTauriRuntime(),
    occupiedPaneCount: (activeChatLayout?.slots ?? []).filter(Boolean).length,
  });
  // Anything that still asks for a companion tool the old way — the browser
  // opening itself mid-run, a panel restored from preferences — lands here and
  // becomes a tab in the focused pane's strip.
  useEffect(() => {
    const panel = workbench.preferences.activeChatPanel;
    if (!panel || !isChatCompanionTabId(panel)) return;
    openCompanionTab(panel);
    dispatchWorkbench({ type: "set-chat-panel" });
  }, [openCompanionTab, workbench.preferences.activeChatPanel]);
  const closeLegacyRail = useCallback(() => {
    dispatchWorkbench({ type: "set-chat-panel" });
  }, []);
  const soloEnvironment = useSoloChatEnvironmentControls({
    companionPanel: soloCompanionPanel,
    dispatchCompanion,
    dispatchWorkbench,
    legacyPanel: legacyRailPanel,
    paneId: SOLO_CHAT_PANE_ID,
  });
  const setCompanionWidth = useCallback(
    (width: number, mode?: ChatCompanionWidthMode) => {
      const browser = mode === "browser";
      dispatchCompanion(
        browser
          ? { type: "resize-dock", width, mode: "browser" }
          : { type: "resize-dock", width },
      );
      dispatchWorkbench(
        browser
          ? { type: "set-browser-companion-width", width }
          : { type: "set-chat-companion-width", width },
      );
    },
    [],
  );
  // --- Transient side chats -------------------------------------------------
  // The Side chat tab runs against a session of its own so the model answers
  // with the same workspace, branch, model and permissions as the chat it sits
  // beside, and reads that chat's transcript as background. Its replies stay out
  // of that chat. The session never reaches the sidebar or history, and it is
  // deleted when the tab closes.
  const [sideChatThreads, setSideChatThreads] = useState<
    Record<
      string,
      { messages: SideChatMessage[]; isSending?: boolean; error?: string }
    >
  >({});
  // Which chat each side session last read, and when, so a resumed provider
  // thread is sent only what changed. Losing this just resends the whole chat.
  const sideChatContextReadsRef = useRef(
    new Map<string, { parentSessionId: string; at: string }>(),
  );
  const sideChatSessionIdsRef = useRef<string[]>(
    workbench.preferences.sideChatSessionIds,
  );
  sideChatSessionIdsRef.current = workbench.preferences.sideChatSessionIds;
  const deleteSideChatSession = useCallback(async (sessionId: string) => {
    if (!isTauriRuntime()) return true;
    try {
      await invoke<boolean>("delete_session", { sessionId });
      return true;
    } catch {
      // Keep the id registered and hidden. The next launch retries deletion;
      // removing it here would let a failed deletion leak into history.
      return false;
    }
  }, []);
  const retireSideChatSessions = useCallback(
    (sessionIds: string[]) => {
      for (const sessionId of [...new Set(sessionIds)]) {
        sideChatContextReadsRef.current.delete(sessionId);
        void deleteSideChatSession(sessionId).then((deleted) => {
          if (!deleted) return;
          dispatchWorkbench({
            type: "forget-side-chat-sessions",
            sessionIds: [sessionId],
          });
        });
      }
    },
    [deleteSideChatSession],
  );
  // Sweep side chats left behind by an unclean exit. Nothing is bound this
  // early, so every id still on record belongs to a process that is gone.
  const sweptSideChatsRef = useRef(false);
  useEffect(() => {
    if (sweptSideChatsRef.current) return;
    sweptSideChatsRef.current = true;
    const stale = staleSideChatSessionIds(
      workbench.preferences.sideChatSessionIds,
      companion,
    );
    if (!stale.length) return;
    retireSideChatSessions(stale);
  }, [
    companion,
    retireSideChatSessions,
    workbench.preferences.sideChatSessionIds,
  ]);
  // Closing the tab, closing the pane, or starting a fresh side chat all retire
  // the session that was bound — each one is deleted outright.
  const previousCompanionRef = useRef(companion);
  useEffect(() => {
    const discarded = discardedSideChatSessionIds(
      previousCompanionRef.current,
      companion,
    );
    previousCompanionRef.current = companion;
    if (!discarded.length) return;
    setSideChatThreads((current) => {
      const next = { ...current };
      for (const paneId of Object.keys(next)) {
        if (!chatCompanionPane(companion, paneId).sideChatSessionId) {
          delete next[paneId];
        }
      }
      return next;
    });
    retireSideChatSessions(discarded);
  }, [companion, retireSideChatSessions]);
  const chatSessionForPane = useCallback(
    (paneId: string) => {
      const pane = activeChatLayout?.slots.find(
        (slot) => slot?.paneId === paneId,
      );
      if (pane?.kind === "session") {
        return sessions.find((session) => session.id === pane.sessionId);
      }
      return activeSession;
    },
    [activeChatLayout, activeSession, sessions],
  );
  const openingSideChatsRef = useRef(new Set<string>());
  useEffect(() => {
    for (const [paneId, pane] of Object.entries(companion.panes)) {
      if (!pane.openTabs.includes("side-chat")) continue;
      if (pane.sideChatSessionId) continue;
      if (openingSideChatsRef.current.has(paneId)) continue;
      openingSideChatsRef.current.add(paneId);
      void (async () => {
        try {
          const parent = chatSessionForPane(paneId);
          const workspace = parent?.workspacePath ?? workspacePath ?? "";
          if (!isTauriRuntime()) {
            return;
          }
          const session = await invoke<Session>("create_desktop_session", {
            ...newSessionModelFromConfig(config),
            ...sessionModelSelectionFromSession(parent),
            title: "Side chat",
            workspacePath: workspace,
          });
          dispatchWorkbench({
            type: "register-side-chat-session",
            sessionId: session.id,
          });
          dispatchCompanion({
            type: "bind-side-chat",
            sessionId: session.id,
            paneId,
          });
          setSideChatThreads((current) => ({
            ...current,
            [paneId]: { messages: [] },
          }));
        } catch (error) {
          setSideChatThreads((current) => ({
            ...current,
            [paneId]: {
              messages: current[paneId]?.messages ?? [],
              error: `Side chat could not start: ${String(error)}`,
            },
          }));
        } finally {
          openingSideChatsRef.current.delete(paneId);
        }
      })();
    }
  }, [chatSessionForPane, companion.panes, config, workspacePath]);
  const sendSideChatMessage = useCallback(
    async (paneId: string, sessionId: string, message: string) => {
      const parent = chatSessionForPane(paneId);
      const sessionModel = {
        ...selectedSessionModelFromConfig(config),
        ...sessionModelSelectionFromSession(parent),
      };
      const turnId = crypto.randomUUID();
      turnTiming.beginTurnTiming(turnId);
      setSideChatThreads((current) => ({
        ...current,
        [paneId]: {
          messages: [
            ...(current[paneId]?.messages ?? []),
            { id: turnId, role: "user" as const, text: message },
          ],
          isSending: true,
        },
      }));
      const lastRead = sideChatContextReadsRef.current.get(sessionId);
      try {
        await invoke<SessionEvent>("append_user_message", {
          attachments: [],
          sessionId,
          message,
          turnId,
        });
        // Taken before the run reads the chat, so a message landing during the
        // read is sent twice at worst and never skipped.
        const contextReadAt = new Date().toISOString();
        const response =
          await turnTiming.invokeTimedProviderChat<ProviderChatResponse>(
            "run_provider_chat",
            {
              request: {
                sessionId,
                message,
                turnId,
                providerId:
                  sessionModel.providerId ?? config.selectedProviderId,
                providerLabel: sessionModel.providerLabel,
                modelId: sessionModel.modelId,
                modelLabel: sessionModel.modelLabel,
                reasoningEffort: sessionModel.reasoningEffort,
                requireCommandApproval: config.requireCommandApproval,
                requireFileEditApproval: config.requireFileEditApproval,
                fullAccess: false,
                mode: "normal",
                attachments: [],
                suggestTitle: false,
                workspacePath: parent?.workspacePath ?? workspacePath ?? "",
                sideChatContext: parent
                  ? {
                      sessionId: parent.id,
                      since:
                        lastRead?.parentSessionId === parent.id
                          ? lastRead.at
                          : undefined,
                    }
                  : undefined,
              },
            },
          );
        if (parent) {
          sideChatContextReadsRef.current.set(sessionId, {
            parentSessionId: parent.id,
            at: contextReadAt,
          });
        }
        setSideChatThreads((current) => ({
          ...current,
          [paneId]: {
            messages: [
              ...(current[paneId]?.messages ?? []),
              {
                id: response.assistantEvent.id,
                role: "assistant" as const,
                text: response.assistantEvent.message,
              },
            ],
            isSending: false,
          },
        }));
      } catch (error) {
        setSideChatThreads((current) => ({
          ...current,
          [paneId]: {
            messages: current[paneId]?.messages ?? [],
            isSending: false,
            error: String(error),
          },
        }));
      }
    },
    [chatSessionForPane, config, workspacePath],
  );
  const sideChatFor = (paneId: string): SideChatState => {
    const sessionId = chatCompanionPane(companion, paneId).sideChatSessionId;
    const thread = sideChatThreads[paneId];
    const parent = chatSessionForPane(paneId);
    const sessionModel = {
      ...selectedSessionModelFromConfig(config),
      ...sessionModelSelectionFromSession(parent),
    };
    return {
      sessionId,
      messages: thread?.messages ?? [],
      isSending: thread?.isSending,
      error: thread?.error,
      modelLabel: sessionModel.modelLabel ?? sessionModel.providerLabel,
      onStop: sessionId
        ? () => {
            void invoke("stop_provider_chat", { sessionId }).catch((error) => {
              setSideChatThreads((current) => ({
                ...current,
                [paneId]: {
                  ...current[paneId],
                  messages: current[paneId]?.messages ?? [],
                  error: String(error),
                },
              }));
            });
          }
        : undefined,
      onSend: sessionId
        ? (message: string) => {
            void sendSideChatMessage(paneId, sessionId, message);
          }
        : undefined,
    };
  };
  const selectSoloChatPanel = useCallback(
    (panel?: ChatSidePanelId) => {
      if (panel === "environment") {
        soloEnvironment.show();
        return;
      }
      if (panel && isChatCompanionTabId(panel)) {
        dispatchWorkbench({ type: "set-chat-panel" });
        openCompanionTab(panel, SOLO_CHAT_PANE_ID);
        return;
      }
      dispatchWorkbench({ type: "set-chat-panel", panel });
    },
    [openCompanionTab, soloEnvironment],
  );
  const sessionForPane = (paneId: string) => {
    const pane = displayedChatLayout.slots.find(
      (slot) => slot?.paneId === paneId,
    );
    return pane?.kind === "session" ? pane.sessionId : undefined;
  };
  const backupReviewFor = (localId?: string) => {
    const { snapshot, actions } = cloudConnection;
    if (!localId || !snapshot.billingIdentity || !actions.cloud)
      return undefined;
    return {
      localId,
      accountKey: snapshot.billingIdentity,
      uploading: automaticBackup.uploading === localId,
      request: actions.cloud.request,
      available:
        snapshot.cloudCapabilities?.backup?.allowed === true &&
        ["active", "cancellation-scheduled", "exhausted"].includes(
          snapshot.status,
        ),
    };
  };
  const companionSurfaceProps = (paneId: string) => ({
    supportsSecondOpinion: isTauriRuntime(),
    onSaveWorkflow: isTauriRuntime() && (paneId === SOLO_CHAT_PANE_ID ? activeSessionId : sessionForPane(paneId)) ? (turnId?:string)=>{setWorkflowExtractionRequest({sessionId:(paneId === SOLO_CHAT_PANE_ID ? activeSessionId : sessionForPane(paneId))!,turnId,token:Date.now()});dispatchWorkbench({type:"select-destination",destination:"automations"});} : undefined,
    codeReviewEntry: workspaceReviewEntry?.sessionId === (paneId === SOLO_CHAT_PANE_ID ? activeSessionId : sessionForPane(paneId)) ? workspaceReviewEntry : undefined,
    codeReviews: isTauriRuntime() && (paneId === SOLO_CHAT_PANE_ID ? activeSessionId : sessionForPane(paneId)) ? codeReviewClient((paneId === SOLO_CHAT_PANE_ID ? activeSessionId : sessionForPane(paneId))!) : undefined,
    projectMemory: isTauriRuntime() && (paneId === SOLO_CHAT_PANE_ID ? activeSessionId : sessionForPane(paneId)) ? projectMemoryClient((paneId === SOLO_CHAT_PANE_ID ? activeSessionId : sessionForPane(paneId))!) : undefined,
    artifactsRuntime: isTauriRuntime() ? artifactsClient : undefined,
    onOpenArtifactsPage: (artifactId?: string) => { const sid = paneId === SOLO_CHAT_PANE_ID ? activeSessionId : sessionForPane(paneId); if (sid && artifactId) setArtifactsSelection({ sessionId: sid, artifactId }); dispatchWorkbench({ type: "select-destination", destination: "artifacts" }); },
    dailyPaceWarning: workbench.preferences.dailyPaceWarning,
    providerLedgerById,
    sideChat: sideChatFor(paneId),
    subagents: subagentController.forPane(
      paneId === SOLO_CHAT_PANE_ID ? activeSessionId : sessionForPane(paneId),
      paneId,
    ),
    companionTabs: chatCompanionPane(companion, paneId).openTabs,
    companionWidth: companion.dockWidth,
    browserCompanionWidth: companion.browserDockWidth,
    onCompanionWidthChange: setCompanionWidth,
    onOpenCompanionTab: (tab: ChatCompanionTabId) => {
      closeLegacyRail();
      openCompanionTab(tab, paneId);
    },
    onCloseCompanionTab: (tab: ChatCompanionTabId) => {
      dispatchCompanion({ type: "close-tab", tab, paneId });
      if (tab === "browser") {
        closeLegacyRail();
        // Pane IDs stay stable when a draft becomes a chat or its session is
        // replaced. Resolve the current owner rather than decoding that key.
        let sessionId: string | undefined;
        if (paneId === SOLO_CHAT_PANE_ID) {
          sessionId = sessionBrowserKey;
        } else {
          const pane = displayedChatLayout.slots.find(
            (slot) => slot?.paneId === paneId,
          );
          if (pane) {
            sessionId =
              pane.kind === "session"
                ? pane.sessionId
                : pane.workspacePath
                  ? `workbench:${pane.workspacePath}`
                  : "workbench";
          }
        }
        if (!sessionId) return;
        if (isTauriRuntime()) {
          void sessionBrowserNative.close(sessionId, (error) =>
            notify("command-failed", "Could not close browser", String(error)),
          );
        }
        dispatchWorkbench({
          type: "browser-session",
          sessionId,
          action: { type: "browser-close" },
        });
      }
    },
    onCloseCompanionDock: () => {
      dispatchCompanion({ type: "close-dock", paneId });
    },
    onReopenCompanionDock: () => {
      closeLegacyRail();
      dispatchCompanion({ type: "reopen-dock", paneId });
    },
    onShowCompanionLauncher: () => {
      closeLegacyRail();
      dispatchCompanion({ type: "show-launcher", paneId });
    },
  });
  const sidebarActiveSessionId =
    activeWorkspaceLayout === "thread" && activeChatLayout?.slots.some(Boolean)
      ? activeChatPane?.kind === "session"
        ? activeChatPane.sessionId
        : undefined
      : activeSessionId;
  const persistableWorkbench = useMemo(
    () => persistableWorkbenchState(workbench),
    [
      workbench.activeDestination,
      workbench.activePaneTab,
      workbench.activeWorkspaceLayout,
      workbench.lastSessionsLayout,
      workbench.automations,
      browserPreview,
      workbench.diffReview,
      workbench.ide,
      workbench.isToolPanelOpen,
      workbench.notifications,
      workbench.onboarding,
      workbench.preferences,
      workbench.providerHandoffs,
      workbench.providerSessions,
      workbench.providerStatuses,
      workbench.selectedAutomationId,
      workbench.selectedProviderSessionId,
      workbench.selectedTaskId,
      workbench.selectedTerminalPaneId,
      workbench.tasks,
      workbench.terminalPanes,
      workbench.terminalTemplate,
      workbench.workspaceMode,
    ],
  );
  configRef.current = config;
  eventsRef.current = events;
  selectedTerminalPaneIdRef.current = workbench.selectedTerminalPaneId;
  terminalPanesRef.current = workbench.terminalPanes;
  // Plan/goal/mode can lag while idle. An in-flight turn cannot: deferred
  // events starved live status and the rail froze before the provider finished.
  const deferredEventsForPlan = useDeferredValue(events);
  const persistedSessionContext = useDerivedSessionContext(
    sessionContextEventsById,
    activeSessionId,
    deferredEventsForPlan,
  );
  const isLiveTurnStreaming = activeSessionId
    ? sendingSessionIds.includes(activeSessionId)
    : isStartingFirstTurn;
  const deferredEventsForTurn = isLiveTurnStreaming
    ? events
    : deferredEventsForPlan;
  const activeSessionPlan = activeSessionId
    ? persistedSessionContext.plan
    : pendingNewChatPlan;
  const activeSessionGoal = activeSessionId
    ? persistedSessionContext.goal
    : pendingNewChatGoal;
  const activeSessionUsage = activeSessionId
    ? sessionUsageById[activeSessionId]
    : undefined;
  // Re-read the ledger when a chat opens and after each run lands, so the cost
  // line accounts for the turn that just finished — including the Council
  // seats and synthesis a single send can fan out into.
  // Keyed on completed provider responses rather than on every event: a single
  // turn streams dozens of activity events, and re-querying the ledger for each
  // one would put a round-trip in the middle of the stream.
  const activeSessionCallCount = useMemo(
    () =>
      activeSessionId
        ? (sessionEventsById[activeSessionId] ?? []).filter(
            (event) => event.kind === "assistant-message",
          ).length
        : 0,
    [activeSessionId, sessionEventsById],
  );
  useEffect(() => {
    if (!activeSessionId) return;
    let cancelled = false;
    void (async () => {
      try {
        const totals = await invoke<SessionUsageTotals>(
          "get_session_usage_totals",
          { sessionId: activeSessionId },
        );
        if (cancelled) return;
        setSessionUsageById((current) => ({
          ...current,
          [activeSessionId]: totals,
        }));
      } catch {
        // A ledger read that fails must never disturb the chat it describes.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeSessionCallCount, activeSessionId]);
  const refreshUsageSafety = useCallback(async () => {
    try {
      setUsageSafety(
        await invoke<UsageSafetySnapshot>("get_usage_safety_snapshot"),
      );
    } catch {
      // Preview builds have no backend; the banner simply stays hidden.
    }
  }, []);
  useEffect(() => {
    void refreshUsageSafety();
  }, [activeSessionCallCount, refreshUsageSafety]);

  const activeDraftKey =
    activeChatPane?.kind === "draft"
      ? activeChatPane.draftKey
      : (activeSessionId ?? NEW_CHAT_DRAFT_KEY);
  // The chip describes the next message. Historical mode events describe
  // submitted turns and must never select a mode for an unsent draft.
  const selectedDraftMode = chatDraftModes[activeDraftKey] ?? "normal";
  // A goal outlives the message that set it: a chat with a goal starts with
  // Goal mode selected, and a dismissal stays off for that draft. The editor
  // itself also reads as selected, so opening Goal always shows the chip.
  const activeGoalMode =
    selectedDraftMode !== "plan" &&
    (isGoalComposerActive ||
      (chatDraftGoalModes[activeDraftKey] ?? Boolean(activeSessionGoal?.text)));
  const closeGoalComposer = useCallback(() => {
    setIsGoalComposerActive(false);
    // Saving or starting a goal selects Goal mode again, even if the user had
    // dismissed it earlier; the goal is what the chat is now working toward.
    // A draft has no chat key yet, so its new session picks the mode up from
    // the goal itself rather than leaving a stale entry on the draft.
    if (activeDraftKey === NEW_CHAT_DRAFT_KEY) return;
    setChatDraftGoalModes((current) => ({
      ...current,
      [activeDraftKey]: true,
    }));
  }, [activeDraftKey]);
  const dismissGoalComposer = useCallback(() => {
    setIsGoalComposerActive(false);
    setChatDraftGoalModes((current) => ({
      ...current,
      [activeDraftKey]: false,
    }));
  }, [activeDraftKey]);
  const activeChatMode = selectedDraftMode;
  const activeChatDraft = chatDrafts[activeDraftKey] ?? "";
  const activeChatAttachments = chatAttachments[activeDraftKey] ?? [];
  const activeQueuedChatMessages = activeSessionId
    ? (chatMessageQueues[activeSessionId] ?? [])
    : [];
  useEffect(() => {
    setIsGoalComposerActive(false);
    // Starting a goal creates its chat a moment later. Carry the selection
    // onto that chat so the chip never blinks off while its first events load.
    const carriedDraftKey = goalModeCarryRef.current;
    if (!activeSessionId || !carriedDraftKey) return;
    goalModeCarryRef.current = undefined;
    setChatDraftGoalModes((current) => {
      const next = { ...current, [activeSessionId]: true };
      delete next[carriedDraftKey];
      return next;
    });
  }, [activeSessionId]);
  const derivedActiveTurn = useMemo(
    () =>
      deriveActiveTurn(
        deferredEventsForTurn,
        activeSession?.title,
        activeSession?.workspacePath ?? workspacePath,
      ),
    [
      activeSession?.title,
      activeSession?.workspacePath,
      deferredEventsForTurn,
      workspacePath,
    ],
  );
  const activeSessionHasTranscriptEvents = useMemo(
    () =>
      events.some(
        (event) =>
          event.kind === "user-message" || event.kind === "assistant-message",
      ),
    [activeSessionId, events],
  );
  const visibleSessions = useMemo(() => {
    const pinned = new Set(pinnedSessionIds);
    return visibleSessionsForProjects(sessions, removedProjectPaths).sort(
      (first, second) => {
        const firstPinned = pinned.has(first.id);
        const secondPinned = pinned.has(second.id);
        if (firstPinned === secondPinned) {
          return 0;
        }
        return firstPinned ? -1 : 1;
      },
    );
  }, [pinnedSessionIds, removedProjectPaths, sessions]);
  useEffect(() => {
    if (!sessionsLoadedRef.current) return;
    const sessionById = new Map(
      sessions.map((session) => [session.id, session]),
    );
    for (const layout of Object.values(chatGrid.layouts)) {
      if (
        removedProjectPaths.some(
          (path) => chatProjectKey(path) === layout.projectKey,
        )
      ) {
        dispatchChatGrid({
          type: "clear-project-layout",
          projectKey: layout.projectKey,
        });
        continue;
      }
      for (const pane of layout.slots) {
        const session =
          pane?.kind === "session"
            ? sessionById.get(pane.sessionId)
            : undefined;
        if (
          pane?.kind === "session" &&
          (!session ||
            chatProjectKey(session.workspacePath) !== chatProjectKey(pane.workspacePath) ||
            removedProjectPaths.some((path) => chatProjectKey(path) === chatProjectKey(pane.workspacePath)))
        ) {
          dispatchChatGrid({
            type: "remove-session-pane",
            sessionId: pane.sessionId,
          });
        } else if (pane?.kind === "session") {
          // A session that is on screen is open, however it got there — a
          // sidebar click, a drop, a restored layout. Clearing the mark here
          // rather than at each of those call sites means a new way to open a
          // chat cannot forget to un-close it.
          closedChatPaneSessionsRef.current.delete(pane.sessionId);
        }
      }
    }
    for (const sessionId of [...closedChatPaneSessionsRef.current]) {
      if (!sessionById.has(sessionId)) {
        closedChatPaneSessionsRef.current.delete(sessionId);
      }
    }
    const layout = chatGrid.activeProjectKey
      ? chatGrid.layouts[chatGrid.activeProjectKey]
      : undefined;
    if (activeSessionId) {
      const requestedSession = sessionById.get(activeSessionId);
      const requestedPane = layout?.slots.find(
        (pane) =>
          pane?.kind === "session" && pane.sessionId === activeSessionId,
      );
      // Not for a chat the user just closed. This branch exists so a session
      // made active without a pane — the auto-select on startup, mainly — still
      // gets one; applied to a closed pane it just puts the window back.
      if (
        requestedSession &&
        !requestedPane &&
        !closedChatPaneSessionsRef.current.has(activeSessionId)
      ) {
        dispatchChatGrid({
          type: "select-pane",
          projectKey: chatProjectKey(requestedSession.workspacePath),
          mode: "replace",
          pane: chatPaneForSession(requestedSession),
        });
        return;
      }
    }
    const focusedPane = layout?.slots.find(
      (pane) => pane?.paneId === layout.focusedPaneId,
    );
    if (focusedPane?.kind === "session") {
      const session = sessionById.get(focusedPane.sessionId);
      if (session && activeSessionId !== session.id) {
        activeSessionIdRef.current = session.id;
        setActiveSessionId(session.id);
        setWorkspacePath(session.workspacePath);
      }
    } else if (focusedPane?.kind === "draft" && activeSessionId) {
      activeSessionIdRef.current = undefined;
      setActiveSessionId(undefined);
      setWorkspacePath(focusedPane.workspacePath);
    }
  }, [
    activeSessionId,
    chatGrid.activeProjectKey,
    chatGrid.layouts,
    removedProjectPaths,
    sessions,
  ]);
  const searchableProjects = useMemo(
    () =>
      savedProjectsFromSessions(
        sessions,
        workspacePath,
        removedProjectPaths,
        recentProjectPaths,
      ),
    [recentProjectPaths, removedProjectPaths, sessions, workspacePath],
  );
  const savedProjects = useMemo(
    () => searchableProjects.slice(0, 6),
    [searchableProjects],
  );
  const paletteWorkspacePath = activeSession?.workspacePath ?? workspacePath;
  const paletteProjects = useMemo(() => {
    const current = normalizeProjectPath(paletteWorkspacePath);
    return searchableProjects.map((project) => ({
      ...project,
      current: normalizeProjectPath(project.path) === current,
    }));
  }, [searchableProjects, paletteWorkspacePath]);

  useEffect(() => {
    if (activeDestination !== "settings") {
      lastNonSettingsDestinationRef.current = activeDestination;
    }
  }, [activeDestination]);
  useEffect(() => {
    if (!selectedEditorPath && workbench.ide.activePath) {
      setSelectedFile(workbench.ide.activePath);
    }
  }, [selectedEditorPath, workbench.ide.activePath]);
  const liveTerminalPaneIds = useMemo(
    () =>
      workbench.terminalPanes
        .filter(
          (pane) => pane.status === "running" || pane.status === "waiting" || ((pane.status === "done" || pane.status === "failed") && pane.outputComplete === false),
        )
        .map((pane) => pane.id),
    [workbench.terminalPanes],
  );
  const activeEditorBuffer = workbench.ide.activePath
    ? workbench.ide.buffers[workbench.ide.activePath]
    : undefined;
  const notify = useCallback(
    (
      kind: Parameters<typeof createNotification>[1],
      title: string,
      detail: string,
      correlationKey?: string,
    ) => {
      dispatchWorkbench({
        type: "add-notification",
        notification: {
          ...createNotification(
            // One action can raise two in the same millisecond, such as a media
            // limit and a rejected file; each must stay separately dismissible.
            `note-${crypto.randomUUID()}`,
            kind,
            title,
            detail,
          ),
          correlationKey,
        },
      });
    },
    [],
  );

  useEffect(() => {
    if (workbenchSaveError) notify("command-failed", "Settings were not saved", "Changes remain in memory. Open Settings to retry before closing Gyro.");
  }, [workbenchSaveError, notify]);

  useEffect(() => {
    for (const notification of workbench.notifications) {
      if (notification.read || !notification.correlationKey) continue;
      if ([...visibleChatSessionIdsRef.current].some((sessionId) => notification.correlationKey!.startsWith(`turn:${sessionId}:`))) {
        dispatchWorkbench({ type: "resolve-notification", correlationKey: notification.correlationKey });
      }
    }
  }, [activeDestination, activeSessionId, activeWorkspaceLayout, displayedChatLayout, workbench.notifications]);

  useEffect(() => {
    if (
      !isTauriRuntime() ||
      !activeSession ||
      !workspaceActionRoot ||
      activeSession.eventsPath.startsWith("preview://")
    )
      return;
    const identity = activeSession.workspaceIdentity;
    const sameRoots =
      identity?.roots.length === workspaceRoots.length &&
      identity.roots.every(
        (root, index) => root.path === workspaceRoots[index],
      );
    if (
      sameRoots &&
      identity?.activeRootId ===
        identity.roots.find((root) => root.path === workspaceActionRoot)?.id
    )
      return;
    const timer = window.setTimeout(() => {
      void invoke<Session>("set_session_workspace_identity", {
        request: {
          sessionId: activeSession.id,
          roots: workspaceRoots,
          activeRoot: workspaceActionRoot,
        },
      })
        .then((updated) => {
          const persistedRoots = updated.workspaceIdentity?.roots.map(
            (root) => root.path,
          );
          if (
            persistedRoots &&
            // A project chat's roots belong to the project, not the folder's config.
            !projectForSession(workbench.preferences.projects, updated.id) &&
            persistedRoots.some((path, index) => path !== workspaceRoots[index])
          ) {
            dispatchWorkbench({
              type: "canonicalize-workspace-folders",
              workspacePath: updated.workspacePath,
              replacements: Object.fromEntries(
                workspaceRoots.map((root, index) => [
                  root,
                  persistedRoots[index] ?? root,
                ]),
              ),
            });
            const active = updated.workspaceIdentity?.roots.find(
              (root) => root.id === updated.workspaceIdentity?.activeRootId,
            );
            if (active) setSelectedWorkspaceRoot(active.path);
          }
          setSessions((current) =>
            current.map((session) =>
              session.id === updated.id &&
              (session.workspaceIdentity?.revision ?? 0) <
                (updated.workspaceIdentity?.revision ?? 0)
                ? { ...session, workspaceIdentity: updated.workspaceIdentity }
                : session,
            ),
          );
        })
        .catch((error) => {
          notify(
            "command-failed",
            "Workspace roots could not be saved",
            String(error),
          );
        });
    }, 200);
    return () => window.clearTimeout(timer);
  }, [activeSession, notify, workspaceActionRoot, workspaceRoots]);

  const loadExplorerDirectory = useCallback(
    async (path: string) => {
      const root = workspaceRootForPath(workspaceRoots, path);
      if (!root) return [];
      const children = await invoke<WorkspaceFile[]>("list_workspace_tree", {
        workspacePath: path,
        depth: 1,
      });
      const relativeParent = path === root ? "" : relativeFilePath(path, root);
      return workspaceFilesForRoot(
        root,
        children.map((file) => {
          const relativePath = relativeParent
            ? `${relativeParent}/${file.path}`
            : file.path;
          return {
            ...file,
            path: relativePath,
            relativePath,
            depth: relativePath.split("/").length,
          };
        }),
      ).filter((file) => !file.isWorkspaceRoot);
    },
    [workspaceRoots],
  );
  const reportExplorerError = useCallback(
    (path: string, error: unknown) => {
      notify(
        "command-failed",
        `Could not read ${workspaceName(path)}`,
        String(error),
      );
    },
    [notify],
  );
  const { explorerFiles, onExpandedDirectoriesChange, refreshChangedDirectories } =
    useWorkspaceExplorerFiles(
      files,
      isTauriRuntime() ? loadExplorerDirectory : undefined,
      reportExplorerError,
      workspaceWatchMode,
      routineRefresh,
    );
  const visibleWorkspaceFiles = useMemo(
    () =>
      explorerFiles.filter((file) => {
        if (file.isWorkspaceRoot || !file.workspacePath) return true;
        const settings = settingsForFolder(file.workspacePath);
        return !workspacePathExcluded(
          file.relativePath ?? relativeFilePath(file.path, file.workspacePath),
          settings.filesExclude,
        );
      }),
    [
      explorerFiles,
      settingsForFolder,
    ],
  );

  const {
    refreshProviderLedger,
    setProviderBudget,
    setUsagePaused,
    resumeUsage,
  } = useUsageActions({ notify, refreshUsageSafety, setProviderLedgerById });
  const recoveryNoticeShownRef = useRef(false);
  const initialRecoveredEditorCount = useRef(
    Object.values(workbench.ide.buffers).filter(editorBufferHasUnsavedChanges).length,
  );
  useEffect(() => {
    if (recoveryNoticeShownRef.current) return;
    const recovered = initialRecoveredEditorCount.current;
    if (recovered === 0) return;
    recoveryNoticeShownRef.current = true;
    notify(
      "terminal",
      "Unsaved edits recovered",
      `${recovered} dirty buffer${recovered === 1 ? "" : "s"} restored after restart`,
    );
  }, [notify, workbench.ide.buffers]);
  useEffect(() => {
    if (
      activeDestination !== "settings" ||
      workbench.preferences.lastSettingsSection !== "general" ||
      !isTauriRuntime()
    ) {
      return undefined;
    }
    void invoke<NotificationPermissionState>("get_notification_permission")
      .then(setNotificationPermission)
      .catch(() => undefined);
  }, [activeDestination, workbench.preferences.lastSettingsSection]);
  const testSystemNotification = useCallback(async () => {
    if (isTestingNotification) return;
    setIsTestingNotification(true);
    try {
      const permission = isTauriRuntime()
        ? await invoke<NotificationPermissionState>("test_notification")
        : "granted";
      setNotificationPermission(permission);
      if (permission === "granted") {
        notify(
          "terminal",
          "Notification test sent",
          "Gyro can report automation outcomes in the background.",
        );
      } else {
        notify(
          "command-failed",
          "Notifications are blocked",
          "Enable Gyro in macOS System Settings, then test again.",
        );
      }
    } catch (error) {
      notify("command-failed", "Notification test failed", String(error));
    } finally {
      setIsTestingNotification(false);
    }
  }, [isTestingNotification, notify]);
  /**
   * Reading an undetermined scope can open a native permission sheet.
   * Only first launch or an explicit recheck requests access; Settings
   * restores the saved display snapshot without touching protected folders.
   */
  const checkSystemAccess = useCallback(() => {
    if (!isTauriRuntime()) return Promise.resolve([] as SystemAccessScope[]);
    if (systemAccessCheckRef.current) return systemAccessCheckRef.current;
    setIsCheckingSystemAccess(true);
    const pending = invoke<SystemAccessScope[]>("check_system_access")
      .then((scopes) => {
        safeSetLocalStorage(
          SYSTEM_ACCESS_STATUS_STORAGE_KEY,
          JSON.stringify(scopes),
        );
        setSystemAccess(scopes);
        return scopes;
      })
      .catch((error) => {
        notify("command-failed", "Could not check macOS access", String(error));
        return [] as SystemAccessScope[];
      })
      .finally(() => {
        systemAccessCheckRef.current = null;
        setIsCheckingSystemAccess(false);
      });
    systemAccessCheckRef.current = pending;
    return pending;
  }, [notify]);
  const openSystemAccessSettings = useCallback(
    async (scope: SystemAccessScopeId) => {
      if (!isTauriRuntime()) return;
      try {
        await invoke("open_system_access_settings", { scope });
      } catch (error) {
        notify(
          "command-failed",
          "Could not open System Settings",
          String(error),
        );
      }
    },
    [notify],
  );
  useEffect(() => {
    if (!isTauriRuntime() || systemAccessBootstrapRef.current) {
      return undefined;
    }
    systemAccessBootstrapRef.current = true;
    const alreadyPrompted =
      readBoundedLocalStorage(SYSTEM_ACCESS_PROMPTED_STORAGE_KEY, 8) === "true";
    if (alreadyPrompted) {
      dispatchWorkbench({
        type: "complete-onboarding-step",
        step: "system-access",
      });
      return undefined;
    }
    // Record the attempt before opening a native sheet, including denial,
    // interruption, or a reload while the decision is still pending.
    safeSetLocalStorage(SYSTEM_ACCESS_PROMPTED_STORAGE_KEY, "true");
    void checkSystemAccess().then((scopes) => {
      dispatchWorkbench({
        type: "complete-onboarding-step",
        step: "system-access",
      });
      const blocked = scopes.filter(
        (scope) => scope.status === "denied" && scope.canPrompt,
      );
      if (blocked.length === 0) return;
      notify(
        "command-failed",
        "macOS is blocking some folders",
        `${blocked.map((scope) => scope.label).join(", ")}. Settings > Permissions has the repair.`,
      );
    });
    return undefined;
  }, [checkSystemAccess, notify]);
  const { providerUsageByProvider, refreshProviderUsage } = useProviderUsage({
    notify,
    backgroundUsageProviderIds,
    backgroundLedgerProviderIds,
    refreshProviderLedger,
  });

  useEffect(() => {
    if (
      activeDestination !== "settings" ||
      workbench.preferences.lastSettingsSection !== "providers" ||
      !selectedUsageProviderId
    ) {
      return undefined;
    }
    void refreshProviderUsage(selectedUsageProviderId);
    void (async () => {
      try {
        const summary = await invoke<ProviderLedgerSummary>(
          "get_provider_usage_ledger",
          { providerId: selectedUsageProviderId },
        );
        setProviderLedgerById((current) => ({
          ...current,
          [selectedUsageProviderId]: summary,
        }));
      } catch {
        // The panel simply stays hidden when the ledger cannot be read.
      }
    })();
  }, [
    activeDestination,
    refreshProviderUsage,
    selectedUsageProviderId,
    workbench.preferences.lastSettingsSection,
  ]);
  const setSessionSending = useCallback(
    (sessionId: string, isSending: boolean) => {
      if (isSending) {
        sendingSessionIdsRef.current.add(sessionId);
        clearUnreadCompletedChat(sessionId);
      } else {
        if (sendingSessionIdsRef.current.has(sessionId)) {
          // A steered message was asked for now; everything else waits a beat
          // so the finished turn settles before the queue moves on.
          if (steeringChatSessionsRef.current.delete(sessionId)) {
            queuedDeliveryNotBeforeRef.current.delete(sessionId);
          } else {
            queuedDeliveryNotBeforeRef.current.set(
              sessionId,
              Date.now() + 3_000,
            );
          }
        }
        sendingSessionIdsRef.current.delete(sessionId);
        setStoppingSessionIds((current) => updateSendingSessions(current, sessionId, false));
      }
      setSendingSessionIds((current) =>
        updateSendingSessions(current, sessionId, isSending),
      );
    },
    [clearUnreadCompletedChat],
  );
  const replaceSendingSessionId = useCallback(
    (fromSessionId: string, toSessionId: string) => {
      sendingSessionIdsRef.current.delete(fromSessionId);
      sendingSessionIdsRef.current.add(toSessionId);
      setSendingSessionIds((current) => {
        const next = current.filter((id) => id !== fromSessionId);
        return next.includes(toSessionId) ? next : [...next, toSessionId];
      });
    },
    [],
  );
  const isActiveSessionSending = activeSessionId
    ? sendingSessionIds.includes(activeSessionId)
    : isStartingFirstTurn;
  const latestMenuBarOutcome = useMemo(
    () =>
      deriveLatestMenuBarOutcome(
        sessions,
        sessionEventsById,
        workbench.automations,
      ),
    [sessionEventsById, sessions, workbench.automations],
  );
  const menuBarSnapshot = useMemo<MenuBarSnapshot>(
    () =>
      deriveMenuBarSnapshot({
        automations: workbench.automations,
        finishedOutcomes: finishedMenuBarOutcomes,
        notifications: workbench.preferences.desktopNotifications,
        outcome: menuBarOutcome,
        reduceMotion,
        sendingSessionIds,
        sessionEventsById,
        sessions,
        theme: resolvedTheme,
      }),
    [
      finishedMenuBarOutcomes,
      menuBarOutcome,
      reduceMotion,
      sendingSessionIds,
      sessionEventsById,
      sessions,
      workbench.automations,
      workbench.preferences.desktopNotifications,
      resolvedTheme,
    ],
  );

  useEffect(() => {
    if (!menuBarOutcomeInitializedRef.current) {
      menuBarOutcomeInitializedRef.current = true;
      latestMenuBarOutcomeIdRef.current = latestMenuBarOutcome?.id;
      return;
    }
    if (
      !latestMenuBarOutcome ||
      latestMenuBarOutcomeIdRef.current === latestMenuBarOutcome.id
    ) {
      return;
    }
    latestMenuBarOutcomeIdRef.current = latestMenuBarOutcome.id;
    setMenuBarOutcome(
      latestMenuBarOutcome.status === "stopped"
        ? undefined
        : latestMenuBarOutcome,
    );
    if (latestMenuBarOutcome.status === "succeeded") {
      setFinishedMenuBarOutcomes((current) => [
        latestMenuBarOutcome,
        ...current.filter(
          (outcome) =>
            outcome.kind !== latestMenuBarOutcome.kind ||
            outcome.targetId !== latestMenuBarOutcome.targetId,
        ),
      ]);
      if (latestMenuBarOutcome.kind === "chat") {
        markUnreadCompletedChatIfNeeded(latestMenuBarOutcome.targetId, {
          isViewing:
            activeWorkspaceLayoutRef.current === "thread" &&
            activeSessionIdRef.current === latestMenuBarOutcome.targetId,
          outcomeId: latestMenuBarOutcome.id,
        });
      }
    }
  }, [latestMenuBarOutcome]);

  // The snapshot memo recomputes on every stream flush; only cross IPC when
  // what the menu bar shows actually changed.
  const lastMenuBarSnapshotRef = useRef("");
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const serialized = JSON.stringify(menuBarSnapshot);
    if (serialized === lastMenuBarSnapshotRef.current) return;
    lastMenuBarSnapshotRef.current = serialized;
    void invoke("set_menu_bar_snapshot", { snapshot: menuBarSnapshot }).catch(
      () => undefined,
    );
  }, [menuBarSnapshot]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    void invoke("set_menu_bar_visible", {
      visible: workbench.preferences.showMenuBarIcon,
    }).catch(() => undefined);
  }, [workbench.preferences.showMenuBarIcon]);
  const terminalPanePollKey = liveTerminalPaneIds.join("\n");
  const selectedTerminalPane = useMemo(
    () =>
      workbench.terminalPanes.find(
        (pane) => pane.id === workbench.selectedTerminalPaneId,
      ) ?? workbench.terminalPanes[0],
    [workbench.selectedTerminalPaneId, workbench.terminalPanes],
  );
  const selectedTerminalSourceControl = selectedTerminalPane
    ? terminalSourceControlByPane[selectedTerminalPane.id]
    : undefined;
  useDebouncedPersist(composerDrafts, persistChatDrafts);
  useEffect(() => {
    safeSetLocalStorage(
      CHAT_DRAFT_MODES_STORAGE_KEY,
      JSON.stringify(chatDraftModes),
    );
  }, [chatDraftModes]);
  useEffect(() => {
    safeSetLocalStorage(
      CHAT_ATTACHMENTS_STORAGE_KEY,
      JSON.stringify(withoutPendingMedia(chatAttachments)),
    );
  }, [chatAttachments]);
  useEffect(() => {
    safeSetLocalStorage(
      CHAT_GRID_STORAGE_KEY,
      JSON.stringify(persistableChatGridState(chatGrid)),
    );
  }, [chatGrid]);

  const resetChatDraft = useCallback(() => {
    const key = activeDraftKey;
    setChatDrafts((current) => ({ ...current, [key]: "" }));
    setChatAttachments((current) => ({ ...current, [key]: [] }));
    setDraftResetToken((token) => token + 1);
  }, [activeDraftKey]);

  const checkProviderReadiness = useCallback(
    (intent: "chat" | "task" | "handoff", providerId?: string) => {
      dispatchWorkbench({
        type: "set-provider-readiness",
        status: "checking",
        message: "Checking provider availability…",
        providerId,
      });

      const providerConfigs = providersForConfig(config);
      const targetProviderId = providerId ?? config.selectedProviderId;
      const enabledProviders = providerConfigs.filter((provider) =>
        targetProviderId ? provider.id === targetProviderId : provider.enabled,
      );
      const readyProvider = enabledProviders.find((provider) => {
        const health = workbench.providerStatuses.find(
          (status) => status.id === provider.id,
        );
        return (
          isProviderExecutable(provider.id) &&
          isProviderRuntimeUsable(provider, health)
        );
      });

      if (readyProvider) {
        dispatchWorkbench({
          type: "set-provider-readiness",
          status: "ready",
          message: `${readyProvider.displayName} ready for ${intent}`,
          providerId: readyProvider.id,
        });
        return true;
      }

      const targetProvider = targetProviderId
        ? providerLabelForId(
            providerConfigs,
            workbench.providerStatuses,
            targetProviderId,
          )
        : enabledProviders[0]?.displayName;
      const message =
        targetProviderId &&
        (!isProviderId(targetProviderId) ||
          !isProviderExecutable(targetProviderId))
          ? `${targetProvider ?? targetProviderId} is visible for readiness only and cannot execute ${intent} runs`
          : targetProviderId === "ollama" &&
              workbench.providerStatuses.find(
                (status) => status.id === targetProviderId,
              )?.runtimeStatus === "no-models"
            ? "Ollama is running, but no models are installed. Run `ollama pull <model>`, then check the local runtime again."
            : targetProviderId &&
                providerSignInRejectionsRef.current[targetProviderId]
              ? // Naming the rejection matters: the provider CLI still reports a
                // stored login, so "not connected" would read as a Gyro mistake.
                `${targetProvider ?? targetProviderId} rejected the sign-in Gyro sent with; sign in again to continue`
              : targetProvider
                ? `${targetProvider} is not connected yet`
                : "Enable and connect a provider before sending";

      dispatchWorkbench({
        type: "set-provider-readiness",
        status: "blocked",
        message,
        providerId: targetProviderId,
      });
      dispatchWorkbench({
        type: "select-destination",
        destination: "providers",
      });
      notify("provider", "Provider not ready", message);
      return false;
    },
    [config, notify, workbench.providerStatuses],
  );

  const persistConfig = useCallback(
    async (
      nextConfig: GyroConfig,
      options: { notifySuccess?: boolean } = {},
    ) => {
      const shouldNotifySuccess = options.notifySuccess ?? true;
      const normalizedNextConfig = withCouncilConfig(nextConfig);
      configRef.current = normalizedNextConfig;
      setConfig(normalizedNextConfig);
      safeSetLocalStorage(
        PREVIEW_CONFIG_STORAGE_KEY,
        JSON.stringify({
          ...normalizedNextConfig,
          accountSession: { signedIn: false },
        }),
      );
      if (!isTauriRuntime()) {
        if (shouldNotifySuccess) {
          notify(
            "provider",
            "Settings saved locally",
            "Preview config updated",
          );
        }
        return true;
      }
      try {
        configSaveQueueRef.current = configSaveQueueRef.current
          .catch(() => undefined)
          .then(() => invoke("save_config", { config: normalizedNextConfig }));
        await configSaveQueueRef.current;
        if (shouldNotifySuccess) {
          notify("provider", "Settings saved", "Configuration persisted");
        }
        return true;
      } catch {
        notify(
          "command-failed",
          "Settings save failed",
          "Config kept in memory",
        );
        return false;
      }
    },
    [notify],
  );

  const chatAccess = useChatAccessMode({
    configRef,
    persistConfig,
    askConfirmation,
    notify,
  });
  const configForChat = (
    session?: Session,
    chatKey = session?.id ?? activeDraftKey,
  ): GyroConfig => {
    const chatConfig = chatCouncilPresets.configWithChatCouncilPresets(
      config,
      chatKey,
    );
    return chatAccess.configWithChatAccess(chatConfig, session, chatKey);
  };

  const refreshSessions = useCallback(async () => {
    if (!isTauriRuntime()) {
      sessionsLoadedRef.current = true;
      setSessions([]);
      return;
    }
    const createdDuringRead = new Map<string, Session>();
    sessionListReadRef.current = createdDuringRead;
    try {
      const snapshot = await readChatSessionList(() =>
        invoke<Session[]>("list_sessions"),
      );
      if (sessionListReadRef.current !== createdDuringRead) return;
      const returned = new Set(snapshot.map((session) => session.id));
      const newSessions = [...createdDuringRead.values()]
        .filter((session) => !returned.has(session.id))
        .reverse();
      const nextSessions = withoutSideChatSessions(
        [...newSessions, ...snapshot],
        sideChatSessionIdsRef.current,
      );
      const nextVisibleSessions = visibleSessionsForProjects(
        nextSessions,
        removedProjectPaths,
      );
      sessionsLoadedRef.current = true;
      dispatchWorkbench({ type: "resolve-notification", correlationKey: "session-list-load" });
      setSessions(nextSessions);
      setActiveSessionId((current) => {
        if (current || suppressSessionAutoSelectRef.current) {
          return current;
        }
        // Skipping the closed ones matters as much as picking a session at all:
        // landing on one the user closed opens its pane straight back up.
        return nextVisibleSessions.find(
          (session) => !closedChatPaneSessionsRef.current.has(session.id),
        )?.id;
      });
      setWorkspacePath(
        (current) => current ?? nextVisibleSessions[0]?.workspacePath,
      );
    } catch (error) {
      if (sessionListReadRef.current !== createdDuringRead) return;
      // Failed reads must not authorize pruning restored panes from an empty list.
      notify("command-failed", "Could not load chats", String(error), "session-list-load");
    } finally {
      if (sessionListReadRef.current === createdDuringRead) {
        sessionListReadRef.current = undefined;
      }
    }
  }, [notify, removedProjectPaths]);

  const readSessionEvents = useCallback(
    async (sessionId: string, reportErrorToCaller = false) => {
      const requestId = (sessionEventsRequestRef.current[sessionId] ?? 0) + 1;
      sessionEventsRequestRef.current[sessionId] = requestId;
      // A preview chat has no persisted history yet; its id is not a UUID the
      // backend can read, so only its optimistic events exist.
      if (!isTauriRuntime() || isPreviewSessionId(sessionId)) {
        setEventsForSession(sessionId, (current) =>
          mergePersistedAndOptimisticEvents(
            current,
            optimisticEventsRef.current.get(sessionId),
          ),
        );
        return;
      }
      const initialHistory = !sessionEventsByIdRef.current[sessionId]?.length;
      if (initialHistory) completeHistorySessionsRef.current.delete(sessionId);
      let recoveringGap = false;
      try {
        type HistoryPage = {
          events: SessionEvent[];
          contextEvents: SessionEvent[];
          hasMoreBefore: boolean;
          revision?: string | null;
          unchanged?: boolean;
        };
        let page = await invoke<HistoryPage>("read_session_events", {
          sessionId,
          fullHistory: false,
          knownRevision: initialHistory
            ? undefined
            : historyRevisionsRef.current[sessionId],
        });
        if (sessionEventsRequestRef.current[sessionId] !== requestId) return;
        // Opening a chat fetches only its recent page. Older messages remain
        // available through loadEarlierEvents instead of delaying first paint.
        // On refresh, bridge a sleeping chat's gap only as far as known history.
        const knownIds = new Set(
          initialHistory
            ? []
            : (sessionEventsByIdRef.current[sessionId] ?? [])
                .filter((event) => event.kind !== "session-created")
                .map((event) => event.id),
        );
        let cursor = page.events.find(
          (event) => event.kind !== "session-created",
        );
        let overlaps = page.events.some((event) => knownIds.has(event.id));
        const cursors = new Set<string>();
        while (
          !page.unchanged &&
          knownIds.size > 0 &&
          page.hasMoreBefore &&
          !overlaps
        ) {
          recoveringGap = true;
          if (sessionEventsRequestRef.current[sessionId] !== requestId) return;
          if (!cursor || cursors.has(cursor.id))
            throw new Error("Chat history pagination made no progress");
          cursors.add(cursor.id);
          const earlier: HistoryPage = await invoke<HistoryPage>(
            "read_session_events",
            {
              sessionId,
              beforeEventId: cursor.id,
              limit: MAX_CHAT_EVENT_RENDER_COUNT,
            },
          );
          if (sessionEventsRequestRef.current[sessionId] !== requestId) return;
          const nextCursor = earlier.events.find(
            (event) => event.kind !== "session-created",
          );
          if (
            earlier.hasMoreBefore &&
            (!nextCursor || cursors.has(nextCursor.id))
          )
            throw new Error("Chat history pagination made no progress");
          overlaps = earlier.events.some((event) => knownIds.has(event.id));
          page = {
            ...page,
            events: mergeSessionHistoryPages(earlier.events, page.events),
            hasMoreBefore: earlier.hasMoreBefore,
          };
          cursor = nextCursor;
        }
        if (sessionEventsRequestRef.current[sessionId] === requestId) {
          historyRevisionsRef.current[sessionId] = page.revision ?? undefined;
          if (!page.unchanged && !page.hasMoreBefore)
            completeHistorySessionsRef.current.add(sessionId);
          // Streaming can continue during the read; use the latest buffer.
          const latestOptimisticEvents =
            optimisticEventsRef.current.get(sessionId);
          if (!page.unchanged)
            replaceSessionContextEvents(sessionId, page.contextEvents);
          const hasMoreBefore =
            !completeHistorySessionsRef.current.has(sessionId) &&
            page.hasMoreBefore;
          if (!page.unchanged)
            setHasMoreBeforeBySession((current) =>
              current[sessionId] === hasMoreBefore
                ? current
                : { ...current, [sessionId]: hasMoreBefore },
            );
          setEventsForSession(sessionId, (current) => {
            const next = preserveDeliveredResponses(
              markInactiveCapabilityResources(
                mergePersistedAndOptimisticEvents(
                  mergeSessionHistoryPages(current, page.events),
                  latestOptimisticEvents,
                ),
                liveCapabilityResourceIdsRef.current,
              ),
              current,
            );
            // Unchanged reads retain the array and avoid another chat render.
            return sameSessionEvents(current, next) ? current : next;
          });
        }
      } catch (error) {
        if (sessionEventsRequestRef.current[sessionId] === requestId) {
          const optimisticEvents = optimisticEventsRef.current.get(sessionId);
          if (optimisticEvents?.length) {
            setEventsForSession(sessionId, (current) =>
              mergePersistedAndOptimisticEvents(current, optimisticEvents),
            );
          }
          if (reportErrorToCaller) throw error;
          if (initialHistory || recoveringGap)
            notify(
              "command-failed",
              "Could not load chat history",
              String(error),
            );
        }
      }
    },
    [notify, replaceSessionContextEvents, setEventsForSession],
  );
  const refreshEvents = useCoalescedByKey(readSessionEvents);
  const openAgentPanel = useCallback(
    (paneId: string) => {
      closeLegacyRail();
      setPaneLegacyPanelByPaneId((current) => ({
        ...current,
        [paneId]: undefined,
      }));
      openCompanionTab("agents", paneId);
    },
    [closeLegacyRail, openCompanionTab],
  );

  const loadEarlierEvents = useCallback(
    async (sessionId: string) => {
      if (!isTauriRuntime() || loadingEarlierSessionIds.includes(sessionId)) {
        return;
      }
      const currentEvents = sessionEventsById[sessionId] ?? [];
      const cursor = currentEvents.find(
        (event) => event.kind !== "session-created",
      );
      if (!cursor) {
        setHasMoreBeforeBySession((current) => ({
          ...current,
          [sessionId]: false,
        }));
        return;
      }
      setLoadingEarlierSessionIds((current) =>
        current.includes(sessionId) ? current : [...current, sessionId],
      );
      try {
        const page = await invoke<{
          events: SessionEvent[];
          hasMoreBefore: boolean;
        }>("read_session_events", {
          sessionId,
          beforeEventId: cursor.id,
          limit: MAX_CHAT_EVENT_RENDER_COUNT,
        });
        if (!page.hasMoreBefore)
          completeHistorySessionsRef.current.add(sessionId);
        setHasMoreBeforeBySession((current) => ({
          ...current,
          [sessionId]: page.hasMoreBefore,
        }));
        if (page.events.length === 0) {
          return;
        }
        setEventsForSession(sessionId, (existing) => {
          const byId = new Map(existing.map((event) => [event.id, event]));
          for (const event of page.events) {
            if (!byId.has(event.id)) {
              byId.set(event.id, event);
            }
          }
          const merged = Array.from(byId.values()).sort(
            compareSessionEventsForHistory,
          );
          return limitEventsForSession(sessionId, merged);
        });
      } catch (error) {
        notify(
          "command-failed",
          "Could not load earlier messages",
          String(error),
        );
      } finally {
        setLoadingEarlierSessionIds((current) =>
          current.filter((id) => id !== sessionId),
        );
      }
    },
    [
      limitEventsForSession,
      loadingEarlierSessionIds,
      notify,
      sessionEventsById,
      setEventsForSession,
    ],
  );

  const subagentController = useSubagents({
    parentIds: [
      activeSessionId,
      ...displayedChatLayout.slots.flatMap((pane) =>
        pane?.kind === "session" ? [pane.sessionId] : [],
      ),
    ].filter((id): id is string => Boolean(id)),
    eventsBySessionId: sessionEventsById,
    readEvents: readSessionEvents,
    openPanel: openAgentPanel,
    closePanel: (paneId) =>
      dispatchCompanion({ type: "close-tab", tab: "agents", paneId }),
    hasMoreBeforeBySession,
    loadingEarlierSessionIds,
    loadEarlier: loadEarlierEvents,
  });

  useEffect(() => {
    const layout = chatGrid.activeProjectKey
      ? chatGrid.layouts[chatGrid.activeProjectKey]
      : undefined;
    for (const pane of layout?.slots ?? []) {
      if (pane?.kind === "session") void refreshEvents(pane.sessionId);
    }
  }, [chatGrid.activeProjectKey, chatGrid.layouts, refreshEvents]);

  const flushProviderStreamBatches = useCallback((onlySessionId?: string) => {
    // A tool, approval or terminal frame needs that chat's preceding text now.
    // Unrelated chats keep their coalescing window and its original deadline.
    const pending = providerStreamBatchRef.current;
    const bySession = new Map<string, ProviderStreamBatch[]>();
    for (const [key, batch] of pending) {
      const sessionId = batch.streamEvent.sessionId;
      if (onlySessionId !== undefined && sessionId !== onlySessionId) continue;
      pending.delete(key);
      const group = bySession.get(sessionId);
      if (group) group.push(batch);
      else bySession.set(sessionId, [batch]);
    }
    if (!pending.size && providerStreamFlushTimerRef.current !== undefined) {
      window.clearTimeout(providerStreamFlushTimerRef.current);
      providerStreamFlushTimerRef.current = undefined;
    }
    // Stream text must paint at the same priority as the turn itself. Wrapping
    // flushes in startTransition let concurrent work starve the live rail.
    for (const [sessionId, sessionBatches] of bySession) {
      applyProviderChatStreamDeltas(
        optimisticEventsRef,
        (value) => setEventsForSession(sessionId, value),
        sessionBatches.map((batch) => ({
          ...batch.streamEvent,
          textDelta: batch.textDelta,
        })),
      );
    }
  }, [setEventsForSession]);

  useProviderCapabilityEvents({
    flushProviderStreamBatches,
    optimisticEventsRef,
    setEventsForSession,
    setCapabilityRunsBySessionId,
    dispatchWorkbench,
    liveCapabilityResourceIdsRef,
    setCapabilityResourceDataByCallId,
    activeSessionIdRef,
    modelFollowRef,
    terminalPanesRef,
    terminalOutputRevisionRef,
    sessionsRef,
    setBrowserResourcesBySessionId,
    isSplitChatViewRef,
    setEditorRevealTarget,
    setSelectedFile,
    openWorkspaceFolderRef,
  });

  const scheduleProviderStreamFlush = useCallback(() => {
    if (providerStreamFlushTimerRef.current !== undefined) {
      return;
    }
    providerStreamFlushTimerRef.current = window.setTimeout(
      flushProviderStreamBatches,
      adaptiveRender() && outputPacer.delayed() ? 160 : PROVIDER_STREAM_FLUSH_MS,
    );
  }, [flushProviderStreamBatches]);

  const processProviderChatStreamEvent = useCallback(
    (streamEvent: ProviderChatStreamEvent) => {
      // A turn is the only place Gyro sees a credential actually used, so its
      // outcome is what provider health is worth believing. The CLI status
      // commands answer from stored credentials without checking them, and
      // trusting those alone is what let Settings report a verified sign-in
      // while every send came back rejected.
      if (
        streamEvent.phase === "failed" &&
        providerNeedsSignIn(streamEvent.recoveryKind ?? undefined)
      ) {
        recordProviderSignInRejection(streamEvent.providerId);
      }
      if (streamEvent.phase === "completed") {
        clearProviderSignInRejection(streamEvent.providerId);
        // A completed turn is stronger evidence than a CLI status probe: this
        // exact provider just authenticated and produced a response. Keep the
        // UI's readiness state in sync so an old blocked banner cannot survive
        // above a successful chat.
        if (isProviderId(streamEvent.providerId)) {
          const provider = providersForConfig(configRef.current).find(
            (item) => item.id === streamEvent.providerId,
          );
          dispatchWorkbench({
            type: "set-provider-readiness",
            status: "ready",
            message: `${provider?.displayName ?? streamEvent.providerId} ready for chat`,
            providerId: streamEvent.providerId,
          });
        }
      }
      if (
        streamEvent.phase === "started" ||
        streamEvent.phase === "completed" ||
        streamEvent.phase === "failed" ||
        streamEvent.phase === "cancelled" ||
        streamEvent.phase === "heartbeat" ||
        streamEvent.phase === "retry-wait" ||
        streamEvent.phase === "retry-started"
      ) {
        if (["completed", "cancelled", "failed"].includes(streamEvent.phase))
          firstTextTurnRef.current.delete(streamEvent.sessionId);
        flushProviderStreamBatches(streamEvent.sessionId);
        applyProviderChatStreamEvent(
          optimisticEventsRef,
          (value) => setEventsForSession(streamEvent.sessionId, value),
          streamEvent,
        );
        // All providers: a settled turn must not leave optimistic tool rows
        // stuck on "running" when the stream never sent a final activity frame.
        if (
          (streamEvent.phase === "completed" ||
            streamEvent.phase === "failed" ||
            streamEvent.phase === "cancelled") &&
          streamEvent.turnId
        ) {
          settleOpenProviderActivitiesForTurn(
            optimisticEventsRef,
            (value) => setEventsForSession(streamEvent.sessionId, value),
            streamEvent.sessionId,
            streamEvent.turnId,
          );
        }
        return;
      }
      if (
        streamEvent.phase === "context-usage" ||
        streamEvent.phase === "turn-tokens" ||
        streamEvent.phase === "activity"
      ) {
        flushProviderStreamBatches(streamEvent.sessionId);
        applyProviderChatStreamPresentation(
          optimisticEventsRef,
          (value) => setEventsForSession(streamEvent.sessionId, value),
          streamEvent,
        );
        return;
      }
      const turnId = streamEvent.turnId ?? undefined;
      const textDelta = streamEvent.textDelta ?? "";
      if (
        streamEvent.phase !== "delta" ||
        !streamEvent.sessionId ||
        !turnId ||
        textDelta === ""
      ) {
        return;
      }
      const batchKey = providerStreamBatchKey(streamEvent.sessionId, turnId);
      let existing = providerStreamBatchRef.current.get(batchKey);
      // A broker call can split text while delivery is buffered. Keep both
      // blocks' canonical positions even if their frames share a UI flush.
      if (
        existing &&
        streamEvent.timelineOrder != null &&
        existing.streamEvent.timelineOrder !== streamEvent.timelineOrder
      ) {
        flushProviderStreamBatches(streamEvent.sessionId);
        existing = undefined;
      }
      providerStreamBatchRef.current.set(batchKey, {
        streamEvent: existing?.streamEvent ?? streamEvent,
        textDelta: `${existing?.textDelta ?? ""}${textDelta}`,
      });
      if (visibleChatSessionIdsRef.current.has(streamEvent.sessionId)) {
        const adaptive = adaptiveRender();
        if (adaptive) outputPacer.sample();
        // The first visible words of a reply paint at once; later text batches.
        if (firstTextTurnRef.current.get(streamEvent.sessionId) !== turnId) {
          firstTextTurnRef.current.set(streamEvent.sessionId, turnId);
          flushProviderStreamBatches(streamEvent.sessionId);
          return;
        }
      }
      scheduleProviderStreamFlush();
    },
    [
      clearProviderSignInRejection,
      dispatchWorkbench,
      flushProviderStreamBatches,
      recordProviderSignInRejection,
      scheduleProviderStreamFlush,
      setEventsForSession,
    ],
  );

  turnTiming.useTurnTiming(
    events,
    activeDestination === "workspace" && activeWorkspaceLayout === "thread",
  );

  const queueProviderChatStreamEvent = turnTiming.useProviderStreamTiming(
    providerStreamOrderRef,
    processProviderChatStreamEvent,
  );

  useEffect(() => {
    if (!isTauriRuntime()) {
      return;
    }
    let isMounted = true;
    let unlistenProviderChat: (() => void) | undefined;
    void listen<ProviderChatStreamEvent>(
      "gyro://provider-chat-event",
      (event) => {
        if (!isMounted) {
          return;
        }
        queueProviderChatStreamEvent(event.payload);
        if (event.payload.phase === "context-usage" || event.payload.status === "done") {
          observeModelContext(event.payload);
        }
      },
    ).then((unlisten) => {
      if (!isMounted) {
        unlisten();
        return;
      }
      unlistenProviderChat = unlisten;
    });
    return () => {
      isMounted = false;
      if (providerStreamFlushTimerRef.current !== undefined) {
        window.clearTimeout(providerStreamFlushTimerRef.current);
        providerStreamFlushTimerRef.current = undefined;
      }
      providerStreamBatchRef.current.clear();
      firstTextTurnRef.current.clear();
      providerStreamOrderRef.current.clear();
      unlistenProviderChat?.();
    };
  }, [flushProviderStreamBatches, queueProviderChatStreamEvent, observeModelContext]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let isMounted = true;
    let unlistenCanvas: (() => void) | undefined;
    void listenForCanvasAgent().then((unlisten) => {
      if (!isMounted) {
        unlisten();
        return;
      }
      unlistenCanvas = unlisten;
    });
    return () => {
      isMounted = false;
      unlistenCanvas?.();
    };
  }, []);

  useEffect(() => {
    if (!isTauriRuntime()) {
      return;
    }
    let isMounted = true;
    let unlistenProviderApproval: (() => void) | undefined;
    void listen<SessionEvent>("gyro://provider-approval-event", (event) => {
      if (!isMounted) return;
      const approvalEvent = event.payload;
      const sessionId = approvalEvent.sessionId;
      flushProviderStreamBatches(sessionId);
      const mergeEvent = (items: SessionEvent[]) =>
        limitSessionEventsForUi(
          mergePersistedAndOptimisticEvents(items, [approvalEvent]),
        );
      optimisticEventsRef.current.set(
        sessionId,
        limitOptimisticSessionEvents(
          mergeEvent(optimisticEventsRef.current.get(sessionId) ?? []),
        ),
      );
      setEventsForSession(sessionId, (current) => mergeEvent(current));
    }).then((unlisten) => {
      if (!isMounted) {
        unlisten();
        return;
      }
      unlistenProviderApproval = unlisten;
    });
    return () => {
      isMounted = false;
      unlistenProviderApproval?.();
    };
  }, [flushProviderStreamBatches, setEventsForSession]);

  useSessionCreatedEvents(setSessions, sessionListReadRef);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<Session>("gyro://session-title-updated", ({ payload }) => {
      if (disposed) return;
      setSessions((current) =>
        current.map((session) =>
          session.id === payload.id
            ? { ...session, title: payload.title }
            : session,
        ),
      );
    }).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const applyProviderChatResponse = useCallback(
    (sessionId: string, response?: ProviderChatResponse) => {
      const updatedSession = response?.session;
      const responseEvents = [
        ...(response?.activityEvents ?? []),
        response?.statusEvent,
        response?.assistantEvent,
      ].filter((event): event is SessionEvent => Boolean(event));
      if (!updatedSession && responseEvents.length === 0) {
        return;
      }
      if (updatedSession) {
        setSessions((current) =>
          current.map((session) =>
            session.id === updatedSession.id ? mergeCompletedChatSession(session, updatedSession) : session,
          ),
        );
      }
      if (responseEvents.length === 0) {
        return;
      }
      optimisticEventsRef.current.set(
        sessionId,
        limitOptimisticSessionEvents(
          mergeProviderResponseEvents(
            optimisticEventsRef.current.get(sessionId) ?? [],
            responseEvents,
          ),
        ),
      );
      // Commit the terminal response before the sending flag clears. Deferring
      // it can briefly expose an old running status as an interrupted turn.
      setEventsForSession(sessionId, (current) =>
        mergeProviderResponseEvents(current, responseEvents),
      );
    },
    [setEventsForSession],
  );

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    const owners = new Map<string, { owner: string; ownsSending: boolean }>();
    void listen<{
      sessionId: string;
      owner?: string;
      event?: SessionEvent;
      userEvent?: SessionEvent;
      response?: ProviderChatResponse;
      finished?: boolean;
    }>("gyro://goal-run-event", ({ payload }) => {
      if (disposed) return;
      const { sessionId, owner, event, userEvent, response, finished } =
        payload;
      if (finished) {
        const current = owners.get(sessionId);
        if (owner && current?.owner === owner) {
          owners.delete(sessionId);
          // Composer invokes clear their own flag after applying the final
          // response. Only recovered background runs are owned by this listener.
          if (current.ownsSending) setSessionSending(sessionId, false);
        }
        return;
      }
      const run = recordFromUnknown(recordFromUnknown(event?.payload)?.run);
      if (owner && (run?.status === "running" || run?.status === "queued")) {
        const current = owners.get(sessionId);
        owners.set(sessionId, {
          owner,
          ownsSending:
            current?.owner === owner
              ? current.ownsSending
              : !sendingSessionIdsRef.current.has(sessionId),
        });
        setSessionSending(sessionId, true);
      } else if (
        owner &&
        owners.has(sessionId) &&
        owners.get(sessionId)?.owner !== owner
      ) {
        return;
      }
      flushProviderStreamBatches(sessionId);
      if (response) applyProviderChatResponse(sessionId, response);
      const additions = [userEvent, event].filter(
        (item): item is SessionEvent => Boolean(item),
      );
      if (additions.length) {
        const merge = (items: SessionEvent[]) =>
          limitSessionEventsForUi(
            mergePersistedAndOptimisticEvents(items, additions),
          );
        optimisticEventsRef.current.set(
          sessionId,
          limitOptimisticSessionEvents(
            merge(optimisticEventsRef.current.get(sessionId) ?? []),
          ),
        );
        setEventsForSession(sessionId, merge);
      }
    }).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [
    applyProviderChatResponse,
    flushProviderStreamBatches,
    setEventsForSession,
    setSessionSending,
  ]);

  const applyCouncilChatResponse = useCallback(
    (sessionId: string, response?: CouncilChatInvokeResponse) => {
      if (!response) return;
      applyProviderChatResponse(sessionId, {
        assistantEvent: response.assistantEvent,
        statusEvent: response.statusEvent,
        session: response.session,
      });
    },
    [applyProviderChatResponse],
  );

  const updateSessionTitle = useCallback(
    async (
      sessionId: string,
      title: string,
      options: { notifyFailure?: boolean; notifySuccess?: boolean } = {},
    ) => {
      const nextTitle = normalizeSessionTitleInput(title);
      const session = sessions.find((item) => item.id === sessionId);
      if (!session || !nextTitle || nextTitle === session.title) {
        return;
      }

      setSessions((current) =>
        current.map((item) =>
          item.id === sessionId ? { ...item, title: nextTitle } : item,
        ),
      );

      if (!isTauriRuntime()) {
        if (options.notifySuccess) {
          notify("terminal", "Chat renamed", nextTitle);
        }
        return;
      }

      try {
        const renamed = await invoke<Session>("rename_session", {
          sessionId,
          title: nextTitle,
        });
        setSessions((current) =>
          current.map((item) => (item.id === sessionId ? renamed : item)),
        );
        if (options.notifySuccess) {
          notify("terminal", "Chat renamed", renamed.title);
        }
      } catch {
        setSessions((current) =>
          current.map((item) =>
            item.id === sessionId ? { ...item, title: session.title } : item,
          ),
        );
        if (options.notifyFailure ?? true) {
          notify(
            "command-failed",
            "Rename failed",
            "The chat name was not changed",
          );
        }
      }
    },
    [notify, sessions],
  );

  const refreshAutomations = useCallback(async () => {
    if (!isTauriRuntime()) {
      return;
    }
    try {
      const automations = await invoke<Automation[]>(
        AUTOMATION_SCHEDULER_COMMANDS.list,
      );
      dispatchWorkbench({ type: "set-automations", automations });
    } catch {
      notify(
        "command-failed",
        "Automations unavailable",
        "Local scheduler state was not loaded",
      );
    }
  }, [notify]);

  useEffect(() => {
    if (!isTauriRuntime()) {
      return;
    }
    let mounted = true;
    let unlistenAutomation: (() => void) | undefined;
    void listen<Automation>("gyro://automation-updated", (event) => {
      if (!mounted) return;
      dispatchWorkbench({
        type: "upsert-automation",
        automation: event.payload,
      });
      void refreshSessions();
    }).then((unlisten) => {
      if (!mounted) {
        unlisten();
        return;
      }
      unlistenAutomation = unlisten;
    });
    return () => {
      mounted = false;
      unlistenAutomation?.();
    };
  }, [refreshSessions]);

  const refreshConfig = useCallback(async () => {
    if (!isTauriRuntime()) {
      setConfig(loadPreviewConfig());
      setConfigLoaded(true);
      setActiveProfileId("shell");
      return;
    }
    const generation = ++configRefreshGenerationRef.current;
    try {
      restoreModelCatalog();
      const [nextConfig, capabilityManifest] = await Promise.all([
        invoke<GyroConfig>("load_config"),
        invoke<ProviderCapabilitySupport[]>(
          "list_provider_capability_support",
        ).catch(() => []),
      ]);
      if (generation !== configRefreshGenerationRef.current) return;
      applyProviderCapabilityManifest(capabilityManifest);
      const resolvedConfig = withCouncilConfig(nextConfig);
      setConfig(resolvedConfig);
      setConfigError(false);
      setConfigLoaded(true);
      setActiveProfileId(nextConfig.commandProfiles[0]?.id ?? "shell");
      const ollama = providersForConfig(resolvedConfig).find(
        (provider) => provider.id === "ollama",
      );
      if (ollama) {
        // Runtime discovery is optional startup work. A stopped or slow local
        // service must not hold the whole workspace on its loading screen.
        void invoke<OllamaDiscovery>("discover_ollama_models_command", {
          baseUrl: ollama.baseUrl,
        })
          .then((discovery) => {
            if (generation !== configRefreshGenerationRef.current) return;
            const models = discovery.models.map((model) => ({
              id: model.id,
              displayName: model.displayName,
              description: model.description,
              contextWindowTokens: model.contextWindowTokens,
              supportsTools: model.supportsTools,
            }));
            setConfig((current) => {
              if (generation !== configRefreshGenerationRef.current)
                return current;
              return {
                ...current,
                modelProviders: providersForConfig(current).map((provider) =>
                  provider.id === "ollama" && provider.baseUrl === ollama.baseUrl
                    ? {
                        ...provider,
                        baseUrl: discovery.baseUrl,
                        models,
                        defaultModelId:
                          provider.defaultModelId &&
                          models.some(
                            (model) => model.id === provider.defaultModelId,
                          )
                            ? provider.defaultModelId
                            : models[0]?.id,
                        selectedModelId:
                          provider.selectedModelId &&
                          models.some(
                            (model) => model.id === provider.selectedModelId,
                          )
                            ? provider.selectedModelId
                            : models[0]?.id,
                      }
                    : provider,
                ),
              };
            });
          })
          .catch(() => undefined);
      }
    } catch {
      if (generation !== configRefreshGenerationRef.current) return;
      setConfigError(true);
      setConfigLoaded(false);
    }
  }, []);

  const selectDestination = useCallback((destination: AppDestination) => {
    dispatchWorkbench({ type: "select-destination", destination });
  }, []);

  // The auto-compaction share lives in the native-owned usage guard, so it
  // crosses its own command and the config the surface renders is re-read.
  const setAutoCompactPercent = useCallback(
    (percent: number) =>
      persistAutoCompactPercent(percent, { notify, refreshConfig }),
    [notify, refreshConfig],
  );

  const returnFromSettings = useCallback(() => {
    const destination =
      lastNonSettingsDestinationRef.current === "settings"
        ? "workspace"
        : lastNonSettingsDestinationRef.current;
    dispatchWorkbench({ type: "select-destination", destination });
  }, []);

  const selectWorkspaceLayout = useCallback((layout: WorkspaceLayoutId) => {
    // Moving to Workspace from the sidebar or search must not bring the open
    // session along into the AI side chat.
    dispatchWorkbench(
      layout === "code"
        ? { type: "enter-workspace" }
        : { type: "select-workspace-layout", layout },
    );
  }, []);

  const openToolPanel = useCallback(
    (tab: WorkbenchPaneTab) => {
      const currentHeight = workbench.preferences.workspacePanelHeight;
      let preferredHeight = DEFAULT_TOOL_PANEL_HEIGHT;
      if (tab === "browser") {
        const focusHeight = Math.round(
          (typeof window !== "undefined" ? window.innerHeight : 900) *
            BROWSER_FOCUS_PANEL_HEIGHT_RATIO,
        );
        preferredHeight = Math.max(
          BROWSER_TOOL_PANEL_HEIGHT,
          focusHeight,
          currentHeight,
        );
      }
      if (currentHeight < preferredHeight) {
        dispatchWorkbench({
          type: "set-workspace-panel-height",
          height: preferredHeight,
        });
      }
      dispatchWorkbench({ type: "open-tool-panel", tab });
    },
    [workbench.preferences.workspacePanelHeight],
  );

  const toggleChatToolPanel = useCallback(() => {
    if (workbench.isToolPanelOpen) {
      dispatchWorkbench({ type: "close-tool-panel" });
      return;
    }
    openToolPanel("terminal");
  }, [openToolPanel, workbench.isToolPanelOpen]);

  const openSettingsSection = useCallback(
    (section: SettingsSectionId) => {
      if (isShellOptimizing) {
        notify(
          "command-failed",
          "Gyro is optimizing",
          "Settings unlock when local warm-up finishes.",
        );
        return;
      }
      dispatchWorkbench({ type: "set-settings-section", section });
      dispatchWorkbench({
        type: "select-destination",
        destination: "settings",
      });
    },
    [isShellOptimizing, notify],
  );

  const refreshIdeSourceControl = useCallback(function refresh(root?: string): Promise<void> | undefined {
    ideSourceControlRootRef.current = root;
    if (!root) {
      return;
    }
    if (ideSourceControlInFlightRef.current.has(root)) {
      ideSourceControlQueuedRef.current.add(root);
      return ideSourceControlPromiseRef.current.get(root);
    }
    if (!isTauriRuntime()) {
      dispatchWorkbench({
        type: "ide-set-source-control",
        sourceControl: {
          provider: "git",
          workspacePath: root,
          available: true,
          branch: "preview",
          ahead: 0,
          behind: 0,
          additions: 0,
          deletions: 0,
          statsPartial: false,
          files: [],
        },
      });
      return;
    }

    ideSourceControlInFlightRef.current.add(root);
    const runId = workspacePreparationRunRef.current;
    const pending = invoke<SourceControlState>("git_status", { workspacePath: root })
      .then((sourceControl) => {
        if (ideSourceControlRootRef.current !== root) {
          return;
        }
        dispatchWorkbench({
          type: "ide-set-source-control",
          sourceControl,
        });
        void noteJourneyGitStatus(root);
        setWorkspacePreparation((current) => reconcileGitPreparation(
          current, { workspacePath: root, runId, check: "status" }, sourceControl,
        ));
      })
      .catch((error) => {
        if (ideSourceControlRootRef.current !== root) {
          return;
        }
        dispatchWorkbench({
          type: "ide-set-source-control",
          sourceControl: {
            provider: "git",
            workspacePath: root,
            available: false,
            ahead: 0,
            behind: 0,
            additions: 0,
            deletions: 0,
            statsPartial: false,
            files: [],
            readState: "failed",
            error: String(error),
          },
        });
        setWorkspacePreparation((current) => reconcileGitPreparation(
          current, { workspacePath: root, runId, check: "status" },
          { available: false, readState: "failed", error: String(error) },
        ));
      })
      .finally(() => {
        ideSourceControlInFlightRef.current.delete(root);
        ideSourceControlPromiseRef.current.delete(root);
        // Collapse refresh bursts into one follow-up. Mutations during a read
        // still get fresh status without spawning overlapping Git processes, so
        // a queued refresh always re-runs while this root is the one on screen.
        if (
          ideSourceControlQueuedRef.current.delete(root) &&
          ideSourceControlRootRef.current === root
        ) {
          return refresh(root);
        }
        return undefined;
      });
    ideSourceControlPromiseRef.current.set(root, pending);
    return pending;
  }, []);

  const refreshWorkspaceBranches = useCallback(async (root?: string, quiet = false) => {
    if (!root) return;
    const key = normalizeProjectPath(root);
    const request = Symbol();
    const runId = workspacePreparationRunRef.current;
    branchCatalogRequestsRef.current.set(key, request);
    if (!quiet) {
      branchLoadingRequestRef.current = request;
      setIsBranchLoading(true);
    }
    try {
      const catalog: GitBranchCatalog = isTauriRuntime()
        ? await invoke<GitBranchCatalog>("git_branches", { workspacePath: root })
        : { available: true, current: "main", branches: ["main"] };
      if (branchCatalogRequestsRef.current.get(key) === request && (!quiet || catalog.readState !== "failed")) {
        setBranchCatalog(root, catalog);
        setWorkspacePreparation((current) => reconcileGitPreparation(
          current, { workspacePath: root, runId, check: "branches" }, catalog,
        ));
      }
    } catch (error) {
      if (!quiet && branchCatalogRequestsRef.current.get(key) === request) {
        setBranchCatalog(root, {
          available: false,
          branches: [],
          readState: "failed",
          error: String(error),
        });
        setWorkspacePreparation((current) => reconcileGitPreparation(
          current, { workspacePath: root, runId, check: "branches" },
          { available: false, readState: "failed", error: String(error) },
        ));
      }
    } finally {
      if (branchCatalogRequestsRef.current.get(key) === request) {
        branchCatalogRequestsRef.current.delete(key);
      }
      if (branchLoadingRequestRef.current === request) {
        branchLoadingRequestRef.current = undefined;
        setIsBranchLoading(false);
      }
    }
  }, [setBranchCatalog]);

  useEffect(() => {
    void refreshWorkspaceBranches(
      activeSession?.workspacePath ?? workspacePath,
    );
  }, [activeSession?.workspacePath, refreshWorkspaceBranches, workspacePath]);

  const switchWorkspaceBranch = useCallback(
    async (branch: string, workspaceOverride?: string) => {
      const chatRoot = activeSession?.workspacePath ?? workspacePath;
      const root = workspaceOverride ?? chatRoot;
      if (!root) {
        notify(
          "command-failed",
          "Choose a workspace",
          "Select a Git repository before choosing a branch.",
        );
        return;
      }
      if (workbench.workspaceMode === "worktree") {
        notify(
          "command-failed",
          "Agent workspace branch is fixed",
          "Start a local chat to switch the shared workspace branch.",
        );
        return;
      }
      if (
        (activeSessionId &&
          sendingSessionIdsRef.current.has(activeSessionId)) ||
        isStartingFirstTurn
      ) {
        notify(
          "command-failed",
          "Branch is busy",
          "Wait for the active turn to finish before switching branches.",
        );
        return;
      }
      setIsBranchLoading(true);
      try {
        const catalog = isTauriRuntime()
          ? await invoke<GitBranchCatalog>("git_checkout_branch", {
              request: { workspacePath: root, branch },
            })
          : { available: true, current: branch, branches: [branch] };
        setBranchCatalog(root, catalog);
        if (activeSessionId && root === chatRoot && isTauriRuntime()) {
          await invoke<Session>("set_session_branch", {
            sessionId: activeSessionId,
            branch,
          });
          await refreshSessions();
        }
        refreshIdeSourceControl(root);
        notify("terminal", "Branch switched", branch);
      } catch (error) {
        notify("command-failed", "Could not switch branch", String(error));
        await refreshWorkspaceBranches(root);
      } finally {
        setIsBranchLoading(false);
      }
    },
    [
      activeSession?.workspacePath,
      activeSessionId,
      isStartingFirstTurn,
      notify,
      refreshIdeSourceControl,
      refreshSessions,
      refreshWorkspaceBranches,
      workbench.workspaceMode,
      workspacePath,
    ],
  );

  const [branchNameRequest, setBranchNameRequest] = useState<{
    startPoint?: string;
    initialValue: string;
    mode: "create" | "rename";
    resolve: (name: string | undefined) => void;
  }>();
  const requestBranchName = useCallback(
    (
      startPoint?: string,
      initialValue = "",
      mode: "create" | "rename" = "create",
    ) =>
      new Promise<string | undefined>((resolve) => {
        setBranchNameRequest({ startPoint, initialValue, mode, resolve });
      }),
    [],
  );
  const finishBranchNameRequest = (name?: string) => {
    branchNameRequest?.resolve(name);
    setBranchNameRequest(undefined);
  };

  const createWorkspaceBranch = useCallback(
    async (startPoint?: string, rename = false, workspaceOverride?: string) => {
      const chatRoot = activeSession?.workspacePath ?? workspacePath;
      const root = workspaceOverride ?? chatRoot;
      if (!root) {
        notify(
          "command-failed",
          "Choose a workspace",
          "Select a Git repository before creating a branch.",
        );
        return;
      }
      if (workbench.workspaceMode === "worktree") {
        notify(
          "command-failed",
          "Agent workspace branch is fixed",
          "Start a local chat to create a branch in the shared workspace.",
        );
        return;
      }
      if (
        (activeSessionId &&
          sendingSessionIdsRef.current.has(activeSessionId)) ||
        isStartingFirstTurn
      ) {
        notify(
          "command-failed",
          "Branch is busy",
          "Wait for the active turn to finish before creating a branch.",
        );
        return;
      }
      const branch = await requestBranchName(
        rename ? undefined : startPoint,
        rename ? (startPoint ?? "") : "",
        rename ? "rename" : "create",
      );
      if (!branch) {
        return;
      }
      setIsBranchLoading(true);
      try {
        const catalog = isTauriRuntime()
          ? await invoke<GitBranchCatalog>(
              rename ? "git_rename_branch" : "git_create_branch",
              {
                request: {
                  workspacePath: root,
                  branch,
                  startPoint: startPoint || undefined,
                },
              },
            )
          : { available: true, current: branch, branches: [branch] };
        setBranchCatalog(root, catalog);
        if (activeSessionId && root === chatRoot && isTauriRuntime()) {
          await invoke<Session>("set_session_branch", {
            sessionId: activeSessionId,
            branch,
          });
          await refreshSessions();
        }
        refreshIdeSourceControl(root);
        notify(
          "terminal",
          rename ? "Branch renamed" : "Branch created",
          branch,
        );
      } catch (error) {
        notify(
          "command-failed",
          rename ? "Could not rename branch" : "Could not create branch",
          String(error),
        );
        await refreshWorkspaceBranches(root);
      } finally {
        setIsBranchLoading(false);
      }
    },
    [
      activeSession?.workspacePath,
      activeSessionId,
      isStartingFirstTurn,
      notify,
      requestBranchName,
      refreshIdeSourceControl,
      refreshSessions,
      refreshWorkspaceBranches,
      workbench.workspaceMode,
      workspacePath,
    ],
  );

  const removeWorkspaceWorktree = useCallback(
    async (branch: string, workspaceOverride?: string) => {
      const root = workspaceOverride ?? activeSession?.workspacePath ?? workspacePath;
      const worktree = branchCatalogs.get(normalizeProjectPath(root))?.worktrees?.find(
        (candidate) => candidate.branch === branch,
      );
      if (!root || !worktree) {
        notify(
          "command-failed",
          "Agent workspace unavailable",
          "Refresh the branch menu and try again.",
        );
        return;
      }
      const busySession = sessions.find(
        (session) =>
          session.workspacePath === worktree.path &&
          sendingSessionIdsRef.current.has(session.id),
      );
      if (busySession) {
        notify(
          "command-failed",
          "Agent workspace is busy",
          `Wait for ${busySession.title} to finish before removing it.`,
        );
        return;
      }
      if (
        !(await confirmAction(
          `Remove the worktree for ${branch}? The branch and chat history will be kept.`,
        ))
      ) {
        return;
      }
      setIsBranchLoading(true);
      try {
        const catalog = await invoke<GitBranchCatalog>("git_remove_worktree", {
          request: { workspacePath: root, branch },
        });
        setBranchCatalog(root, catalog);
        notify("terminal", "Agent workspace removed", branch);
      } catch (error) {
        notify("command-failed", "Could not remove worktree", String(error));
        await refreshWorkspaceBranches(root);
      } finally {
        setIsBranchLoading(false);
      }
    },
    [
      activeSession?.workspacePath,
      branchCatalogs,
      notify,
      refreshWorkspaceBranches,
      sessions,
      workspacePath,
    ],
  );

  const refreshIdeServices = useCallback(
    (root?: string) => {
      const requestId = ideServicesRequestRef.current + 1;
      ideServicesRequestRef.current = requestId;
      if (!root) {
        return;
      }
      refreshIdeSourceControl(root);
      if (!isTauriRuntime()) {
        dispatchWorkbench({
          type: "ide-set-tasks",
          workspacePath: root,
          tasks: [
            {
              id: "package:typecheck",
              label: "pnpm typecheck",
              command: "pnpm",
              args: ["run", "typecheck"],
              group: "check",
              status: "idle",
              source: "suggested",
              toolchain: "node",
              role: "primary",
              outputChannelId: "task-package-typecheck",
            },
            {
              id: "package:test",
              label: "pnpm test",
              command: "pnpm",
              args: ["run", "test"],
              group: "test",
              status: "idle",
              source: "suggested",
              toolchain: "node",
              role: "primary",
              outputChannelId: "task-package-test",
            },
            {
              id: "package:dev",
              label: "pnpm dev",
              command: "pnpm",
              args: ["run", "dev"],
              group: "dev",
              status: "idle",
              source: "suggested",
              toolchain: "node",
              role: "primary",
              outputChannelId: "task-package-dev",
            },
          ],
        });
        dispatchWorkbench({
          type: "ide-set-test-tree",
          tests: [
            {
              id: "preview-tests",
              label: "Workspace tests",
              status: "unknown",
              children: [],
            },
          ],
        });
        return;
      }

      void invoke<TaskDefinition[]>("task_discover", { workspacePath: root })
        .then((tasks) => {
          if (ideServicesRequestRef.current === requestId) {
            dispatchWorkbench({ type: "ide-set-tasks", tasks, workspacePath: root });
          }
        })
        .catch(() => {
          if (ideServicesRequestRef.current === requestId) {
            dispatchWorkbench({
              type: "ide-set-tasks",
              tasks: [],
              workspacePath: root,
            });
          }
        });

      void invoke<TestTreeItem[]>("test_discover", { workspacePath: root })
        .then((tests) => {
          if (ideServicesRequestRef.current === requestId) {
            dispatchWorkbench({ type: "ide-set-test-tree", tests });
          }
        })
        .catch(() => {
          if (ideServicesRequestRef.current === requestId) {
            dispatchWorkbench({ type: "ide-set-test-tree", tests: [] });
          }
        });
    },
    [refreshIdeSourceControl],
  );

  const runWorkspaceSearch = useCallback(
    async (query: WorkspaceSearchQuery) => {
      const requestId = workspaceSearchRequestRef.current + 1;
      workspaceSearchRequestRef.current = requestId;
      dispatchWorkbench({ type: "ide-set-search-results", query, results: [] });
      if (workspaceRoots.length === 0 || !query.query) {
        dispatchWorkbench({
          type: "ide-set-search-results",
          query,
          results: [],
        });
        return;
      }
      if (!isTauriRuntime()) {
        const results = visibleWorkspaceFiles
          .filter(
            (file) => file.kind === "file" && file.path.includes(query.query),
          )
          .slice(
            0,
            query.maxResults ?? effectiveWorkspaceSettings.searchMaxResults,
          )
          .map((file) => ({
            path: file.path,
            lineNumber: 1,
            line: `Preview match for ${query.query}`,
            ranges: [{ startColumn: 1, endColumn: query.query.length + 1 }],
          }));
        dispatchWorkbench({
          type: "ide-set-search-results",
          query,
          results,
        });
        return;
      }
      try {
        await runWorkspaceSearchRoots<WorkspaceSearchResult>(
          workspaceRoots,
          async (root) => {
            const settings = settingsForFolder(root);
            const globs = [
              ...(query.globs ?? []),
              ...settings.searchExclude.map(
                (pattern) => `!${pattern.replace(/^!+/, "")}`,
              ),
            ].filter((glob, index, all) => all.indexOf(glob) === index);
            const rootResults = await invoke<WorkspaceSearchResult[]>(
              "search_workspace",
              {
                request: {
                  workspacePath: root,
                  query: query.query,
                  ...workspaceSearchRequestFlags(query),
                  globs: globs.length > 0 ? globs : undefined,
                  maxResults: query.maxResults ?? settings.searchMaxResults,
                },
              },
            );
            return rootResults.map((result) => ({
              ...result,
              path: absoluteWorkspaceFilePath(root, result.path),
            }));
          },
          (results) =>
            dispatchWorkbench({
              type: "ide-set-search-results",
              query,
              results,
            }),
          () => workspaceSearchRequestRef.current === requestId,
          query.maxResults ?? effectiveWorkspaceSettings.searchMaxResults,
        );
      } catch (error) {
        if (workspaceSearchRequestRef.current === requestId) {
          notify(
            "command-failed",
            "Workspace search incomplete",
            String(error),
          );
        }
      }
    },
    [
      effectiveWorkspaceSettings.searchMaxResults,
      notify,
      visibleWorkspaceFiles,
      settingsForFolder,
      workspaceRoots,
    ],
  );

  const settleWorkspacePreparation = useCallback(
    (progress: WorkspacePreparationProgress) => {
      if (progress.runId !== workspacePreparationRunRef.current) return;
      setWorkspacePreparation(progress);
    },
    [],
  );

  useEffect(() => {
    if (workspacePreparation?.status !== "ready" || workspacePreparation.gitRetrying) return;
    const runId = workspacePreparation.runId;
    const timer = window.setTimeout(() => {
      setWorkspacePreparation((current) =>
        current?.runId === runId && current.status === "ready" && !current.gitRetrying
          ? undefined : current,
      );
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [workspacePreparation]);

  const prepareWorkspace = useCallback(
    async (root: string) => {
      workspacePreparationPathRef.current = normalizeProjectPath(root);
      const runId =
        typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `workspace-${Date.now()}`;
      workspacePreparationRunRef.current = runId;
      settleWorkspacePreparation({
        runId,
        workspacePath: root,
        phase: "catalog",
        status: "preparing",
        completedSteps: 0,
        totalSteps: 5,
        message: "Cataloging workspace",
        errors: [],
      });
      const preparationRoots = workspaceRoots.some(
        (workspaceRoot) =>
          normalizeProjectPath(workspaceRoot) === normalizeProjectPath(root),
      )
        ? workspaceRoots
        : [root];
      if (!isTauriRuntime()) {
        setFiles((current) =>
          mergeWorkspaceRootFiles(
            current,
            preparationRoots,
            root,
            previewFiles,
          ),
        );
        settleWorkspacePreparation({
          runId,
          workspacePath: root,
          phase: "tests",
          status: "ready",
          completedSteps: 5,
          totalSteps: 5,
          message: "Workspace ready",
          errors: [],
        });
        return;
      }
      try {
        const snapshot = await invoke<WorkspacePreparationSnapshot>(
          "prepare_workspace",
          { request: { workspacePath: root, runId } },
        );
        if (workspacePreparationRunRef.current !== runId) return;
        setFiles((current) =>
          mergeWorkspaceRootFiles(
            current,
            preparationRoots,
            root,
            snapshot.files,
          ),
        );
        setWatchedWorkspaceRoots((current) => {
          const watched = snapshot.watcherMode === "event";
          if (current.has(root) === watched) return current;
          const next = new Set(current);
          if (watched) next.add(root);
          else next.delete(root);
          return next;
        });
        if (snapshot.sourceControl) {
          dispatchWorkbench({
            type: "ide-set-source-control",
            sourceControl: snapshot.sourceControl,
          });
        }
        if (snapshot.branches) setBranchCatalog(root, snapshot.branches);
        dispatchWorkbench({
          type: "ide-set-tasks",
          tasks: snapshot.tasks,
          workspacePath: root,
        });
        dispatchWorkbench({ type: "ide-set-test-tree", tests: snapshot.tests });
        settleWorkspacePreparation(snapshot);
        refreshIdeSourceControl(root);
        void refreshWorkspaceBranches(root);
      } catch (error) {
        if (workspacePreparationRunRef.current !== runId) return;
        settleWorkspacePreparation({
          runId,
          workspacePath: root,
          phase: "catalog",
          status: "failed",
          completedSteps: 1,
          totalSteps: 5,
          message: "Workspace preparation failed",
          errors: [{ phase: "catalog", message: String(error) }],
        });
      }
    },
    [refreshIdeSourceControl, refreshWorkspaceBranches, settleWorkspacePreparation, workspaceRoots],
  );

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let unlistenProgress: (() => void) | undefined;
    let unlistenWorkspace: (() => void) | undefined;
    void listen<WorkspacePreparationProgress>(
      "gyro://workspace-preparation",
      (event) => settleWorkspacePreparation(event.payload),
    ).then((unlisten) => {
      if (disposed) unlisten();
      else unlistenProgress = unlisten;
    });
    void listen<WorkspaceChangedEvent>("gyro://workspace-changed", (event) => {
      const eventRoot = workspaceRoots.find(
        (root) =>
          normalizeProjectPath(root) ===
          normalizeProjectPath(event.payload.workspacePath),
      );
      if (!eventRoot) {
        return;
      }
      const { files: nextFiles, directoryEntriesChanged } = event.payload;
      if (nextFiles) {
        setFiles((current) => {
          const next = mergeWorkspaceRootFiles(current, workspaceRoots, eventRoot, nextFiles);
          return workspaceTreeSignature(current) === workspaceTreeSignature(next) ? current : next;
        });
      }
      if (document.visibilityState !== "visible" || !document.hasFocus()) return;
      const changedPaths = event.payload.changedPaths?.map((path) =>
        path ? absoluteWorkspaceFilePath(eventRoot, path) : eventRoot,
      );
      if (changedPaths?.length !== 0) {
        if (directoryEntriesChanged !== false) refreshChangedDirectories(eventRoot, changedPaths);
        refreshEditorFilesRef.current?.(eventRoot, changedPaths);
      }
      if (eventRoot === workspaceActionRoot) void refreshIdeSourceControl(eventRoot);
      if (
        event.payload.branchesChanged &&
        (normalizeProjectPath(eventRoot) === normalizeProjectPath(composerBranchRoot) || eventRoot === workspaceActionRoot)
      ) {
        void refreshWorkspaceBranches(eventRoot, true);
      }
    }).then((unlisten) => {
      if (disposed) unlisten();
      else unlistenWorkspace = unlisten;
    });
    return () => {
      disposed = true;
      unlistenProgress?.();
      unlistenWorkspace?.();
    };
  }, [
    composerBranchRoot, refreshChangedDirectories, refreshIdeSourceControl,
    refreshWorkspaceBranches, settleWorkspacePreparation, workspaceActionRoot, workspaceRoots,
  ]);

  const refreshSourceControl = useCallback(() => {
    refreshIdeServices(workspaceActionRoot);
    void refreshWorkspaceBranches(workspaceActionRoot);
  }, [refreshIdeServices, refreshWorkspaceBranches, workspaceActionRoot]);

  const stageAllSourceControl = useCallback(async () => {
    const root = workspaceActionRoot;
    if (!root || !isTauriRuntime()) {
      return;
    }
    if (!isWorkspaceTrusted(workbench.preferences.workspaceTrust, root)) {
      notify(
        "command-failed",
        "Git action blocked in Restricted Mode",
        workspaceName(root),
      );
      return;
    }
    const unstaged = scopedIde.sourceControl.files.filter(
      (file) => !file.staged,
    );
    if (unstaged.length === 0) {
      return;
    }
    try {
      for (const file of unstaged) {
        await invoke<SourceControlState>("git_stage", {
          request: { workspacePath: root, path: file.path },
        });
      }
      refreshIdeSourceControl(root);
      notify(
        "terminal",
        "Staged all changes",
        `${unstaged.length} file${unstaged.length === 1 ? "" : "s"}`,
      );
    } catch (error) {
      notify("command-failed", "Stage all failed", String(error));
      refreshIdeSourceControl(root);
    }
  }, [
    notify,
    refreshIdeSourceControl,
    scopedIde.sourceControl.files,
    workbench.preferences.workspaceTrust,
    workspaceActionRoot,
  ]);

  useEffect(() => {
    const root = workspaceRootForPath(workspaceRoots, selectedFile);
    if (!root || !isTauriRuntime()) return;
    void invoke<ProjectCapabilityPolicy>("get_project_capability_policy", {
      workspacePath: root,
    }).then((policy) => {
      setCapabilityPoliciesByProject((current) => ({
        ...current,
        [normalizeProjectPath(root)]: policy,
      }));
    });
  }, [selectedFile, workspaceRoots]);

  const loadProjectSitePermissions = useCallback((root: string) =>
    invoke<ProjectCapabilityPolicy>("get_project_capability_policy", { workspacePath: root }), []);
  const revokeProjectSitePermission = useCallback(async (
    root: string, policy: ProjectCapabilityPolicy, id: string,
  ) => {
    const saved = await invoke<ProjectCapabilityPolicy>("save_project_capability_policy", {
      request: {
        workspacePath: root,
        expectedRevision: policy.revision,
        policy: { ...policy, grants: policy.grants.filter((grant) => grant.id !== id) },
      },
    });
    setCapabilityPoliciesByProject((current) => ({
      ...current,
      [normalizeProjectPath(root)]: saved,
    }));
    return saved;
  }, []);

  const workspaceContextSnapshot = useMemo<
    WorkspaceContextSnapshot | undefined
  >(() => {
    // A chat can start before any editor file is selected.  The workspace is
    // still known from the active session/root, so never make project signals
    // contingent on editor focus.
    const root =
      workspaceRootForPath(workspaceRoots, selectedFile) ??
      workspaceActionRoot ??
      activeWorkspaceRoot;
    if (!root) return undefined;
    const contextPath = (path?: string) =>
      path ? workspaceContextRelativePath(path, root) : undefined;
    const activeOutput = workbench.ide.outputChannels.find(
      (channel) => channel.id === workbench.ide.activeOutputChannelId,
    );
    // Deliberately no active path, open tabs, selection, or buffer content:
    // opening a file in Workspace must never become chat context on its own.
    // The file reaches a turn only when the user attaches it from the composer
    // "+" menu, or presses one of the editor AI actions, which both spell the
    // file out in the message they send.
    return {
      schema: "gyro.workspace-context.v1",
      workspaceKey: root,
      revision: Date.now(),
      capturedAt: new Date().toISOString(),
      availability: "available",
      activePath: undefined,
      activeView: undefined,
      visibleTabs: [],
      selection: undefined,
      buffers: [],
      diagnostics: workbench.ide.diagnostics
        .filter(
          (diagnostic) =>
            workspaceRootForPath(workspaceRoots, diagnostic.path) === root,
        )
        .slice(0, 50)
        .map((diagnostic) => ({
          ...diagnostic,
          path: contextPath(diagnostic.path) ?? diagnostic.path,
          message: diagnostic.message.slice(0, 1_000),
        })),
      testFailures: workspaceFailedTests(workbench.ide.testTree).slice(0, 50),
      activeOutput: activeOutput
        ? {
            ...activeOutput,
            // Output channels may have been created by an older persisted
            // workbench or a third-party contribution. Do not let a malformed
            // channel turn attaching Workspace context into an app-wide error.
            lines: (Array.isArray(activeOutput.lines) ? activeOutput.lines : [])
              .filter((line) => typeof line === "string")
              .slice(-50)
              .map((line) => line.slice(0, 500)),
          }
        : undefined,
    };
    // Narrow deps so a cursor move or a keystroke no longer mints a new
    // revision and re-pushes IDE evidence over IPC.
  }, [
    activeWorkspaceRoot,
    selectedFile,
    workspaceActionRoot,
    workbench.ide.activeOutputChannelId,
    workbench.ide.diagnostics,
    workbench.ide.outputChannels,
    workbench.ide.testTree,
    workspaceRoots,
  ]);

  // Keep live editor text in the in-memory capability broker only. The turn
  // snapshot and session event continue to contain project signals, never an
  // unsaved buffer. Reading this evidence requires WorkspaceReadEditor approval.
  const liveEditorEvidence = useMemo(
    () =>
      workspaceContextSnapshot
        ? workspaceContextWithLiveEditor(
            workspaceContextSnapshot,
            selectedFile,
            workbench.ide.buffers,
            workbench.ide.selection,
            workbench.ide.tabs.map((tab) => tab.path),
          )
        : undefined,
    [
      selectedFile,
      workbench.ide.buffers,
      workbench.ide.selection,
      workbench.ide.tabs,
      workspaceContextSnapshot,
    ],
  );

  const liveEditorEvidenceRef = useRef(liveEditorEvidence);
  liveEditorEvidenceRef.current = liveEditorEvidence;
  const liveEditorSourcesRef = useRef({ buffers: workbench.ide.buffers, selection: workbench.ide.selection, tabs: workbench.ide.tabs });
  liveEditorSourcesRef.current = { buffers: workbench.ide.buffers, selection: workbench.ide.selection, tabs: workbench.ide.tabs };

  // The snapshot is rebuilt on editor changes. It lists every open tab and
  // holds unsaved text that fits in the evidence limit, so pushes are
  // coalesced. The first change of a burst goes out at once, sustained
  // editing is throttled to one update a second, and the last change lands
  // shortly after typing pauses. Sending a turn still awaits its own push,
  // so a turn never reads stale editor text.
  const ideEvidenceScheduler = useMemo<
    IdeEvidenceScheduler<WorkspaceContextSnapshot>
  >(
    () =>
      createIdeEvidenceScheduler<WorkspaceContextSnapshot>((evidence) => {
        void invoke("update_capability_ide_evidence", {
          request: {
            workspacePath: evidence.workspaceKey,
            diagnostics: evidence.diagnostics ?? [],
            context: evidence,
          },
        }).catch(() => {
          // A background evidence refresh must not produce an unhandled
          // rejection. Sending a turn awaits this same update and exposes any
          // persistent error.
        });
      }),
    [],
  );

  useEffect(() => {
    if (!liveEditorEvidence || !isTauriRuntime()) return;
    ideEvidenceScheduler.schedule(liveEditorEvidence);
  }, [ideEvidenceScheduler, liveEditorEvidence]);

  const refreshTerminalSourceControl = useCallback(
    async (paneId: string) => {
      const pane = terminalPanesRef.current.find((item) => item.id === paneId);
      const root =
        pane?.workingDirectory ?? activeSession?.workspacePath ?? workspacePath;
      if (!pane || !root) {
        return;
      }
      const requestId =
        (terminalSourceControlRequestRef.current[paneId] ?? 0) + 1;
      terminalSourceControlRequestRef.current[paneId] = requestId;
      setTerminalSourceControlLoadingPaneId(paneId);

      if (!isTauriRuntime()) {
        setTerminalSourceControlByPane((current) => ({
          ...current,
          [paneId]: {
            provider: "git",
            available: true,
            branch: pane.branch || "preview",
            ahead: 0,
            behind: 0,
            additions: 0,
            deletions: 0,
            statsPartial: false,
            files: [],
            repoRoot: root,
            lastCheckedAt: new Date().toISOString(),
          },
        }));
        setTerminalSourceControlLoadingPaneId((current) =>
          current === paneId ? undefined : current,
        );
        return;
      }

      try {
        const sourceControl = await invoke<SourceControlState>("git_status", {
          workspacePath: root,
        });
        if (terminalSourceControlRequestRef.current[paneId] !== requestId) {
          return;
        }
        setTerminalSourceControlByPane((current) => ({
          ...current,
          [paneId]: sourceControl,
        }));
      } catch (error) {
        if (terminalSourceControlRequestRef.current[paneId] !== requestId) {
          return;
        }
        setTerminalSourceControlByPane((current) => ({
          ...current,
          [paneId]: {
            provider: "git",
            available: false,
            ahead: 0,
            behind: 0,
            additions: 0,
            deletions: 0,
            statsPartial: false,
            files: [],
            error: String(error),
          },
        }));
      } finally {
        if (terminalSourceControlRequestRef.current[paneId] === requestId) {
          setTerminalSourceControlLoadingPaneId((current) =>
            current === paneId ? undefined : current,
          );
        }
      }
    },
    [activeSession?.workspacePath, workspacePath],
  );

  const stageSourceControlFile = useCallback(
    async (path: string, staged: boolean) => {
      const root = workspaceActionRoot;
      if (!root || !isTauriRuntime()) {
        return;
      }
      if (!isWorkspaceTrusted(workbench.preferences.workspaceTrust, root)) {
        notify(
          "command-failed",
          "Git action blocked in Restricted Mode",
          workspaceName(root),
        );
        return;
      }
      const command = staged ? "git_unstage" : "git_stage";
      try {
        const sourceControl = await invoke<SourceControlState>(command, {
          request: { workspacePath: root, path },
        });
        dispatchWorkbench({ type: "ide-set-source-control", sourceControl });
      } catch (error) {
        notify("command-failed", "Git action failed", String(error));
      }
    },
    [notify, workbench.preferences.workspaceTrust, workspaceActionRoot],
  );

  const discardSourceControlFile = useCallback(
    async (path: string) => {
      const root = workspaceActionRoot;
      if (!root || !isTauriRuntime()) {
        return;
      }
      if (!isWorkspaceTrusted(workbench.preferences.workspaceTrust, root)) {
        notify(
          "command-failed",
          "Discard blocked in Restricted Mode",
          workspaceName(root),
        );
        return;
      }
      try {
        const sourceControl = await invoke<SourceControlState>("git_discard", {
          request: { workspacePath: root, path },
        });
        dispatchWorkbench({ type: "ide-set-source-control", sourceControl });
        const workspaceFiles = await invoke<WorkspaceFile[]>(
          "watch_workspace",
          {
            workspacePath: root,
          },
        );
        setFiles(workspaceFiles);
      } catch (error) {
        notify("command-failed", "Discard failed", String(error));
      }
    },
    [notify, workbench.preferences.workspaceTrust, workspaceActionRoot],
  );

  const launchIdeDevTask = useCallback(
    async (task: TaskDefinition, root: string) => {
      const profile = getCommandProfile(commandProfiles, "shell");
      const paneId = workspaceTaskTerminalPaneId(task.id);
      const commandLine = terminalCommandLine(task);
      const existingPane = workbench.terminalPanes.find(
        (pane) => pane.id === paneId,
      );
      if (!existingPane) {
        dispatchWorkbench({
          type: "add-terminal-pane",
          pane: createTerminalPane(paneId, profile, "running", {
            ...workspaceRunMetadata("local", profile.displayName, root),
            projectPath: root,
            taskTitle: task.label,
            workspaceTaskId: task.id,
          }),
        });
      }
      dispatchWorkbench({
        type: "run-terminal-pane",
        paneId,
        profileId: profile.id,
        command: commandLine,
        output: `$ ${commandLine}\n`,
      });
      // Run has to land on the terminal that is actually running the task: a
      // pane that already existed would otherwise stay behind another tab.
      dispatchWorkbench({ type: "select-terminal-pane", paneId });
      setTerminalOutput(`$ ${commandLine}\n`);

      if (!isTauriRuntime()) {
        return true;
      }

      try {
        const snapshot = await invoke<TerminalPaneSnapshot>(
          "create_terminal_pane",
          {
            request: {
              args: ["-lc", commandLine],
              command: "zsh",
              paneId,
              profileId: profile.id,
              title: task.label,
              workspacePath: root,
              workspaceMode: "local",
              workingDirectory: "Workspace",
            },
          },
        );
        dispatchWorkbench({
          type: "sync-terminal-pane-snapshot",
          paneId: snapshot.paneId,
          command: snapshot.command,
          projectPath: snapshot.workspacePath ?? root,
          workingDirectory: snapshot.workingDirectory,
          event:
            snapshot.exitCode === null || snapshot.exitCode === undefined
              ? snapshot.status
              : `${snapshot.status} (${snapshot.exitCode})`,
          output: snapshot.output ?? "",
          outputCursor: snapshot.outputCursor,
          outputComplete: snapshot.outputComplete,
          status: terminalStatusFromSnapshot(snapshot.status),
          hasForegroundJob: snapshot.hasForegroundJob ?? undefined,
        });
        terminalOutputRevisionRef.current[snapshot.paneId] =
          snapshot.outputRevision;
        setTerminalOutput(snapshot.output ?? "");
        return true;
      } catch (error) {
        dispatchWorkbench({
          type: "sync-terminal-pane-snapshot",
          paneId,
          command: commandLine,
          event: "process failed to start",
          output: `Failed to start ${task.label}\n${String(error)}`,
          status: "failed",
        });
        return false;
      }
    },
    [commandProfiles, workbench.terminalPanes],
  );

  const activeIdeTaskRuns = useRef(new Set<string>());
  const runIdeTask = useCallback(
    async (task: TaskDefinition) => {
      const root = workspaceActionRoot;
      if (!root) {
        notify("command-failed", "Task blocked", "Open a workspace first");
        return;
      }
      if (!isWorkspaceTrusted(workbench.preferences.workspaceTrust, root)) {
        notify(
          "command-failed",
          "Task blocked in Restricted Mode",
          "Trust this workspace before running project commands",
        );
        return;
      }
      const runKey = JSON.stringify([root, task.id]);
      if (activeIdeTaskRuns.current.has(runKey)) return;
      activeIdeTaskRuns.current.add(runKey);
      const channelId = task.outputChannelId ?? `task-${task.id}`;
      const startedAt = Date.now();
      const commandLine = [task.command, ...task.args].join(" ");
      const setTaskStatus = createIdeTaskStatusUpdater({
        task, root, startedAt, commandLine,
        testTree: workbench.ide.testTree, dispatch: dispatchWorkbench,
      });
      dispatchWorkbench({
        type: "ide-set-task-diagnostics", workspacePath: root,
        taskId: task.id, diagnostics: [],
      });
      setTaskStatus("running", task.group === "test" ? "running" : undefined);
      // Dev servers and watchers run in a live PTY. They remain interactive,
      // render ANSI output correctly, and are not cut short by task timeouts.
      if (task.group === "dev") {
        try {
          const started = await launchIdeDevTask(task, root);
          if (!started) setTaskStatus("failed");
        } finally {
          activeIdeTaskRuns.current.delete(runKey);
        }
        return;
      }
      dispatchWorkbench({
        type: "ide-upsert-output-channel",
        channel: {
          id: channelId,
          label: task.label,
          kind: task.group === "test" ? "test" : "task",
          lines: [`$ ${task.command} ${task.args.join(" ")}`],
          updatedAt: new Date().toISOString(),
        } satisfies OutputChannel,
      });
      dispatchWorkbench({
        type: "open-tool-panel",
        tab: task.group === "test" ? "test-results" : "output",
      });
      if (!isTauriRuntime()) {
        dispatchWorkbench({
          type: "ide-append-output",
          channelId,
          lines: ["Preview task completed."],
        });
        setTaskStatus("done", task.group === "test" ? "passed" : undefined);
        activeIdeTaskRuns.current.delete(runKey);
        return;
      }
      try {
        const output = await invoke<IdeCommandOutput>(
          task.group === "test" ? "test_run" : "task_run",
          {
            request: {
              workspacePath: root,
              ...(task.group === "test"
                ? { testIds: [task.id] }
                : { taskId: task.id }),
              command: task.command,
              args: task.args,
            },
          },
        );
        dispatchWorkbench({
          type: "ide-append-output",
          channelId,
          lines: [output.stdout, output.stderr].filter(Boolean),
        });
        dispatchWorkbench({
          type: "ide-set-task-diagnostics", workspacePath: root,
          taskId: task.id, diagnostics: output.diagnostics ?? [],
        });
        setTaskStatus(
          output.status === "done"
            ? "done"
            : output.status === "cancelled"
              ? "cancelled"
              : "failed",
          task.group === "test"
            ? output.status === "done"
              ? "passed"
              : "failed"
            : undefined,
        );
      } catch (error) {
        dispatchWorkbench({
          type: "ide-append-output",
          channelId,
          lines: [String(error)],
        });
        setTaskStatus("failed", task.group === "test" ? "failed" : undefined);
      } finally {
        activeIdeTaskRuns.current.delete(runKey);
      }
    },
    [
      notify,
      launchIdeDevTask,
      workbench.ide.testTree,
      workbench.preferences.workspaceTrust,
      workspaceActionRoot,
    ],
  );

  const stopIdeTask = useCallback(
    async (task: TaskDefinition) => {
      const root = workspaceActionRoot;
      if (!root) {
        return;
      }
      if (!isTauriRuntime()) {
        dispatchWorkbench({
          type: "ide-set-task-status",
          taskId: task.id,
          status: "cancelled",
        });
        return;
      }
      const terminalPane = workbench.terminalPanes.find(
        (pane) => pane.workspaceTaskId === task.id,
      );
      if (terminalPane) {
        try {
          const snapshot = await invoke<TerminalPaneSnapshot>(
            "stop_terminal_pane",
            { paneId: terminalPane.id },
          );
          dispatchWorkbench({
            type: "sync-terminal-pane-snapshot",
            paneId: snapshot.paneId,
            command: snapshot.command,
            projectPath: snapshot.workspacePath,
            workingDirectory: snapshot.workingDirectory,
            event: "stopped",
            output: snapshot.output ?? terminalPane.output,
            status: terminalStatusFromSnapshot(snapshot.status),
            hasForegroundJob: snapshot.hasForegroundJob ?? undefined,
          });
          dispatchWorkbench({
            type: "ide-set-task-status",
            taskId: task.id,
            status: "cancelled",
            lastRunAt: new Date().toISOString(),
            workspacePath: root,
            commandLine: [task.command, ...task.args].join(" "),
          });
        } catch (error) {
          notify("command-failed", "Could not stop the command", String(error));
        }
        return;
      }
      try {
        const stopped = await invoke<boolean>("task_cancel", {
          request: { workspacePath: root, taskId: task.id },
        });
        if (!stopped) {
          dispatchWorkbench({
            type: "ide-set-task-status",
            taskId: task.id,
            status: "cancelled",
            lastRunAt: new Date().toISOString(),
            workspacePath: root,
            commandLine: [task.command, ...task.args].join(" "),
          });
        }
      } catch (error) {
        notify("command-failed", "Could not stop the command", String(error));
      }
    },
    [notify, workbench.terminalPanes, workspaceActionRoot],
  );

  const createCustomIdeTask = useCallback(
    async (draft: CustomTaskDraft) => {
      const root = workspaceActionRoot;
      if (!root) {
        notify("command-failed", "Save blocked", "Open a workspace first");
        return;
      }
      if (!isTauriRuntime()) {
        const commandLine = draft.commandLine.trim();
        const [command = commandLine, ...args] = commandLine.split(/\s+/);
        dispatchWorkbench({
          type: "ide-set-tasks",
          tasks: [
            {
              id: `custom:preview-${workbench.ide.taskDefinitions.length + 1}`,
              label: draft.label?.trim() || commandLine,
              command,
              args,
              group: draft.group ?? "custom",
              status: "idle",
              source: "custom",
            },
            ...workbench.ide.taskDefinitions,
          ],
        });
        return;
      }
      try {
        const tasks = await invoke<TaskDefinition[]>("task_create_custom", {
          request: {
            workspacePath: root,
            commandLine: draft.commandLine,
            label: draft.label,
            group: draft.group,
            cwd: draft.cwd,
          },
        });
        dispatchWorkbench({
          type: "ide-set-tasks",
          tasks,
          workspacePath: root,
        });
      } catch (error) {
        notify("command-failed", "Could not save the command", String(error));
      }
    },
    [notify, workbench.ide.taskDefinitions, workspaceActionRoot],
  );

  const deleteCustomIdeTask = useCallback(
    async (task: TaskDefinition) => {
      const root = workspaceActionRoot;
      if (!root) {
        return;
      }
      if (!isTauriRuntime()) {
        dispatchWorkbench({
          type: "ide-set-tasks",
          tasks: workbench.ide.taskDefinitions.filter(
            (candidate) => candidate.id !== task.id,
          ),
        });
        return;
      }
      try {
        const tasks = await invoke<TaskDefinition[]>("task_delete_custom", {
          request: { workspacePath: root, taskId: task.id },
        });
        dispatchWorkbench({
          type: "ide-set-tasks",
          tasks,
          workspacePath: root,
        });
      } catch (error) {
        notify("command-failed", "Could not remove the command", String(error));
      }
    },
    [notify, workbench.ide.taskDefinitions, workspaceActionRoot],
  );

  const startIdeDebugSession = useCallback(
    async (command: string) => {
      const root = workspaceActionRoot;
      if (!root) {
        notify("command-failed", "Debug blocked", "Open a workspace first");
        return;
      }
      if (!isWorkspaceTrusted(workbench.preferences.workspaceTrust, root)) {
        notify(
          "command-failed",
          "Debug blocked in Restricted Mode",
          "Trust this workspace before starting a debug adapter",
        );
        return;
      }
      const adapter = command.trim().split(/\s+/)[0]?.split(/[\\/]/).pop();
      if (!adapter) {
        return;
      }
      const channelId = "debug-adapter";
      dispatchWorkbench({
        type: "ide-upsert-output-channel",
        channel: {
          id: channelId,
          label: "Debug Adapter",
          kind: "debug",
          lines: [`Initializing ${command}`],
          updatedAt: new Date().toISOString(),
        },
      });
      dispatchWorkbench({ type: "open-tool-panel", tab: "output" });
      if (!isTauriRuntime()) {
        dispatchWorkbench({
          type: "ide-set-debug-session",
          session: {
            id: `debug-preview-${Date.now()}`,
            name: `Debug (${adapter})`,
            adapter,
            status: "configured",
            message: "Preview adapter initialized",
            capabilities: [],
          },
        });
        return;
      }
      try {
        const session = await invoke<DebugSessionState>("debug_start", {
          request: {
            workspacePath: root,
            name: `Debug (${adapter})`,
            adapter,
            command,
            args: [],
          },
        });
        dispatchWorkbench({ type: "ide-set-debug-session", session });
        dispatchWorkbench({
          type: "ide-append-output",
          channelId,
          lines: [
            `${session.name}: ${session.message ?? "adapter ready"}`,
            session.capabilities?.length
              ? `Capabilities: ${session.capabilities.join(", ")}`
              : "No optional capabilities reported",
          ],
        });
      } catch (error) {
        dispatchWorkbench({
          type: "ide-append-output",
          channelId,
          lines: [String(error)],
        });
        notify("command-failed", "Debug adapter unavailable", String(error));
      }
    },
    [notify, workbench.preferences.workspaceTrust, workspaceActionRoot],
  );

  const sendIdeDebugCommand = useCallback(
    async (session: DebugSessionState, command: string) => {
      const channelId = "debug-adapter";
      if (!isTauriRuntime()) {
        dispatchWorkbench({
          type: "ide-set-debug-session",
          session: {
            ...session,
            status: command === "pause" ? "paused" : "running",
            message: `${command} sent in preview`,
          },
        });
        return;
      }
      try {
        const result = await invoke<Record<string, unknown>>("debug_send", {
          request: {
            sessionId: session.id,
            request: {
              command,
              arguments: ["continue", "pause", "next"].includes(command)
                ? { threadId: 1 }
                : {},
            },
          },
        });
        const response = result.response as
          { success?: boolean; message?: string } | undefined;
        const succeeded = response?.success !== false;
        dispatchWorkbench({
          type: "ide-set-debug-session",
          session: {
            ...session,
            status: succeeded
              ? command === "pause"
                ? "paused"
                : command === "threads"
                  ? session.status
                  : "running"
              : session.status,
            message: succeeded
              ? `${command} completed`
              : (response?.message ?? `${command} was rejected`),
            lastEvent: command,
          },
        });
        dispatchWorkbench({
          type: "ide-append-output",
          channelId,
          lines: [JSON.stringify(result, null, 2)],
        });
      } catch (error) {
        dispatchWorkbench({
          type: "ide-set-debug-session",
          session: { ...session, message: String(error) },
        });
        dispatchWorkbench({
          type: "ide-append-output",
          channelId,
          lines: [String(error)],
        });
      }
    },
    [],
  );

  const stopIdeDebugSession = useCallback(
    async (session: DebugSessionState) => {
      try {
        if (isTauriRuntime()) {
          await invoke("debug_stop", { sessionId: session.id });
        }
        dispatchWorkbench({
          type: "ide-set-debug-session",
          session: {
            ...session,
            status: "stopped",
            message: "Adapter stopped",
          },
        });
      } catch (error) {
        dispatchWorkbench({
          type: "ide-set-debug-session",
          session: { ...session, status: "failed", message: String(error) },
        });
      }
    },
    [],
  );

  const refreshWorkspaceTree = useCallback(async () => {
    const requestId = workspaceTreeRequestRef.current + 1;
    workspaceTreeRequestRef.current = requestId;
    if (workspaceRoots.length === 0) {
      return;
    }
    if (!isTauriRuntime()) {
      setFiles(
        workspaceRoots.flatMap((root, index) =>
          workspaceFilesForRoot(root, index === 0 ? previewFiles : []),
        ),
      );
      return;
    }
    try {
      const workspaceFiles = await Promise.all(
        workspaceRoots.map(async (root) => ({
          root,
          files: await invoke<WorkspaceFile[]>("watch_workspace", {
            workspacePath: root,
          }),
        })),
      );
      if (workspaceTreeRequestRef.current === requestId) {
        setFiles(
          workspaceFiles.flatMap(({ root, files: rootFiles }) =>
            workspaceFilesForRoot(root, rootFiles),
          ),
        );
      }
    } catch (error) {
      if (workspaceTreeRequestRef.current === requestId) {
        notify("command-failed", "Workspace refresh failed", String(error));
      }
    }
  }, [notify, workspaceRoots]);

  useEffect(() => {
    if (workspaceRoots.length > 1) void refreshWorkspaceTree();
  }, [refreshWorkspaceTree, workspaceRoots.length]);

  const createWorkspacePath = useCallback(
    async (
      kind: "file" | "directory",
      parentPath?: string,
      namedPath?: string,
    ) => {
      const root =
        workspaceRootForPath(workspaceRoots, parentPath) ?? workspaceRoots[0];
      if (!root) {
        notify("command-failed", "Create blocked", "Open a workspace first");
        return;
      }
      /* The Explorer's inline row already names the entry, so skip the dialog. */
      const entered =
        namedPath ??
        (await askTextValue({
          title: kind === "directory" ? "New folder" : "New file",
          label: kind === "directory" ? "Folder name" : "File name",
          message: parentPath
            ? `Inside ${parentPath}`
            : "Inside the workspace root",
          initialValue: parentPath ? `${parentPath}/` : "",
          confirmLabel: "Create",
          validate: (value) =>
            validateWorkspaceEntryName(workspaceEntryName(value)),
        }));
      const enteredPath = entered?.trim();
      if (!enteredPath) {
        return;
      }
      const path = absoluteWorkspaceFilePath(root, enteredPath);
      if (!isTauriRuntime()) {
        setFiles((current) => [
          ...current.filter((file) => file.path !== path),
          {
            path,
            kind,
            depth: Math.max(1, path.slice(root.length).split("/").length),
            workspacePath: root,
            relativePath: path.slice(root.length).replace(/^\/+/, ""),
          },
        ]);
        if (kind === "file") {
          setSelectedFile(path);
          dispatchWorkbench({
            type: "ide-upsert-buffer",
            buffer: {
              path,
              content: "",
              savedContent: "",
              sizeBytes: 0,
              truncated: false,
              status: "ready",
              updatedAt: new Date().toISOString(),
            },
          });
        }
        return;
      }
      try {
        await invoke("create_workspace_file", {
          request: { workspacePath: root, path, kind },
        });
        await refreshWorkspaceTree();
        notify(
          "tests-passed",
          kind === "file" ? "File created" : "Folder created",
          path,
        );
        if (kind === "file") {
          setSelectedFile(path);
          dispatchWorkbench({
            type: "ide-open-tab",
            tab: { path, title: workspaceName(path), dirty: false },
          });
        }
      } catch (error) {
        notify("command-failed", "Create failed", String(error));
      }
    },
    [notify, refreshWorkspaceTree, workspaceRoots],
  );

  /* The macOS WebView has no JavaScript dialog support, and the native alert
     looks nothing like Gyro, so confirmations open the in-app dialog. */
  useEffect(() => {
    setConfirmActionHandler((message) => askConfirmation(message));
    return () => setConfirmActionHandler(undefined);
  }, []);

  const renameWorkspacePath = useCallback(
    async (fromPath: string, nextName: string) => {
      const root = workspaceRootForPath(workspaceRoots, fromPath);
      if (!root || !fromPath) {
        return;
      }
      if (fromPath === root) {
        notify(
          "command-failed",
          "Rename blocked",
          "Workspace folder roots cannot be renamed from Gyro",
        );
        return;
      }
      const affectedEditorPaths = workbench.ide.tabs
        .map((tab) => tab.path)
        .filter((path) => editorPathMatches(path, fromPath));
      if (
        affectedEditorPaths.some((path) =>
          editorBufferHasUnsavedChanges(workbench.ide.buffers[path]),
        )
      ) {
        notify(
          "command-failed",
          "Rename blocked",
          "Save or revert the file first",
        );
        return;
      }
      /* The Explorer collects the new name in its own inline row. Rename must
         never depend on window.prompt: WKWebView returns null for it, so every
         rename on macOS used to cancel itself with no feedback. Only the
         basename changes, so the entry stays in its current folder. */
      const requestedName = nextName.trim();
      const fromPathParent = fromPath.includes("/")
        ? fromPath.slice(0, fromPath.lastIndexOf("/"))
        : "";
      const toPath = requestedName
        ? absoluteWorkspaceFilePath(root, `${fromPathParent}/${requestedName}`)
        : undefined;
      if (!toPath || toPath === fromPath) {
        return;
      }
      if (!isTauriRuntime()) {
        setFiles((current) =>
          current.map((file) =>
            file.path === fromPath || file.path.startsWith(`${fromPath}/`)
              ? {
                  ...file,
                  path: `${toPath}${file.path.slice(fromPath.length)}`,
                }
              : file,
          ),
        );
      } else {
        try {
          await invoke("rename_workspace_path", {
            request: { workspacePath: root, fromPath, toPath },
          });
          await refreshWorkspaceTree();
        } catch (error) {
          notify("command-failed", "Rename failed", String(error));
          return;
        }
      }
      dispatchWorkbench({ type: "ide-rename-path", fromPath, toPath });
      disposeEditorModels(affectedEditorPaths);
      if (selectedFile && editorPathMatches(selectedFile, fromPath)) {
        setSelectedFile(renameEditorPath(selectedFile, fromPath, toPath));
      }
      notify("tests-passed", "Path renamed", toPath);
    },
    [
      activeSessionGoal,
      activeSessionId,
      activeChatMode,
      notify,
      refreshWorkspaceTree,
      selectedFile,
      workbench.ide.buffers,
      workbench.ide.tabs,
      workspaceRoots,
    ],
  );

  /* A model, a second window or a script can rename or delete a file this
     editor has open. The explorer's own commands announce themselves on the
     same event, so one listener follows every mutation, whoever made it. */
  type WorkspacePathChange = {
    action: "created" | "renamed" | "moved" | "deleted";
    path: string;
    destination?: string;
    kind?: string;
    origin: "ui" | "model";
  };

  const workspacePathChanged = useRef<(change: WorkspacePathChange) => void>(
    () => {},
  );
  useEffect(() => {
    workspacePathChanged.current = (change) => {
      if (change.action === "deleted") {
        const dirty = selectedFile && editorBufferHasUnsavedChanges(editorBuffersRef.current[selectedFile]);
        dispatchWorkbench({ type: "ide-delete-path", path: change.path });
        // Model lifetime follows the reducer's retained dirty tabs/buffers.
        if (!dirty && selectedFile && editorPathMatches(selectedFile, change.path)) {
          setSelectedFile(undefined);
        }
        return;
      }
      if (change.action === "created" || !change.destination) {
        return;
      }
      dispatchWorkbench({
        type: "ide-rename-path",
        fromPath: change.path,
        toPath: change.destination,
      });
      disposeEditorModels([change.path, change.destination]);
      if (selectedFile && editorPathMatches(selectedFile, change.path)) {
        setSelectedFile(
          renameEditorPath(selectedFile, change.path, change.destination),
        );
      }
    };
  });

  const [workspacePathUndo, setWorkspacePathUndo] =
    useState<WorkspacePathUndoOffer | null>(null);
  const refreshWorkspacePathUndo = useCallback(async () => {
    if (!isTauriRuntime()) {
      setWorkspacePathUndo(null);
      return;
    }
    try {
      setWorkspacePathUndo(
        await invoke<WorkspacePathUndoOffer | null>("peek_workspace_path_undo"),
      );
    } catch {
      setWorkspacePathUndo(null);
    }
  }, []);

  useEffect(() => {
    let disposed = false;
    let stop: (() => void) | undefined;
    void refreshWorkspacePathUndo();
    void listen<WorkspacePathChange>(
      "gyro://workspace-paths-changed",
      (event) => {
        workspacePathChanged.current(event.payload);
        void refreshWorkspacePathUndo();
      },
    ).then((unlisten) => {
      if (disposed) {
        unlisten();
        return;
      }
      stop = unlisten;
    });
    return () => {
      disposed = true;
      stop?.();
    };
  }, [refreshWorkspacePathUndo]);

  const deleteWorkspacePath = useCallback(
    async (path: string) => {
      const root = workspaceRootForPath(workspaceRoots, path);
      if (!root || !path) {
        return;
      }
      if (path === root) {
        notify(
          "command-failed",
          "Delete blocked",
          "Remove workspace folders without deleting them from disk",
        );
        return;
      }
      const affectedEditorPaths = workbench.ide.tabs
        .map((tab) => tab.path)
        .filter((tabPath) => editorPathMatches(tabPath, path));
      const buffer = workbench.ide.buffers[path];
      if (
        affectedEditorPaths.some((editorPath) =>
          editorBufferHasUnsavedChanges(workbench.ide.buffers[editorPath]),
        )
      ) {
        notify(
          "command-failed",
          "Delete blocked",
          "Save or revert the file first",
        );
        return;
      }
      if (!(await confirmAction(`Move ${path} to the Trash?`))) {
        return;
      }
      if (!isTauriRuntime()) {
        setFiles((current) =>
          current.filter(
            (file) => file.path !== path && !file.path.startsWith(`${path}/`),
          ),
        );
      } else {
        try {
          await invoke("delete_workspace_path", {
            request: {
              workspacePath: root,
              path,
              expectedHash: buffer?.contentHash,
            },
          });
          await refreshWorkspaceTree();
        } catch (error) {
          notify("command-failed", "Delete failed", String(error));
          return;
        }
      }
      dispatchWorkbench({ type: "ide-delete-path", path });
      disposeEditorModels(affectedEditorPaths);
      if (selectedFile && editorPathMatches(selectedFile, path)) {
        setSelectedFile(undefined);
      }
      notify("tests-passed", "Path deleted", path);
    },
    [
      notify,
      refreshWorkspaceTree,
      selectedFile,
      workbench.ide.buffers,
      workbench.ide.tabs,
      workspaceRoots,
    ],
  );

  const moveWorkspacePath = useCallback(
    async (fromPath: string, destinationDirectory: string) => {
      const plan = planWorkspaceMove(
        workspaceRoots,
        fromPath,
        destinationDirectory,
      );
      if (plan.kind === "noop") return;
      if (plan.kind === "blocked") {
        notify("command-failed", "Move blocked", plan.reason);
        return;
      }
      const affectedEditorPaths = workbench.ide.tabs
        .map((tab) => tab.path)
        .filter((path) => editorPathMatches(path, plan.fromPath));
      if (
        affectedEditorPaths.some((path) =>
          editorBufferHasUnsavedChanges(workbench.ide.buffers[path]),
        )
      ) {
        notify(
          "command-failed",
          "Move blocked",
          "Save or revert the file first",
        );
        return;
      }
      const name = plan.toPath.slice(plan.toPath.lastIndexOf("/") + 1);
      if (isTauriRuntime()) {
        try {
          await invoke("stat_workspace_file", {
            workspacePath: plan.root,
            path: plan.toPath,
          });
          await confirmAction(
            `${name} already exists in that folder, so the move was not applied.`,
          );
          return;
        } catch {
          // The destination name is free. stat_workspace_file throws when the
          // path is missing, which is the only case rename will accept.
        }
      }
      try {
        await invoke("rename_workspace_path", {
          request: {
            workspacePath: plan.root,
            fromPath: plan.fromPath,
            toPath: plan.toPath,
          },
        });
        await refreshWorkspaceTree();
      } catch (error) {
        notify("command-failed", "Move failed", String(error));
        return;
      }
      dispatchWorkbench({
        type: "ide-rename-path",
        fromPath: plan.fromPath,
        toPath: plan.toPath,
      });
      disposeEditorModels(affectedEditorPaths);
      if (selectedFile && editorPathMatches(selectedFile, plan.fromPath)) {
        setSelectedFile(
          renameEditorPath(selectedFile, plan.fromPath, plan.toPath),
        );
      }
      notify("tests-passed", "Moved", `${plan.fromPath} → ${plan.toPath}`);
    },
    [
      notify,
      refreshWorkspaceTree,
      selectedFile,
      workbench.ide.buffers,
      workbench.ide.tabs,
      workspaceRoots,
    ],
  );

  const duplicateWorkspacePath = useCallback(
    async (path: string) => {
      if (!path) return;
      const root = workspaceRootForPath(workspaceRoots, path);
      if (!root) return;
      try {
        const created = await invoke<{ path: string }>(
          "duplicate_workspace_path",
          {
            request: { workspacePath: root, path },
          },
        );
        await refreshWorkspaceTree();
        notify("tests-passed", "Duplicated", created.path);
      } catch (error) {
        notify("command-failed", "Duplicate failed", String(error));
      }
    },
    [notify, refreshWorkspaceTree, workspaceRoots],
  );

  const revealWorkspacePath = useCallback(
    async (path: string) => {
      if (!path) return;
      const root = workspaceRootForPath(workspaceRoots, path);
      if (!root) return;
      try {
        // Explorer paths are already absolute. Joining the root again points
        // Finder at a path that does not exist.
        await revealItemInDir(absoluteWorkspaceFilePath(root, path));
      } catch (error) {
        notify("command-failed", "Reveal failed", String(error));
      }
    },
    [notify, workspaceRoots],
  );

  const undoWorkspacePathChange = useCallback(async () => {
    try {
      const undone = await invoke<boolean>("undo_workspace_path");
      await refreshWorkspacePathUndo();
      if (!undone) {
        notify(
          "command-failed",
          "Nothing to undo",
          "No path change is pending",
        );
        return;
      }
      await refreshWorkspaceTree();
    } catch (error) {
      notify("command-failed", "Undo failed", String(error));
    }
  }, [notify, refreshWorkspacePathUndo, refreshWorkspaceTree]);

  const redoWorkspacePathChange = useCallback(async () => {
    try {
      const redone = await invoke<boolean>("redo_workspace_path");
      await refreshWorkspacePathUndo();
      if (!redone) {
        notify(
          "command-failed",
          "Nothing to redo",
          "No path change is pending",
        );
        return;
      }
      await refreshWorkspaceTree();
    } catch (error) {
      notify("command-failed", "Redo failed", String(error));
    }
  }, [notify, refreshWorkspacePathUndo, refreshWorkspaceTree]);

  // ⌘Z / ⇧⌘Z for file operations. Monaco and text fields keep their own undo
  // stacks; the workspace journal only takes over when focus is elsewhere.
  useEffect(() => {
    const onUndoKey = (event: KeyboardEvent) => {
      if (remoteWorkspaceVisible.current) return;
      if (
        !(event.metaKey || event.ctrlKey) ||
        event.key.toLowerCase() !== "z"
      ) {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (
        target?.closest(
          "input, textarea, [contenteditable='true'], .monaco-editor",
        )
      ) {
        return;
      }
      event.preventDefault();
      if (event.shiftKey) {
        void redoWorkspacePathChange();
      } else {
        void undoWorkspacePathChange();
      }
    };
    window.addEventListener("keydown", onUndoKey);
    return () => window.removeEventListener("keydown", onUndoKey);
  }, [redoWorkspacePathChange, undoWorkspacePathChange]);

  const openSourceControlDiffForRoot = useCallback(
    async (root: string, path: string, staged: boolean) => {
      const file = scopedIde.sourceControl.files.find(
        (file) => file.path === path && file.staged === staged,
      );
      const reviewPath = `gyro-diff:${encodeURIComponent(root)}:${staged ? "index" : "worktree"}:${encodeURIComponent(path)}`;
      dispatchWorkbench({
        type: "ide-open-tab",
        tab: {
          path: reviewPath,
          title: `${workspaceName(path)} (${staged ? "Index" : "Working Tree"})`,
          dirty: false,
          preview: true,
          sourceControlDiff: {
            workspacePath: root,
            path,
            originalPath: file?.originalPath,
            staged,
          },
        },
      });
      setSelectedFile(reviewPath);
      dispatchWorkbench({ type: "close-tool-panel" });
    },
    [scopedIde.sourceControl.files],
  );

  const openSourceControlDiff = useCallback(
    async (path: string, staged: boolean) => {
      const root = workspaceActionRoot;
      if (root) {
        await openSourceControlDiffForRoot(root, path, staged);
      }
    },
    [openSourceControlDiffForRoot, workspaceActionRoot],
  );

  const loadInlineChangeDiff = useCallback(
    async (path: string, workspaceOverride?: string) => {
      const root = workspaceOverride ?? activeSession?.workspacePath ?? workspacePath;
      if (!root) {
        throw new Error("Open a workspace to inspect this change.");
      }
      if (!isTauriRuntime()) {
        return `diff --git a/${path} b/${path}\n@@ Preview @@\n+Inline diff preview for ${path}`;
      }

      const normalizedPath = path.replaceAll("\\", "/");
      const normalizedRoot = root.replaceAll("\\", "/").replace(/\/$/, "");
      const relativePath = normalizedPath.startsWith(`${normalizedRoot}/`)
        ? normalizedPath.slice(normalizedRoot.length + 1)
        : normalizedPath;
      const file = sourceControlForWorkspace(workbench.ide.sourceControl, root)?.files.find((item) => {
        const candidate = item.path.replaceAll("\\", "/");
        return candidate === normalizedPath || candidate === relativePath;
      });
      const requests: Array<Promise<IdeCommandOutput>> = [];
      if (file?.staged) {
        requests.push(
          invoke<IdeCommandOutput>("git_diff", {
            request: { workspacePath: root, path, staged: true },
          }),
        );
      }
      requests.push(
        invoke<IdeCommandOutput>("git_diff", {
          request: { workspacePath: root, path, staged: false },
        }),
      );
      const outputs = await Promise.all(requests);
      const diff = outputs
        .filter((output) => output.status === "done" || output.status === "output-limit")
        .map((output) => output.stdout)
        .filter((output) => output.trim())
        .join("\n");
      if (diff) return diff;

      if (file?.state === "untracked" || file?.state === "added") {
        const content = await invoke<WorkspaceFileContent>(
          "read_workspace_file_full",
          { workspacePath: root, path },
        );
        return untrackedWorkspaceFileDiff(path, content);
      }
      return "";
    },
    [
      activeSession?.workspacePath,
      workspacePath,
      workbench.ide.sourceControl,
    ],
  );

  const loadComparisonDiff = useCallback(
    (
      file: { path: string; originalPath?: string; staged?: boolean },
      comparison: "working-tree" | "index" | "branch",
    ) =>
      loadGitComparisonDiff(
        activeSession?.workspacePath ?? workspacePath,
        file,
        comparison,
        isTauriRuntime(),
      ),
    [activeSession?.workspacePath, workspacePath],
  );

  /**
   * End-of-turn file review, in "Ask first" only.
   *
   * Every edit in this mode was approved before it was written, so the card at
   * the end of a turn is a reading pass over work that already landed. Keeping
   * a file records that it was read; it applies and reverts nothing.
   */
  const activeChatAccessConfig = configForChat(activeSession, activeDraftKey);
  const isFileReviewEnabled =
    Boolean(config.changeSummariesEnabled) &&
    !activeChatAccessConfig.fullAccess &&
    activeChatAccessConfig.requireCommandApproval &&
    activeChatAccessConfig.requireFileEditApproval;
  const [fileReviewSummariesBySession, setFileReviewSummariesBySession] =
    useState<Record<string, Record<string, FileReviewSummary[]>>>({});
  const [fileReviewPendingTurnIds, setFileReviewPendingTurnIds] = useState<
    string[]
  >([]);
  /**
   * Turns whose summary call has already been made, keyed by what was actually
   * described. A turn that keeps editing produces a new key; a turn that is
   * merely re-rendered does not, so the user is billed once per state.
   */
  const fileReviewRequestedRef = useRef(new Set<string>());
  const activeFileReviewSummaries = activeSessionId
    ? fileReviewSummariesBySession[activeSessionId]
    : undefined;

  useEffect(() => {
    if (!isFileReviewEnabled || !isTauriRuntime()) return;
    // A summary describes a finished turn. Asking while the provider is still
    // working would describe a half-written file and would compete with the
    // run itself for the session's single provider slot.
    if (!activeSessionId || isActiveSessionSending) return;
    // A queued turn is about to take that slot. Summarizing now would hold it
    // and turn the queued send away as "already running", so a Steer that just
    // stopped an editing turn would need a second click to go through.
    if (
      (chatMessageQueues[activeSessionId]?.length ?? 0) > 0 ||
      queuedChatDispatchesRef.current.has(activeSessionId)
    ) {
      return;
    }
    const target = latestFileReviewTurn(events);
    if (!target) return;
    const root = activeSession?.workspacePath ?? workspacePath;
    if (!root) return;
    const sessionId = activeSessionId;
    const { turnId } = target;
    const key = [
      sessionId,
      turnId,
      ...target.files.map(
        (file) => `${file.path}:${file.additions}:${file.deletions}`,
      ),
    ].join("|");
    if (fileReviewRequestedRef.current.has(key)) return;
    fileReviewRequestedRef.current.add(key);

    const sessionModel = {
      ...selectedSessionModelFromConfig(config),
      ...sessionModelSelectionFromSession(
        sessions.find((session) => session.id === sessionId),
      ),
    };

    setFileReviewPendingTurnIds((current) =>
      current.includes(turnId) ? current : [...current, turnId],
    );
    void (async () => {
      try {
        const files = await Promise.all(
          target.files.map(async (file) => {
            // A file whose diff cannot be read still gets a row; it just falls
            // back to its counts rather than borrowing another file's prose.
            const diff = await loadInlineChangeDiff(file.path).catch(() => "");
            return {
              path: file.path,
              diff,
              additions: file.additions,
              deletions: file.deletions,
            };
          }),
        );
        const summaries = await invoke<FileReviewSummary[]>(
          "summarize_file_changes",
          {
            request: {
              sessionId,
              turnId,
              workspacePath: root,
              providerId: sessionModel.providerId ?? config.selectedProviderId,
              providerLabel: sessionModel.providerLabel,
              modelId: sessionModel.modelId,
              modelLabel: sessionModel.modelLabel,
              files,
            },
          },
        );
        setFileReviewSummariesBySession((current) => ({
          ...current,
          [sessionId]: { ...current[sessionId], [turnId]: summaries },
        }));
      } catch (error) {
        // The card renders from counts without this, so a failed description is
        // not worth a notification.
        console.warn("could not summarize the turn's changes", error);
      } finally {
        setFileReviewPendingTurnIds((current) =>
          current.filter((id) => id !== turnId),
        );
      }
    })();
  }, [
    activeSession?.workspacePath,
    activeSessionId,
    chatMessageQueues,
    config,
    events,
    isActiveSessionSending,
    isFileReviewEnabled,
    loadInlineChangeDiff,
    sessions,
    workspacePath,
  ]);

  const reviewWorkspaceWithAgent = useCallback((path?:string)=>{
    if(!isTauriRuntime()||!activeSession)return;
    const root=activeSession.workspaceIdentity?.roots.find(root=>root.path===workspaceActionRoot);
    if(!root && activeSession.workspacePath!==workspaceActionRoot){notify("command-failed","Choose a chat for this project","The Workspace review root must belong to the implementing chat.");return;}
    setWorkspaceReviewEntry({sessionId:activeSession.id,rootId:root?.id,scope:{kind:"uncommitted"},paths:path?[path]:undefined,token:Date.now()});
    dispatchWorkbench({type:"select-sessions"});openCompanionTab("review",SOLO_CHAT_PANE_ID);
  },[activeSession,workspaceActionRoot,notify,openCompanionTab]);

  const reviewTerminalChanges = useCallback(
    (file?: SourceControlState["files"][number]) => {
      if (!selectedTerminalSourceControl?.available) {
        return;
      }
      dispatchWorkbench({
        type: "ide-set-source-control",
        sourceControl: selectedTerminalSourceControl,
      });
      dispatchWorkbench({ type: "ide-select-view", view: "source-control" });
      dispatchWorkbench({ type: "select-workspace-layout", layout: "code" });
      // Status paths are relative to the folder it was read for, not the repo.
      const root =
        selectedTerminalPane?.workingDirectory ??
        activeSession?.workspacePath ??
        workspacePath;
      if (file && root) {
        void openSourceControlDiffForRoot(root, file.path, file.staged);
      }
    },
    [
      activeSession?.workspacePath,
      openSourceControlDiffForRoot,
      selectedTerminalPane?.workingDirectory,
      selectedTerminalSourceControl,
      workspacePath,
    ],
  );

  const commitSourceControl = useCallback(
    async (message: string) => {
      const root = workspaceActionRoot;
      if (!root || !message.trim()) {
        return;
      }
      if (!isWorkspaceTrusted(workbench.preferences.workspaceTrust, root)) {
        notify(
          "command-failed",
          "Commit blocked in Restricted Mode",
          workspaceName(root),
        );
        return;
      }
      if (!isTauriRuntime()) {
        notify("tests-passed", "Commit created", message);
        return;
      }
      try {
        const hasStaged = scopedIde.sourceControl.files.some(
          (file) => file.staged,
        );
        const hasUnstaged = scopedIde.sourceControl.files.some(
          (file) => !file.staged,
        );
        // VS Code-style "Commit All": stage remaining changes when nothing is staged.
        if (!hasStaged && hasUnstaged) {
          for (const file of scopedIde.sourceControl.files.filter(
            (item) => !item.staged,
          )) {
            await invoke<SourceControlState>("git_stage", {
              request: { workspacePath: root, path: file.path },
            });
          }
        }
        const output = await invoke<IdeCommandOutput>("git_commit", {
          request: { workspacePath: root, message: message.trim() },
        });
        dispatchWorkbench({
          type: "ide-upsert-output-channel",
          channel: {
            id: "git",
            label: "Git",
            kind: "system",
            lines: [output.stdout, output.stderr].filter(Boolean),
            updatedAt: new Date().toISOString(),
          },
        });
        refreshIdeServices(root);
        void refreshWorkspaceBranches(root);
        // A commit git refused — an identity it does not know, a hook that
        // said no — still answers with output rather than an error. Reporting
        // it as created would leave the user believing work was saved that
        // was not, so the exit status is what decides which notice this is.
        if (output.status !== "done") {
          notify(
            "command-failed",
            "Commit failed",
            gitOutputDetail(output) ?? "git could not create the commit",
          );
          return;
        }
        notify("tests-passed", "Commit created", message.trim());
      } catch (error) {
        notify("command-failed", "Commit failed", String(error));
        refreshIdeSourceControl(root);
      }
    },
    [
      notify,
      refreshIdeServices,
      refreshIdeSourceControl,
      refreshWorkspaceBranches,
      scopedIde.sourceControl.files,
      workbench.preferences.workspaceTrust,
      workspaceActionRoot,
    ],
  );

  /**
   * Send the branch's commits to its remote.
   *
   * A commit only reaches GitHub when it is pushed, so this is the other half
   * of the commit button rather than a separate feature. A branch that has
   * never been published is published here, which is the state a new branch
   * spends its first push in.
   */
  const pushSourceControl = useCallback(async () => {
    const root = workspaceActionRoot;
    if (!root || !isTauriRuntime()) {
      return;
    }
    if (!isWorkspaceTrusted(workbench.preferences.workspaceTrust, root)) {
      notify(
        "command-failed",
        "Push blocked in Restricted Mode",
        workspaceName(root),
      );
      return;
    }
    const publishing = !scopedIde.sourceControl.upstream;
    setSourceControlSyncing(true);
    try {
      const result = await invoke<GitSyncResult>("git_push", {
        request: { workspacePath: root, setUpstream: publishing },
      });
      dispatchWorkbench({
        type: "ide-set-source-control",
        sourceControl: result.status,
      });
      dispatchWorkbench({
        type: "ide-upsert-output-channel",
        channel: {
          id: "git",
          label: "Git",
          kind: "system",
          lines: [result.output.stdout, result.output.stderr].filter(Boolean),
          updatedAt: new Date().toISOString(),
        },
      });
      if (result.output.status !== "done") {
        notify(
          "command-failed",
          publishing ? "Publish failed" : "Push failed",
          gitOutputDetail(result.output) ?? "git could not reach the remote",
        );
        return;
      }
      void refreshWorkspaceBranches(root);
      notify(
        "tests-passed",
        publishing ? "Branch published" : "Pushed to remote",
        result.status.upstream ?? result.status.branch ?? workspaceName(root),
      );
    } catch (error) {
      notify("command-failed", "Push failed", String(error));
      refreshIdeSourceControl(root);
    } finally {
      setSourceControlSyncing(false);
    }
  }, [
    notify,
    refreshIdeSourceControl,
    refreshWorkspaceBranches,
    scopedIde.sourceControl.upstream,
    workbench.preferences.workspaceTrust,
    workspaceActionRoot,
  ]);

  /**
   * Bring the branch level with its remote before pushing on top of it.
   *
   * The pull is fast-forward only, so a branch that has genuinely diverged
   * says so instead of quietly growing a merge commit nobody asked for.
   */
  const pullSourceControl = useCallback(async () => {
    const root = workspaceActionRoot;
    if (!root || !isTauriRuntime()) {
      return;
    }
    if (!isWorkspaceTrusted(workbench.preferences.workspaceTrust, root)) {
      notify(
        "command-failed",
        "Pull blocked in Restricted Mode",
        workspaceName(root),
      );
      return;
    }
    setSourceControlSyncing(true);
    try {
      const result = await invoke<GitSyncResult>("git_pull", {
        request: { workspacePath: root },
      });
      dispatchWorkbench({
        type: "ide-set-source-control",
        sourceControl: result.status,
      });
      dispatchWorkbench({
        type: "ide-upsert-output-channel",
        channel: {
          id: "git",
          label: "Git",
          kind: "system",
          lines: [result.output.stdout, result.output.stderr].filter(Boolean),
          updatedAt: new Date().toISOString(),
        },
      });
      if (result.output.status !== "done") {
        notify(
          "command-failed",
          "Pull failed",
          gitOutputDetail(result.output) ?? "git could not reach the remote",
        );
        return;
      }
      refreshIdeServices(root);
      if (ideSourceControlRootRef.current === root) {
        void refreshWorkspaceBranches(root);
      }
      notify(
        "tests-passed",
        "Pulled from remote",
        result.status.upstream ?? result.status.branch ?? workspaceName(root),
      );
    } catch (error) {
      notify("command-failed", "Pull failed", String(error));
      refreshIdeSourceControl(root);
    } finally {
      setSourceControlSyncing(false);
    }
  }, [
    notify,
    refreshIdeServices,
    refreshIdeSourceControl,
    refreshWorkspaceBranches,
    workbench.preferences.workspaceTrust,
    workspaceActionRoot,
  ]);

  const githubRequests = useMemo(
    () =>
      createGithubRefreshController({ invoke, dispatch: dispatchWorkbench }),
    [dispatchWorkbench],
  );
  const githubRerunsRef = useRef(new Set<string>());
  useLayoutEffect(() => {
    githubRequests.setWorkspace(workspaceActionRoot);
    dispatchWorkbench({ type: "github-reset" });
    return () => githubRequests.setWorkspace(undefined);
  }, [githubRequests, workspaceActionRoot]);

  const refreshGithub = useCallback(
    (root: string, options?: GithubRefreshOptions) =>
      isTauriRuntime()
        ? githubRequests.refresh(root, options)
        : Promise.resolve(),
    [githubRequests],
  );

  // Probe GitHub once per workspace rather than on every IDE refresh: each
  // probe spawns `gh` and talks to the network, so it is far too costly to
  // attach to staging or committing.
  useEffect(() => {
    if (!workspaceActionRoot) {
      return;
    }
    void refreshGithub(workspaceActionRoot);
  }, [refreshGithub, workspaceActionRoot]);

  // Read git as soon as we know the workspace root. Session preparation also
  // reports a status, but Workspace can be opened with no active chat, and
  // without this the panel keeps the empty default and claims Git is not ready.
  useEffect(() => {
    refreshIdeSourceControl(workspaceActionRoot);
  }, [refreshIdeSourceControl, workspaceActionRoot]);

  const hasActiveGithubRun = workbench.ide.github.runs.some(
    (run) => run.state === "queued" || run.state === "in-progress",
  );
  const isSourceControlVisible =
    workbench.activeDestination === "workspace" &&
    workbench.ide.activeView === "source-control";
  const {
    checkRemoteChanges,
    isRemoteChecking,
    remoteCheckFailed,
    remoteCheckMessage,
  } = useRemoteCheck({
    root: workspaceActionRoot,
    sourceControl: scopedIde.sourceControl,
    visible: isSourceControlVisible,
    trusted: workspaceActionRoot
      ? isWorkspaceTrusted(
          workbench.preferences.workspaceTrust,
          workspaceActionRoot,
        )
      : false,
    currentRoot: ideSourceControlRootRef,
    dispatch: dispatchWorkbench,
    notify,
    onBranchesChanged: refreshWorkspaceBranches,
  });

  // Watcher events drive local status. Reconcile on return and periodically
  // while Workspace is visible for volumes that miss filesystem events.
  useEffect(() => {
    if (!workspaceActionRoot || !isTauriRuntime()) return;
    const onReturn = () => {
      if (document.visibilityState !== "visible" || !document.hasFocus()) return;
      void refreshIdeSourceControl(workspaceActionRoot);
      if (composerBranchRoot) void refreshWorkspaceBranches(composerBranchRoot, true);
      if (workspaceActionRoot !== composerBranchRoot && workbench.activeDestination === "workspace")
        void refreshWorkspaceBranches(workspaceActionRoot, true);
    };
    if (workbench.activeDestination === "workspace" && document.hasFocus()) {
      void refreshIdeSourceControl(workspaceActionRoot);
    }
    const gitRead = {
      priority: () => 0,
      read: async () => {
        if (document.visibilityState === "visible" && document.hasFocus())
          await refreshIdeSourceControl(workspaceActionRoot);
      },
    };
    const polling = !watchedWorkspaceRoots.has(workspaceActionRoot);
    const stop = workbench.activeDestination === "workspace" ? routineRefresh(() => {
      if (document.visibilityState !== "visible" || !document.hasFocus()) return;
      backgroundReads.queue(gitRead);
      backgroundReads.drain();
    }, polling ? 5_000 : 20_000, polling) : undefined;
    const stopFocus = onWorkbenchReturn(onReturn);
    return () => {
      stop?.();
      backgroundReads.cancel(gitRead);
      stopFocus();
    };
  }, [
    composerBranchRoot, refreshIdeSourceControl, refreshWorkspaceBranches,
    watchedWorkspaceRoots, workbench.activeDestination, workspaceActionRoot,
  ]);
  useEffect(() => {
    if (!workspaceActionRoot || !isSourceControlVisible) return;
    const refresh = () => {
      if (document.visibilityState !== "visible" || !document.hasFocus() || navigator.onLine === false) return;
      void refreshGithub(workspaceActionRoot, { background: "all" });
    };
    refresh();
    const stop = routineRefresh(refresh, GITHUB_IDLE_INTERVAL_MS);
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      stop();
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [refreshGithub, isSourceControlVisible, workspaceActionRoot]);
  useEffect(() => {
    if (!workspaceActionRoot || !isSourceControlVisible || !hasActiveGithubRun) return;
    const refresh = () => {
      if (document.visibilityState !== "visible" || !document.hasFocus() || navigator.onLine === false) return;
      void refreshGithub(workspaceActionRoot, { background: "runs" });
    };
    const stop = routineRefresh(refresh, GITHUB_ACTIVE_RUN_INTERVAL_MS, true);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      stop();
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [hasActiveGithubRun, isSourceControlVisible, refreshGithub, workspaceActionRoot]);

  const selectGithubRun = useCallback(
    (runId: number) => {
      const root = workspaceActionRoot;
      if (!root || !isTauriRuntime()) return;
      githubRequests.beginRequest(root, "detail");
      githubRequests.beginRequest(root, "logs");
      dispatchWorkbench({
        type: "github-select-run",
        runId: workbench.ide.github.selectedRunId === runId ? undefined : runId,
      });
    },
    [githubRequests, workbench.ide.github.selectedRunId, workspaceActionRoot],
  );

  // Refresh the selected run's jobs together with the run list. Responses
  // from a collapsed run or a different repository must never reopen it.
  useEffect(() => {
    const root = workspaceActionRoot;
    const runId = workbench.ide.github.selectedRunId;
    if (!root || runId === undefined || !isTauriRuntime()) return;
    const isCurrent = githubRequests.beginRequest(root, "detail");
    let cancelled = false;
    void invoke<GithubWorkflowRunDetail>("github_workflow_run_detail", {
      request: { workspacePath: root, runId },
    })
      .then((detail) => {
        if (!cancelled && isCurrent())
          dispatchWorkbench({ type: "github-set-run-detail", detail });
      })
      .catch((error) => {
        if (!cancelled && isCurrent())
          dispatchWorkbench({ type: "github-error", error: String(error) });
      });
    return () => {
      cancelled = true;
    };
  }, [
    githubRequests,
    workbench.ide.github.selectedRunId,
    workbench.ide.github.runs,
    workspaceActionRoot,
  ]);

  /**
   * Load a run's failed-step logs into the Output panel, which is already the
   * home for long command output.
   */
  const viewGithubRunLogs = useCallback(
    async (runId: number) => {
      const root = workspaceActionRoot;
      if (!root || !isTauriRuntime()) {
        return;
      }
      const isCurrent = githubRequests.beginRequest(root, "logs");
      try {
        const logs = await invoke<string>("github_workflow_logs", {
          request: { workspacePath: root, runId, failedOnly: true },
        });
        if (!isCurrent()) return;
        const lines = logs.trim()
          ? logs.split("\n")
          : ["No failed-step logs for this run."];
        dispatchWorkbench({ type: "github-set-run-logs", runId, logs });
        dispatchWorkbench({
          type: "ide-upsert-output-channel",
          channel: {
            id: "github-actions",
            label: "GitHub Actions",
            kind: "system",
            lines,
            updatedAt: new Date().toISOString(),
          },
        });
        dispatchWorkbench({
          type: "ide-select-output-channel",
          channelId: "github-actions",
        });
        dispatchWorkbench({ type: "open-tool-panel", tab: "output" });
      } catch (error) {
        if (isCurrent())
          notify(
            "command-failed",
            "Could not read workflow logs",
            String(error),
          );
      }
    },
    [githubRequests, notify, workspaceActionRoot],
  );

  const rerunGithubRun = useCallback(
    async (runId: number, failedOnly: boolean) => {
      const root = workspaceActionRoot;
      if (!root || !isTauriRuntime()) {
        return;
      }
      const key = JSON.stringify([root, runId]);
      if (githubRerunsRef.current.has(key)) return;
      githubRerunsRef.current.add(key);
      try {
        await invoke<void>("github_rerun_workflow", {
          request: { workspacePath: root, runId, failedOnly },
        });
        notify(
          "tests-passed",
          failedOnly ? "Re-running failed jobs" : "Re-running workflow",
          `Run ${runId}`,
        );
        // Refresh failure must not reclassify an accepted mutation as failed.
        void refreshGithub(root, { force: true });
      } catch (error) {
        notify("command-failed", "Re-run failed", String(error));
      } finally {
        githubRerunsRef.current.delete(key);
      }
    },
    [notify, refreshGithub, workspaceActionRoot],
  );

  const openGithubUrl = useCallback(
    async (url: string) => {
      try {
        if (isTauriRuntime()) {
          await openUrl(url);
        } else {
          window.open(url, "_blank", "noopener,noreferrer");
        }
      } catch (error) {
        notify("command-failed", "Could not open GitHub", String(error));
      }
    },
    [notify],
  );

  // Install, connect, publish and switch run in a visible terminal because
  // each can prompt (a browser code, a Homebrew password, an account choice).
  // GitHub is re-probed when the command exits, whatever the outcome.
  const [githubSetupRunning, setGithubSetupRunning] =
    useState<GithubSetupAction>();
  const githubSetupRunningRef = useRef<GithubSetupAction>();
  const githubHost = workbench.ide.github.availability?.host;
  const runGithubSetup = useCallback(
    async (action: GithubSetupAction, expectedHasCommits?: boolean) => {
      const root = workspaceActionRoot;
      if (!root || githubSetupRunningRef.current) return;
      const profile = githubSetupProfile(action, githubHost, expectedHasCommits);
      const paneId = `github-${action}-${Date.now()}`;
      dispatchWorkbench({
        type: "select-workspace-layout",
        layout: "terminal-grid",
      });
      dispatchWorkbench({ type: "open-tool-panel", tab: "terminal" });
      dispatchWorkbench({
        type: "add-terminal-pane",
        pane: createTerminalPane(
          paneId,
          profile,
          "running",
          workspaceRunMetadata("local", profile.displayName, root),
        ),
      });
      if (!isTauriRuntime()) return;
      githubSetupRunningRef.current = action;
      setGithubSetupRunning(action);
      const sync = (snapshot: TerminalPaneSnapshot) => {
        terminalOutputRevisionRef.current[snapshot.paneId] =
          snapshot.outputRevision;
        dispatchWorkbench({
          type: "sync-terminal-pane-snapshot",
          paneId: snapshot.paneId,
          event:
            snapshot.exitCode === null || snapshot.exitCode === undefined
              ? snapshot.status
              : `${snapshot.status} (${snapshot.exitCode})`,
          output: snapshot.output ?? "",
          outputCursor: snapshot.outputCursor,
          outputComplete: snapshot.outputComplete,
          status: terminalStatusFromSnapshot(snapshot.status),
          hasForegroundJob: snapshot.hasForegroundJob ?? undefined,
        });
      };
      try {
        let snapshot = await invoke<TerminalPaneSnapshot>(
          "create_terminal_pane",
          {
            request: {
              args: profile.args,
              command: profile.command,
              paneId,
              title: profile.displayName,
              workspacePath: root,
              workspaceMode: "local",
              workingDirectory:
                action === "publish" ? "Exact workspace" : "Home",
            },
          },
        );
        sync(snapshot);
        // A browser sign-in or a Homebrew install can take minutes.
        for (
          let attempt = 0;
          attempt < GITHUB_SETUP_POLL_ATTEMPTS &&
          (snapshot.exitCode === null || snapshot.exitCode === undefined);
          attempt += 1
        ) {
          await waitFor(GITHUB_SETUP_POLL_MS);
          const next = await invoke<TerminalPaneSnapshot>(
            "read_terminal_output",
            {
              paneId,
              knownOutputRevision: terminalOutputRevisionRef.current[paneId],
            },
          ).catch(() => undefined);
          if (!next) break;
          snapshot = next;
          sync(snapshot);
        }
        if (snapshot.exitCode === 0) {
          notify("terminal", `${profile.displayName} finished`, root);
        } else if (
          snapshot.exitCode !== null &&
          snapshot.exitCode !== undefined
        ) {
          notify(
            "command-failed",
            `${profile.displayName} didn't finish`,
            `Exit ${snapshot.exitCode}. The terminal shows what happened.`,
          );
        }
      } catch (error) {
        notify(
          "command-failed",
          `Could not start ${profile.displayName}`,
          String(error),
        );
      } finally {
        githubSetupRunningRef.current = undefined;
        setGithubSetupRunning(undefined);
        void refreshGithub(root, { force: true });
      }
    },
    [githubHost, notify, refreshGithub, workspaceActionRoot],
  );

  // Reply links open in Gyro Browser by default; a ⌘/Ctrl-click hands the URL
  // to the device's own browser through this registration, so reply surfaces
  // need no extra callback of their own.
  useEffect(() => {
    registerExternalLinkOpener((url) => {
      if (isTauriRuntime()) {
        void openUrl(url).catch((error) =>
          notify("command-failed", "Could not open link", String(error)),
        );
        return;
      }
      window.open(url, "_blank", "noopener,noreferrer");
    });
    return () => registerExternalLinkOpener();
  }, [notify]);

  /**
   * Run one of the diff-review git actions for real.
   *
   * Each branch performs the actual git or gh work and reports the true result;
   * the reducer only records the lifecycle. A failure leaves the action
   * retryable rather than marking it done.
   */
  const runGitReviewAction = useCallback(
    async (actionId: GitReviewActionId) => {
      const root = workspaceActionRoot;
      if (!root) {
        return;
      }
      if (!isWorkspaceTrusted(workbench.preferences.workspaceTrust, root)) {
        notify(
          "command-failed",
          "Git actions are blocked in Restricted Mode",
          workspaceName(root),
        );
        return;
      }
      if (!isTauriRuntime()) {
        return;
      }

      const sourceControl = scopedIde.sourceControl;
      const branch = sourceControl.branch;
      dispatchWorkbench({ type: "start-git-review-action", actionId });

      const settle = (outcome: "done" | "failed", message: string) => {
        dispatchWorkbench({
          type: "settle-git-review-action",
          actionId,
          outcome,
          message,
        });
        notify(
          outcome === "done" ? "tests-passed" : "command-failed",
          message,
          workspaceName(root),
        );
      };

      /** Surface a non-zero git exit as a failure instead of a silent no-op. */
      const settleFromOutput = (label: string, output: IdeCommandOutput) => {
        if (output.status === "done") {
          settle("done", `${label} succeeded`);
          return;
        }
        const detail =
          output.stderr.trim() || output.stdout.trim() || output.status;
        settle("failed", `${label} failed: ${detail}`);
      };

      try {
        switch (actionId) {
          case "create-branch": {
            const name = await requestBranchName(
              undefined,
              suggestedBranchName(workbench.diffReview.commitMessage),
            );
            if (!name?.trim()) {
              settle("failed", "Branch creation cancelled");
              return;
            }
            const catalog = await invoke<GitBranchCatalog>(
              "git_create_branch",
              { request: { workspacePath: root, branch: name.trim() } },
            );
            setBranchCatalog(root, catalog);
            refreshIdeServices(root);
            settle("done", `Switched to ${name.trim()}`);
            return;
          }
          case "commit": {
            const message = workbench.diffReview.commitMessage.trim();
            if (!message) {
              settle("failed", "A commit message is required");
              return;
            }
            const output = await invoke<IdeCommandOutput>("git_commit", {
              request: { workspacePath: root, message },
            });
            refreshIdeServices(root);
            settleFromOutput("Commit", output);
            return;
          }
          case "push": {
            const result = await invoke<GitSyncResult>("git_push", {
              request: {
                workspacePath: root,
                // A branch with no upstream needs one on first push.
                setUpstream: !sourceControl.upstream,
              },
            });
            dispatchWorkbench({
              type: "ide-set-source-control",
              sourceControl: result.status,
            });
            settleFromOutput("Push", result.output);
            return;
          }
          case "open-pr": {
            const draft = await requestPullRequest({
              title: workbench.diffReview.commitMessage.trim() || branch || "",
              body: "",
              base: "",
              head: branch || "",
              draft: true,
            });
            if (!draft) {
              settle("failed", "Pull request cancelled");
              return;
            }
            const pullRequest = await invoke<GithubPullRequest>(
              "github_create_pull_request",
              {
                request: {
                  workspacePath: root,
                  ...draft,
                  base: draft.base.trim() || undefined,
                  head: draft.head.trim() || undefined,
                },
              },
            );
            void refreshGithub(root, { force: true });
            settle("done", `Opened pull request #${pullRequest.number}`);
            return;
          }
        }
      } catch (error) {
        settle("failed", String(error));
      }
    },
    [
      notify,
      refreshGithub,
      refreshIdeServices,
      requestBranchName,
      requestPullRequest,
      workbench.diffReview.commitMessage,
      scopedIde.sourceControl,
      workbench.preferences.workspaceTrust,
      workspaceActionRoot,
    ],
  );

  const activateWorkspacePath = useCallback(
    async (selected: string, notificationTitle = "Workspace opened") => {
      const normalizedSelected = normalizeProjectPath(selected);
      setRemovedProjectPaths((current) =>
        current.filter((path) => path !== normalizedSelected),
      );
      setRecentProjectPaths((current) =>
        [
          normalizedSelected,
          ...current.filter((path) => path !== normalizedSelected),
        ]
          .filter(Boolean)
          .slice(0, MAX_RECENT_PROJECTS),
      );
      // An explicit folder choice must survive an unrelated turn's session refresh.
      suppressSessionAutoSelectRef.current = true;
      activeSessionIdRef.current = undefined;
      setActiveSessionId(undefined);
      dispatchChatGrid({
        type: "activate-project",
        projectKey: chatProjectKey(selected),
      });
      setSelectedWorkspaceRoot(selected);
      if (!isTauriRuntime()) {
        setWorkspacePath(selected);
        setFiles(workspaceFilesForRoot(selected, previewFiles));
        refreshIdeServices(selected);
        dispatchWorkbench({
          type: "complete-onboarding-step",
          step: "workspace",
        });
        notify("terminal", notificationTitle, "Preview workspace is active");
        return;
      }

      setWorkspacePath(selected);
      setFiles([]);
      dispatchWorkbench({
        type: "complete-onboarding-step",
        step: "workspace",
      });
      notify("terminal", notificationTitle, workspaceName(selected));
      // Selection completes now; slow preparation must not defer caller navigation.
      void prepareWorkspace(selected);
    },
    [notify, prepareWorkspace, refreshIdeServices],
  );

  // A folder opened without a picker, by the model at the user's request, goes
  // through the same trust and activation steps as one picked in the dialog.
  const openWorkspaceFolder = useCallback(
    async (selected: string) => {
      const trustPath = normalizedWorkspaceTrustPath(selected);
      if (!(trustPath in workbench.preferences.workspaceTrust)) {
        dispatchWorkbench({
          type: "set-workspace-trust",
          path: selected,
          decision: "restricted",
        });
      }
      await activateWorkspacePath(selected);
    },
    [activateWorkspacePath, workbench.preferences.workspaceTrust],
  );
  openWorkspaceFolderRef.current = openWorkspaceFolder;

  const openWorkspace = useCallback(async (): Promise<string | undefined> => {
    if (!isTauriRuntime()) {
      await activateWorkspacePath(PREVIEW_WORKSPACE_PATH);
      return PREVIEW_WORKSPACE_PATH;
    }
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: "Open workspace",
      });
      if (typeof selected !== "string") {
        return undefined;
      }
      await openWorkspaceFolder(selected);
      return selected;
    } catch {
      notify(
        "command-failed",
        "Workspace open failed",
        "The current chat was left unchanged.",
      );
      return undefined;
    }
  }, [activateWorkspacePath, notify, openWorkspaceFolder]);

  const addWorkspaceFolder = useCallback(
    async (explicitPath?: string) => {
      if (!activeWorkspaceRoot) {
        await openWorkspace();
        return;
      }
      let selected: string | null = explicitPath ?? null;
      if (!selected && !isTauriRuntime()) {
        selected = workspaceRoots.includes("/preview/Components")
          ? "/preview/Documentation"
          : "/preview/Components";
      } else if (!selected) {
        const chosen = await open({
          directory: true,
          multiple: false,
          title: "Add folder to workspace",
        });
        selected = typeof chosen === "string" ? chosen : null;
      }
      if (!selected) return;
      const admission = await admitWorkspaceFolders(
        configuredWorkspaceRoots,
        [selected],
        workbench.preferences.projectDetails?.[activeWorkspaceRoot]
          ?.allowNestedFolders,
      ).catch((error: unknown) => {
        notify("command-failed", "Folder could not be added", String(error));
        return undefined;
      });
      const rejection =
        admission && workspaceRootRejectionNotice(admission.issues);
      if (!admission?.accepted[0]) {
        if (rejection) notify("command-failed", ...rejection);
        return;
      }
      selected = admission.accepted[0];
      dispatchWorkbench({
        type: "add-workspace-folder",
        workspacePath: activeWorkspaceRoot,
        path: selected,
      });
      const trustPath = normalizedWorkspaceTrustPath(selected);
      if (!(trustPath in workbench.preferences.workspaceTrust)) {
        dispatchWorkbench({
          type: "set-workspace-trust",
          path: selected,
          decision: "restricted",
        });
      }
      const nextRoots = [...workspaceRoots, selected];
      if (!isTauriRuntime()) {
        setFiles((current) =>
          mergeWorkspaceRootFiles(
            current,
            nextRoots,
            selected,
            previewFiles.slice(0, 2),
          ),
        );
      } else {
        try {
          const rootFiles = await invoke<WorkspaceFile[]>(
            "list_workspace_tree",
            {
              depth: 1,
              workspacePath: selected,
            },
          );
          setFiles((current) =>
            mergeWorkspaceRootFiles(current, nextRoots, selected, rootFiles),
          );
        } catch (error) {
          dispatchWorkbench({
            type: "remove-workspace-folder",
            workspacePath: activeWorkspaceRoot,
            path: selected,
          });
          notify("command-failed", "Folder could not be added", String(error));
          return;
        }
      }
      notify("terminal", "Workspace folder added", workspaceName(selected));
      setSelectedWorkspaceRoot(selected);
    },
    [
      activeWorkspaceRoot,
      configuredWorkspaceRoots,
      notify,
      openWorkspace,
      workbench.preferences.projectDetails,
      workbench.preferences.workspaceTrust,
      workspaceRoots,
    ],
  );

  const openDroppedWorkspaceFolders = useCallback(
    async (paths: string[], onExplorer: boolean) => {
      if (!isTauriRuntime()) return;
      if (paths.length === 0) {
        notify(
          "command-failed",
          "Could not open that folder",
          "The drop did not include a folder path.",
        );
        return;
      }
      const directories: string[] = [];
      for (const path of paths) {
        try {
          const kind = await invoke<string>("classify_dropped_path", { path });
          if (kind === "directory") directories.push(path);
        } catch {
          // A missing path is not a workspace.
        }
      }
      // A file drop stays on the attachment path. This command only opens
      // directories, and only after the transfer was not an image or video.
      const selected = directories[0];
      if (!selected) return;
      if (workspaceRoots.length > 0 && onExplorer) {
        await addWorkspaceFolder(selected);
        return;
      }
      const trustPath = normalizedWorkspaceTrustPath(selected);
      if (!(trustPath in workbench.preferences.workspaceTrust)) {
        dispatchWorkbench({
          type: "set-workspace-trust",
          path: selected,
          decision: "restricted",
        });
      }
      await activateWorkspacePath(selected, "Workspace opened");
    },
    [
      activateWorkspacePath,
      addWorkspaceFolder,
      notify,
      workbench.preferences.workspaceTrust,
      workspaceRoots.length,
    ],
  );

  useEffect(() => {
    setOpenDroppedWorkspaceHandler((paths, onExplorer) => {
      void openDroppedWorkspaceFolders(paths, onExplorer);
    });
    return () => setOpenDroppedWorkspaceHandler(undefined);
  }, [openDroppedWorkspaceFolders]);

  useEffect(() => {
    setChatMediaUrlDownloader((url) =>
      downloadDroppedMediaUrl(url, (target) =>
        invoke("download_chat_media_url", { url: target }),
      ),
    );
    return () => setChatMediaUrlDownloader(undefined);
  }, []);

  const removeWorkspaceFolder = useCallback(
    (path: string) => {
      if (!activeWorkspaceRoot) return;
      if (Object.values(editorBuffersRef.current).some(buffer =>
        editorPathMatches(buffer.path, path) && editorBufferHasUnsavedChanges(buffer))) {
        notify("command-failed", "Folder has unsaved changes", "Save or close its edited files before removing the folder.");
        return;
      }
      if (
        normalizeProjectPath(path) === normalizeProjectPath(activeWorkspaceRoot)
      ) {
        notify(
          "command-failed",
          "Primary folder cannot be removed",
          "Open another project to replace the primary workspace folder",
        );
        return;
      }
      dispatchWorkbench({
        type: "remove-workspace-folder",
        workspacePath: activeWorkspaceRoot,
        path,
      });
      const affectedPaths = workbench.ide.tabs
        .map((tab) => tab.path)
        .filter((tabPath) => editorPathMatches(tabPath, path));
      dispatchWorkbench({ type: "ide-delete-path", path });
      disposeEditorModels(affectedPaths);
      setFiles((current) =>
        current.filter(
          (file) =>
            !file.workspacePath ||
            normalizeProjectPath(file.workspacePath) !==
              normalizeProjectPath(path),
        ),
      );
      if (selectedFile && editorPathMatches(selectedFile, path)) {
        setSelectedFile(undefined);
      }
      if (
        selectedWorkspaceRoot &&
        normalizeProjectPath(selectedWorkspaceRoot) ===
          normalizeProjectPath(path)
      ) {
        setSelectedWorkspaceRoot(activeWorkspaceRoot);
      }
      notify("terminal", "Workspace folder removed", workspaceName(path));
    },
    [
      activeWorkspaceRoot,
      notify,
      selectedFile,
      selectedWorkspaceRoot,
      workbench.ide.tabs,
    ],
  );

  const workspaceRootIssues = useWorkspaceRootRecovery({
    activateWorkspacePath,
    configured: configuredWorkspaceRoots,
    dispatch: dispatchWorkbench,
    health: workspaceRootHealth,
    notify,
    pickFolder: async (title) => {
      if (!isTauriRuntime()) return "/preview/Components";
      const chosen = await open({ directory: true, multiple: false, title });
      return typeof chosen === "string" ? chosen : null;
    },
    preferences: workbench.preferences,
    removeFolder: removeWorkspaceFolder,
    workspacePath: activeWorkspaceRoot,
  });

  const openWorkspaceConfiguration = useCallback(async () => {
    try {
      let filePath: string;
      let content: string;
      let contentHash: string | undefined;
      if (!isTauriRuntime()) {
        filePath = "/preview/Gyro.gyro-workspace.json";
        content = JSON.stringify({
          version: 1,
          folders: [{ path: "./Gyro" }, { path: "./Components" }],
        });
      } else {
        const selected = await open({
          directory: false,
          multiple: false,
          title: "Open Gyro workspace file",
          filters: [
            {
              name: "Gyro Workspace",
              extensions: ["gyro-workspace", "json"],
            },
          ],
        });
        if (typeof selected !== "string") return;
        filePath = selected;
        const file = await invoke<WorkspaceFileContent>(
          "read_workspace_file_full",
          {
            workspacePath: parentDirectory(filePath),
            path: filePath,
          },
        );
        content = file.content;
        contentHash = file.contentHash;
      }
      const parsedFile = parseGyroWorkspaceFile(content, filePath);
      const primary = parsedFile.folders[0]?.path;
      if (!primary)
        throw new Error("Workspace file does not contain a primary folder");
      // Every folder goes through the same policy as an Explorer add.
      const { workspaceFile, extraFolders, rejection } =
        await admitWorkspaceFile(
          parsedFile,
          workbench.preferences.projectDetails?.[primary]?.allowNestedFolders,
        );
      if (rejection) notify("command-failed", ...rejection);
      dispatchWorkbench({
        type: "set-workspace-folders",
        workspacePath: primary,
        paths: extraFolders,
      });
      dispatchWorkbench({
        type: "set-workspace-settings",
        scope: "workspace",
        path: primary,
        settings: workspaceFile.settings ?? {},
      });
      for (const folder of workspaceFile.folders) {
        dispatchWorkbench({
          type: "set-workspace-settings",
          scope: "folder",
          path: folder.path,
          settings: folder.settings ?? {},
        });
        const trustPath = normalizedWorkspaceTrustPath(folder.path);
        if (!(trustPath in workbench.preferences.workspaceTrust)) {
          dispatchWorkbench({
            type: "set-workspace-trust",
            path: folder.path,
            decision: "restricted",
          });
        }
      }
      setWorkspaceConfigurationFile(filePath);
      workspaceConfigurationHash.current = contentHash;
      await activateWorkspacePath(primary, "Workspace file opened");
    } catch (error) {
      notify(
        "command-failed",
        "Workspace file could not be opened",
        String(error),
      );
    }
  }, [
    activateWorkspacePath,
    notify,
    workbench.preferences.projectDetails,
    workbench.preferences.workspaceTrust,
  ]);

  const saveWorkspaceConfiguration = useCallback(async () => {
    if (workspaceRoots.length === 0) {
      notify("command-failed", "Save blocked", "Open a workspace first");
      return;
    }
    try {
      let filePath = workspaceConfigurationFile;
      if (!isTauriRuntime()) {
        filePath ??= "/preview/Gyro.gyro-workspace.json";
      } else if (!filePath) {
        const selected = await saveDialog({
          title: "Save Gyro workspace",
          defaultPath: `${workspaceName(workspaceRoots[0] ?? "workspace")}.gyro-workspace.json`,
          filters: [
            {
              name: "Gyro Workspace",
              extensions: ["gyro-workspace", "json"],
            },
          ],
        });
        if (typeof selected !== "string") return;
        filePath = selected;
      }
      if (!filePath) return;
      const primary = workspaceRoots[0];
      const content = serializeGyroWorkspaceFile(workspaceRoots, filePath, {
        workspaceSettings: primary
          ? workbench.preferences.workspaceSettingsByWorkspace[primary]
          : undefined,
        folderSettingsByPath: workbench.preferences.workspaceSettingsByFolder,
      });
      if (isTauriRuntime()) {
        const written = await invoke<WorkspaceFileContent>("write_workspace_file", {
          request: {
            workspacePath: parentDirectory(filePath),
            path: filePath,
            content,
            expectedHash: workspaceConfigurationHash.current,
          },
        });
        workspaceConfigurationHash.current = written.contentHash;
      }
      setWorkspaceConfigurationFile(filePath);
      notify("tests-passed", "Workspace file saved", filePath);
    } catch (error) {
      notify(
        "command-failed",
        "Workspace file could not be saved",
        String(error),
      );
    }
  }, [
    notify,
    workbench.preferences.workspaceSettingsByFolder,
    workbench.preferences.workspaceSettingsByWorkspace,
    workspaceConfigurationFile,
    workspaceRoots,
  ]);

  const selectContextFile = useCallback(async () => {
    if (!isTauriRuntime()) {
      const previewFile = absoluteWorkspaceFilePath(
        PREVIEW_WORKSPACE_PATH,
        previewFiles[0]?.path ?? "apps/desktop/src/App.tsx",
      );
      setWorkspacePath(PREVIEW_WORKSPACE_PATH);
      setFiles(workspaceFilesForRoot(PREVIEW_WORKSPACE_PATH, previewFiles));
      setSelectedFile(previewFile);
      refreshIdeServices(PREVIEW_WORKSPACE_PATH);
      dispatchWorkbench({
        type: "ide-open-tab",
        tab: {
          path: previewFile,
          title: workspaceName(previewFile),
          dirty: false,
        },
      });
      dispatchWorkbench({
        type: "complete-onboarding-step",
        step: "workspace",
      });
      notify("terminal", "File selected", previewFile);
      return;
    }

    try {
      const selected = await open({
        directory: false,
        multiple: false,
        title: "Select file",
      });
      if (typeof selected !== "string") {
        return;
      }

      const workspace = parentDirectory(selected);
      const relativePath = relativeFilePath(selected, workspace);
      const trustPath = normalizedWorkspaceTrustPath(workspace);
      if (!(trustPath in workbench.preferences.workspaceTrust)) {
        dispatchWorkbench({
          type: "set-workspace-trust",
          path: workspace,
          decision: "restricted",
        });
      }
      setRemovedProjectPaths((current) =>
        current.filter((path) => path !== normalizeProjectPath(workspace)),
      );
      setWorkspacePath(workspace);
      setSelectedFile(relativePath);
      refreshIdeServices(workspace);
      setFiles((current) =>
        current.some((file) => file.path === relativePath)
          ? current
          : [{ path: relativePath, kind: "file" }, ...current],
      );
      dispatchWorkbench({
        type: "complete-onboarding-step",
        step: "workspace",
      });
      dispatchWorkbench({
        type: "ide-open-tab",
        tab: {
          path: relativePath,
          title: workspaceName(relativePath),
          dirty: false,
        },
      });

      invoke<WorkspaceFile[]>("list_workspace_tree", {
        depth: 1,
        workspacePath: workspace,
      })
        .then((workspaceFiles) => {
          setFiles((current) => {
            if (workspaceFiles.some((file) => file.path === relativePath)) {
              return workspaceFiles;
            }
            const selectedFile = current.find(
              (file) => file.path === relativePath,
            ) ?? { path: relativePath, kind: "file" as const };
            return [selectedFile, ...workspaceFiles];
          });
        })
        .catch(() => undefined);

      notify("terminal", "File selected", relativePath);
    } catch {
      notify("command-failed", "File select failed", "No file was selected");
    }
  }, [notify, refreshIdeServices, workbench.preferences.workspaceTrust]);

  const createSession = useCallback(async () => {
    const sessionLayout: WorkspaceLayoutId = "thread";
    const title = "New chat";
    dispatchWorkbench({
      type: "select-workspace-layout",
      layout: sessionLayout,
    });
    dispatchWorkbench({ type: "close-tool-panel" });
    suppressSessionAutoSelectRef.current = false;
    if (!isTauriRuntime()) {
      const session = createPreviewSession(
        sessionLayout,
        workbench.workspaceMode,
        newSessionModelFromConfig(config),
        workspacePath ?? "",
        title,
      );
      setWorkspacePath(session.workspacePath);
      setFiles([]);
      setSessions((current) => [session, ...current]);
      activeSessionIdRef.current = session.id;
      setActiveSessionId(session.id);
      setEventsForSession(session.id, []);
      dispatchWorkbench({
        type: "complete-onboarding-step",
        step: "first-session",
      });
      notify("terminal", "Session created", session.title);
      return;
    }
    try {
      const workspace = workspacePath ?? "";
      const shouldCreateWorktree =
        workbench.workspaceMode === "worktree" && workspace.length > 0;
      const metadata = workspaceRunMetadata(
        shouldCreateWorktree ? "worktree" : "local",
        `${title}-${Date.now()}`,
      );
      const session = shouldCreateWorktree
        ? await invoke<Session>("create_worktree_session", {
            branch: metadata.branch,
            ...newSessionModelFromConfig(config),
            title,
            worktreeName: metadata.worktreeName,
            workspacePath: workspace,
          })
        : await invoke<Session>("create_desktop_session", {
            ...newSessionModelFromConfig(config),
            title,
            workspacePath: workspace,
          });
      setWorkspacePath(session.workspacePath);
      await refreshSessions();
      setActiveSessionId(session.id);
      dispatchWorkbench({
        type: "complete-onboarding-step",
        step: "first-session",
      });
      if (shouldCreateWorktree) {
        notify(
          "terminal",
          "Agent workspace ready",
          session.branch
            ? `${session.branch} — main project stays untouched.`
            : "Private branch under Gyro — main project stays untouched.",
        );
      } else {
        notify("terminal", "Session created", session.title);
      }
    } catch (error) {
      const session = createPreviewSession(
        sessionLayout,
        workbench.workspaceMode,
        newSessionModelFromConfig(config),
        workspacePath ?? "",
        title,
      );
      setWorkspacePath(session.workspacePath);
      setFiles([]);
      setSessions((current) => [session, ...current]);
      activeSessionIdRef.current = session.id;
      setActiveSessionId(session.id);
      setEventsForSession(session.id, []);
      notify("command-failed", "Chat not saved yet", String(error));
    }
  }, [
    config,
    notify,
    refreshSessions,
    setEventsForSession,
    workbench.workspaceMode,
    workspacePath,
  ]);

  /**
   * A prompt typed before any folder was open is still the message the user
   * means to send. Choosing a folder starts a chat under a new draft key, so
   * the composer would re-bind to an empty draft and the prompt and its images
   * would look discarded. Carry that unsent draft onto the chat the folder
   * starts; an existing draft for the target chat always wins. Switching the
   * composer's folder names the draft being written as `switchedFrom`, so its
   * prompt, images, and model pick follow the composer to the new folder too.
   */
  const carryFolderlessDraft = useCallback(
    (targetDraftKey: string, switchedFrom?: string) => {
      // Only a project draft (`new:<project>`) can receive the prompt. A session
      // id names a live chat whose composer belongs to that conversation, and
      // `NEW_CHAT_DRAFT_KEY` is the folderless composer itself.
      if (!targetDraftKey.startsWith("new:")) return;
      const sources = [
        ...(switchedFrom ? [switchedFrom] : []),
        NEW_CHAT_DRAFT_KEY,
        `new:${chatProjectKey()}`,
      ].filter((key) => key !== targetDraftKey);
      setChatDrafts((current) => {
        if (current[targetDraftKey]?.trim()) return current;
        const source = sources.find((key) => current[key]?.trim());
        const carried = source ? current[source] : undefined;
        if (!source || !carried) return current;
        return { ...current, [source]: "", [targetDraftKey]: carried };
      });
      setChatAttachments((current) => {
        if ((current[targetDraftKey]?.length ?? 0) > 0) return current;
        const source = sources.find((key) => (current[key]?.length ?? 0) > 0);
        const carried = source ? current[source] : undefined;
        if (!source || !carried || carried.length === 0) return current;
        return { ...current, [source]: [], [targetDraftKey]: carried };
      });
      // The model chip describes the message being written, not the folder, so
      // it moves with the prompt instead of reverting to the new-chat default.
      setChatDraftModels((current) =>
        carryDraftModelSelection(current, {
          targetDraftKey,
          sourceDraftKeys: sources,
          fallbackSource: switchedFrom
            ? sessionModelSelectionFromSession(
                sessionsRef.current.find(
                  (session) => session.id === switchedFrom,
                ),
              )
            : undefined,
          automatic:
            newChatDefaultSelection(config, workbench.preferences) ??
            selectedSessionModelFromConfig(config),
        }),
      );
    },
    [config, workbench.preferences],
  );

  // Whichever handler binds the composer to a project's draft — starting a
  // chat for a chosen folder, or restoring a layout — the prompt typed with no
  // folder open follows it, so picking a folder never looks like discarding it.
  // Only a real switch away from the folderless draft carries: a restored
  // layout must not inherit a prompt left over from an earlier session.
  const previousDraftKeyRef = useRef(activeDraftKey);
  useEffect(() => {
    const previous = previousDraftKeyRef.current;
    previousDraftKeyRef.current = activeDraftKey;
    if (previous === activeDraftKey) return;
    if (
      previous !== NEW_CHAT_DRAFT_KEY &&
      previous !== `new:${chatProjectKey()}`
    ) {
      return;
    }
    carryFolderlessDraft(activeDraftKey);
  }, [activeDraftKey, carryFolderlessDraft]);

  const startNewChat = useCallback(
    (
      options: {
        keepLayout?: boolean;
        workspacePath?: string;
        draftKey?: string;
        initialDraft?: string;
        /** Leave the target draft's text as it is. */
        keepDraft?: boolean;
        preserveOpenPanes?: boolean;
        /** The draft whose composer switched folder; its contents follow. */
        carryDraftFrom?: string;
      } = {},
    ) => {
      suppressSessionAutoSelectRef.current = true;
      const projectPath =
        options.workspacePath === undefined
          ? (activeSession?.workspacePath ?? workspacePath)
          : options.workspacePath;
      const projectKey = chatProjectKey(projectPath);
      const draftKey = options.draftKey ?? `new:${projectKey}`;
      // Picking a folder moves the composer to this project's draft. Carry a
      // prompt (and its images) typed while no folder was open so the message
      // the user already wrote is not silently discarded.
      if (options.keepDraft) {
        // The project page shows this draft's composer; keep what was typed.
      } else if (options.initialDraft === undefined)
        carryFolderlessDraft(draftKey, options.carryDraftFrom);
      else
        setChatDrafts((current) => ({
          ...current,
          [draftKey]: options.initialDraft!,
        }));
      if (configLoaded)
        setChatDraftModels((current) =>
          current[draftKey]
            ? current
            : {
                ...current,
                [draftKey]:
                  newChatDefaultSelection(config, workbench.preferences) ??
                  selectedSessionModelFromConfig(config),
              },
        );

      // Normal new chats share a project's unsent draft; Cloud continuations
      // provide a unique key. Focus an existing matching pane if available. A new
      // pane gets an id of its own: a sent draft keeps its pane id, so a
      // shared `draft:<project>` id made the next new chat collide with the
      // old one — same React key, shared focus, merged split panes.
      const openDraftPane = (
        options.preserveOpenPanes ? chatGridRef.current : chatGrid
      ).layouts[projectKey]?.slots.find(
        (pane) => pane?.kind === "draft" && pane.draftKey === draftKey,
      );
      const paneId =
        openDraftPane?.paneId ?? `draft:${projectKey}:${Date.now()}`;
      // The solo surface is reused between sessions. A fresh draft must not
      // inherit its previous chat's dock, or a previously opened draft's dock.
      dispatchCompanion({ type: "forget-pane", paneId: SOLO_CHAT_PANE_ID });
      dispatchCompanion({ type: "forget-pane", paneId });
      dispatchWorkbench({ type: "set-chat-panel" });
      // Cloud continuations append without displacing existing panes.
      dispatchChatGrid({
        type: "select-pane",
        projectKey,
        mode: options.preserveOpenPanes ? "drop" : "replace",
        pane: {
          paneId,
          kind: "draft",
          draftKey,
          workspacePath: projectPath ?? "",
        },
      });
      setIsStartingFirstTurn(false);
      activeSessionIdRef.current = undefined;
      setActiveSessionId(undefined);
      // Drafts belong to their chat/project, even when its pane was replaced.
      // Sending or explicitly discarding a draft is what clears its contents.
      setDraftResetToken((token) => token + 1);
      const draftWorkspaceMode =
        draftWorkspaceModes.current[draftKey] ??
        workbench.preferences.defaultWorkspaceMode;
      draftWorkspaceModes.current[draftKey] = draftWorkspaceMode;
      dispatchWorkbench({
        type: "set-workbench-mode",
        mode: draftWorkspaceMode,
      });
      // Starting a chat from the AI view keeps the code layout: the chat is
      // already visible in the sidebar.
      if (!options.keepLayout) {
        dispatchWorkbench({
          type: "select-workspace-layout",
          layout: "thread",
        });
      }
      dispatchWorkbench({ type: "close-tool-panel" });
    },
    [
      activeSession?.workspacePath,
      carryFolderlessDraft,
      chatGrid.layouts,
      workspacePath,
      config,
      configLoaded,
      workbench.preferences,
    ],
  );

  // The Cloud reader supplies reviewed text only. A local picker establishes
  // the project and normal Send establishes a new session/permissions later.
  // A unique draft key preserves every existing unsent project draft.
  continueCloudChatRef.current = async (context) => {
    const initialDraft = reviewedCloudContinuation(
      context,
      MAX_CHAT_MESSAGE_CHARS,
    );
    const selected = await openWorkspace();
    if (!selected) return false;
    const layout = chatGridRef.current.layouts[chatProjectKey(selected)];
    if ((layout?.slots.filter(Boolean).length ?? 0) >= CHAT_GRID_MAX_SLOTS)
      throw new Error(
        "This project has four open chat panes. Close a pane, then continue from the preserved Cloud archive.",
      );
    setPendingNewChatGoal(undefined);
    setIsGoalComposerActive(false);
    goalModeCarryRef.current = undefined;
    startNewChat({
      workspacePath: selected,
      draftKey: `cloud-context:${crypto.randomUUID()}`,
      initialDraft,
      preserveOpenPanes: true,
    });
    return true;
  };

  /**
   * A chat's folder is fixed at creation. Selecting a project from its
   * context row therefore opens a fresh chat that is explicitly bound to the
   * chosen folder, rather than only changing the surrounding Workspace view.
   */
  const selectChatWorkspace = useCallback(
    async (savedPath?: string) => {
      // The unsent prompt and images belong to the message being written, not
      // to the folder, so they move with the composer to the chosen folder.
      const switchedFrom = activeDraftKey;
      const selected = savedPath ? savedPath : await openWorkspace();
      if (!selected) {
        return false;
      }
      if (savedPath) {
        await activateWorkspacePath(selected, "Project selected");
      }
      startNewChat({ workspacePath: selected, carryDraftFrom: switchedFrom });
      return true;
    },
    [activateWorkspacePath, activeDraftKey, openWorkspace, startNewChat],
  );

  const acknowledgeFinishedChat = useCallback(
    (sessionId: string) => {
      acknowledgeUnreadCompletedChat(sessionId);
      setFinishedMenuBarOutcomes((current) =>
        current.filter(
          (outcome) =>
            outcome.kind !== "chat" || outcome.targetId !== sessionId,
        ),
      );
      setMenuBarOutcome((current) =>
        current?.kind === "chat" && current.targetId === sessionId
          ? undefined
          : current,
      );
    },
    [acknowledgeUnreadCompletedChat],
  );

  useEffect(() => {
    if (activeWorkspaceLayout === "thread" && activeSessionId) {
      acknowledgeFinishedChat(activeSessionId);
    }
  }, [acknowledgeFinishedChat, activeSessionId, activeWorkspaceLayout]);

  const selectSession = useCallback(
    (
      sessionId: string,
      // The AI view hosts a chat inside the code layout, so switching sessions
      // from there must not send the user to the thread surface.
      options: { keepLayout?: boolean } = {},
    ) => {
      acknowledgeFinishedChat(sessionId);
      suppressSessionAutoSelectRef.current = false;
      const session = sessions.find((item) => item.id === sessionId);
      if (session) {
        const grid = chatGridRef.current;
        const activeLayout = grid.activeProjectKey ? grid.layouts[grid.activeProjectKey] : undefined;
        const visiblePane = activeLayout?.slots.some(
          (pane) => pane?.kind === "session" && pane.sessionId === sessionId,
        );
        dispatchChatGrid({
          type: "select-pane",
          projectKey: visiblePane ? activeLayout!.projectKey : chatProjectKey(session.workspacePath),
          mode: "replace",
          pane: chatPaneForSession(session),
        });
        setWorkspacePath(session.workspacePath);
      }
      setActiveSessionId(sessionId);
      dispatchWorkbench({ type: "set-chat-panel" });
      if (!options.keepLayout) {
        dispatchWorkbench({
          type: "select-workspace-layout",
          layout: "thread",
        });
      }
    },
    [acknowledgeFinishedChat, sessions],
  );

  const {
    changeOriginNavigation,
    readScmOriginHistory,
    openScmOriginChat,
    returnToOriginDiff,
  } = useSourceControlOrigin({
    visibleSessions,
    activeSessionIdRef,
    sessionEventsByIdRef,
    selectSession,
    capabilityResourceDataByCallId,
    setChatAttachments,
    setChatDrafts,
    setSelectedWorkspaceRoot,
    dispatchWorkbench,
    setSelectedFile,
  });
  const { openModelFocus, loadModelFocusPeek } = useWorkbenchNavigation({
    activeSessionIdRef,
    dispatchWorkbench,
    refreshEvents,
    selectSession,
    setEditorRevealTarget,
    setSelectedFile,
    workbench,
    workspaceRoots,
  });

  const focusChatPane = useCallback(
    (pane: ChatPaneRef) => {
      const grid = chatGridRef.current;
      const activeLayout = grid.activeProjectKey ? grid.layouts[grid.activeProjectKey] : undefined;
      const layout = [activeLayout, ...Object.values(grid.layouts)].find(
        (entry) => entry?.slots.some((item) => item?.paneId === pane.paneId),
      );
      if (!layout) return;
      const projectKey = layout.projectKey;
      const alreadyFocused = layout?.focusedPaneId === pane.paneId;
      const alreadyActiveSession =
        pane.kind === "session" &&
        activeSessionIdRef.current === pane.sessionId;
      if (pane.kind === "session") {
        acknowledgeFinishedChat(pane.sessionId);
      }
      // Grid slots call this on every pointerdown inside the pane. When the
      // user is already in that chat, re-selecting + reloading events only
      // re-lays out the surface mid-click — which was able to land a stop on
      // empty margin presses. Skip the heavy path and let focus-pane no-op.
      if (alreadyFocused && (pane.kind === "draft" || alreadyActiveSession)) {
        return;
      }
      dispatchChatGrid({ type: "focus-pane", projectKey, paneId: pane.paneId });
      setWorkspacePath(pane.workspacePath);
      if (pane.kind === "session") {
        suppressSessionAutoSelectRef.current = false;
        activeSessionIdRef.current = pane.sessionId;
        setActiveSessionId(pane.sessionId);
        // Only reload the transcript when switching into this session, not on
        // every empty-margin click while it is already active and streaming.
        if (!alreadyActiveSession) {
          void refreshEvents(pane.sessionId);
        }
      } else {
        suppressSessionAutoSelectRef.current = true;
        activeSessionIdRef.current = undefined;
        setActiveSessionId(undefined);
      }
    },
    [acknowledgeFinishedChat, chatGrid.layouts, refreshEvents],
  );

  const nativeBrowserInteraction = useRef<
    (payload: { sessionId: string; resourceId: string }) => void
  >(() => {});
  nativeBrowserInteraction.current = ({ sessionId, resourceId }) => {
    if (
      workbench.browserPreviewsBySession?.[sessionId]?.nativeResourceId !==
      resourceId
    )
      return;
    const pane = displayedChatLayout.slots.find(
      (pane) =>
        pane &&
        (pane.kind === "session"
          ? pane.sessionId === sessionId
          : (pane.workspacePath
              ? `workbench:${pane.workspacePath}`
              : "workbench") === sessionId),
    );
    if (
      !pane ||
      (chatGrid.maximizedPaneId && chatGrid.maximizedPaneId !== pane.paneId)
    )
      return;
    focusChatPane(pane);
  };
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    const pending = listen<{ sessionId: string; resourceId: string }>(
      "session-browser-interaction",
      ({ payload }) => {
        if (!disposed) nativeBrowserInteraction.current(payload);
      },
    ).catch(() => undefined);
    return () => {
      disposed = true;
      void pending.then((unlisten) => unlisten?.());
    };
  }, []);

  const addSessionToChatGrid = useCallback(
    (sessionId: string) => {
      const session = sessions.find((item) => item.id === sessionId);
      if (!session) return;
      const grid = chatGridRef.current;
      const projectKey = grid.activeProjectKey ?? chatProjectKey(session.workspacePath);
      const layout = grid.layouts[projectKey];
      const existingPane = layout?.slots.find(
        (pane) => pane?.kind === "session" && pane.sessionId === sessionId,
      );
      if (existingPane) {
        focusChatPane(existingPane);
        return;
      }
      const targetSlot = layout?.slots.findIndex((pane) => pane === null) ?? 0;
      if (targetSlot < 0) {
        notify(
          "command-failed",
          "Chat grid is full",
          "Close or replace a pane before adding a fifth chat.",
        );
        return;
      }
      acknowledgeFinishedChat(sessionId);
      dispatchChatGrid({
        type: "select-pane",
        projectKey,
        mode: "drop",
        slotIndex: targetSlot,
        pane: chatPaneForSession(session),
      });
      suppressSessionAutoSelectRef.current = false;
      activeSessionIdRef.current = sessionId;
      setWorkspacePath(session.workspacePath);
      setActiveSessionId(sessionId);
      void refreshEvents(sessionId);
      dispatchWorkbench({ type: "set-chat-panel" });
      dispatchWorkbench({ type: "select-workspace-layout", layout: "thread" });
    },
    [
      acknowledgeFinishedChat,
      chatGrid.layouts,
      focusChatPane,
      notify,
      refreshEvents,
      sessions,
    ],
  );

  const pinSession = useCallback(
    (sessionId: string) => {
      const isPinned = pinnedSessionIds.includes(sessionId);
      const session = sessions.find((item) => item.id === sessionId);
      setPinnedSessionIds((current) =>
        current.includes(sessionId)
          ? current.filter((id) => id !== sessionId)
          : [sessionId, ...current].slice(0, MAX_PINNED_SESSIONS),
      );
      notify(
        "terminal",
        isPinned ? "Chat unpinned" : "Chat pinned",
        session?.title ?? sessionId,
      );
    },
    [notify, pinnedSessionIds, sessions],
  );

  const renameSession = useCallback(
    async (sessionId: string) => {
      const session = sessions.find((item) => item.id === sessionId);
      if (!session) {
        return;
      }
      const nextTitle = (
        await askTextValue({
          title: "Rename chat",
          label: "Chat name",
          initialValue: session.title,
          confirmLabel: "Rename",
        })
      )?.trim();
      if (!nextTitle || nextTitle === session.title) {
        return;
      }

      await updateSessionTitle(sessionId, nextTitle, { notifySuccess: true });
    },
    [sessions, updateSessionTitle],
  );

  const deleteSession = useCallback(
    async (sessionId: string) => {
      const session = sessions.find((item) => item.id === sessionId);
      const nextSessions = sessions.filter((item) => item.id !== sessionId);
      if (isTauriRuntime()) {
        try {
          const deleted = await invoke<boolean>("delete_session", {
            sessionId,
          });
          if (!deleted) {
            notify("command-failed", "Delete failed", "The chat was not found");
            return;
          }
        } catch {
          notify("command-failed", "Delete failed", "The chat was not removed");
          return;
        }
      }

      setSessions(nextSessions);
      dispatchChatGrid({ type: "remove-session-pane", sessionId });
      for (const pane of workbench.terminalPanes) {
        if (
          pane.owner?.kind === "model" &&
          pane.owner.sessionId === sessionId
        ) {
          dispatchWorkbench({ type: "remove-terminal-pane", paneId: pane.id });
        }
      }
      for (const activity of Object.values(
        capabilityRunsBySessionId[sessionId] ?? {},
      )) {
        if (activity.resource) {
          liveCapabilityResourceIdsRef.current.delete(activity.resource.id);
        }
      }
      setCapabilityResourceDataByCallId((current) => forgetChatSessionResources(current, sessionId));
      setCapabilityRunsBySessionId((current) => {
        if (!current[sessionId]) return current;
        const next = { ...current };
        delete next[sessionId];
        return next;
      });
      setBrowserResourcesBySessionId((current) => {
        if (!current[sessionId]) return current;
        const next = { ...current };
        delete next[sessionId];
        return next;
      });
      setSessionEventsById((current) => {
        if (!current[sessionId]) return current;
        const next = { ...current };
        delete next[sessionId];
        return next;
      });
      completeHistorySessionsRef.current.delete(sessionId);
      delete historyRevisionsRef.current[sessionId];
      forgetSessionContextEvents(sessionId);
      setPinnedSessionIds((current) =>
        current.filter((id) => id !== sessionId),
      );
      forgetUnreadCompletedChat(sessionId);
      setChatMessageQueues((current) => {
        if (!current[sessionId]) {
          return current;
        }
        const next = { ...current };
        delete next[sessionId];
        return next;
      });
      if (activeSessionId === sessionId) {
        activeSessionIdRef.current = undefined;
        setActiveSessionId(undefined);
      }
      notify("terminal", "Chat deleted", session?.title ?? sessionId);
    },
    [
      activeSessionId,
      capabilityRunsBySessionId,
      forgetSessionContextEvents,
      forgetUnreadCompletedChat,
      notify,
      sessions,
      workbench.terminalPanes,
    ],
  );

  const requestRemoveProject = useCallback(
    (project: { path: string; label: string }) => {
      const projectPath = normalizeProjectPath(project.path);
      if (!projectPath) {
        return;
      }
      const sessionCount = sessions.filter(
        (session) =>
          normalizeProjectPath(session.workspacePath) === projectPath,
      ).length;
      setProjectRemoveCandidate({
        path: projectPath,
        label: project.label || workspaceName(projectPath),
        detail: projectPath,
        sessionCount,
      });
    },
    [sessions],
  );

  const confirmRemoveProject = useCallback(() => {
    if (!projectRemoveCandidate) {
      return;
    }
    const projectPath = normalizeProjectPath(projectRemoveCandidate.path);
    if (!projectPath) {
      setProjectRemoveCandidate(undefined);
      return;
    }

    const projectSessionIds = new Set(
      sessions
        .filter(
          (session) =>
            normalizeProjectPath(session.workspacePath) === projectPath,
        )
        .map((session) => session.id),
    );
    const nextRemovedProjectPaths = removedProjectPaths.includes(projectPath)
      ? removedProjectPaths
      : [projectPath, ...removedProjectPaths].slice(0, MAX_REMOVED_PROJECTS);
    const nextVisibleSessions = visibleSessionsForProjects(
      sessions,
      nextRemovedProjectPaths,
    );
    const activeProjectPath = normalizeProjectPath(
      activeSession?.workspacePath ?? workspacePath,
    );

    setRemovedProjectPaths(nextRemovedProjectPaths);
    dispatchChatGrid({
      type: "clear-project-layout",
      projectKey: chatProjectKey(projectPath),
    });
    setRecentProjectPaths((current) =>
      current.filter((path) => normalizeProjectPath(path) !== projectPath),
    );
    setPinnedSessionIds((current) =>
      current.filter((sessionId) => !projectSessionIds.has(sessionId)),
    );
    for (const sessionId of projectSessionIds) {
      optimisticEventsRef.current.delete(sessionId);
    }
    setSessionEventsById((current) =>
      Object.fromEntries(
        Object.entries(current).filter(
          ([sessionId]) => !projectSessionIds.has(sessionId),
        ),
      ),
    );
    for (const sessionId of projectSessionIds) {
      completeHistorySessionsRef.current.delete(sessionId);
      delete historyRevisionsRef.current[sessionId];
    }
    forgetManySessionContextEvents(projectSessionIds);

    if (
      activeProjectPath === projectPath ||
      (activeSessionId && projectSessionIds.has(activeSessionId))
    ) {
      const nextSession = nextVisibleSessions[0];
      setActiveSessionId(nextSession?.id);
      setWorkspacePath(nextSession?.workspacePath);
      setFiles([]);
      setSelectedFile(undefined);
      setSelectedFileContent(undefined);
      dispatchWorkbench({
        type: "select-workspace-layout",
        layout: "thread",
      });
    }

    notify(
      "terminal",
      "Project removed from Gyro app",
      projectRemoveCandidate.label,
    );
    setProjectRemoveCandidate(undefined);
  }, [
    activeSession?.workspacePath,
    activeSessionId,
    forgetManySessionContextEvents,
    notify,
    projectRemoveCandidate,
    removedProjectPaths,
    sessions,
    workspacePath,
  ]);

  const { launchTerminalPane, addTerminalPane } = useTerminalLaunch({
    sessionId: activeSessionId,
    commandProfiles,
    config,
    dispatchWorkbench,
    notify,
    setTerminalOutput,
    terminalOutputRevisionRef,
    workbench,
    workspaceActionRoot,
  });

  const createCliSession = useCallback(
    (profileId: string, projectPath: string) => {
      const profile = getCommandProfile(commandProfiles, profileId);
      dispatchWorkbench({
        type: "select-workspace-layout",
        layout: "terminal-grid",
      });
      void launchTerminalPane({
        profile,
        workspacePathOverride: projectPath,
      }).then((started) => {
        notify(
          started ? "terminal" : "command-failed",
          started ? "CLI session started" : "CLI session failed",
          `${profile.displayName} · ${workspaceName(projectPath)}`,
        );
      });
    },
    [commandProfiles, launchTerminalPane, notify],
  );

  const { saveSessionModel, pendingModelSave } = useSessionModelSave({
    setSessions,
    refreshEvents,
    notify,
  });

  const selectProvider = useCallback(
    (providerId: ProviderId) => {
      clearModelDefaultSuggestion();
      const providers = providersForConfig(config);
      const provider = providers.find((item) => item.id === providerId);
      const model = provider ? getProviderModel(provider) : undefined;
      void persistConfig(
        {
          ...config,
          selectedProviderId: providerId,
          modelProviders: providers,
        },
        { notifySuccess: false },
      );
      if (!provider) {
        return;
      }
      const selection: SessionModelSelection = {
        providerId,
        providerLabel: provider.displayName,
        modelId: model?.id ?? provider.selectedModelId,
        modelLabel: model?.displayName,
        reasoningEffort: selectedReasoningEffort(provider),
      };
      if (activeSessionId) {
        void saveSessionModel(activeSessionId, selection);
      } else {
        setChatDraftModels((current) => ({
          ...current,
          [activeDraftKey]: selection,
        }));
      }
    },
    [
      activeDraftKey,
      activeSessionId,
      config,
      clearModelDefaultSuggestion,
      persistConfig,
      saveSessionModel,
    ],
  );

  const setProviderAuthStatus = useCallback(
    (providerId: ProviderId, authStatus: ModelProviderConfig["authStatus"]) => {
      const currentConfig = configRef.current;
      const currentProvider = providersForConfig(currentConfig).find(
        (provider) => provider.id === providerId,
      );
      if (currentProvider?.authStatus === authStatus) {
        return;
      }
      const providers = providersForConfig(currentConfig).map((provider) =>
        provider.id === providerId
          ? {
              ...provider,
              authStatus,
              enabled: authStatus === "connected",
            }
          : provider,
      );
      void persistConfig(
        {
          ...currentConfig,
          selectedProviderId: providerId,
          modelProviders: providers,
        },
        { notifySuccess: false },
      );
      dispatchWorkbench({
        type: "set-provider-status",
        providerId,
        status: authStatus === "connected" ? "connected" : "disconnected",
      });
    },
    [persistConfig],
  );

  const recordProviderHealthOutput = useCallback(
    (providerId: ProviderId, output: string, check?: ProviderHealthCheck) => {
      const parsed = parseProviderHealthOutput(providerId, output);
      const details = check
        ? providerHealthDetailsFromCheck(check, parsed.healthDetails)
        : parsed.healthDetails;
      const probed = {
        ...parsed,
        connectionStatus: check
          ? providerConnectionStatusFromRuntime(
              check.runtimeStatus as ProviderHealthDetails["runtimeStatus"],
              parsed.connectionStatus,
            )
          : parsed.connectionStatus,
        healthDetails: details,
        runtimeStatus: details.runtimeStatus,
      };
      // The probe reports what the provider CLI has stored, which is exactly
      // the claim a rejected send disproved. Callers read this result to decide
      // whether a sign-in is still needed, so the rejection has to survive here
      // too, not only in the recorded state.
      const rejectedAt = providerSignInRejectionsRef.current[providerId];
      const result = rejectedAt
        ? providerHealthAfterSignInRejection(probed, rejectedAt)
        : probed;
      dispatchWorkbench({
        type: "record-provider-health",
        providerId,
        status: result.connectionStatus,
        summary: result.healthSummary ?? "Health check complete.",
        details,
        output,
      });

      const provider = providersForConfig(configRef.current).find(
        (item) => item.id === providerId,
      );
      if (provider) {
        const nextAuthStatus = providerAuthStatusAfterHealth(
          provider.authStatus,
          result.connectionStatus,
        );
        if (nextAuthStatus !== provider.authStatus) {
          setProviderAuthStatus(providerId, nextAuthStatus);
        }
      }

      return result;
    },
    [setProviderAuthStatus],
  );

  const providerSignIn = useProviderSignIn({
    dispatchWorkbench,
    terminalOutputRevisionRef,
  });
  const {
    patch: patchProviderSignIn,
    dismissPane: dismissProviderSignInPane,
    panesRef: providerSignInPanesRef,
    isCancelled: isProviderSignInCancelled,
  } = providerSignIn;

  const runProviderConnection = useCallback(
    async (
      providerId: ProviderId,
      options?: ProviderConnectionOptions,
    ): Promise<boolean> => {
      const provider = providersForConfig(config).find(
        (item) => item.id === providerId,
      );
      const providerLabel = provider?.displayName ?? providerId;
      const importedSessionId = options?.importedSessionId;
      // A provider that rejected the last send needs the login flow whoever
      // asked for the connection: its status command still reports a stored
      // sign-in, so believing that answer would return someone to the failure
      // they just came from.
      const forceLogin = Boolean(
        options?.forceLogin || providerSignInRejectionsRef.current[providerId],
      );
      // An inline sign-in reports to the model popover, which stays open
      // beside the chat; only the outcome is worth a notification.
      const inline = Boolean(options?.inline);
      const cliName = providerCliName(providerId, providerLabel);
      const signInCancelled = () =>
        inline && isProviderSignInCancelled(providerId);
      dispatchWorkbench({
        type: "set-provider-status",
        providerId,
        status: "checking",
      });
      if (!inline) {
        notify(
          "provider",
          providerId === "openai"
            ? "Checking Codex sign-in"
            : "Connecting provider",
          providerLabel,
        );
      }

      // Mirror a background pane into the workbench, so "Show details" opens a
      // terminal that already holds everything the CLI printed.
      const readSignInPane = async (paneId: string) => {
        const progress = await invoke<TerminalPaneSnapshot>(
          "read_terminal_output",
          {
            paneId,
            knownOutputRevision: terminalOutputRevisionRef.current[paneId],
          },
        ).catch(() => undefined);
        if (!progress) return undefined;
        terminalOutputRevisionRef.current[paneId] = progress.outputRevision;
        dispatchWorkbench({
          type: "sync-terminal-pane-snapshot",
          paneId,
          event:
            progress.exitCode === null || progress.exitCode === undefined
              ? progress.status
              : `${progress.status} (${progress.exitCode})`,
          output: progress.output ?? "",
          outputCursor: progress.outputCursor,
          outputComplete: progress.outputComplete,
          status: terminalStatusFromSnapshot(progress.status),
          hasForegroundJob: progress.hasForegroundJob ?? undefined,
        });
        if (progress.output) setTerminalOutput(progress.output);
        return progress;
      };
      const startBackgroundPane = async (
        paneId: string,
        profile: CommandProfile,
      ) => {
        providerSignInPanesRef.current[providerId] = paneId;
        dispatchWorkbench({
          type: "upsert-background-terminal-pane",
          pane: createTerminalPane(
            paneId,
            profile,
            "running",
            workspaceRunMetadata(
              "local",
              profile.displayName,
              activeSession?.workspacePath ?? workspacePath,
            ),
          ),
        });
        const snapshot = await invoke<TerminalPaneSnapshot>(
          "create_terminal_pane",
          {
            request: {
              args: profile.args,
              command: profile.command,
              paneId,
              title: profile.displayName,
              workspacePath: undefined,
              workspaceMode: "local",
              workingDirectory: "Home",
              providerAuthSessionId: importedSessionId,
              // Wide enough that a sign-in URL never hard-wraps.
              cols: 400,
            },
          },
        );
        terminalOutputRevisionRef.current[paneId] = snapshot.outputRevision;
        return snapshot;
      };

      // The backend picks an install Gyro can run and then find: the
      // provider's installer or npm, falling back to a per-user npm prefix
      // when the global one is root-owned or outside Gyro's search path.
      const fetchInstallPlan = () =>
        invoke<CliInstallPlanReport>("provider_cli_install_plan_command", {
          providerId,
        }).catch(() => undefined);
      const reportNotInstalled = async (message: string) => {
        const report = await fetchInstallPlan();
        patchProviderSignIn(providerId, {
          phase: "not-installed",
          installCommand: report?.plan?.displayCommand,
          message:
            report?.plan || !report?.message
              ? message
              : `${message} ${report.message}`,
        });
      };

      if (inline && options?.install && isTauriRuntime()) {
        const plan = (await fetchInstallPlan())?.plan;
        if (!plan) {
          await reportNotInstalled(
            `${providerLabel} needs ${cliName}, which isn't installed yet.`,
          );
          return false;
        }
        const installProfile = providerInstallProfile(providerId, plan);
        patchProviderSignIn(providerId, {
          phase: "installing",
          installCommand: undefined,
          message: undefined,
        });
        const installPaneId = `provider-${providerId}-install-${Date.now()}`;
        let exitCode: number | null | undefined;
        try {
          exitCode = (await startBackgroundPane(installPaneId, installProfile))
            .exitCode;
          for (
            let attempt = 0;
            attempt < PROVIDER_INSTALL_POLL_ATTEMPTS &&
            (exitCode === null || exitCode === undefined);
            attempt += 1
          ) {
            await waitFor(PROVIDER_SIGN_IN_FAST_POLL_MS);
            if (signInCancelled()) return false;
            exitCode = (await readSignInPane(installPaneId))?.exitCode;
          }
        } catch (error) {
          patchProviderSignIn(providerId, {
            phase: "failed",
            message: `Couldn't start the install: ${String(error)}`,
          });
          return false;
        }
        if (exitCode !== 0) {
          patchProviderSignIn(providerId, {
            phase: "failed",
            message:
              exitCode === null || exitCode === undefined
                ? `Installing ${cliName} is taking too long.`
                : `Installing ${cliName} failed (exit ${exitCode}).`,
          });
          return false;
        }
        dismissProviderSignInPane(providerId);
        patchProviderSignIn(providerId, { phase: "starting" });
      }

      if (isTauriRuntime()) {
        try {
          const check = await invoke<ProviderHealthCheck>(
            "check_provider_health",
            {
              // Connect is a user action, so it probes for real.
              importedSessionId,
              request: providerHealthRequest(provider, providerId, {
                force: true,
              }),
            },
          );
          const result = recordProviderHealthOutput(
            providerId,
            check.output,
            check,
          );
          if (signInCancelled()) return false;
          if (inline && check.runtimeStatus === "not-installed") {
            if (options?.install || providerId === "ollama") {
              patchProviderSignIn(providerId, {
                phase: "not-installed",
                installCommand: undefined,
                message:
                  providerId === "ollama"
                    ? "Ollama isn't running. Install and start it, then try again."
                    : `${cliName} installed, but Gyro can't find it yet. Restart Gyro, then try again.`,
              });
            } else {
              await reportNotInstalled(
                `${providerLabel} needs ${cliName}, which isn't installed yet.`,
              );
            }
            return false;
          }
          if (provider?.authMode === "env") {
            notify(
              result.connectionStatus === "connected" ? "provider" : "approval",
              result.connectionStatus === "connected"
                ? "Provider connected"
                : "Provider env setup needed",
              result.healthSummary ?? providerLabel,
            );
            return result.connectionStatus === "connected";
          }
          // A provider CLI can report a healthy login while the token it stored
          // is already expired — `claude auth status` does exactly that. So a
          // caller recovering from a send the provider itself rejected asks for
          // the sign-in flow outright instead of believing this answer and
          // sending someone back into the same failure.
          if (!forceLogin && result.connectionStatus === "connected") {
            if (providerId === "ollama") {
              const discovery = await invoke<OllamaDiscovery>(
                "discover_ollama_models_command",
                { baseUrl: provider?.baseUrl },
              ).catch(() => undefined);
              if (discovery) {
                const models = discovery.models.map((model) => ({
                  id: model.id,
                  displayName: model.displayName,
                  description: model.description,
                  contextWindowTokens: model.contextWindowTokens,
                  supportsTools: model.supportsTools,
                }));
                const currentConfig = configRef.current;
                const nextConfig = {
                  ...currentConfig,
                  modelProviders: providersForConfig(currentConfig).map(
                    (candidate) =>
                      candidate.id === "ollama"
                        ? {
                            ...candidate,
                            baseUrl: discovery.baseUrl,
                            models,
                            defaultModelId:
                              candidate.defaultModelId &&
                              models.some(
                                (model) =>
                                  model.id === candidate.defaultModelId,
                              )
                                ? candidate.defaultModelId
                                : models[0]?.id,
                            selectedModelId:
                              candidate.selectedModelId &&
                              models.some(
                                (model) =>
                                  model.id === candidate.selectedModelId,
                              )
                                ? candidate.selectedModelId
                                : models[0]?.id,
                          }
                        : candidate,
                  ),
                };
                await persistConfig(nextConfig, { notifySuccess: false });
              }
            }
            notify(
              "provider",
              providerId === "openai"
                ? "Using Codex sign-in"
                : "Provider verified",
              providerId === "openai"
                ? "OpenAI is available through your local ChatGPT/Codex login."
                : providerLabel,
            );
            return true;
          }
        } catch (error) {
          recordProviderHealthOutput(providerId, String(error));
        }
      } else if (provider?.authMode === "env") {
        const output = createProviderHealthOutput(providerId, provider);
        const result = recordProviderHealthOutput(providerId, output);
        notify(
          result.connectionStatus === "connected" ? "provider" : "approval",
          result.connectionStatus === "connected"
            ? "Preview provider connected"
            : "Provider env setup needed",
          result.healthSummary ?? providerLabel,
        );
        return result.connectionStatus === "connected";
      }

      if (provider?.authMode === "env") {
        if (inline) {
          patchProviderSignIn(providerId, {
            phase: "failed",
            message: `Set ${provider.apiKeyRef ?? "an API key"} outside Gyro, then try again.`,
          });
        }
        notify(
          "approval",
          "Provider env setup needed",
          `${provider.displayName} auth stays in ${provider.apiKeyRef}; configure it outside Gyro and test again.`,
        );
        return false;
      }

      if (providerId === "ollama") {
        notify(
          "approval",
          "Ollama needs setup",
          "Install and start Ollama locally, then run `ollama pull <model>` before refreshing Gyro.",
        );
        return false;
      }

      const profile = providerLoginProfile(providerId);
      const commandText = providerLoginCommandText(profile);
      const paneId = `provider-${providerId}-login-${Date.now()}`;
      if (!inline) {
        const pane = createTerminalPane(
          paneId,
          profile,
          "running",
          workspaceRunMetadata(
            "local",
            profile.displayName,
            activeSession?.workspacePath ?? workspacePath,
          ),
        );
        dispatchWorkbench({
          type: "select-workspace-layout",
          layout: "terminal-grid",
        });
        dispatchWorkbench({ type: "open-tool-panel", tab: "terminal" });
        dispatchWorkbench({ type: "add-terminal-pane", pane });
      }
      setTerminalOutput(`Starting ${providerLabel} sign-in: ${commandText}`);

      if (!isTauriRuntime()) {
        setProviderAuthStatus(providerId, "connected");
        notify("provider", "Preview provider verified", providerLabel);
        return true;
      }

      // What the popover shows comes from what the CLI printed. A device code
      // page is opened once on the person's behalf, since those CLIs don't.
      // Claude opens its own localhost-callback page; opening its printed
      // fallback URL too would add a second tab that needs a pasted code.
      let openedSignInPage = false;
      const showSignInProgress = (output?: string | null) => {
        if (!output) return;
        const progress = parseProviderLoginProgress(output);
        if (inline) {
          patchProviderSignIn(providerId, {
            phase: "waiting",
            ...(progress.url ? { url: progress.url } : {}),
            ...(progress.deviceCode ? { deviceCode: progress.deviceCode } : {}),
            ...(progress.acceptsCode ? { acceptsCode: true } : {}),
          });
        }
        if (progress.deviceCode && progress.url && !openedSignInPage) {
          openedSignInPage = true;
          void openUrl(progress.url).catch(() => undefined);
        }
      };

      try {
        const snapshot = inline
          ? await startBackgroundPane(paneId, profile)
          : await invoke<TerminalPaneSnapshot>("create_terminal_pane", {
              request: {
                args: profile.args,
                command: profile.command,
                paneId,
                title: profile.displayName,
                workspacePath: undefined,
                workspaceMode: "local",
                workingDirectory: "Home",
                providerAuthSessionId: importedSessionId,
              },
            });
        dispatchWorkbench({
          type: "sync-terminal-pane-snapshot",
          paneId: snapshot.paneId,
          command: snapshot.command,
          projectPath: snapshot.workspacePath,
          workingDirectory: snapshot.workingDirectory,
          event:
            snapshot.exitCode === null || snapshot.exitCode === undefined
              ? snapshot.status
              : `${snapshot.status} (${snapshot.exitCode})`,
          output: snapshot.output ?? "",
          outputCursor: snapshot.outputCursor,
          outputComplete: snapshot.outputComplete,
          status: terminalStatusFromSnapshot(snapshot.status),
          hasForegroundJob: snapshot.hasForegroundJob ?? undefined,
        });
        terminalOutputRevisionRef.current[snapshot.paneId] =
          snapshot.outputRevision;
        setTerminalOutput(snapshot.output ?? "");
        if (inline) patchProviderSignIn(providerId, { phase: "waiting" });
        showSignInProgress(snapshot.output);
        if (!inline) {
          notify(
            "provider",
            "Finish provider sign-in",
            `Complete ${commandText}. Gyro will connect automatically.`,
          );
        }

        // Shared post-login watcher for every CLI provider (OpenAI, Anthropic,
        // Kimi, xAI, Gemini, Cursor, OpenCode). A successful login process exit
        // is the primary completion signal — providers only exit 0 after writing
        // credentials. Health is a secondary signal for first-time Connect, but
        // not during forced repair: status commands can still claim a stale
        // stored login is healthy.
        const completeProviderLogin = async (
          source: "login-exit" | "health",
        ) => {
          clearProviderSignInRejection(providerId);
          setProviderAuthStatus(providerId, "connected");
          // The popover now lists the models; the login terminal has done its
          // job. A health-confirmed login may still be idling at its prompt.
          if (inline) {
            dismissProviderSignInPane(providerId, {
              stop: source === "health",
            });
          }
          if (source === "login-exit") {
            // Credentials just landed, so a cached answer is stale.
            const verified = await invoke<ProviderHealthCheck>(
              "check_provider_health",
              {
                importedSessionId,
                request: providerHealthRequest(provider, providerId, {
                  force: true,
                }),
              },
            ).catch(() => undefined);
            if (verified) {
              recordProviderHealthOutput(providerId, verified.output, verified);
            }
          }
          notify(
            "provider",
            source === "login-exit"
              ? "Provider signed in"
              : "Provider verified",
            providerId === "openai" && source === "health"
              ? "OpenAI is available through your local ChatGPT/Codex login."
              : inline && provider?.models.length
                ? `${providerLabel} · ${provider.models.length} ${provider.models.length === 1 ? "model" : "models"} ready`
                : providerLabel,
          );
          return true as const;
        };

        // Browser / device-code logins need the longer window. Keep the short
        // readiness constant as a floor so the two knobs cannot drift apart.
        const loginPollAttempts = Math.max(
          PROVIDER_AUTH_POLL_ATTEMPTS,
          PROVIDER_SIGN_IN_POLL_ATTEMPTS,
        );
        for (let attempt = 0; attempt < loginPollAttempts; attempt += 1) {
          await waitFor(
            inline && attempt < PROVIDER_SIGN_IN_FAST_POLL_ATTEMPTS
              ? PROVIDER_SIGN_IN_FAST_POLL_MS
              : PROVIDER_AUTH_POLL_INTERVAL_MS,
          );
          if (signInCancelled()) return false;

          const progress = await readSignInPane(paneId);
          if (progress) {
            showSignInProgress(progress.output);
            if (progress.exitCode !== null && progress.exitCode !== undefined) {
              if (progress.exitCode === 0) {
                return completeProviderLogin("login-exit");
              }
              if (inline) {
                patchProviderSignIn(providerId, {
                  phase: "failed",
                  message: `${providerLabel} sign-in didn't finish (exit ${progress.exitCode}).`,
                });
              }
              notify(
                "approval",
                "Provider sign-in did not finish",
                `${commandText} exited with ${progress.exitCode}.`,
              );
              return false;
            }
          }

          // During forced repair, ignore health until the login process exits —
          // that is what proves fresh credentials replaced the rejected ones.
          if (forceLogin) {
            continue;
          }

          // A polled repeat; the probe cache answers it, and the login-exit
          // path above forces the fresh probe that matters.
          const check = await invoke<ProviderHealthCheck>(
            "check_provider_health",
            {
              importedSessionId,
              request: providerHealthRequest(provider, providerId),
            },
          ).catch((error) => ({
            authOwner: "provider-cli",
            diagnosticsOptIn: false,
            output: String(error),
            privacyNote:
              "Gyro stores readiness summaries only; provider tokens stay outside Gyro.",
            providerId,
            runtimeStatus: "warning",
            secretStorage: "Provider CLI, OS Keychain, or provider-owned files",
          }));
          const result = recordProviderHealthOutput(
            providerId,
            check.output,
            check,
          );
          if (result.connectionStatus === "connected") {
            return completeProviderLogin("health");
          }
        }

        if (inline) {
          patchProviderSignIn(providerId, {
            phase: "failed",
            message: `${providerLabel} sign-in timed out. Try again when you're ready.`,
          });
        }
        notify(
          "approval",
          "Provider sign-in still pending",
          forceLogin
            ? `Finish ${commandText} in the terminal, then send again.`
            : `Finish ${commandText}, then press Connect again.`,
        );
        return false;
      } catch (error) {
        dispatchWorkbench({
          type: "set-terminal-pane-status",
          paneId,
          status: "failed",
          event: "login failed to start",
        });
        const output = String(error);
        setTerminalOutput(output);
        recordProviderHealthOutput(providerId, output);
        if (inline) {
          const missing = /not found|no such file|cannot find/i.test(output);
          if (missing) {
            await reportNotInstalled(
              `${providerLabel} needs ${cliName}, which isn't installed yet.`,
            );
            return false;
          }
          patchProviderSignIn(providerId, {
            phase: "failed",
            message: `${providerLabel} sign-in couldn't start.`,
          });
        }
        notify("command-failed", `${providerLabel} login failed`, output);
        return false;
      }
    },
    [
      activeSession?.workspacePath,
      clearProviderSignInRejection,
      config,
      dismissProviderSignInPane,
      notify,
      isProviderSignInCancelled,
      patchProviderSignIn,
      providerSignInPanesRef,
      recordProviderHealthOutput,
      setProviderAuthStatus,
      workbench.workspaceMode,
      workspacePath,
    ],
  );

  const runProviderConnectionInline = useInlineSignInRunner(
    providerSignIn,
    runProviderConnection,
  );
  const { connectProvider, connectingProviderIds } = useProviderConnectionGuard(
    runProviderConnectionInline,
  );
  const openProviderSettings = useCallback(
    () => openSettingsSection("providers"),
    [openSettingsSection],
  );
  const providerSignInState = useProviderSignInActions(providerSignIn, {
    connectProvider,
    dispatchWorkbench,
    isProviderId,
    notify,
    openProviderSettings,
  });

  const recordCompletedModelChoice = useCallback(
    (
      sessionId: string,
      turnId: string,
      selection: SessionModelSelection,
      response: ProviderChatResponse,
    ) => {
      if (
        !isSuccessfulModelUseResponse(response) ||
        !selection.providerId ||
        !isProviderId(selection.providerId) ||
        !selection.modelId
      )
        return;
      const now = Date.now();
      saveModelSuggestionState(
        recordCompletedModelUse(
          modelSuggestionStateRef.current!,
          {
            providerId: selection.providerId,
            modelId: selection.modelId,
            sessionId,
            turnId,
            completedAt: now,
          },
          now,
        ),
      );
      setPendingModelDefaultCandidate({
        providerId: selection.providerId,
        modelId: selection.modelId,
      });
    },
    [saveModelSuggestionState],
  );

  const selectProviderModel = useCallback(
    (providerId: ProviderId, modelId: string) => {
      clearModelDefaultSuggestion();
      let providers = providersForConfig(config).map((provider) =>
        provider.id === providerId
          ? { ...provider, selectedModelId: modelId }
          : provider,
      );
      const provider = providers.find((item) => item.id === providerId);
      const selectedModel = provider
        ? getProviderModel(provider, modelId)
        : undefined;
      const reasoningEffort = provider
        ? selectedReasoningEffort(provider)
        : undefined;
      providers = providers.map((item) =>
        item.id === providerId
          ? { ...item, selectedReasoningEffort: reasoningEffort }
          : item,
      );
      void persistConfig({
        ...config,
        selectedProviderId: providerId,
        modelProviders: providers,
      });
      dispatchWorkbench({
        type: "set-provider-model",
        providerId,
        model: selectedModel?.displayName ?? modelId,
      });
      if (provider) {
        const selection: SessionModelSelection = {
          providerId,
          providerLabel: provider.displayName,
          modelId,
          modelLabel: selectedModel?.displayName ?? modelId,
          reasoningEffort,
        };
        if (activeSessionId) {
          void saveSessionModel(activeSessionId, selection);
        } else {
          // Bind the pick to this draft pane so other split chats keep theirs.
          setChatDraftModels((current) => ({
            ...current,
            [activeDraftKey]: selection,
          }));
        }
      }
    },
    [
      activeDraftKey,
      activeSessionId,
      config,
      clearModelDefaultSuggestion,
      persistConfig,
      saveSessionModel,
    ],
  );

  /**
   * Set the model new sessions on a provider start with.
   *
   * Unlike `selectProviderModel` this leaves `selectedProviderId` and the active
   * session untouched — configuring Anthropic's default from Settings must not
   * yank an in-flight Codex thread onto another provider.
   */
  const selectProviderDefaultModel = useCallback(
    (providerId: ProviderId, modelId: string) => {
      saveModelSuggestionState(
        snoozeProviderDefaultSuggestions(
          modelSuggestionStateRef.current!,
          providerId,
          Date.now(),
        ),
      );
      if (modelStandardPrompt?.providerId === providerId) {
        setModelStandardPrompt(undefined);
        setModelDefaultSaveError(undefined);
      }
      if (pendingModelDefaultCandidate?.providerId === providerId) {
        setPendingModelDefaultCandidate(undefined);
      }
      const providers = providersForConfig(config).map((provider) =>
        provider.id === providerId
          ? { ...provider, defaultModelId: modelId }
          : provider,
      );
      const provider = providers.find((item) => item.id === providerId);
      const model = provider ? getProviderModel(provider, modelId) : undefined;
      void persistConfig(
        { ...config, modelProviders: providers },
        { notifySuccess: false },
      );
      notify(
        "provider",
        "Default model updated",
        `${provider?.displayName ?? providerId} starts new chats on ${
          model?.displayName ?? modelId
        }`,
      );
    },
    [
      config,
      notify,
      persistConfig,
      saveModelSuggestionState,
      modelStandardPrompt,
      pendingModelDefaultCandidate,
    ],
  );

  const selectProviderReasoningEffort = useCallback(
    (providerId: ProviderId, effort: ReasoningEffort) => {
      const providers = providersForConfig(config).map((provider) =>
        provider.id === providerId
          ? { ...provider, selectedReasoningEffort: effort }
          : provider,
      );
      const provider = providers.find((item) => item.id === providerId);
      // Prefer the model already bound to this chat/draft so effort applies to
      // the model shown in the chip, not a different global selection.
      const boundModelId = activeSessionId
        ? sessions.find((session) => session.id === activeSessionId)?.modelId
        : chatDraftModels[activeDraftKey]?.modelId;
      const model = provider
        ? getProviderModel(provider, boundModelId)
        : undefined;
      if (!provider || !model?.supportedReasoningEfforts?.includes(effort)) {
        notify(
          "command-failed",
          "Effort unavailable",
          "The selected model does not support that reasoning effort.",
        );
        return;
      }
      void persistConfig({
        ...config,
        selectedProviderId: providerId,
        modelProviders: providers,
      });
      const selection: SessionModelSelection = {
        providerId,
        providerLabel: provider.displayName,
        modelId: model.id,
        modelLabel: model.displayName,
        reasoningEffort: effort,
      };
      if (activeSessionId) {
        void saveSessionModel(activeSessionId, selection);
      } else {
        setChatDraftModels((current) => ({
          ...current,
          [activeDraftKey]: selection,
        }));
      }
    },
    [
      activeDraftKey,
      activeSessionId,
      chatDraftModels,
      config,
      notify,
      persistConfig,
      saveSessionModel,
      sessions,
    ],
  );

  const acceptModelStandardPrompt = useCallback(async () => {
    if (!modelStandardPrompt || modelDefaultSavingRef.current) return;
    const currentConfig = configRef.current;
    const provider = providersForConfig(currentConfig).find(
      (item) => item.id === modelStandardPrompt.providerId,
    );
    const model = provider?.models?.find(
      (item) => item.id === modelStandardPrompt.modelId,
    );
    if (!provider?.enabled || !model) {
      setModelStandardPrompt(undefined);
      setPendingModelDefaultCandidate(undefined);
      return;
    }
    modelDefaultSavingRef.current = true;
    setIsModelDefaultSaving(true);
    setModelDefaultSaveError(undefined);
    // A default is a preference for future provider chats. Leave the selected
    // provider, every existing session, and their reasoning effort untouched.
    const saved = await persistConfig(
      {
        ...currentConfig,
        modelProviders: providersForConfig(currentConfig).map((item) =>
          item.id === provider.id
            ? { ...item, defaultModelId: model.id }
            : item,
        ),
      },
      { notifySuccess: false },
    );
    modelDefaultSavingRef.current = false;
    setIsModelDefaultSaving(false);
    if (!saved) {
      setModelDefaultSaveError("Couldn't save the default to disk. Try again.");
      return;
    }
    saveModelSuggestionState(
      snoozeProviderDefaultSuggestions(
        modelSuggestionStateRef.current!,
        provider.id,
        Date.now(),
      ),
    );
    notify(
      "provider",
      "Default model updated",
      `${provider.displayName} · ${model.displayName}`,
    );
    setModelStandardPrompt(undefined);
    setPendingModelDefaultCandidate(undefined);
  }, [modelStandardPrompt, notify, persistConfig, saveModelSuggestionState]);

  const dismissModelStandardPrompt = useCallback(
    (neverSuggestAgain = false) => {
      if (!modelStandardPrompt || modelDefaultSavingRef.current) return;
      saveModelSuggestionState(
        dismissModelDefaultSuggestion(
          modelSuggestionStateRef.current!,
          {
            providerId: modelStandardPrompt.providerId,
            modelId: modelStandardPrompt.modelId,
            neverSuggestAgain,
          },
          Date.now(),
        ),
      );
      setModelStandardPrompt(undefined);
      setPendingModelDefaultCandidate(undefined);
      setModelDefaultSaveError(undefined);
    },
    [modelStandardPrompt, saveModelSuggestionState],
  );

  const updateActiveChatDraft = useCallback(
    (value: string, reviewer?: ComposerReviewer) => updateComposerDraft(activeDraftKey, value, reviewer),
    [activeDraftKey, updateComposerDraft],
  );

  const keepReviewedFile = useCallback(
    ({
      turnId,
      path,
      contentHash,
    }: {
      turnId: string;
      path: string;
      contentHash?: string;
    }) => {
      const sessionId = activeSessionIdRef.current;
      if (!sessionId) return;
      // Changes already treats an accepted file as read; keeping one here is
      // the same statement made from the thread.
      dispatchWorkbench({
        type: "set-diff-file-state",
        path,
        state: "accepted",
        action: `${path} kept`,
      });
      if (!isTauriRuntime()) return;
      void (async () => {
        try {
          const event = await invoke<SessionEvent>(
            "record_file_review_decision",
            {
              request: {
                sessionId,
                turnId,
                path,
                contentHash: contentHash ?? "",
                decision: "kept",
              },
            },
          );
          setEventsForSession(sessionId, (current) =>
            current.some((item) => item.id === event.id)
              ? current
              : [...current, event],
          );
        } catch (error) {
          notify("terminal", "Could not record that", String(error));
        }
      })();
    },
    [dispatchWorkbench, notify, setEventsForSession],
  );

  const askAboutReviewedFile = useCallback(
    (path: string) => {
      // Prefilled, not sent: the question is the user's to finish and send.
      updateActiveChatDraft(askAboutFilePrompt(path));
    },
    [updateActiveChatDraft],
  );

  const fileReviewTools = useMemo(
    () =>
      isFileReviewEnabled
        ? {
            summaries: activeFileReviewSummaries,
            pendingTurnIds: fileReviewPendingTurnIds,
            onKeep: keepReviewedFile,
            onAsk: askAboutReviewedFile,
          }
        : undefined,
    [
      activeFileReviewSummaries,
      askAboutReviewedFile,
      fileReviewPendingTurnIds,
      isFileReviewEnabled,
      keepReviewedFile,
    ],
  );

  const removeChatAttachment = useCallback(
    (attachmentId: string) => {
      setChatAttachments((current) => ({
        ...current,
        [activeDraftKey]: (current[activeDraftKey] ?? []).filter(
          (attachment) => attachment.id !== attachmentId,
        ),
      }));
    },
    [activeDraftKey],
  );

  const selectChatAttachment = useCallback(
    async (
      kind: ChatAttachmentPickerKind,
      explicitPath?: string,
      target?: {
        draftKey: string;
        sessionId?: string;
        workspacePath?: string;
      },
    ) => {
      const attachmentDraftKey = target?.draftKey ?? activeDraftKey;
      const attachmentSessionId = target ? target.sessionId : activeSessionId;
      const attachmentWorkspacePath = target
        ? target.workspacePath
        : workspacePath;
      if (!isTauriRuntime()) {
        notify(
          "command-failed",
          "Attachments require the app",
          "Open Gyro desktop to select local files",
        );
        return;
      }
      if (kind === "workspace-file" && !attachmentWorkspacePath) {
        notify(
          "command-failed",
          "Select a project first",
          "Workspace references must stay inside the active project",
        );
        return;
      }
      try {
        const selected =
          explicitPath ??
          (await open({
            directory: false,
            multiple: kind !== "workspace-file",
            title: chatAttachmentPickerTitle(kind),
            filters: chatAttachmentPickerFilters(kind),
          }));
        const paths =
          typeof selected === "string" ? [selected] : (selected ?? []);
        const existing = chatAttachmentsRef.current[attachmentDraftKey] ?? [];
        const remaining = {
          image: Math.max(
            0,
            MAX_CHAT_IMAGES_PER_MESSAGE -
              existing.filter((item) => item.kind === "image").length,
          ),
          video: Math.max(
            0,
            MAX_CHAT_VIDEOS_PER_MESSAGE -
              existing.filter((item) => item.kind === "video").length,
          ),
        };
        const prepared: ChatAttachment[] = [];
        const rejected: string[] = [];
        let limitExceeded = false;
        for (const path of paths) {
          const attachmentKind = chatAttachmentKindForPath(kind, path);
          if (attachmentKind === "workspace-file" && !attachmentWorkspacePath) {
            rejected.push(
              `${workspaceName(path)}: select a project to attach project files`,
            );
            continue;
          }
          if (
            attachmentKind !== "workspace-file" &&
            remaining[attachmentKind] <= 0
          ) {
            limitExceeded = true;
            continue;
          }
          // One bad file must not discard the rest of the selection.
          try {
            const attachment = await invoke<ChatAttachment>(
              "prepare_chat_attachment",
              {
                request: {
                  sessionId: attachmentSessionId ?? NEW_CHAT_DRAFT_KEY,
                  path,
                  workspacePath: attachmentWorkspacePath,
                  kind: attachmentKind,
                },
              },
            );
            if (attachmentKind !== "workspace-file") {
              remaining[attachmentKind] -= 1;
            }
            prepared.push({
              ...attachment,
              previewUrl:
                attachment.kind === "image" || attachment.kind === "video"
                  ? convertFileSrc(attachment.path)
                  : undefined,
            });
          } catch (error) {
            rejected.push(`${workspaceName(path)}: ${String(error)}`);
          }
        }
        if (prepared.length) {
          // Picking an image already in the draft stores the same file again.
          setChatAttachments((current) => {
            const draft = current[attachmentDraftKey] ?? [];
            const seen = new Set(draft.map((item) => item.path));
            const fresh = prepared.filter(
              (item) => !seen.has(item.path) && Boolean(seen.add(item.path)),
            );
            return { ...current, [attachmentDraftKey]: [...draft, ...fresh] };
          });
        }
        if (rejected.length) {
          notify("command-failed", "Attachment rejected", rejected.join("\n"));
        }
        if (limitExceeded) {
          notify(
            "command-failed",
            "Media limit reached",
            `Attach up to ${MAX_CHAT_IMAGES_PER_MESSAGE} images and ${MAX_CHAT_VIDEOS_PER_MESSAGE} videos per message`,
          );
        }
      } catch (error) {
        notify("command-failed", "Attachment rejected", String(error));
      }
    },
    [activeDraftKey, activeSessionId, chatAttachments, notify, workspacePath],
  );

  /* A project chat opens a new draft in one of the project's folders with the
     prompt filled in and the project's instructions and files attached. The
     person reviews it and presses Return; nothing is sent automatically. */
  const startProjectChat = useCallback(
    async (project: GyroProject, prompt?: string, open = true) => {
      // The chat's own folder is the first one; the rest join it as roots
      // when the first message creates the session.
      const folder = project.folders[0] ?? "";
      const draftKey = projectDraftKey(project.id);
      if (open) selectDestination("workspace");
      startNewChat({
        workspacePath: folder,
        initialDraft: prompt,
        keepDraft: prompt === undefined,
        keepLayout: !open,
        draftKey,
      });
      if (!isTauriRuntime()) return;
      const prepared: ChatAttachment[] = [];
      const rejected: string[] = [];
      const instructions = project.instructions.trim();
      if (instructions) {
        try {
          prepared.push(
            await invoke<ChatAttachment>("prepare_chat_attachment", {
              request: {
                sessionId: NEW_CHAT_DRAFT_KEY,
                path: "",
                workspacePath: folder,
                kind: "ide-snapshot",
                name: `${project.name} instructions.md`,
                relativePath: "project-instructions.md",
                bytes: Array.from(new TextEncoder().encode(instructions)),
              },
            }),
          );
        } catch (error) {
          rejected.push(`Instructions: ${String(error)}`);
        }
      }
      let images = 0;
      for (const file of project.files) {
        if (file.kind === "image" && images >= MAX_CHAT_IMAGES_PER_MESSAGE) {
          rejected.push(`${file.name}: image limit reached`);
          continue;
        }
        const fileFolder =
          file.kind === "image" ? folder : projectFolderForPath(project, file.path);
        if (!fileFolder) {
          rejected.push(`${file.name}: not inside a project folder`);
          continue;
        }
        try {
          const attachment = await invoke<ChatAttachment>(
            "prepare_chat_attachment",
            {
              request: {
                sessionId: NEW_CHAT_DRAFT_KEY,
                path: file.path,
                workspacePath: fileFolder,
                kind: file.kind === "image" ? "image" : "workspace-file",
              },
            },
          );
          if (file.kind === "image") images += 1;
          prepared.push({
            ...attachment,
            previewUrl:
              attachment.kind === "image"
                ? convertFileSrc(attachment.path)
                : undefined,
          });
        } catch (error) {
          rejected.push(`${file.name}: ${String(error)}`);
        }
      }
      if (prepared.length) {
        setChatAttachments((current) => {
          const draft = current[draftKey] ?? [];
          // Snapshots have fresh paths each time, so the instructions dedupe by name.
          const seen = new Set(
            draft.map((item) =>
              item.kind === "ide-snapshot" ? `snapshot:${item.name}` : item.path,
            ),
          );
          const fresh = prepared.filter((item) => {
            const key =
              item.kind === "ide-snapshot" ? `snapshot:${item.name}` : item.path;
            return !seen.has(key) && Boolean(seen.add(key));
          });
          return { ...current, [draftKey]: [...draft, ...fresh] };
        });
      }
      if (rejected.length) {
        notify(
          "command-failed",
          "Some project context was not attached",
          rejected.join("\n"),
        );
      }
    },
    [notify, selectDestination, startNewChat],
  );

  /* New session → New Chat stays on the project the chat in front belongs to,
     so the composer keeps the project and its folders instead of falling back
     to a folder. Picking a folder in the target picker still switches there. */
  const startNewSessionChat = useCallback(() => {
    if (activeChatProject) {
      void startProjectChat(activeChatProject);
      return;
    }
    startNewChat();
  }, [activeChatProject, startNewChat, startProjectChat]);

  /* Explorer "Ask Gyro" attaches the selection and leaves sending to Return.
     A folder is a short listing, not a recursive copy of its files. */
  const askWorkspacePath = useCallback(
    async (path: string) => {
      const root = workspaceRootForPath(workspaceRoots, path);
      if (!root || !path) {
        notify(
          "command-failed",
          "Ask Gyro blocked",
          "Stay inside this workspace folder",
        );
        return false;
      }
      const entry = explorerFiles.find((file) => file.path === path);
      const isDirectory =
        entry?.kind === "directory" ||
        entry?.isWorkspaceRoot === true ||
        path === root;
      try {
        const attachment = isDirectory
          ? await invoke<ChatAttachment>("prepare_chat_attachment", {
              request: {
                sessionId: activeSessionId ?? NEW_CHAT_DRAFT_KEY,
                path: "",
                workspacePath: root,
                kind: "ide-snapshot",
                name: `${workspaceName(path)}.snapshot.txt`.slice(0, 255),
                relativePath:
                  path === root
                    ? workspaceName(root)
                    : relativeFilePath(path, root),
                bytes: Array.from(
                  new TextEncoder().encode(
                    formatExplorerAskListing(
                      workspaceName(path),
                      await invoke<WorkspaceFile[]>("list_workspace_tree", {
                        workspacePath: path,
                        depth: 2,
                      }),
                    ),
                  ),
                ),
              },
            })
          : await invoke<ChatAttachment>("prepare_chat_attachment", {
              request: {
                sessionId: activeSessionId ?? NEW_CHAT_DRAFT_KEY,
                path,
                workspacePath: root,
                kind: "workspace-file",
              },
            });
        flushSync(() => {
          setChatAttachments((current) => {
            const draft = current[activeDraftKey] ?? [];
            const alreadyAttached = draft.some(
              (item) =>
                item.path === attachment.path ||
                (item.relativePath &&
                  item.relativePath === attachment.relativePath &&
                  item.name === attachment.name),
            );
            if (alreadyAttached) return current;
            return {
              ...current,
              [activeDraftKey]: [...draft, attachment],
            };
          });
        });
        notify(
          "terminal",
          isDirectory ? "Folder attached" : "File attached",
          "It is in the composer. Press Return when you want to send.",
        );
        return true;
      } catch (error) {
        notify("command-failed", "Could not attach", String(error));
        return false;
      }
    },
    [activeDraftKey, activeSessionId, explorerFiles, notify, workspaceRoots],
  );

  const attachBrowserSnapshot = useCallback(async () => {
    if (!isTauriRuntime() || !activeSessionId) {
      notify(
        "command-failed",
        "No browser to capture",
        "Open a page in this chat's Browser first",
      );
      return;
    }
    try {
      const attachment = await invoke<ChatAttachment>(
        "prepare_browser_attachment",
        {
          sessionId: activeSessionId,
        },
      );
      setChatAttachments((current) => ({
        ...current,
        [activeDraftKey]: [...(current[activeDraftKey] ?? []), attachment],
      }));
      notify(
        "terminal",
        "Browser snapshot attached",
        "The captured page includes its URL and capture time",
      );
    } catch (error) {
      notify("command-failed", "Browser snapshot unavailable", String(error));
    }
  }, [activeDraftKey, activeSessionId, notify]);

  // The composer only offers Editor when an open project file can be captured.
  const canAttachEditorSnapshot = Boolean(workspacePath && selectedFile);
  const attachEditorSnapshot = useCallback(
    async (path = selectedFile) => {
      if (!isTauriRuntime() || !workspacePath || !path) {
        notify(
          "command-failed",
          "No editor to capture",
          "Open a project file in Workspace first",
        );
        return;
      }
      const buffer = workbench.ide.buffers[path];
      let content =
        buffer?.content ??
        (selectedFileContent?.path === path
          ? selectedFileContent.content
          : undefined);
      try {
        if (content === undefined) {
          const loaded = await invoke<WorkspaceFileContent>(
            "read_workspace_file_full",
            { path, workspacePath },
          );
          if (loaded.truncated)
            throw new Error("The file is too large for an editor snapshot");
          content = loaded.content;
        }
        const attachment = await invoke<ChatAttachment>(
          "prepare_chat_attachment",
          {
            request: {
              sessionId: activeSessionId ?? NEW_CHAT_DRAFT_KEY,
              path: "",
              workspacePath,
              kind: "ide-snapshot",
              name: `${workspaceName(path)}.snapshot.txt`,
              relativePath: relativeFilePath(path, workspacePath),
              bytes: Array.from(new TextEncoder().encode(content)),
            },
          },
        );
        setChatAttachments((current) => ({
          ...current,
          [activeDraftKey]: [...(current[activeDraftKey] ?? []), attachment],
        }));
        notify(
          "terminal",
          "Editor snapshot attached",
          `${path}${buffer?.status === "dirty" ? " · unsaved changes included" : ""}`,
        );
      } catch (error) {
        notify("command-failed", "Editor snapshot rejected", String(error));
      }
    },
    [
      activeDraftKey,
      activeSessionId,
      notify,
      selectedFile,
      selectedFileContent,
      workbench.ide.buffers,
      workspacePath,
    ],
  );

  const attachDroppedProblem = useCallback(
    (problem: ProblemDragPayload, target?: {
      draftKey: string;
      sessionId?: string;
      workspacePath?: string;
    }) => {
      const draftKey = target?.draftKey ?? activeDraftKey;
      const sessionId = target ? target.sessionId : activeSessionId;
      const sourceWorkspace = problem.workspacePath ?? (target ? target.workspacePath : workspacePath);
      const content = problemAttachmentText({ ...problem, workspacePath: sourceWorkspace });
      const id = `pending-problem:${crypto.randomUUID()}`;
      const placeholder: ChatAttachment = {
        id, path: id, kind: "ide-snapshot",
        name: problemAttachmentName(problem),
        size: new TextEncoder().encode(content).length,
        mimeType: "text/plain",
        pending: true,
      };
      setChatAttachments((current) => ({
        ...current,
        [draftKey]: [...(current[draftKey] ?? []), placeholder],
      }));
      const upload = withMediaUploadTimeout(invoke<ChatAttachment>("prepare_chat_attachment", {
        request: {
          sessionId: sessionId ?? NEW_CHAT_DRAFT_KEY,
          workspacePath: sourceWorkspace,
          path: "",
          kind: "ide-snapshot",
          name: placeholder.name,
          relativePath: "diagnostic" in problem ? problem.diagnostic.path : "Blocked plan step",
          bytes: Array.from(new TextEncoder().encode(content)),
        },
      })).catch((error) => {
        notify("command-failed", "Problem could not be attached", String(error));
        return undefined;
      }).then((attachment) => {
        setChatAttachments((current) => {
          // Follow a draft moved to another chat while storage was pending.
          // A chip removed by the user must never reappear.
          const key = [draftKey, ...Object.keys(current)].find((key) =>
            current[key]?.some((item) => item.id === id),
          );
          if (!key) return current;
          const items = current[key] ?? [];
          const keep = attachment && !items.some((item) => item.path === attachment.path);
          return {
            ...current,
            [key]: items.flatMap((item) => item.id !== id ? [item] : keep ? [attachment] : []),
          };
        });
        return attachment;
      });
      void trackPendingMedia(placeholder, upload);
    },
    [activeDraftKey, activeSessionId, notify, workspacePath],
  );

  const attachDroppedMedia = useCallback(
    async (
      files: File[],
      target?: {
        draftKey: string;
        sessionId?: string;
        workspacePath?: string;
      },
    ) => {
      const attachmentDraftKey = target?.draftKey ?? activeDraftKey;
      const attachmentSessionId = target ? target.sessionId : activeSessionId;
      const attachmentWorkspacePath = target
        ? target.workspacePath
        : workspacePath;
      const existing = chatAttachmentsRef.current[attachmentDraftKey] ?? [];
      const remaining = {
        image: Math.max(
          0,
          MAX_CHAT_IMAGES_PER_MESSAGE -
            existing.filter((item) => item.kind === "image").length,
        ),
        video: Math.max(
          0,
          MAX_CHAT_VIDEOS_PER_MESSAGE -
            existing.filter((item) => item.kind === "video").length,
        ),
      };
      const queued: {
        dropped: File;
        kind: "image" | "video";
        placeholder: ChatAttachment;
      }[] = [];
      const rejected: string[] = [];
      let limitExceeded = false;
      for (const dropped of files) {
        const kind =
          dropped.type.startsWith("video/") ||
          isSupportedChatVideoPath(dropped.name)
            ? "video"
            : "image";
        if (remaining[kind] <= 0) {
          limitExceeded = true;
          continue;
        }
        remaining[kind] -= 1;
        const placeholder = pendingMediaAttachment(dropped, kind);
        queued.push({ dropped, kind, placeholder });
      }
      // Reserve synchronously so overlapping drops share the same limits.
      if (queued.length) {
        chatAttachmentsRef.current = {
          ...chatAttachmentsRef.current,
          [attachmentDraftKey]: [
            ...existing,
            ...queued.map((item) => item.placeholder),
          ],
        };
        setChatAttachments((current) => ({
          ...current,
          [attachmentDraftKey]: [
            ...(current[attachmentDraftKey] ?? []),
            ...queued.map((item) => item.placeholder),
          ],
        }));
      }
      const upload = async (dropped: File, kind: "image" | "video") => {
        const cancellation = new AbortController();
        try {
          return await withMediaUploadTimeout(
            queueMediaUpload(async () => {
              const file =
                kind === "image"
                  ? await sendableChatImage(dropped, MAX_CHAT_IMAGE_BYTES)
                  : dropped;
              const name =
                file.name ||
                `pasted-${kind}-${Date.now()}.${kind === "video" ? "mp4" : "png"}`;
              const byteLimit =
                kind === "video" ? MAX_CHAT_VIDEO_BYTES : MAX_CHAT_IMAGE_BYTES;
              if (file.size > byteLimit) {
                rejected.push(
                  `${name}: ${kind}s must be ${byteLimit / (1024 * 1024)} MB or smaller`,
                );
                return undefined;
              }
              const headers: Record<string, string> = {
                "x-gyro-kind": kind,
                "x-gyro-name": base64Utf8(name),
                "x-gyro-session-id": attachmentSessionId ?? NEW_CHAT_DRAFT_KEY,
              };
              if (attachmentWorkspacePath) {
                headers["x-gyro-workspace"] = base64Utf8(
                  attachmentWorkspacePath,
                );
              }
              const attachment = await invoke<ChatAttachment>(
                "prepare_chat_media_upload",
                new Uint8Array(await file.arrayBuffer()),
                { headers },
              );
              return {
                ...attachment,
                previewUrl: convertFileSrc(attachment.path),
              };
            }, cancellation.signal),
            () => cancellation.abort(),
          );
        } catch (error) {
          rejected.push(`${dropped.name || kind}: ${String(error)}`);
          return undefined;
        }
      };
      await Promise.all(
        queued.map(({ dropped, kind, placeholder }) =>
          trackPendingMedia(
            placeholder,
            upload(dropped, kind).then((attachment) => {
              // Uploads are stored by content hash, so a repeated path is the
              // same file arriving twice (a doubled drop event, or drop plus
              // paste). A placeholder already sent or removed stays gone.
              // The draft may have moved to another folder's composer while
              // the upload ran, so replace the placeholder wherever it is now.
              setChatAttachments((current) => {
                const draftKey = [
                  attachmentDraftKey,
                  ...Object.keys(current),
                ].find((key) =>
                  current[key]?.some((item) => item.id === placeholder.id),
                );
                if (!draftKey) return current;
                const draft = current[draftKey] ?? [];
                const keep =
                  attachment &&
                  !draft.some((item) => item.path === attachment.path);
                return {
                  ...current,
                  [draftKey]: draft.flatMap((item) =>
                    item.id !== placeholder.id
                      ? [item]
                      : keep
                        ? [attachment]
                        : [],
                  ),
                };
              });
              return attachment;
            }),
          ),
        ),
      );
      if (limitExceeded) {
        notify(
          "command-failed",
          "Media limit reached",
          `Attach up to ${MAX_CHAT_IMAGES_PER_MESSAGE} images and ${MAX_CHAT_VIDEOS_PER_MESSAGE} videos per message`,
        );
      }
      if (rejected.length) {
        notify("command-failed", "Media rejected", rejected.join("\n"));
      }
    },
    [activeDraftKey, activeSessionId, chatAttachments, notify, workspacePath],
  );

  // Media dropped from Finder is handled through the webview's HTML5 drop
  // path (onAttachMediaFiles -> attachDroppedMedia), which routes files to the
  // specific chat pane they land on. Tauri's native drag-drop handler is left
  // disabled (dragDropEnabled: false) so HTML5 drag-and-drop — including
  // dragging sessions from the sidebar into the chat grid — works.

  const changeChatMode = useCallback(
    (mode: ChatMode, draftKey = activeDraftKey) => {
      if (mode === "plan") {
        setChatDraftGoalModes((current) => ({ ...current, [draftKey]: false }));
        if (draftKey === activeDraftKey) setIsGoalComposerActive(false);
      }
      if ((chatDraftModesRef.current[draftKey] ?? "normal") === mode)
        return true;
      const next = { ...chatDraftModesRef.current };
      if (mode === "normal") delete next[draftKey];
      else next[draftKey] = mode;
      chatDraftModesRef.current = next;
      chatDraftModeRevisionsRef.current[draftKey] =
        (chatDraftModeRevisionsRef.current[draftKey] ?? 0) + 1;
      setChatDraftModes(next);
      return true;
    },
    [activeDraftKey],
  );

  const selectGoalComposer = useCallback((draftKey = activeDraftKey) => {
    changeChatMode("normal", draftKey);
    setChatDraftGoalModes((current) => ({ ...current, [draftKey]: true }));
    setIsGoalComposerActive(true);
  }, [activeDraftKey, changeChatMode]);

  // Chats where the user chose "Use In This Chat" for Council: sending a
  // message keeps Council selected instead of returning to Normal.
  const [chatCouncilSticky, setChatCouncilSticky] = useState<
    Record<string, true>
  >({});
  const chatCouncilStickyRef = useRef(chatCouncilSticky);
  const setCouncilSticky = useCallback((draftKey: string, sticky: boolean) => {
    const next = { ...chatCouncilStickyRef.current };
    if (sticky) next[draftKey] = true;
    else delete next[draftKey];
    chatCouncilStickyRef.current = next;
    setChatCouncilSticky(next);
  }, []);
  const consumeDraftMode = useCallback(
    (draftKey: string, revision: number, sessionKey?: string) => {
      if (chatDraftModeRevisionsRef.current[draftKey] !== revision) return;
      if (
        chatCouncilStickyRef.current[draftKey] &&
        chatDraftModesRef.current[draftKey] === "council"
      ) {
        // A new chat's draft hands its Council choice to the chat it starts.
        if (sessionKey && sessionKey !== draftKey) {
          changeChatMode("council", sessionKey);
          setCouncilSticky(sessionKey, true);
          setCouncilSticky(draftKey, false);
          changeChatMode("normal", draftKey);
        }
        return;
      }
      changeChatMode("normal", draftKey);
    },
    [changeChatMode, setCouncilSticky],
  );

  const handleComposerAction = useCallback(
    (
      action: string,
      draftKey = activeDraftKey,
      attachmentTarget?: {
        draftKey: string;
        sessionId?: string;
        workspacePath?: string;
      },
    ) => {
      if (action.startsWith("load-folder-branches:")) {
        if (!isShellOptimizing)
          void refreshWorkspaceBranches(
            decodeURIComponent(action.slice("load-folder-branches:".length)),
            true,
          );
        return;
      }
      if (isShellOptimizing) {
        const allowedWhileOptimizing =
          action.startsWith("select-provider:") ||
          action.startsWith("select-provider-model:") ||
          action.startsWith("select-provider-effort:") ||
          action.startsWith("set-provider-fast-mode:") ||
          action.startsWith("set-workspace-mode:") ||
          action.startsWith("refresh-provider-usage:");
        if (!allowedWhileOptimizing) {
          notify(
            "command-failed",
            "Gyro is optimizing",
            "Model selection and drafting stay available; other actions unlock next.",
          );
          return;
        }
      }
      const currentWorkspacePath =
        activeSession?.workspacePath ?? workspacePath;
      if (action === "select-branch") {
        const root = attachmentTarget?.workspacePath ?? currentWorkspacePath;
        if (root) void refreshWorkspaceBranches(root, true);
        return;
      }
      const permissionSessionId = attachmentTarget ? attachmentTarget.sessionId : activeSessionId;
      const setComposerWorkspaceMode = (
        nextMode: WorkbenchState["workspaceMode"],
      ) => {
        const applyWorkspaceMode = () => {
          if (!activeSessionId)
            draftWorkspaceModes.current[activeDraftKey] = nextMode;
          dispatchWorkbench({ type: "set-workbench-mode", mode: nextMode });
          dispatchWorkbench({ type: "close-tool-panel" });
          notify(
            "terminal",
            nextMode === "worktree" ? "Agent workspace" : "This folder",
            nextMode === "worktree"
              ? "New runs get a private branch. Your main project stays untouched."
              : "New runs will use the current workspace branch.",
          );
        };
        if (nextMode === "worktree" && !currentWorkspacePath) {
          notify(
            "terminal",
            "Choose a workspace",
            "Agent workspace needs a Git repository or folder before the chat starts.",
          );
          void openWorkspace().then((selected) => {
            if (selected) {
              applyWorkspaceMode();
            }
          });
          return;
        }
        applyWorkspaceMode();
      };

      if (action.startsWith("refresh-provider-usage:")) {
        const providerId = action.replace("refresh-provider-usage:", "");
        if (isProviderId(providerId) && providerSupportsUsage(providerId)) {
          void refreshProviderUsage(providerId);
        }
        return;
      }
      if (action.startsWith("handoff-provider:")) {
        const providerId = action.replace("handoff-provider:", "");
        const target = providersForConfig(config).find(
          (provider) => provider.id === providerId,
        );
        if (!isProviderId(providerId) || target?.authStatus !== "connected") {
          notify(
            "command-failed",
            "Handoff unavailable",
            "Connect another provider before continuing this conversation with it.",
          );
          return;
        }
        selectProvider(providerId);
        notify(
          "provider",
          "Conversation handed off",
          `Continuing this thread with ${target.displayName}. Your chat context stays in place.`,
        );
        return;
      }

      if (action.startsWith("select-provider:")) {
        const providerId = action.replace("select-provider:", "");
        if (isProviderId(providerId)) {
          selectProvider(providerId);
        }
        return;
      }

      if (action.startsWith("connect-provider:")) {
        const providerId = action.replace("connect-provider:", "");
        if (isProviderId(providerId)) {
          const session = sessionsRef.current.find(
            (session) => session.id === draftKey,
          );
          connectProvider(providerId, {
            inline: true,
            importedSessionId: session?.importSource ? session.id : undefined,
          });
        }
        return;
      }

      if (action === "open-settings:providers") {
        openSettingsSection("providers");
        return;
      }

      if (action.startsWith("select-provider-model:")) {
        const [, providerId, ...modelParts] = action.split(":");
        const modelId = modelParts.join(":");
        if (isProviderId(providerId) && modelId) {
          selectProviderModel(providerId, modelId);
        }
        return;
      }

      if (action.startsWith("select-provider-effort:")) {
        const [, providerId, effort] = action.split(":");
        if (
          isProviderId(providerId) &&
          effort &&
          ["low", "medium", "high", "xhigh", "max", "ultra"].includes(effort)
        ) {
          selectProviderReasoningEffort(providerId, effort as ReasoningEffort);
        }
        return;
      }

      if (action.startsWith("set-provider-fast-mode:")) {
        const nextConfig = fastModeConfigFromAction(configRef.current, action);
        if (nextConfig) {
          void persistConfig(nextConfig, { notifySuccess: false });
        }
        return;
      }

      if (action.startsWith("refresh-provider-models:")) {
        const providerId = action.replace("refresh-provider-models:", "");
        if (isProviderId(providerId)) {
          const provider = providersForConfig(config).find(
            (item) => item.id === providerId,
          );
          if (providerId === "antigravity") {
            void refreshGoogleModels(providerId, true).then((discovery) => {
              notify(
                discovery ? "provider" : "command-failed",
                discovery
                  ? "Google models refreshed"
                  : "Model discovery failed",
                discovery
                  ? `${provider?.displayName ?? providerId}: ${discovery.models.length} models reported by the connected agent.`
                  : "Check the provider installation and credentials, then try again.",
              );
            });
            return;
          }
          void refreshModelContexts(providerId, true).then((windows) => {
            const live = windows.filter(
              (window) =>
                window.contextWindowTokens &&
                window.source !== "catalog" &&
                window.source !== "unknown",
            ).length;
            notify(
              "provider",
              "Context limits refreshed",
              provider
                ? `${provider.displayName}: ${live} live model limit${live === 1 ? "" : "s"}; catalog limits remain available for other models.`
                : "Model context limits refreshed.",
            );
          });
        }
        return;
      }

      if (action.startsWith("check-provider:")) {
        checkProviderReadiness("chat", action.replace("check-provider:", ""));
        return;
      }

      if (action.startsWith("set-workspace-mode:")) {
        const nextMode = action.replace(
          "set-workspace-mode:",
          "",
        ) as WorkbenchState["workspaceMode"];
        setComposerWorkspaceMode(nextMode);
        return;
      }

      if (action.startsWith("attach-workspace-path:")) {
        void selectChatAttachment(
          "workspace-file",
          decodeURIComponent(action.slice("attach-workspace-path:".length)),
          attachmentTarget,
        );
        return;
      }
      if (action.startsWith("attach-open-tab:")) {
        void attachEditorSnapshot(
          decodeURIComponent(action.slice("attach-open-tab:".length)),
        );
        return;
      }
      if (action === "new-chat-select-workspace") {
        void selectChatWorkspace();
        return;
      }

      if (action === "new-local-chat-select-workspace") {
        void selectChatWorkspace();
        return;
      }

      if (action.startsWith("start-new-chat-mode:")) {
        const nextMode = action.replace("start-new-chat-mode:", "");
        if (nextMode === "local" || nextMode === "worktree") {
          startNewChat();
          setComposerWorkspaceMode(nextMode);
        }
        return;
      }

      // A multi-folder project names the folder after `@`; none means the chat's.
      const [branchAction = action, encodedFolder] = action.split("@");
      const branchFolder = encodedFolder
        ? decodeURIComponent(encodedFolder)
        : undefined;
      if (branchAction.startsWith("select-branch:")) {
        const encodedBranch = branchAction.replace("select-branch:", "");
        try {
          const branch = decodeURIComponent(encodedBranch);
          if (branch) {
            void switchWorkspaceBranch(branch, branchFolder);
          }
        } catch {
          notify(
            "command-failed",
            "Invalid branch",
            "The branch name could not be read.",
          );
        }
        return;
      }

      if (branchAction.startsWith("rename-current-branch:")) {
        void createWorkspaceBranch(
          decodeURIComponent(branchAction.slice("rename-current-branch:".length)),
          true,
          branchFolder,
        );
        return;
      }

      if (branchAction.startsWith("create-branch-from:")) {
        const encodedStartPoint = branchAction.replace("create-branch-from:", "");
        try {
          void createWorkspaceBranch(
            decodeURIComponent(encodedStartPoint),
            false,
            branchFolder,
          );
        } catch {
          notify(
            "command-failed",
            "Invalid branch",
            "The start point could not be read.",
          );
        }
        return;
      }

      if (branchAction.startsWith("remove-worktree:")) {
        const encodedBranch = branchAction.replace("remove-worktree:", "");
        try {
          const branch = decodeURIComponent(encodedBranch);
          if (branch) {
            void removeWorkspaceWorktree(branch, branchFolder);
          }
        } catch {
          notify(
            "command-failed",
            "Invalid worktree",
            "The worktree branch name could not be read.",
          );
        }
        return;
      }

      if (action.startsWith("remove-saved-project:")) {
        const encodedPath = action.replace("remove-saved-project:", "");
        try {
          const selectedPath = normalizeProjectPath(
            decodeURIComponent(encodedPath),
          );
          if (!selectedPath) {
            return;
          }
          const project = savedProjects.find(
            (item) => normalizeProjectPath(item.path) === selectedPath,
          );
          setProjectRemoveCandidate({
            path: selectedPath,
            label: project?.label ?? workspaceName(selectedPath),
            detail: project?.detail ?? selectedPath,
            sessionCount:
              project?.sessionCount ??
              sessions.filter(
                (session) =>
                  normalizeProjectPath(session.workspacePath) === selectedPath,
              ).length,
          });
        } catch {
          notify(
            "command-failed",
            "Project remove failed",
            "The saved project path could not be read.",
          );
        }
        return;
      }

      if (action.startsWith("select-saved-project:")) {
        const encodedPath = action.replace("select-saved-project:", "");
        try {
          const selectedPath = decodeURIComponent(encodedPath);
          void selectChatWorkspace(selectedPath).catch(() => {
            notify(
              "command-failed",
              "Project unavailable",
              "The saved project folder could not be opened.",
            );
          });
        } catch {
          notify(
            "command-failed",
            "Project select failed",
            "The saved project path could not be read.",
          );
        }
        return;
      }

      switch (action) {
        case "new-chat":
          startNewChat();
          break;
        case "attach-files":
          void selectChatAttachment("any", undefined, attachmentTarget);
          break;
        case "add-context":
        case "select-file":
          void selectChatAttachment(
            "workspace-file",
            undefined,
            attachmentTarget,
          );
          break;
        case "select-image":
          void selectChatAttachment("image", undefined, attachmentTarget);
          break;
        case "select-video":
          void selectChatAttachment("video", undefined, attachmentTarget);
          break;
        case "select-media":
          void selectChatAttachment("media", undefined, attachmentTarget);
          break;
        case "attach-editor-snapshot":
          void attachEditorSnapshot();
          break;
        case "attach-browser-snapshot":
          void attachBrowserSnapshot();
          break;
        case "select-project":
        case "select-workspace":
        case "select-folder":
          void selectChatWorkspace();
          break;
        case "select-no-folder":
          // A persisted chat keeps its original project for reproducibility.
          // Selecting No folder therefore opens a fresh, detached draft rather
          // than silently changing the context of an existing conversation.
          setWorkspacePath(undefined);
          setSelectedWorkspaceRoot(undefined);
          setFiles([]);
          setSelectedFile(undefined);
          startNewChat({ workspacePath: "", carryDraftFrom: activeDraftKey });
          break;
        case "add-goal":
          dispatchWorkbench({ type: "set-chat-panel" });
          selectGoalComposer(draftKey);
          break;
        case "add-plan":
          dispatchWorkbench({ type: "set-chat-panel", panel: "plan" });
          planEditorRequestTokenRef.current += 1;
          setPlanEditorRequest({
            kind: "item",
            token: planEditorRequestTokenRef.current,
          });
          break;
        case "set-chat-mode-plan":
        case "set-chat-mode-council":
        case "set-chat-mode-normal":
          {
            const mode: ChatMode = action.endsWith("plan")
              ? "plan"
              : action.endsWith("council")
                ? "council"
                : "normal";
            // A half-typed goal survives a mode change.
            changeChatMode(mode, draftKey);
            if (mode !== "council") setCouncilSticky(draftKey, false);
          }
          break;
        case "council-scope-turn":
        case "council-scope-chat":
          setCouncilSticky(draftKey, action === "council-scope-chat");
          break;
        case "search-workspace":
          openGlobalSearch();
          break;
        case "toggle-access":
          openSettingsSection("permissions");
          break;
        case "set-approval-gated":
        case "set-approval-auto":
        case "set-approval-direct": {
          const mode =
            action === "set-approval-direct"
              ? "direct"
              : action === "set-approval-auto"
                ? "auto"
                : "gated";
          const session = sessions.find(
            (entry) => entry.id === permissionSessionId,
          );
          const draftModel = chatDraftModels[draftKey];
          const draftProviderId =
            draftModel?.providerId ?? configRef.current.selectedProviderId;
          const draftProvider = providersForConfig(configRef.current).find(
            (item) => item.id === draftProviderId,
          );
          void chatAccess.setChatAccessMode(mode, session, draftKey, {
            providerId: draftProviderId,
            providerLabel: draftProvider?.displayName,
            workspacePath: attachmentTarget?.workspacePath ?? currentWorkspacePath,
          });
          break;
        }
        case "select-model":
        case "open-providers":
          dispatchWorkbench({
            type: "select-destination",
            destination: "providers",
          });
          break;
        case "select-branch":
          void refreshWorkspaceBranches(currentWorkspacePath);
          break;
        case "open-source-control":
          dispatchWorkbench({
            type: "select-workspace-layout",
            layout: "code",
          });
          dispatchWorkbench({
            type: "ide-select-view",
            view: "source-control",
          });
          refreshSourceControl();
          break;
        case "run-workspace-test": {
          dispatchWorkbench({
            type: "select-workspace-layout",
            layout: "code",
          });
          dispatchWorkbench({ type: "ide-select-view", view: "run-test" });
          const testTask = workbench.ide.taskDefinitions.find(
            (task) => task.group === "test",
          );
          if (!testTask) {
            refreshIdeServices(currentWorkspacePath);
            notify(
              "command-failed",
              "No test task detected",
              "Open Run and Test to choose or add a workspace command.",
            );
            break;
          }
          void runIdeTask(testTask);
          break;
        }
        case "open-diff":
          dispatchWorkbench({
            type: "select-workspace-layout",
            layout: "code",
          });
          openToolPanel("diff");
          break;
        case "compact-context": {
          // A split pane sends its own chat as the target; the pane focus it
          // requested has not reached this closure's activeSessionId yet.
          // A pane with no saved chat has nothing to compact.
          const compactSessionId = attachmentTarget
            ? attachmentTarget.sessionId
            : activeSessionId;
          const compactSession = compactSessionId
            ? sessions.find((session) => session.id === compactSessionId)
            : undefined;
          if (!compactSessionId || !compactSession?.providerId) {
            notify(
              "command-failed",
              "Context compaction unavailable",
              "Select a provider and start the chat before compacting it.",
            );
            break;
          }
          if (sendingSessionIdsRef.current.has(compactSessionId)) {
            if (!isTauriRuntime()) break;
            // Keep the live run's ownership and transcript intact. The backend
            // coalesces requests and compacts at the next safe boundary.
            void invoke<ProviderContextCompactionResponse>("compact_provider_chat", {
              sessionId: compactSessionId,
            }).then(() => {
              notify("terminal", "Context compaction requested",
                "Compaction will run at the next safe tool or response boundary.");
            }).catch((error) => {
              notify("command-failed", "Context compaction failed", String(error));
            });
            break;
          }
          if (!isTauriRuntime()) {
            break;
          }
          const compactionTurnId = crypto.randomUUID();
          // Compaction owns the same session slot as a normal send. Claim it
          // synchronously so subsequent messages use the existing send queue.
          setSessionSending(compactSessionId, true);
          const compactEvents = createOptimisticTurnEvents(
            compactSessionId,
            "/compact",
            compactionTurnId,
            providersForConfig(config).find(
              (provider) => provider.id === compactSession.providerId,
            ),
          );
          optimisticEventsRef.current.set(
            compactSessionId,
            limitOptimisticSessionEvents(
              mergePersistedAndOptimisticEvents(
                optimisticEventsRef.current.get(compactSessionId) ?? [],
                compactEvents,
              ),
            ),
          );
          setEventsForSession(compactSessionId, (current) =>
            mergePersistedAndOptimisticEvents(current, compactEvents),
          );
          const settleCompaction = (
            status: OptimisticProviderStatus,
            error?: string,
          ) =>
            updateOptimisticProviderStatus(
              optimisticEventsRef,
              (value) => setEventsForSession(compactSessionId, value),
              compactSessionId,
              compactionTurnId,
              status,
              error,
            );
          void invoke<SessionEvent>("append_user_message", {
            sessionId: compactSessionId,
            message: "/compact",
            turnId: compactionTurnId,
          })
            .then(async () => {
              await refreshEvents(compactSessionId);
              await invoke<ProviderContextCompactionResponse>(
                "compact_provider_chat",
                { sessionId: compactSessionId, turnId: compactionTurnId },
              );
            })
            .then(() => settleCompaction("done"))
            .catch((error) => {
              settleCompaction(
                isProviderStop(String(error)) ? "cancelled" : "failed",
                String(error),
              );
              if (!isProviderStop(String(error)) && !visibleChatSessionIdsRef.current.has(compactSessionId)) {
                notify(
                  "command-failed",
                  "Context compaction failed",
                  String(error),
                  `turn:${compactSessionId}:${compactionTurnId}`,
                );
              }
            })
            .finally(async () => {
              try {
                await refreshEvents(compactSessionId);
              } finally {
                setSessionSending(compactSessionId, false);
              }
            });
          break;
        }
        case "open-terminal-panel":
          openToolPanel("terminal");
          break;
        case "open-memory":
          openCompanionTab("memory");
          break;
        case "open-browser-panel":
          openToolPanel("browser");
          break;
        case "open-files":
          dispatchWorkbench({
            type: "select-workspace-layout",
            layout: "code",
          });
          break;
        default:
          const councilWriter = parseCouncilSynthesizerAction(action);
          if (councilWriter !== undefined) {
            chatCouncilPresets.setChatCouncilWriter(draftKey, councilWriter);
          } else if (action.startsWith("council-toggle-preset:")) {
            chatCouncilPresets.toggleChatCouncilPreset(
              draftKey,
              config,
              action.slice("council-toggle-preset:".length),
            );
          } else notify("terminal", "Composer action", action);
      }
    },
    [
      persistConfig,
      attachEditorSnapshot,
      attachBrowserSnapshot,
      selectGoalComposer,
      activeDraftKey,
      activeChatMode,
      activeSession?.workspacePath,
      checkProviderReadiness,
      changeChatMode,
      setCouncilSticky,
      connectProvider,
      config,
      createWorkspaceBranch,
      activeSessionId,
      isShellOptimizing,
      notify,
      openGlobalSearch,
      openSettingsSection,
      openToolPanel,
      openCompanionTab,
      openWorkspace,
      persistConfig,
      refreshEvents,
      refreshIdeServices,
      refreshModelContexts,
      refreshGoogleModels,
      refreshProviderUsage,
      refreshSourceControl,
      removeWorkspaceWorktree,
      runIdeTask,
      savedProjects,
      selectChatWorkspace,
      selectProvider,
      selectProviderModel,
      selectProviderReasoningEffort,
      switchWorkspaceBranch,
      refreshWorkspaceBranches,
      startNewChat,
      selectChatAttachment,
      sendingSessionIds,
      setSessionSending,
      setEventsForSession,
      activeSession?.providerId,
      chatAccess,
      chatDraftModels,
      sessions,
      workbench.ide.taskDefinitions,
      workbench.workspaceMode,
      workspacePath,
    ],
  );

  const providerReadinessNotice = useMemo(() => {
    const selectedModel = activeSession
      ? sessionModelSelectionFromSession(activeSession)
      : chatDraftModels[activeDraftKey];
    // An empty composer deliberately has no provider target. Do not infer
    // OpenAI (or any other configured provider) here: this notice represents
    // a failed runtime check for a model the user chose, not initial setup.
    const hasSelectedModel = Boolean(
      selectedModel?.providerId &&
      (selectedModel.modelId?.trim() || selectedModel.modelLabel?.trim()),
    );
    if (!hasSelectedModel) {
      return undefined;
    }
    const providerConfigs = providersForConfig(config);
    const selectedProvider = providerConfigs.find(
      (provider) =>
        provider.id ===
        (selectedModel?.providerId ?? config.selectedProviderId),
    );
    const blockedProvider =
      workbench.providerReadiness.status === "blocked"
        ? providerConfigs.find(
            (provider) =>
              provider.id === workbench.providerReadiness.providerId,
          )
        : undefined;
    const preferredProvider =
      selectedProvider ??
      blockedProvider ??
      providerConfigs.find((provider) => provider.id === "openai") ??
      providerConfigs.find((provider) => isProviderExecutable(provider.id));
    const selectedProviderHealth = workbench.providerStatuses.find(
      (status) => status.id === selectedProvider?.id,
    );
    const readyFromRuntime = Boolean(
      selectedProvider &&
      isProviderRuntimeUsable(selectedProvider, selectedProviderHealth),
    );
    const readyFromCompletedTurn =
      workbench.providerReadiness.status === "ready" &&
      workbench.providerReadiness.providerId === selectedProvider?.id;
    const hasReadyProvider = readyFromRuntime || readyFromCompletedTurn;
    const selectedModelLabel =
      selectedModel?.modelLabel?.trim() || selectedModel?.modelId?.trim();
    const selectedModelConnectionMessage =
      selectedModelLabel && selectedProvider && !hasReadyProvider
        ? `${selectedModelLabel} isn’t ready because ${selectedProvider.displayName} is not connected.`
        : undefined;
    const providerRuntimeBlock =
      selectedProvider?.id === "ollama" &&
      selectedProviderHealth?.runtimeStatus === "no-models"
        ? {
            action: "open-settings:providers",
            actionLabel: "Open provider settings",
            message:
              "Ollama is running, but no models are installed. Run `ollama pull <model>`, then test Ollama in provider settings.",
            placeholder: "Run ollama pull <model>, then test Ollama…",
            stepLabel: "Ollama needs a model",
          }
        : undefined;
    const providerReadinessBlock:
      | {
          action?: string;
          actionLabel?: string;
          message: string;
          placeholder?: string;
          stepLabel?: string;
        }
      | undefined =
      providerRuntimeBlock ??
      (workbench.providerReadiness.status === "blocked" &&
      workbench.providerReadiness.providerId === selectedProvider?.id
        ? {
            message: selectedModelLabel
              ? `${selectedModelLabel} isn’t ready: ${workbench.providerReadiness.message}`
              : workbench.providerReadiness.message,
          }
        : selectedModelConnectionMessage
          ? { message: selectedModelConnectionMessage }
          : undefined);
    const cleanMachinePath = resolveCleanMachinePath({
      hasReadyProvider,
      preferredProviderId: preferredProvider?.id,
      preferredProviderLabel: preferredProvider?.displayName,
      providerBlockAction: providerReadinessBlock?.action,
      providerBlockActionLabel: providerReadinessBlock?.actionLabel,
      providerBlockMessage: providerReadinessBlock?.message,
      providerBlockPlaceholder: providerReadinessBlock?.placeholder,
      providerBlockStepLabel: providerReadinessBlock?.stepLabel,
      workspacePath: activeSession?.workspacePath ?? workspacePath,
    });

    const hasProviderRepairAction =
      cleanMachinePath.nextAction?.startsWith("connect-provider:") ||
      cleanMachinePath.nextAction === "open-settings:providers";
    if (
      !cleanMachinePath.hasProject ||
      cleanMachinePath.hasReadyProvider ||
      !cleanMachinePath.blockedReason ||
      !hasProviderRepairAction
    ) {
      return undefined;
    }

    return {
      action: cleanMachinePath.nextAction!,
      actionLabel: cleanMachinePath.nextActionLabel,
      message: cleanMachinePath.blockedReason,
    };
  }, [
    activeDraftKey,
    activeSession,
    chatDraftModels,
    config,
    workbench.providerStatuses,
    workbench.providerReadiness,
    workspacePath,
  ]);

  const splitTerminalPane = useCallback(
    async (template: TerminalTemplate) => {
      const source = workbench.terminalPanes.find(
        (pane) => pane.id === workbench.selectedTerminalPaneId,
      );
      const profile = getCommandProfile(
        commandProfiles,
        source?.profileId || activeProfileId,
      );
      try {
        const directory =
          source && isTauriRuntime()
            ? await invoke<string>("terminal_pane_working_directory", {
                paneId: source.id,
              })
            : source?.workingDirectory || source?.projectPath;
        const started = await launchTerminalPane({
          profile,
          template,
          workspacePathOverride: directory,
          startInHome: !directory,
        });
        notify(
          started ? "terminal" : "command-failed",
          started ? "Terminal split" : "Terminal start failed",
          profile.displayName,
        );
      } catch (error) {
        notify("command-failed", "Could not split terminal", String(error));
      }
    },
    [
      activeProfileId,
      commandProfiles,
      launchTerminalPane,
      notify,
      workbench.terminalPanes,
      workbench.selectedTerminalPaneId,
    ],
  );

  const renameTerminalPane = useCallback(
    (paneId: string) => {
      const pane = workbench.terminalPanes.find((item) => item.id === paneId);
      if (!pane) {
        return;
      }
      void askTextValue({
        title: "Rename terminal",
        label: "Terminal name",
        initialValue: pane.title,
        confirmLabel: "Rename",
      }).then((nextTitle) => {
        const title = nextTitle?.trim();
        if (!title || title === pane.title) {
          return;
        }
        dispatchWorkbench({ type: "rename-terminal-pane", paneId, title });
        notify("terminal", "Terminal renamed", title);
      });
    },
    [notify, workbench.terminalPanes],
  );

  const sendDraft = useCallback(
    async (
      overrideMessage?: string,
      overrideContext?: ChatTurnContextSnapshot,
    ): Promise<ChatSendOutcome> => {
      const outcome: ChatSendOutcome = {
        kind: "not-started",
        persisted: false,
        reason: "precondition",
      };
      if (isShellOptimizing) {
        notify(
          "command-failed",
          "Gyro is optimizing",
          "You can draft and pick a model — send unlocks in a moment.",
        );
        return outcome;
      }
      const preparation = chatSendLifecycleRef.current.reserve(
        overrideContext?.sessionId ??
          activeSessionId ??
          `draft:${overrideContext?.draftModeKey ?? activeDraftKey}`,
      );
      if (!preparation) return { ...outcome, reason: "busy" };
      try {
        // Fix the mode at the click, before pending media or provider checks can
        // await. A later chip change belongs to the following draft.
        const draftModeKey = overrideContext?.draftModeKey ?? activeDraftKey;
        const draftModeRevision =
          overrideContext?.draftModeRevision ??
          chatDraftModeRevisionsRef.current[draftModeKey] ??
          0;
        const selectedMode = chatDraftModesRef.current[draftModeKey] ?? "normal";
        const turnMode = overrideContext?.mode ?? selectedMode;
        const consumeSelectedMode =
          overrideContext?.consumeDraftMode ??
          (overrideContext?.mode === undefined &&
            !overrideContext?.preserveDraft);
        const message = normalizeChatMessage(overrideMessage ?? activeChatDraft);
        const draftAttachments =
          overrideContext?.attachments ?? activeChatAttachments;
        const requestedSessionId = overrideContext?.sessionId ?? activeSessionId;
        if (
          requestedSessionId &&
          message.length <= MAX_CHAT_MESSAGE_CHARS &&
          (message || draftAttachments.length > 0)
        ) {
          chatAutoRetry.cancelSession(requestedSessionId);
          if (
            !overrideContext?.retryTurnId &&
            !overrideContext?.retryDispatchGuard
          ) {
            retryDispatchRef.current.cancelSession(requestedSessionId);
          }
        }
        preparation.check();
        if (overrideContext?.retryDispatchGuard?.() === false) return outcome;
        // An image dropped a moment ago may still be uploading.
        let turnAttachments = draftAttachments;
        try {
          if (draftAttachments.some((item) => item.pending)) {
            turnAttachments = await settlePendingMedia(draftAttachments);
          }
        } catch (error) {
          notify("command-failed", "Attachment upload failed", String(error));
          return outcome;
        }
        preparation.check();
        if (overrideContext?.retryDispatchGuard?.() === false) return outcome;
        // Plan is a read-only turn, not a goal run. Keep the saved goal on the
        // session while excluding it from this request (including queued sends).
        const turnGoal =
          turnMode === "plan"
            ? undefined
            : overrideContext && "goal" in overrideContext
              ? overrideContext.goal
              : activeSessionGoal;
        const turnPlan =
          overrideContext && "plan" in overrideContext
            ? (overrideContext.plan ?? { title: "Plan", items: [] })
            : activeSessionPlan;
        const previewSessionId =
          isTauriRuntime() && isPreviewSessionId(requestedSessionId)
            ? requestedSessionId
            : undefined;
        const targetSessionId = previewSessionId ? undefined : requestedSessionId;
        outcome.sessionId = targetSessionId;
        const targetSession = requestedSessionId
          ? sessions.find((session) => session.id === requestedSessionId)
          : undefined;
        const targetSessionHasTranscriptEvents = targetSessionId
          ? (sessionEventsById[targetSessionId] ?? []).some(
              (event) =>
                event.kind === "user-message" ||
                event.kind === "assistant-message",
            )
          : activeSessionHasTranscriptEvents;
        const isBackgroundSend = Boolean(
          targetSessionId && targetSessionId !== activeSessionId,
        );
        const sessionModel = {
          ...selectedSessionModelFromConfig(config),
          // Prefer the model bound to this session or draft pane over the global
          // picker — required so split-screen chats keep independent models.
          ...(requestedSessionId
            ? sessionModelSelectionFromSession(targetSession)
            : chatDraftModels[activeDraftKey]),
          ...overrideContext?.sessionModel,
        };
        const selectedProvider = providersForConfig(config).find(
          (provider) => provider.id === sessionModel.providerId,
        );
        if (
          !requestedSessionId &&
          sessionModel.providerId &&
          (!selectedProvider ||
            !selectedProvider.enabled ||
            !isProviderRuntimeUsable(
              selectedProvider,
              workbench.providerStatuses.find(
                (item) => item.id === selectedProvider.id,
              ),
            ) ||
            !getProviderModel(selectedProvider, sessionModel.modelId))
        ) {
          notify(
            "command-failed",
            "Choose an available model",
            "The model saved for this draft is unavailable. Connect its provider or choose another model.",
          );
          return outcome;
        }
        const {
          requireCommandApproval,
          requireFileEditApproval,
          fullAccess,
        } = chatAccess.resolveTurnAccess(
          config,
          targetSession,
          targetSession?.id ?? activeDraftKey,
          overrideContext,
        );
        // A chat belongs to the project of the pane it was typed in. The global
        // workspace can move (Code layout, sidebar) while an already-focused
        // draft keeps its own project, so never let it pick the project here.
        const chatWorkspacePath =
          overrideContext?.workspacePath ??
          targetSession?.workspacePath ??
          (!requestedSessionId && activeChatPane?.kind === "draft"
            ? activeChatPane.workspacePath
            : workspacePath);
        const turnWorkspaceContext =
          overrideContext?.workspaceContext ??
          (workspaceContextSnapshot &&
          chatWorkspacePath &&
          normalizeProjectPath(workspaceContextSnapshot.workspaceKey) ===
            normalizeProjectPath(chatWorkspacePath)
            ? workspaceContextSnapshot
            : undefined);
        if (message === "") {
          return outcome;
        }
        if (isBranchLoading) {
          notify(
            "command-failed",
            "Branch is switching",
            "Wait for the selected branch to finish checking out before sending.",
          );
          return outcome;
        }
        if (chatMessageLength(message) > MAX_CHAT_MESSAGE_CHARS) {
          notify(
            "command-failed",
            "Message too long",
            `Keep chat messages under ${MAX_CHAT_MESSAGE_CHARS.toLocaleString()} characters.`,
          );
          return outcome;
        }
        if (!targetSessionId && isStartingFirstTurn) {
          return outcome;
        }
        // Sending from the goal composer sets the goal and starts on it in one
        // step. A new chat saves it once the session exists (below).
        const newGoal = overrideContext?.goal;
        if (
          targetSessionId &&
          newGoal?.text &&
          isTauriRuntime() &&
          (targetSessionId !== activeSessionId ||
            newGoal.text !== activeSessionGoal?.text ||
            activeSessionGoal?.status !== "active")
        ) {
          try {
            await invoke<SessionEvent>("append_chat_context_event", {
              sessionId: targetSessionId,
              eventKind: "goal-updated",
              message: "",
              payload: { action: "set", text: newGoal.text, status: "active" },
            });
            void refreshEvents(targetSessionId);
          } catch (error) {
            notify("command-failed", "Goal not saved", String(error));
          }
        }
        if (
          targetSessionId &&
          sendingSessionIdsRef.current.has(targetSessionId)
        ) {
          // Recovery keeps the original turn. The dispatch controller waits for
          // a finishing invoke; it must never fall into the normal send queue.
          if (
            overrideContext?.retryTurnId ||
            overrideContext?.retryDispatchGuard ||
            overrideContext?.queuedDelivery
          )
            return { ...outcome, reason: "busy" };
          if (
            (chatMessageQueues[targetSessionId]?.length ?? 0) >=
            MAX_QUEUED_CHAT_MESSAGES_PER_SESSION
          ) {
            notify(
              "command-failed",
              "Queue full",
              `Finish or remove a queued message before adding more than ${MAX_QUEUED_CHAT_MESSAGES_PER_SESSION}.`,
            );
            return outcome;
          }
          const queuedMessageCount = Object.values(chatMessageQueues).reduce(
            (total, queued) => total + queued.length,
            0,
          );
          if (queuedMessageCount >= MAX_QUEUED_CHAT_MESSAGES_TOTAL) {
            notify(
              "command-failed",
              "Queue capacity reached",
              "Finish or remove a queued message in another chat before adding more.",
            );
            return outcome;
          }
          const queuedMessage: QueuedChatMessage = {
            deliveryAttempts: 0,
            id: `queued-${createTurnId()}`,
            message,
            status: "waiting",
            context: {
              attachments: turnAttachments.map((attachment) => ({
                ...attachment,
              })),
              goal: turnGoal ? { ...turnGoal } : undefined,
              mode: turnMode,
              plan: {
                ...turnPlan,
                items: turnPlan.items.map((item) => ({ ...item })),
              },
              sessionModel: { ...sessionModel },
              secondOpinion: overrideContext?.secondOpinion,
              requireCommandApproval,
              requireFileEditApproval,
              fullAccess,
              sessionId: targetSessionId,
              turnId: createTurnId(),
              workspacePath: chatWorkspacePath,
              workspaceContext: turnWorkspaceContext,
            },
          };
          setChatMessageQueues((current) => {
            const queued = current[targetSessionId] ?? [];
            const totalQueued = Object.values(current).reduce(
              (total, messages) => total + messages.length,
              0,
            );
            if (
              queued.length >= MAX_QUEUED_CHAT_MESSAGES_PER_SESSION ||
              totalQueued >= MAX_QUEUED_CHAT_MESSAGES_TOTAL
            ) {
              return current;
            }
            return {
              ...current,
              [targetSessionId]: [...queued, queuedMessage],
            };
          });
          if (!overrideContext?.preserveDraft) {
            resetChatDraft();
          }
          if (consumeSelectedMode) {
            consumeDraftMode(draftModeKey, draftModeRevision);
          }
          notify(
            "terminal",
            "Message queued",
            "It will send when this chat's current response finishes, even after you switch chats.",
          );
          overrideContext?.onAccepted?.();
          return { ...outcome, kind: "queued" };
        }
        const isCouncilTurn = turnMode === "council";
        if (isCouncilTurn && !isUserSelectedWorkspacePath(chatWorkspacePath)) {
          notify(
            "command-failed",
            "Choose a project",
            "Council needs a folder before starting a chat.",
          );
          void openWorkspace();
          return outcome;
        }
        if (!isCouncilTurn) {
          if (targetSession?.importSource && isTauriRuntime()) {
            const check = await invoke<ProviderHealthCheck>(
              "check_provider_health",
              {
                importedSessionId: targetSession.id,
                request: providerHealthRequest(
                  selectedProvider,
                  sessionModel.providerId,
                ),
              },
            ).catch(() => undefined);
            if (
              !check ||
              recordProviderHealthOutput(
                sessionModel.providerId!,
                check.output,
                check,
              ).connectionStatus !== "connected"
            ) {
              notify(
                "provider",
                "Connect this chat's provider",
                "Use Connect to sign in with this imported chat's provider data folder.",
              );
              return outcome;
            }
          } else if (!checkProviderReadiness("chat", sessionModel.providerId))
            return outcome;
        }
        // Reads the normalized config rather than the raw one: a stale persisted
        // `enabled: true` must not be able to start a run.
        if (isCouncilTurn && !normalizedCouncilConfig(config.council).enabled) {
          notify(
            "command-failed",
            "Council disabled",
            "Enable Model Council in settings to use this mode.",
          );
          return outcome;
        }
        const councilResolution = isCouncilTurn
          ? resolveCouncilSeatRequests(
              chatCouncilPresets.configWithChatCouncilPresets(config, draftModeKey),
              readyCouncilProviders(config, workbench.providerStatuses),
            )
          : null;
        if (isCouncilTurn && councilResolution?.error) {
          notify("command-failed", "Council not ready", councilResolution.error);
          return outcome;
        }
        const retryTurnId = overrideContext?.retryTurnId;
        const turnId = retryTurnId ?? overrideContext?.turnId ?? createTurnId();
        outcome.turnId = turnId;
        outcome.persisted = Boolean(retryTurnId);
        if (targetSessionId)
          dispatchWorkbench({
            type: "resolve-notification",
            correlationKey: `turn:${targetSessionId}:${turnId}`,
          });
        if (!isCouncilTurn) turnTiming.beginTurnTiming(turnId);
        setTurnSourceControlBaselines((current) => {
          if (
            scopedIde.sourceControl.detailsLoaded === false ||
            scopedIde.sourceControl.statsPartial
          )
            return current;
          if (current[turnId]) {
            return current;
          }
          return Object.fromEntries([
            ...Object.entries(current).slice(-49),
            [turnId, sourceControlLineStats(scopedIde.sourceControl)],
          ]);
        });
        const isRetry = Boolean(targetSessionId && retryTurnId);
        const restoreUnsentMode = (sessionKey: string) => {
          if (
            !consumeSelectedMode ||
            turnMode === "normal" ||
            persistedChatTurnIdsRef.current.has(turnId) ||
            chatDraftModeRevisionsRef.current[draftModeKey] !==
              draftModeRevision + 1 ||
            (chatDraftModesRef.current[sessionKey] ?? "normal") !== "normal"
          ) {
            return;
          }
          changeChatMode(turnMode, sessionKey);
        };
        const shouldSuggestTitle =
          !isRetry &&
          (Boolean(previewSessionId) ||
            shouldSuggestSessionTitle(
              targetSession,
              targetSessionHasTranscriptEvents,
            ));
        const provisionalTitle = shouldSuggestTitle
          ? sessionTitleFromMessage(message)
          : undefined;

        preparation.check();
        if (!targetSessionId) {
          setIsStartingFirstTurn(true);
          // A first message opens the thread layout so the new chat is visible —
          // except when it was sent from the AI view, where the chat is already
          // on screen and switching would throw the user out of their code.
          if (activeWorkspaceLayoutRef.current !== "code") {
            dispatchWorkbench({
              type: "select-workspace-layout",
              layout: "thread",
            });
          }
          dispatchWorkbench({ type: "close-tool-panel" });
          dispatchWorkbench({ type: "set-chat-panel" });
          const session = createPreviewSession(
            "thread",
            workbench.workspaceMode,
            sessionModel,
            chatWorkspacePath,
            provisionalTitle,
          );
          const optimisticEvents = createOptimisticTurnEvents(
            session.id,
            message,
            turnId,
            selectedProvider,
            turnAttachments,
          );
          if (!isTauriRuntime() && turnMode !== "normal") {
            optimisticEvents.unshift(
              createChatModeSessionEvent(session.id, turnMode, turnId),
            );
          }
          preparation.bind(session.id);
          let sendingSessionId = session.id;
          // Annotation sends own their payload; carry the untouched composer
          // into the session created for this previously unsent draft.
          if (overrideContext?.preserveDraft && overrideContext.onAccepted) {
            setChatDrafts((current) => ({
              ...current,
              [session.id]: current[draftModeKey] ?? "",
            }));
            setChatAttachments((current) => ({
              ...current,
              [session.id]: current[draftModeKey] ?? [],
            }));
            setChatDraftModes((current) => ({
              ...current,
              [session.id]: current[draftModeKey] ?? "normal",
            }));
            chatCouncilPresets.adoptChatCouncilPresets(draftModeKey, session.id);
          }
          optimisticEventsRef.current.set(
            session.id,
            limitOptimisticSessionEvents(optimisticEvents),
          );
          suppressSessionAutoSelectRef.current = false;
          setSessionSending(session.id, true);
          if (consumeSelectedMode) {
            consumeDraftMode(draftModeKey, draftModeRevision, session.id);
          }
          setWorkspacePath(session.workspacePath);
          setFiles(
            session.workspacePath
              ? workspaceFilesForRoot(session.workspacePath, previewFiles)
              : [],
          );
          setSessions((current) => [
            session,
            ...current.filter((item) => item.id !== previewSessionId),
          ]);
          if (previewSessionId) {
            optimisticEventsRef.current.delete(previewSessionId);
            setSessionEventsById((current) => {
              const next = { ...current };
              delete next[previewSessionId];
              return next;
            });
            dispatchChatGrid({
              type: "rekey-session-pane",
              fromSessionId: previewSessionId,
              toSessionId: session.id,
              workspacePath: session.workspacePath,
            });
          } else {
            dispatchChatGrid({
              type: "migrate-draft-pane",
              draftKey: activeDraftKey,
              sessionId: session.id,
              workspacePath: session.workspacePath,
            });
          }
          delete draftWorkspaceModes.current[activeDraftKey];
          chatAccess.adoptDraftAccessKey(activeDraftKey, session.id);
          setChatDraftModels((current) => {
            if (!(activeDraftKey in current)) {
              return current;
            }
            const next = { ...current };
            delete next[activeDraftKey];
            return next;
          });
          activeSessionIdRef.current = session.id;
          setActiveSessionId(session.id);
          setEventsForSession(
            session.id,
            limitSessionEventsForUi(optimisticEvents),
          );
          if (!overrideContext?.preserveDraft) {
            resetChatDraft();
          }
          notify("terminal", "Message sending", "Starting chat");

          if (!isTauriRuntime()) {
            updateOptimisticProviderStatus(
              optimisticEventsRef,
              (value) => setEventsForSession(session.id, value),
              session.id,
              turnId,
              "done",
            );
            setSessionSending(session.id, false);
            setIsStartingFirstTurn(false);
            return { ...outcome, kind: "completed" };
          }

          let optimisticSessionId = session.id;
          let didDeliverProviderResponse = false;
          try {
            await waitForNextPaint();
            preparation.check();
            // The backend owns the persisted fallback and its pending state.
            // Keep the optimistic name local until that atomic initialization.
            let persistedSession = await createTauriThreadSession(
              chatWorkspacePath,
              workbench.workspaceMode,
              sessionModel,
            );
            const sendProjectId = projectIdFromDraftKey(activeDraftKey);
            const sendProject = sendProjectId
              ? workbench.preferences.projects?.find(
                  (project) => project.id === sendProjectId,
                )
              : undefined;
            if (sendProject?.folders.length && persistedSession.workspacePath) {
              // Give the chat every project folder before its first turn runs.
              try {
                persistedSession = await invoke<Session>(
                  "set_session_workspace_identity",
                  {
                    request: {
                      sessionId: persistedSession.id,
                      roots: projectSessionRoots(
                        sendProject,
                        persistedSession.workspacePath,
                      ),
                      activeRoot: persistedSession.workspacePath,
                    },
                  },
                );
              } catch (error) {
                notify(
                  "command-failed",
                  "Project folders not attached",
                  `This chat only works in its first folder. ${String(error)}`,
                );
              }
            }
            if (sendProject) {
              // A project without folders still lists its chats.
              dispatchWorkbench({
                type: "link-project-session",
                projectId: sendProject.id,
                sessionId: persistedSession.id,
              });
            }
            optimisticSessionId = persistedSession.id;
            const migratedEvents = rekeySessionEvents(
              optimisticEvents,
              persistedSession.id,
            );
            optimisticEventsRef.current.delete(session.id);
            optimisticEventsRef.current.set(
              persistedSession.id,
              limitOptimisticSessionEvents(migratedEvents),
            );
            setSessionEventsById((current) => {
              const next = { ...current };
              delete next[session.id];
              next[persistedSession.id] = migratedEvents;
              return next;
            });
            dispatchChatGrid({
              type: "rekey-session-pane",
              fromSessionId: session.id,
              toSessionId: persistedSession.id,
              workspacePath: persistedSession.workspacePath,
            });
            replaceSendingSessionId(session.id, persistedSession.id);
            if (overrideContext?.preserveDraft && overrideContext.onAccepted) {
              setChatDrafts((current) => ({
                ...current,
                [persistedSession.id]: current[session.id] ?? "",
              }));
              setChatAttachments((current) => ({
                ...current,
                [persistedSession.id]: current[session.id] ?? [],
              }));
              setChatDraftModes((current) => ({
                ...current,
                [persistedSession.id]: current[session.id] ?? "normal",
              }));
              chatCouncilPresets.adoptChatCouncilPresets(session.id, persistedSession.id);
            }
            setChatMessageQueues((current) => {
              const queued = current[session.id];
              if (!queued?.length) {
                return current;
              }
              const next = { ...current };
              delete next[session.id];
              next[persistedSession.id] = [
                ...(next[persistedSession.id] ?? []),
                ...queued,
              ];
              return next;
            });
            sendingSessionId = persistedSession.id;
            preparation.bind(persistedSession.id);
            setSessions((current) => [
              persistedSession,
              ...current.filter((item) => item.id !== session.id),
            ]);
            setActiveSessionId((current) =>
              current === session.id ? persistedSession.id : current,
            );
            if (activeSessionIdRef.current === session.id) {
              activeSessionIdRef.current = persistedSession.id;
              setWorkspacePath(persistedSession.workspacePath);
              setEventsForSession(
                persistedSession.id,
                limitSessionEventsForUi(migratedEvents),
              );
            }

            preparation.check();
            const persistedTurnAttachments = await Promise.all(
              turnAttachments.map(async (attachment) => {
                const prepared = await invoke<ChatAttachment>(
                  "prepare_chat_attachment",
                  {
                    request: {
                      sessionId: persistedSession.id,
                      path: attachment.path,
                      workspacePath: persistedSession.workspacePath,
                      kind: attachment.kind,
                      name: attachment.name,
                      relativePath: attachment.relativePath,
                    },
                  },
                );
                const terminalSource = readTerminalAttachmentSource(
                  attachment.id,
                );
                if (terminalSource) {
                  rememberTerminalAttachmentSource(prepared.id, terminalSource);
                }
                return {
                  ...prepared,
                  previewUrl:
                    prepared.kind === "image" || prepared.kind === "video"
                      ? convertFileSrc(prepared.path)
                      : undefined,
                };
              }),
            );

            const contextEvents: SessionEvent[] = [];
            if (turnGoal?.text) {
              const goalPayload = {
                action: "set",
                text: turnGoal.text,
                status: turnGoal.status,
              };
              try {
                contextEvents.push(
                  await invoke<SessionEvent>("append_chat_context_event", {
                    sessionId: persistedSession.id,
                    eventKind: "goal-updated",
                    message: `Goal set: ${turnGoal.text}`,
                    payload: goalPayload,
                  }),
                );
              } catch {
                // Goal metadata must never prevent the first message from
                // starting. The provider still receives the goal below, and a
                // local event keeps the outcome visible for this chat.
                contextEvents.push(
                  createGoalSessionEvent(
                    persistedSession.id,
                    `Goal set: ${turnGoal.text}`,
                    goalPayload,
                  ),
                );
                notify(
                  "command-failed",
                  "Goal save failed",
                  "Your message is still sending. Set the goal again after the response.",
                );
              }
            }
            if (turnMode === "plan" || turnMode === "council") {
              contextEvents.push(
                await invoke<SessionEvent>("append_chat_context_event", {
                  sessionId: persistedSession.id,
                  eventKind: "chat-mode-changed",
                  message: chatModeEventMessage(turnMode),
                  payload: { mode: turnMode, turnId },
                }),
              );
            }
            if (turnPlan.items.length) {
              contextEvents.push(
                await invoke<SessionEvent>("append_plan_event", {
                  sessionId: persistedSession.id,
                  message: "Plan created",
                  payload: {
                    action: "replace",
                    title: turnPlan.title,
                    content: turnPlan.content,
                    items: turnPlan.items,
                  },
                }),
              );
            }
            if (contextEvents.length) {
              setEvents((current) => {
                if (
                  !current.some(
                    (event) => event.sessionId === persistedSession.id,
                  )
                ) {
                  return current;
                }
                return limitSessionEventsForUi([...current, ...contextEvents]);
              });
            }

            preparation.check();
            await invoke<SessionEvent>("append_user_message", {
              attachments: persistedTurnAttachments,
              sessionId: persistedSession.id,
              message,
              turnId,
            });
            persistedChatTurnIdsRef.current.add(turnId);
            outcome.persisted = true;
            overrideContext?.onAccepted?.();
            if (
              liveEditorEvidenceRef.current &&
              liveEditorEvidenceRef.current.workspaceKey !== persistedSession.workspacePath
            ) {
              await invoke("update_capability_ide_evidence", {
                request: {
                  workspacePath: liveEditorEvidenceRef.current.workspaceKey,
                  diagnostics: liveEditorEvidenceRef.current.diagnostics,
                  context: liveEditorEvidenceRef.current,
                },
              });
            }
            if (turnWorkspaceContext) {
              await invoke("update_capability_ide_evidence", {
                request: {
                  workspacePath: persistedSession.workspacePath,
                  diagnostics: turnWorkspaceContext.diagnostics,
                  context:
                    liveEditorEvidenceRef.current?.workspaceKey ===
                    persistedSession.workspacePath
                      ? liveEditorEvidenceRef.current
                      : turnWorkspaceContext,
                },
              });
            }
            await waitForChatConfigSave(configSaveQueueRef.current, () =>
              persistConfig(configRef.current, { notifySuccess: false }),
            );
            await chatAccess.adoptDraftAccessForSession(
              session.id,
              persistedSession,
            );
            preparation.start();
            const advisorQuestion = !isCouncilTurn
              ? parseAdvisorCommand(message)
              : null;
            if (advisorQuestion !== null) {
              if (!advisorQuestion) {
                throw new Error(
                  "Add a question after /advisor (for example: /advisor Compare these two state designs).",
                );
              }
              const advisorResponse = await runAdvisorConsult({
                sessionId: persistedSession.id,
                question: advisorQuestion,
                turnId,
              });
              setSessionEventsById((current) => ({
                ...current,
                [persistedSession.id]: [
                  ...(current[persistedSession.id] ?? []),
                  advisorResponse.assistantEvent,
                ],
              }));
            } else if (isCouncilTurn && councilResolution) {
              const councilResponse = await invoke<CouncilChatInvokeResponse>(
                "run_council_chat",
                {
                  request: {
                    sessionId: persistedSession.id,
                    message,
                    turnId,
                    presetId: councilResolution.presetId,
                    seats: councilResolution.seats,
                    synthesizerProviderId:
                      councilResolution.synthesizerProviderId,
                    synthesizerProviderLabel:
                      councilResolution.synthesizerProviderLabel,
                    synthesizerModelId: councilResolution.synthesizerModelId,
                    synthesizerModelLabel:
                      councilResolution.synthesizerModelLabel,
                    synthesizerReasoningEffort:
                      councilResolution.synthesizerReasoningEffort,
                    synthesizerFastMode: councilResolution.synthesizerFastMode,
                    workspacePath: persistedSession.workspacePath,
                    attachments: persistedTurnAttachments,
                    requireCommandApproval: true,
                    requireFileEditApproval: true,
                  },
                },
              );
              applyCouncilChatResponse(persistedSession.id, councilResponse);
            } else {
              const providerResponse =
                await turnTiming.invokeTimedProviderChat<ProviderChatResponse>(
                  "run_provider_chat",
                  {
                    secondOpinion: overrideContext?.secondOpinion,
                    secondOpinions: overrideContext?.secondOpinion?.additionalReviewers?.length
                      ? [
                          {
                            providerId: overrideContext.secondOpinion.providerId,
                            modelId: overrideContext.secondOpinion.modelId,
                            reasoningEffort:
                              overrideContext.secondOpinion.reasoningEffort,
                            fastMode: overrideContext.secondOpinion.fastMode,
                          },
                          ...overrideContext.secondOpinion.additionalReviewers.map(
                            (extra) => ({
                              providerId: extra.providerId,
                              modelId: extra.modelId,
                              reasoningEffort: extra.reasoningEffort,
                              fastMode: extra.fastMode,
                            }),
                          ),
                        ]
                      : undefined,
                    request: {
                      sessionId: persistedSession.id,
                      message,
                      turnId,
                      providerId:
                        sessionModel.providerId ??
                        selectedProvider?.id ??
                        config.selectedProviderId,
                      providerLabel:
                        sessionModel.providerLabel ??
                        selectedProvider?.displayName,
                      modelId: sessionModel.modelId,
                      modelLabel: sessionModel.modelLabel,
                      reasoningEffort: sessionModel.reasoningEffort,
                      fastMode: sessionModel.fastMode,
                      requireCommandApproval,
                      requireFileEditApproval,
                      fullAccess,
                      mode: turnMode,
                      goal: turnGoal?.text ? turnGoal : undefined,
                      plan: turnPlan.items.length ? turnPlan : undefined,
                      attachments: persistedTurnAttachments,
                      suggestTitle: shouldSuggestTitle,
                      workspacePath: persistedSession.workspacePath,
                    },
                  },
                );
              applyProviderChatResponse(persistedSession.id, providerResponse);
              recordCompletedModelChoice(
                persistedSession.id,
                turnId,
                sessionModel,
                providerResponse,
              );
            }
            didDeliverProviderResponse = true;
            persistedChatTurnIdsRef.current.delete(turnId);
            setPendingNewChatGoal(undefined);
            setPendingNewChatPlan({ title: "Plan", items: [] });
            optimisticEventsRef.current.delete(persistedSession.id);
            // Refresh plan windows after every completed turn so Claude stream
            // limits and ledger spend stay current for every connected model.
            const usageProviderId =
              sessionModel.providerId ?? selectedProvider?.id;
            if (usageProviderId && providerSupportsUsage(usageProviderId)) {
              void refreshProviderUsage(usageProviderId, false, true);
            }
            if (usageProviderId) {
              void refreshProviderLedger(usageProviderId);
            }
          } catch (error) {
            restoreUnsentMode(optimisticSessionId);
            const errorMessage = String(error);
            const wasCancelled = isProviderStop(errorMessage);
            const isSteering =
              steeringChatSessionsRef.current.has(optimisticSessionId);
            if (
              shouldPauseQueueAfterSendError(
                outcome.persisted,
                wasCancelled,
                isSteering,
              )
            ) {
              stoppedChatSessionsRef.current.add(optimisticSessionId);
            }
            if (!wasCancelled && providerFailureBlocksReadiness(errorMessage))
              dispatchWorkbench({
                type: "set-provider-readiness",
                status: "blocked",
                message: errorMessage,
                providerId: sessionModel.providerId ?? selectedProvider?.id,
              });
            updateOptimisticProviderStatus(
              optimisticEventsRef,
              (value) => setEventsForSession(optimisticSessionId, value),
              optimisticSessionId,
              turnId,
              wasCancelled ? "cancelled" : "failed",
              errorMessage,
            );
            if (optimisticSessionId !== session.id) {
              const refresh = refreshEvents(optimisticSessionId);
              if (isSteering) void refresh.catch(() => {});
              else await refresh;
            }
            const failureNotice = providerFailureNotice(
              errorMessage,
              wasCancelled,
              optimisticSessionId !== session.id,
            );
            if (
              !wasCancelled &&
              !visibleChatSessionIdsRef.current.has(optimisticSessionId)
            ) {
              notify(
                "command-failed",
                failureNotice.title,
                failureNotice.detail,
                `turn:${optimisticSessionId}:${turnId}`,
              );
            }
            if (wasCancelled) return { ...outcome, kind: "cancelled" };
          } finally {
            setSessionSending(sendingSessionId, false);
            setIsStartingFirstTurn(false);
          }
          return {
            ...outcome,
            kind: didDeliverProviderResponse
              ? "completed"
              : outcome.persisted
                ? "failed"
                : "not-started",
          };
        }

        const optimisticEvents = isRetry
          ? []
          : createOptimisticTurnEvents(
              targetSessionId,
              message,
              turnId,
              selectedProvider,
              turnAttachments,
            );
        // The backend initializes automatic titles before starting the provider.
        // A fire-and-forget rename here can overwrite the model's title later.
        // Finish any pending model switch before appending the next user message.
        // A normal send already has this model bound and needs no extra disk read.
        const boundModel = sessionsRef.current.find(
          (session) => session.id === targetSessionId,
        );
        if (
          boundModel?.providerId !== sessionModel.providerId ||
          boundModel?.providerLabel !== sessionModel.providerLabel ||
          boundModel?.modelId !== sessionModel.modelId ||
          boundModel?.modelLabel !== sessionModel.modelLabel ||
          boundModel?.reasoningEffort !== sessionModel.reasoningEffort
        ) {
          await saveSessionModel(targetSessionId, sessionModel);
        } else {
          await pendingModelSave(targetSessionId);
        }
        await waitForChatConfigSave(configSaveQueueRef.current, () =>
          persistConfig(configRef.current, { notifySuccess: false }),
        );
        preparation.check();
        // Preparation can await media, provider health and model saves. A new
        // send or Stop may win meanwhile, or another sender may have started.
        if (
          overrideContext?.retryDispatchGuard?.() === false ||
          sendingSessionIdsRef.current.has(targetSessionId)
        )
          return outcome;
        if (isRetry) {
          const resetEvents = (items: SessionEvent[]) =>
            resetStreamingAssistantForRetry(items, turnId);
          optimisticEventsRef.current.set(
            targetSessionId,
            limitOptimisticSessionEvents(
              resetEvents(optimisticEventsRef.current.get(targetSessionId) ?? []),
            ),
          );
          setEventsForSession(targetSessionId, (current) => resetEvents(current));
          updateOptimisticProviderStatus(
            optimisticEventsRef,
            (value) => setEventsForSession(targetSessionId, value),
            targetSessionId,
            turnId,
            "running",
          );
        } else {
          optimisticEventsRef.current.set(
            targetSessionId,
            limitOptimisticSessionEvents(
              mergePersistedAndOptimisticEvents(
                optimisticEventsRef.current.get(targetSessionId) ?? [],
                optimisticEvents,
              ),
            ),
          );
        }
        // A validated new send explicitly resumes this chat's pending queue.
        stoppedChatSessionsRef.current.delete(targetSessionId);
        setSessionSending(targetSessionId, true);
        if (consumeSelectedMode) {
          consumeDraftMode(draftModeKey, draftModeRevision);
        }
        if (!isBackgroundSend) {
          dispatchWorkbench({ type: "set-chat-panel" });
        }
        if (!isRetry) {
          setEventsForSession(targetSessionId, (current) =>
            limitSessionEventsForUi(
              mergePersistedAndOptimisticEvents(current, optimisticEvents),
            ),
          );
          if (!overrideContext?.preserveDraft) {
            resetChatDraft();
          }
        }
        if (!isTauriRuntime()) {
          if (!isRetry) {
            setEventsForSession(targetSessionId, (current) =>
              limitSessionEventsForUi([
                ...current,
                createChatModeSessionEvent(targetSessionId, turnMode, turnId),
              ]),
            );
          }
          updateOptimisticProviderStatus(
            optimisticEventsRef,
            (value) => setEventsForSession(targetSessionId, value),
            targetSessionId,
            turnId,
            "done",
          );
          setSessionSending(targetSessionId, false);
          notify("terminal", "Message added", "Local optimistic event");
          return { ...outcome, kind: "completed" };
        }
        let didDeliverProviderResponse = false;
        try {
          await waitForNextPaint();
          preparation.check();
          if (!isRetry) {
            const modeEvent = await invoke<SessionEvent>(
              "append_chat_context_event",
              {
                sessionId: targetSessionId,
                eventKind: "chat-mode-changed",
                message: chatModeEventMessage(turnMode),
                payload: { mode: turnMode, turnId },
              },
            );
            setEventsForSession(targetSessionId, (current) =>
              limitSessionEventsForUi([...current, modeEvent]),
            );
            preparation.check();
            await invoke<SessionEvent>("append_user_message", {
              attachments: turnAttachments,
              sessionId: targetSessionId,
              message,
              turnId,
            });
            persistedChatTurnIdsRef.current.add(turnId);
            outcome.persisted = true;
            overrideContext?.onAccepted?.();
          }
          if (
            liveEditorEvidenceRef.current &&
            liveEditorEvidenceRef.current.workspaceKey !== chatWorkspacePath
          ) {
            await invoke("update_capability_ide_evidence", {
              request: {
                workspacePath: liveEditorEvidenceRef.current.workspaceKey,
                diagnostics: liveEditorEvidenceRef.current.diagnostics,
                context: liveEditorEvidenceRef.current,
              },
            });
          }
          if (turnWorkspaceContext) {
            await invoke("update_capability_ide_evidence", {
              request: {
                workspacePath: chatWorkspacePath,
                diagnostics: turnWorkspaceContext.diagnostics,
                context:
                  liveEditorEvidenceRef.current?.workspaceKey === chatWorkspacePath
                    ? liveEditorEvidenceRef.current
                    : turnWorkspaceContext,
              },
            });
          }
          preparation.start();
          if (isCouncilTurn && councilResolution) {
            const councilResponse = await invoke<CouncilChatInvokeResponse>(
              "run_council_chat",
              {
                request: {
                  sessionId: targetSessionId,
                  message,
                  turnId,
                  presetId: councilResolution.presetId,
                  seats: councilResolution.seats,
                  synthesizerProviderId: councilResolution.synthesizerProviderId,
                  synthesizerProviderLabel:
                    councilResolution.synthesizerProviderLabel,
                  synthesizerModelId: councilResolution.synthesizerModelId,
                  synthesizerModelLabel: councilResolution.synthesizerModelLabel,
                  workspacePath: chatWorkspacePath,
                  attachments: turnAttachments,
                  requireCommandApproval: true,
                  requireFileEditApproval: true,
                },
              },
            );
            applyCouncilChatResponse(targetSessionId, councilResponse);
          } else {
            const providerResponse =
              await turnTiming.invokeTimedProviderChat<ProviderChatResponse>(
                "run_provider_chat",
                {
                  secondOpinion: overrideContext?.secondOpinion,
                  retrySecondOpinion: Boolean(overrideContext?.retryTurnId),
                  request: {
                    sessionId: targetSessionId,
                    message,
                    turnId,
                    providerId:
                      sessionModel.providerId ??
                      selectedProvider?.id ??
                      config.selectedProviderId,
                    providerLabel:
                      sessionModel.providerLabel ?? selectedProvider?.displayName,
                    modelId: sessionModel.modelId,
                    modelLabel: sessionModel.modelLabel,
                    reasoningEffort: sessionModel.reasoningEffort,
                    requireCommandApproval,
                    requireFileEditApproval,
                    fullAccess,
                    mode: turnMode,
                    goal: turnGoal?.text ? turnGoal : undefined,
                    plan: turnPlan.items.length ? turnPlan : undefined,
                    attachments: turnAttachments,
                    suggestTitle: shouldSuggestTitle,
                    workspacePath: chatWorkspacePath,
                  },
                },
              );
            applyProviderChatResponse(targetSessionId, providerResponse);
            recordCompletedModelChoice(
              targetSessionId,
              turnId,
              sessionModel,
              providerResponse,
            );
          }
          didDeliverProviderResponse = true;
          persistedChatTurnIdsRef.current.delete(turnId);
          optimisticEventsRef.current.delete(targetSessionId);
          const usageProviderId = sessionModel.providerId ?? selectedProvider?.id;
          if (usageProviderId && providerSupportsUsage(usageProviderId)) {
            void refreshProviderUsage(usageProviderId, false, true);
          }
          if (usageProviderId) {
            void refreshProviderLedger(usageProviderId);
          }
        } catch (error) {
          restoreUnsentMode(targetSessionId);
          const errorMessage = String(error);
          const wasCancelled = isProviderStop(errorMessage);
          const isSteering = steeringChatSessionsRef.current.has(targetSessionId);
          if (
            shouldPauseQueueAfterSendError(
              outcome.persisted,
              wasCancelled,
              isSteering,
            )
          ) {
            stoppedChatSessionsRef.current.add(targetSessionId);
          }
          if (!wasCancelled && providerFailureBlocksReadiness(errorMessage))
            dispatchWorkbench({
              type: "set-provider-readiness",
              status: "blocked",
              message: errorMessage,
              providerId: sessionModel.providerId ?? selectedProvider?.id,
            });
          updateOptimisticProviderStatus(
            optimisticEventsRef,
            (value) => setEventsForSession(targetSessionId, value),
            targetSessionId,
            turnId,
            wasCancelled ? "cancelled" : "failed",
            errorMessage,
          );
          // Refresh the interrupted transcript without delaying an explicit Steer.
          const refresh = refreshEvents(targetSessionId);
          if (isSteering) void refresh.catch(() => {});
          else await refresh;
          const failureNotice = providerFailureNotice(
            errorMessage,
            wasCancelled,
            !isPreviewSessionId(targetSessionId),
          );
          if (
            !wasCancelled &&
            !visibleChatSessionIdsRef.current.has(targetSessionId)
          ) {
            notify(
              "command-failed",
              failureNotice.title,
              failureNotice.detail,
              `turn:${targetSessionId}:${turnId}`,
            );
          }
          if (wasCancelled) return { ...outcome, kind: "cancelled" };
        } finally {
          setSessionSending(targetSessionId, false);
        }
        return {
          ...outcome,
          kind: didDeliverProviderResponse
            ? "completed"
            : outcome.persisted
              ? "failed"
              : "not-started",
        };
      } catch (error) {
        if (isProviderStop(String(error)))
          return { ...outcome, kind: "cancelled" };
        notify("command-failed", "Message not sent", String(error));
        return outcome;
      } finally {
        preparation.release();
      }
    },
    [
      activeSessionId,
      activeSession,
      activeSession?.workspacePath,
      activeSessionHasTranscriptEvents,
      activeDraftKey,
      activeChatPane,
      activeChatAttachments,
      activeChatDraft,
      changeChatMode,
      consumeDraftMode,
      isBranchLoading,
      activeSessionGoal,
      activeSessionPlan,
      applyCouncilChatResponse,
      applyProviderChatResponse,
      chatDraftModels,
      chatMessageQueues,
      chatAutoRetry.cancelSession,
      refreshProviderUsage,
      checkProviderReadiness,
      recordProviderHealthOutput,
      recordCompletedModelChoice,
      config,
      isShellOptimizing,
      isStartingFirstTurn,
      notify,
      openWorkspace,
      replaceSendingSessionId,
      refreshEvents,
      resetChatDraft,
      pendingModelSave,
      persistConfig,
      saveSessionModel,
      sessions,
      setSessionSending,
      setEventsForSession,
      updateSessionTitle,
      scopedIde.sourceControl,
      liveEditorEvidence,
      workbench.providerStatuses,
      workbench.preferences.projects,
      workbench.workspaceMode,
      workspacePath,
    ],
  );
  // sendDraft changes with every draft and status update. A stable handler
  // keeps the transcript memo (which lists onContinueChat) from rebuilding
  // every turn on each render.

  const sendDraftRef = useRef(sendDraft);
  sendDraftRef.current = sendDraft;
  const continueChat = useCallback(() => {
    void sendDraftRef.current("Continue");
  }, []);

  const handleCouncilAction = useCallback(
    async (action: CouncilActionRequest): Promise<string | void> => {
      if (action.type === "load-seat") {
        if (!isTauriRuntime()) {
          return undefined;
        }
        try {
          return await invoke<string>("read_council_artifact", {
            request: {
              sessionId: action.sessionId,
              councilRunId: action.councilRunId,
              kind: "seat",
              seatId: action.seatId,
            },
          });
        } catch (error) {
          notify("command-failed", "Seat load failed", String(error));
          return undefined;
        }
      }

      if (action.type === "continue-as-run") {
        changeChatMode("normal");
        const message = [
          "Implement the Council recommendation below. Prefer the adoption steps and call out any risks before mutating files.",
          "",
          action.markdown.trim(),
        ].join("\n");
        void sendDraft(message, { mode: "normal" });
        notify(
          "terminal",
          "Continuing from Council",
          "Normal mode — implementing the synthesized recommendation.",
        );
        return;
      }

      if (action.type === "promote-seat") {
        const providerId = action.seat.providerId;
        if (isProviderId(providerId)) {
          await persistConfig({
            ...config,
            selectedProviderId: providerId as ProviderId,
          });
          if (activeSessionId) {
            void saveSessionModel(activeSessionId, {
              providerId: providerId as ProviderId,
              providerLabel: action.seat.providerLabel,
              modelId: action.seat.modelId ?? undefined,
              modelLabel: action.seat.modelId ?? undefined,
            });
          }
        }
        changeChatMode("normal");
        const body =
          action.fullText?.trim() || action.seat.outputPreview?.trim() || "";
        const message = [
          `Adopt this answer from ${action.seat.providerLabel} as the baseline. Continue from here.`,
          "",
          body,
        ]
          .join("\n")
          .trim();
        if (message) {
          updateActiveChatDraft(message);
        }
        notify(
          "terminal",
          "Seat promoted",
          `${action.seat.providerLabel} is the baseline. Review the draft and send when ready.`,
        );
        return;
      }

      if (action.type === "resynthesize") {
        if (!isTauriRuntime()) {
          notify(
            "command-failed",
            "Re-synthesize unavailable",
            "Live provider re-synthesis requires the desktop app.",
          );
          return;
        }
        const sessionId = action.sessionId || activeSessionId;
        if (!sessionId) {
          notify(
            "command-failed",
            "Re-synthesize failed",
            "No active session.",
          );
          return;
        }
        setSessionSending(sessionId, true);
        try {
          const resolution = resolveCouncilSeatRequests(
            chatCouncilPresets.configWithChatCouncilPresets(config, sessionId),
            readyCouncilProviders(config, workbench.providerStatuses),
          );
          const response = await invoke<CouncilChatInvokeResponse>(
            "retry_council_synthesis",
            {
              request: {
                sessionId,
                councilRunId: action.councilRunId,
                turnId: createTurnId(),
                synthesizerProviderId: resolution.synthesizerProviderId,
                synthesizerProviderLabel: resolution.synthesizerProviderLabel,
                synthesizerModelId: resolution.synthesizerModelId,
                synthesizerModelLabel: resolution.synthesizerModelLabel,
                workspacePath:
                  activeSession?.workspacePath ?? workspacePath ?? undefined,
              },
            },
          );
          applyCouncilChatResponse(sessionId, response);
          await refreshEvents(sessionId);
          notify(
            "terminal",
            "Council re-synthesized",
            "Updated synthesis ready.",
          );
        } catch (error) {
          notify("command-failed", "Re-synthesize failed", String(error));
        } finally {
          setSessionSending(sessionId, false);
        }
      }
    },
    [
      activeSession?.workspacePath,
      activeSessionId,
      applyCouncilChatResponse,
      changeChatMode,
      config,
      notify,
      persistConfig,
      refreshEvents,
      saveSessionModel,
      sendDraft,
      setSessionSending,
      updateActiveChatDraft,
      workbench.providerStatuses,
      workspacePath,
    ],
  );

  const startNewGoalChat = useCallback(
    (goal: string) => {
      // A new goal is the message already in the composer, same as Plan, so
      // sending it consumes that draft instead of leaving a second copy. Only
      // a fresh chat needs the selection carried; an existing chat picks it up
      // from the goal it is about to gain.
      if (!activeSessionId) goalModeCarryRef.current = activeDraftKey;
      void sendDraft(goal, {
        mode: "normal",
        goal: { text: goal, status: "active" },
        preserveDraft: false,
        consumeDraftMode: true,
      });
    },
    [activeDraftKey, activeSessionId, sendDraft],
  );

  useEffect(() => {
    const pending = pendingPaneSendRef.current;
    if (!pending || activeChatPane?.paneId !== pending.paneId) return;
    pendingPaneSendRef.current = undefined;
    void sendDraft(pending.message, pending.context);
  }, [activeChatPane?.paneId, sendDraft]);

  useEffect(() => {
    const pending = pendingArtifactSendRef.current;
    if (!pending || activeSessionId !== pending.sessionId) return;
    pendingArtifactSendRef.current = undefined;
    void sendDraft(pending.message, { sessionId: pending.sessionId });
  }, [activeSessionId, sendDraft]);

  const handlePlanDecision = useCallback(
    async (
      decision: "approve" | "reject",
      target?: {
        draftKey: string;
        sessionId?: string;
        plan: SessionPlan;
        goal?: SessionGoal;
      },
    ) => {
      if (decision === "reject") {
        changeChatMode("plan", target?.draftKey ?? activeDraftKey);
        notify(
          "terminal",
          "Plan kept",
          "Stay in Plan mode to revise it or ask another question.",
        );
        return true;
      }
      // A plan the model wrote as prose but never emitted as a checklist is
      // still a plan the user can approve.
      const plan = target?.plan ?? activeSessionPlan;
      if (plan.items.length === 0 && !plan.content) {
        return false;
      }
      // Approving lands in a fresh Normal-mode draft, whose model picker starts
      // empty. Carry the model and effort the approval bar showed — the plan
      // pane's own selection — so the run does not fall back to the global
      // picker's defaults.
      const planModel = chatDraftModels[target?.draftKey ?? activeDraftKey];
      return chatSendAccepted(await sendDraft("Implement the approved plan.", {
        goal: target ? target.goal : activeSessionGoal,
        mode: "normal",
        plan,
        preserveDraft: true,
        sessionId: target?.sessionId,
        ...(planModel ? { sessionModel: planModel } : {}),
      }));
    },
    [
      activeDraftKey,
      chatAccess,
      activeSessionGoal,
      activeSessionPlan,
      changeChatMode,
      chatDraftModels,
      notify,
      sendDraft,
    ],
  );

  useEffect(() => {
    // A queue belongs to its session, not the currently visible pane. Scanning
    // every session lets a completed background turn promote its own next
    // message instead of waiting for the user to navigate back to that chat.
    const now = Date.now();
    const next = selectQueuedMessageDelivery(chatMessageQueues, {
      deliveryNotBefore: queuedDeliveryNotBeforeRef.current,
      dispatchingSessionIds: queuedChatDispatchesRef.current,
      pausedSessionIds: stoppedChatSessionsRef.current,
      now,
      sendingSessionIds: new Set([
        ...sendingSessionIdsRef.current,
        ...pendingSteerStopsRef.current,
      ]),
    });
    if (!next) return undefined;
    if (next.kind === "waiting") {
      const timer = window.setTimeout(
        () => setQueueRetryTick((current) => current + 1),
        Math.max(0, next.retryAt - now),
      );
      return () => window.clearTimeout(timer);
    }
    const { sessionId, message: nextMessage } = next;
    queuedChatDispatchesRef.current.add(sessionId);
    queuedChatDispatchMessageIdsRef.current.set(sessionId, nextMessage.id);
    setChatMessageQueues((current) => {
      const remaining = (current[sessionId] ?? []).filter(
        (item) => item.id !== nextMessage.id,
      );
      if (remaining.length === 0) {
        const next = { ...current };
        delete next[sessionId];
        return next;
      }
      return { ...current, [sessionId]: remaining };
    });
    void sendDraft(nextMessage.message, {
      ...nextMessage.context,
      preserveDraft: true,
      queuedDelivery: true,
      sessionId,
    })
      .then((outcome) => {
        if (stoppedChatSessionsRef.current.has(sessionId)) return;
        const disposition = queuedDeliveryDisposition(outcome);
        if (disposition === "settled") return;
        setChatMessageQueues((current) => {
          const queued = current[sessionId] ?? [];
          if (queued.some((item) => item.id === nextMessage.id)) return current;
          return { ...current, [sessionId]: [
            { ...nextMessage, retryAt: undefined, status: disposition }, ...queued,
          ] };
        });
      })
      .catch((error) => {
        const turnId = nextMessage.context.retryTurnId ?? nextMessage.context.turnId;
        if (turnId && persistedChatTurnIdsRef.current.has(turnId)) return;
        setChatMessageQueues((current) => {
          const queued = current[sessionId] ?? [];
          return queued.some((item) => item.id === nextMessage.id) ? current : { ...current, [sessionId]: [
            { ...nextMessage, status: "failed", retryAt: undefined }, ...queued,
          ] };
        });
        notify("command-failed", "Queued message not sent", String(error));
      })
      .finally(() => {
        queuedChatDispatchesRef.current.delete(sessionId);
        queuedChatDispatchMessageIdsRef.current.delete(sessionId);
        setQueueRetryTick((current) => current + 1);
      });
    return undefined;
  }, [chatMessageQueues, notify, queueRetryTick, sendDraft, sendingSessionIds]);

  const removeQueuedChatMessage = useCallback(
    (messageId: string) => {
      if (!activeSessionId) {
        return;
      }
      if (
        queuedChatDispatchMessageIdsRef.current.get(activeSessionId) ===
        messageId
      ) {
        notify(
          "terminal",
          "Message already sending",
          "Stop the active response if you do not want this queued turn to continue.",
        );
        return;
      }
      setChatMessageQueues((current) => {
        const remaining = (current[activeSessionId] ?? []).filter(
          (item) => item.id !== messageId,
        );
        if (remaining.length === 0) {
          const next = { ...current };
          delete next[activeSessionId];
          return next;
        }
        return { ...current, [activeSessionId]: remaining };
      });
    },
    [activeSessionId, notify],
  );

  const editQueuedChatMessage = useCallback(
    (messageId: string) => {
      if (!activeSessionId) {
        return;
      }
      if (
        queuedChatDispatchMessageIdsRef.current.get(activeSessionId) ===
        messageId
      ) {
        notify(
          "terminal",
          "Message already sending",
          "Stop the active response before editing this queued turn.",
        );
        return;
      }
      const selected = (chatMessageQueues[activeSessionId] ?? []).find(
        (item) => item.id === messageId,
      );
      if (!selected) {
        return;
      }
      updateComposerDraft(activeDraftKey, selected.message, selected.context.secondOpinion);
      setChatAttachments((current) => ({
        ...current,
        [activeDraftKey]: (selected.context.attachments ?? []).map(
          (attachment) => ({ ...attachment }),
        ),
      }));
      changeChatMode(selected.context.mode ?? "normal", activeDraftKey);
      setChatMessageQueues((current) => {
        const remaining = (current[activeSessionId] ?? []).filter(
          (item) => item.id !== messageId,
        );
        if (remaining.length === 0) {
          const next = { ...current };
          delete next[activeSessionId];
          return next;
        }
        return { ...current, [activeSessionId]: remaining };
      });
      notify(
        "terminal",
        "Editing queued message",
        "The message is back in the composer.",
      );
    },
    [
      activeDraftKey,
      activeSessionId,
      changeChatMode,
      chatMessageQueues,
      updateComposerDraft,
      notify,
    ],
  );

  const handleProviderStatusAction = useCallback(
    (action: string, event: SessionEvent) => {
      if (action === "cancel-retry") {
        chatAutoRetry.cancelSession(event.sessionId);
        retryDispatchRef.current.cancelSession(event.sessionId);
        stoppedChatSessionsRef.current.add(event.sessionId);
        void invoke("stop_provider_chat", { sessionId: event.sessionId }).catch(
          (error) => {
            stoppedChatSessionsRef.current.delete(event.sessionId);
            setQueueRetryTick((current) => current + 1);
            notify("command-failed", "Could not cancel retry", String(error));
          },
        );
        return;
      }
      if (action === "retry-send" || action === "reconnect-provider") {
        chatAutoRetry.cancel(event.id);
      }
      const payload = recordFromUnknown(event.payload);
      const providerId = stringFromRecord(payload, "providerId");
      const turnId = turnIdFromSessionEvent(event);
      const eventSessionEvents =
        sessionEventsById[event.sessionId] ?? eventsRef.current;
      const userEvent = turnId
        ? eventSessionEvents.find(
            (item) =>
              item.sessionId === event.sessionId &&
              item.kind === "user-message" &&
              (turnIdFromSessionEvent(item) ?? item.id) === turnId,
          )
        : undefined;
      const userMessage =
        userEvent?.message ??
        stringFromRecord(payload, "userMessage") ??
        stringFromRecord(payload, "messagePreview");

      if (action === "show-capability") {
        const activity = capabilityActivityFromSessionEvent(event);
        if (!activity?.resource) return;
        if (activity.resource.kind === "chat") {
          const paneId =
            displayedChatLayout.slots.find(
              (pane) =>
                pane?.kind === "session" && pane.sessionId === event.sessionId,
            )?.paneId ?? SOLO_CHAT_PANE_ID;
          subagentController.select(paneId, activity.resource.id, event.sessionId);
          return;
        }
        selectSession(event.sessionId);
        const session = sessions.find((item) => item.id === event.sessionId);
        if (session) setWorkspacePath(session.workspacePath);
        if (activity.resource.kind === "terminal") {
          const terminalData = capabilityResourceDataByCallId[activity.callId]?.data;
          const snapshot = terminalSnapshotFromCapabilityData(terminalData);
          if (snapshot) {
            dispatchWorkbench({
              type: "select-terminal-pane",
              paneId: snapshot.paneId,
            });
            dispatchWorkbench({ type: "open-tool-panel", tab: "terminal" });
          }
        } else if (activity.resource.kind === "browser") {
          const browser = browserResourcesBySessionId[event.sessionId];
          if (browser) {
            dispatchWorkbench({
              type: "browser-session",
              sessionId: event.sessionId,
              action: { type: "browser-loaded", url: browser.url },
            });
            dispatchWorkbench({ type: "open-tool-panel", tab: "browser" });
          }
        } else if (activity.resource.kind === "output") {
          const outputData = recordFromUnknown(
            capabilityResourceDataByCallId[activity.callId]?.data,
          );
          const stdout = stringFromRecord(outputData, "stdout");
          const stderr = stringFromRecord(outputData, "stderr");
          const kind = stringFromRecord(outputData, "kind");
          dispatchWorkbench({
            type: "ide-upsert-output-channel",
            channel: {
              id: activity.resource.id,
              label: activity.resource.label,
              kind: kind === "test" ? "test" : "task",
              lines: [stdout, stderr].filter((line): line is string =>
                Boolean(line),
              ),
              updatedAt: new Date().toISOString(),
            },
          });
          dispatchWorkbench({
            type: "open-tool-panel",
            tab: kind === "test" ? "test-results" : "output",
          });
        } else if (activity.resource.kind === "proposal") {
          dispatchWorkbench({ type: "open-tool-panel", tab: "diff" });
        } else {
          const path = activity.resource.label;
          if (path && activity.resource.kind === "ide") {
            const ideData = recordFromUnknown(
              capabilityResourceDataByCallId[activity.callId]?.data,
            );
            const panel = stringFromRecord(ideData, "panel");
            if (
              panel === "diff" ||
              panel === "terminal" ||
              panel === "browser" ||
              panel === "problems" ||
              panel === "test-results" ||
              panel === "output"
            ) {
              dispatchWorkbench({ type: "open-tool-panel", tab: panel });
              return;
            }
            const filePath = stringFromRecord(ideData, "path") ?? path;
            const line = typeof ideData?.line === "number" ? ideData.line : 1;
            const column =
              typeof ideData?.column === "number" ? ideData.column : 1;
            setSelectedFile(filePath);
            dispatchWorkbench({
              type: "ide-open-tab",
              tab: {
                path: filePath,
                title: workspaceName(filePath),
                dirty: false,
                preview: true,
              },
            });
            setEditorRevealTarget({
              path: filePath,
              lineNumber: Math.max(1, line),
              column: Math.max(1, column),
              nonce: Date.now(),
            });
            dispatchWorkbench({
              type: "select-workspace-layout",
              layout: "code",
            });
          } else if (path && activity.resource.kind === "workspace") {
            setSelectedFile(path);
            dispatchWorkbench({
              type: "ide-open-tab",
              tab: {
                path,
                title: workspaceName(path),
                dirty: false,
                preview: true,
              },
            });
            dispatchWorkbench({
              type: "select-workspace-layout",
              layout: "code",
            });
          }
        }
        return;
      }

      if (action === "stop-capability") {
        const activity = capabilityActivityFromSessionEvent(event);
        if (!activity?.resource || !isTauriRuntime()) return;
        const resourceLabel = activity.resource.label;
        const resourceId = activity.resource.id;
        void invoke("stop_model_terminal_resource", {
          sessionId: event.sessionId,
          resourceId,
        })
          .then(() => {
            liveCapabilityResourceIdsRef.current.delete(resourceId);
            setCapabilityResourceDataByCallId((current) =>
              forgetChatResourcePayloads(current, new Set([activity.callId])),
            );
            const terminalData =
              capabilityResourceDataByCallId[activity.callId]?.data;
            const snapshot = terminalSnapshotFromCapabilityData(terminalData);
            if (snapshot) {
              dispatchWorkbench({
                type: "set-terminal-pane-status",
                paneId: snapshot.paneId,
                status: "done",
                event: "Stopped by user",
              });
            }
            notify("terminal", "Model process stopped", resourceLabel);
          })
          .catch((error) =>
            notify(
              "command-failed",
              "Could not stop model process",
              String(error),
            ),
          );
        return;
      }

      if (action === "open-providers") {
        dispatchWorkbench({
          type: "select-destination",
          destination: "providers",
        });
        return;
      }

      const replayFailedTurn = () => {
        if (!userMessage) return;
        const removeQueuedReplay = () => {
          if (!turnId) return;
          setChatMessageQueues((current) => {
            const queued = current[event.sessionId] ?? [];
            const remaining = queued.filter(
              (item) =>
                item.context.retryTurnId !== turnId &&
                item.context.turnId !== turnId,
            );
            if (remaining.length === queued.length) return current;
            const next = { ...current };
            if (remaining.length) next[event.sessionId] = remaining;
            else delete next[event.sessionId];
            return next;
          });
        };
        const userPayload = recordFromUnknown(userEvent?.payload);
        const attachments = Array.isArray(userPayload?.attachments)
          ? (userPayload.attachments as ChatAttachment[])
          : Array.isArray(payload?.attachments)
            ? (payload.attachments as ChatAttachment[])
            : [];
        const goalRecord = recordFromUnknown(payload?.goal);
        const planRecord = recordFromUnknown(payload?.plan);
        const retryContext: ChatTurnContextSnapshot = {
          sessionId: event.sessionId,
          preserveDraft: true,
          retryTurnId: turnId,
          mode:
            stringFromRecord(payload, "chatMode") === "plan"
              ? "plan"
              : "normal",
          attachments,
          goal:
            goalRecord && stringFromRecord(goalRecord, "text")
              ? {
                  text: stringFromRecord(goalRecord, "text")!,
                  status:
                    stringFromRecord(goalRecord, "status") === "complete"
                      ? "complete"
                      : "active",
                }
              : undefined,
          plan:
            planRecord && Array.isArray(planRecord.items)
              ? (planRecord as unknown as SessionPlan)
              : undefined,
        };
        void retryDispatchRef.current
          .dispatch(event.sessionId, turnId, {
            isBusy: () =>
              sendingSessionIdsRef.current.has(event.sessionId) ||
              queuedChatDispatchesRef.current.has(event.sessionId),
            isCurrent: () =>
              isChatRetryCurrent(
                sessionEventsByIdRef.current[event.sessionId] ?? [],
                event,
              ),
            send: (retryDispatchGuard) => {
              // A finishing queued delivery can reinsert its failed item. Drop
              // that replay only after its dispatch cleanup has also settled.
              removeQueuedReplay();
              return sendDraftRef.current(userMessage, {
                ...retryContext,
                retryDispatchGuard,
              }).then(chatSendAccepted);
            },
          })
          .catch((error) =>
            notify("command-failed", "Could not retry", String(error)),
          );
      };

      if (action === "reconnect-provider" && isProviderId(providerId)) {
        // A send the provider rejected over its own sign-in is the one case
        // where Gyro knows the stored credential is bad, whatever the CLI's
        // status command claims. Go straight to the login flow, and once it
        // succeeds put the message back on the wire so the sign-in is the only
        // thing the person had to do.
        const needsSignIn = providerNeedsSignIn(
          stringFromRecord(payload, "recoveryKind"),
        );
        void connectProvider(providerId, {
          forceLogin: needsSignIn,
          importedSessionId: event.sessionId,
        }).then((connected) => {
          if (connected && needsSignIn) replayFailedTurn();
        });
        return;
      }

      if (action === "retry-send") {
        replayFailedTurn();
      }
    },
    [
      subagentController,
      chatAutoRetry.cancel,
      chatAutoRetry.cancelSession,
      displayedChatLayout,
      browserResourcesBySessionId,
      capabilityResourceDataByCallId,
      connectProvider,
      notify,
      refreshSessions,
      selectSession,
      sendDraft,
      sessionEventsById,
      sessions,
    ],
  );

  retryProviderStatusRef.current = (event) =>
    handleProviderStatusAction("retry-send", event);

  const projectImport = useProjectImport({
    enabled:
      activeDestination === "settings" &&
      workbench.preferences.lastSettingsSection === "import-projects",
    visibleSessions: sessions.filter(
      (session) =>
        session.id === activeSessionId ||
        displayedChatLayout.slots.some(
          (pane) => pane?.kind === "session" && pane.sessionId === session.id,
        ),
    ),
    events,
    refreshEvents,
    onOpenSettings: () => openSettingsSection("import-projects"),
    onImported: (paths) => {
      setRemovedProjectPaths((current) =>
        current.filter(
          (path) =>
            !paths.some(
              (imported) =>
                normalizeProjectPath(imported) === normalizeProjectPath(path),
            ),
        ),
      );
      setRecentProjectPaths((current) => [...new Set([...paths, ...current])]);
      void refreshSessions();
    },
    onOpenSession: (id, path) => {
      path =
        sessions.find((session) => session.id === id)?.workspacePath ?? path;
      setRemovedProjectPaths((current) =>
        current.filter(
          (removed) =>
            normalizeProjectPath(removed) !== normalizeProjectPath(path),
        ),
      );
      setRecentProjectPaths((current) => [...new Set([path, ...current])]);
      selectSession(id);
      setWorkspacePath(path);
      dispatchWorkbench({
        type: "select-destination",
        destination: "workspace",
      });
    },
    onSessionUpdated: (updated) => {
      setSessions((current) =>
        current.map((session) =>
          session.id === updated.id ? updated : session,
        ),
      );
      if (updated.id === activeSessionId)
        setWorkspacePath(updated.workspacePath);
    },
    onRetrySession: (id) => {
      const failure = [...(sessionEventsById[id] ?? [])]
        .reverse()
        .find(
          (event) =>
            stringFromRecord(recordFromUnknown(event.payload), "status") ===
              "failed" && turnIdFromSessionEvent(event),
        );
      if (failure) handleProviderStatusAction("retry-send", failure);
      else
        notify(
          "terminal",
          "Ready to retry",
          "Send your message again to retry the original session.",
        );
    },
  });
  // A suggested task opens its chat the same way any other chat starts: in the
  // project its source chat belongs to, or in the project whose folder holds
  // the new chat. Without this the chat only exists under a collapsed folder,
  // where it looks missing.
  const linkStartedSession = useCallback(
    (sessionId: string, sourceSessionId: string, workspacePath: string) => {
      const project = projectForStartedSession(
        workbench.preferences.projects,
        sourceSessionId,
        workspacePath,
      );
      if (!project) return;
      dispatchWorkbench({
        type: "link-project-session",
        projectId: project.id,
        sessionId,
      });
    },
    [dispatchWorkbench, workbench.preferences.projects],
  );
  const taskHandoff = useTaskHandoff({
    config,
    sessions,
    send: (message, context) => sendDraftRef.current(message, context).then(chatSendAccepted),
    refreshSessions,
    selectSession,
    onStartedSession: linkStartedSession,
    notify,
  });

  const undoRecordedEdit = useCallback(async (sessionId: string, turnId: string, undoId: string) => {
    const session = sessions.find((entry) => entry.id === sessionId);
    if (!session?.workspacePath || !isTauriRuntime()) return;
    try {
      const root = session.workspacePath;
      const sources = liveEditorSourcesRef.current;
      const base = liveEditorEvidenceRef.current?.workspaceKey === root
        ? liveEditorEvidenceRef.current
        : { schema: "gyro.workspace-context.v1" as const, workspaceKey: root, revision: 0,
            capturedAt: new Date().toISOString(), visibleTabs: [], buffers: [], diagnostics: [], testFailures: [] };
      const evidence = workspaceContextWithLiveEditor(base, selectedFileRef.current, sources.buffers,
        sources.selection, sources.tabs.map((tab) => tab.path));
      await invoke("update_capability_ide_evidence", { request: {
        workspacePath: root, diagnostics: evidence.diagnostics, context: evidence,
      }});
      await invoke("undo_recorded_chat_edit", { sessionId, turnId, undoId });
      await refreshEvents(sessionId);
      await refreshWorkspaceTree();
      refreshIdeSourceControl(root);
      notify("diff-ready", "Recorded edit undone", "The workspace was updated.");
    } catch (error) {
      notify("command-failed", "Could not undo recorded edit", String(error));
    }
  }, [sessions, refreshEvents, refreshWorkspaceTree, refreshIdeSourceControl, notify]);

  const handleMutationApprovalAction = useCallback(
    async (proposalId: string, decision: "approve" | "reject" | "preview") => {
      if (!activeSessionId || !isTauriRuntime()) {
        return undefined;
      }
      const approvalEvent = Object.values(sessionEventsById)
        .flat()
        .find(
          (event) =>
            stringFromRecord(recordFromUnknown(event.payload), "proposalId") ===
            proposalId,
        );
      const ownerSessionId = approvalEvent?.sessionId ?? activeSessionId;
      if (decision === "preview") {
        const review = await invoke<{ patch: string; proposal: { path: string; workspacePath: string } }>(
          "preview_file_mutation_proposal", { proposalId },
        );
        dispatchWorkbench({
          type: "set-diff-preview",
          proposalId,
          path: absoluteWorkspaceFilePath(review.proposal.workspacePath, review.proposal.path),
          lines: review.patch.split("\n").map((line, index) => ({
            number: index + 1,
            kind: line.startsWith("+") && !line.startsWith("+++") ? "added" : line.startsWith("-") && !line.startsWith("---") ? "removed" : "context",
            content: line,
          })),
        });
        return { patch: review.patch };
      }
      try {
        const proposalRoot = stringFromRecord(recordFromUnknown(approvalEvent?.payload), "workspacePath") ?? liveEditorEvidenceRef.current?.workspaceKey;
        if (decision === "approve" && proposalRoot) {
          const sources = liveEditorSourcesRef.current;
          const base = liveEditorEvidenceRef.current?.workspaceKey === proposalRoot
            ? liveEditorEvidenceRef.current
            : { schema: "gyro.workspace-context.v1" as const, workspaceKey: proposalRoot, revision: 0,
                capturedAt: new Date().toISOString(), visibleTabs: [], buffers: [], diagnostics: [], testFailures: [] };
          const evidence = workspaceContextWithLiveEditor(base, selectedFileRef.current, sources.buffers,
            sources.selection, sources.tabs.map(tab => tab.path));
          await invoke("update_capability_ide_evidence", { request: {
            workspacePath: evidence.workspaceKey, diagnostics: evidence.diagnostics, context: evidence,
          }});
        }
        const result = await invoke<{
          proposal: { path: string; status: string };
        }>("resolve_file_mutation_proposal", {
          request: { proposalId, decision },
        });
        await refreshEvents(ownerSessionId);
        if (result.proposal.status === "applied") {
          await refreshWorkspaceTree();
          refreshIdeSourceControl(
            activeSession?.workspacePath ?? workspacePath,
          );
          notify("diff-ready", "Change applied", result.proposal.path);
        } else if (result.proposal.status === "rejected") {
          notify("approval", "Change rejected", result.proposal.path);
        } else if (result.proposal.status === "failed") {
          notify(
            "command-failed",
            "Change needs a new review",
            result.proposal.path,
          );
        }
      } catch (error) {
        notify(
          "command-failed",
          "Could not resolve change",
          error instanceof Error ? error.message : String(error),
        );
        await refreshEvents(ownerSessionId);
      }
      return undefined;
    },
    [
      activeSession?.workspacePath,
      activeSessionId,
      notify,
      refreshEvents,
      refreshIdeSourceControl,
      refreshWorkspaceTree,
      workspacePath,
      sessionEventsById,
    ],
  );

  const handleProviderApprovalAction = useCallback(
    async (
      approvalId: string,
      decision: "approve" | "reject" | "allow-project",
    ) => {
      if (!isTauriRuntime()) return;
      const approvalEvent = Object.values(sessionEventsById)
        .flat()
        .find((event) => {
          const payload = recordFromUnknown(event.payload);
          return stringFromRecord(payload, "approvalId") === approvalId;
        });
      const capabilityApproval = approvalEvent
        ? capabilityApprovalFromSessionEvent(approvalEvent)
        : undefined;
      const ownerSessionId = approvalEvent?.sessionId ?? activeSessionId;
      if (!ownerSessionId) return;
      try {
        if (capabilityApproval && approvalEvent) {
          const capabilityDecision: CapabilityApprovalDecision =
            decision === "reject"
              ? "deny"
              : decision === "allow-project"
                ? "allow-project"
                : "allow-once";
          await invoke("resolve_capability_approval", {
            request: {
              approvalId,
              sessionId: approvalEvent.sessionId,
              turnId: approvalEvent.turnId,
              decision: capabilityDecision,
            },
          });
          notify(
            "approval",
            capabilityDecision === "deny"
              ? "Capability denied"
              : capabilityDecision === "allow-project"
                ? "Capability allowed for project"
                : capabilityApproval.scopeKind === "origin" &&
                    capabilityApproval.capabilityClass === "browser-navigate"
                  ? "Site allowed for this chat"
                  : "Capability allowed once",
            capabilityApproval.capabilityId.replaceAll("-", " "),
          );
          await refreshEvents(ownerSessionId);
          return;
        }
        const event = await invoke<SessionEvent>("resolve_provider_approval", {
          request: {
            approvalId,
            decision: decision === "reject" ? "reject" : "approve",
          },
        });
        const changedPaths = (
          event.payload as { changedPaths?: unknown } | undefined
        )?.changedPaths;
        if (decision !== "reject" && Array.isArray(changedPaths)) {
          await refreshWorkspaceTree();
          refreshIdeSourceControl(
            activeSession?.workspacePath ?? workspacePath ?? undefined,
          );
        }
        notify(
          "approval",
          decision !== "reject"
            ? "Provider action approved"
            : "Provider action rejected",
          decision !== "reject"
            ? "The turn is continuing"
            : "The provider will continue without it",
        );
      } catch (error) {
        notify(
          "command-failed",
          "Could not resolve provider action",
          error instanceof Error ? error.message : String(error),
        );
        await refreshEvents(ownerSessionId);
      }
    },
    [
      activeSession?.workspacePath,
      activeSessionId,
      notify,
      refreshEvents,
      refreshIdeSourceControl,
      refreshWorkspaceTree,
      sessionEventsById,
      workspacePath,
    ],
  );

  const stopChatSession = useCallback(
    (sessionId: string, options?: { pauseQueue?: boolean }) => {
      // Pause synchronously, before cancellation releases the sender.
      // Steer skips this so the promoted queued turn can send once Stop
      // finishes; a plain Stop still holds the rest of the queue.
      const isSteering = options?.pauseQueue === false;
      if (isSteering) {
        pendingSteerStopsRef.current.add(sessionId);
      } else {
        steeringChatSessionsRef.current.delete(sessionId);
        stoppedChatSessionsRef.current.add(sessionId);
      }
      chatAutoRetry.cancelSession(sessionId);
      retryDispatchRef.current.cancelSession(sessionId);
      if (chatSendLifecycleRef.current.cancel(sessionId)) {
        if (isSteering) pendingSteerStopsRef.current.delete(sessionId);
        setQueueRetryTick((current) => current + 1);
        return;
      }
      if (!isSteering) {
        setStoppingSessionIds((current) => updateSendingSessions(current, sessionId, true));
      }
      let journeyStopped = false;
      void invoke("stop_provider_chat", { sessionId, waitForStop: true })
        .then(() => {
          journeyStopped = true;
        })
        .catch((error) => {
          if (!isSteering) {
            setStoppingSessionIds((current) =>
              updateSendingSessions(current, sessionId, false),
            );
          }
          notify("command-failed", "Stop could not be confirmed", String(error));
        })
        .finally(() => {
          if (journeyStopped) markJourney("turn-settled");
          if (isSteering) pendingSteerStopsRef.current.delete(sessionId);
          setQueueRetryTick((current) => current + 1);
        });
    },
    [chatAutoRetry.cancelSession, notify],
  );

  const stopActiveChat = useCallback(() => {
    if (
      !activeSessionId ||
      !sendingSessionIdsRef.current.has(activeSessionId)
    ) {
      return;
    }
    stopChatSession(activeSessionId);
  }, [activeSessionId, stopChatSession]);

  const steerQueuedChatMessage = useCallback(
    (messageId: string) => {
      const sessionId = Object.entries(chatMessageQueues).find(([, queued]) =>
        queued.some((item) => item.id === messageId),
      )?.[0];
      if (!sessionId) {
        return;
      }
      if (
        queuedChatDispatchMessageIdsRef.current.get(sessionId) === messageId
      ) {
        notify(
          "terminal",
          "Message already sending",
          "Stop the active response if you do not want this queued turn to continue.",
        );
        return;
      }
      const selected = (chatMessageQueues[sessionId] ?? []).find(
        (item) => item.id === messageId,
      );
      if (!selected) {
        return;
      }
      setChatMessageQueues((current) => {
        const promoted = promoteQueuedMessage(
          current[sessionId] ?? [],
          messageId,
        );
        if (!promoted) {
          return current;
        }
        const [head, ...rest] = promoted;
        if (!head) {
          return current;
        }
        return {
          ...current,
          [sessionId]: [
            {
              ...head,
              deliveryAttempts: 0,
              retryAt: undefined,
              status: "waiting",
            },
            ...rest,
          ],
        };
      });
      stoppedChatSessionsRef.current.delete(sessionId);
      // Steer during the normal post-response cooldown is also immediate.
      queuedDeliveryNotBeforeRef.current.delete(sessionId);
      if (sendingSessionIdsRef.current.has(sessionId)) {
        // Keep the queue live and skip its settle delay: Stop would otherwise
        // park it until a manual send.
        steeringChatSessionsRef.current.add(sessionId);
        stopChatSession(sessionId, { pauseQueue: false });
        return;
      }
      setQueueRetryTick((current) => current + 1);
    },
    [chatMessageQueues, notify, stopChatSession],
  );

  const appendPlanEvent = useCallback(
    async (payload: Record<string, unknown>, message = "Plan updated") => {
      if (!activeSessionId) {
        notify("command-failed", "No active session", "Start a chat first");
        return;
      }
      const event = createPlanSessionEvent(activeSessionId, message, payload);
      if (!isTauriRuntime()) {
        setEventsForSession(activeSessionId, (current) => [...current, event]);
        return;
      }
      try {
        await invoke<SessionEvent>("append_plan_event", {
          sessionId: activeSessionId,
          message,
          payload,
        });
        await refreshEvents(activeSessionId);
      } catch {
        setEventsForSession(activeSessionId, (current) => [...current, event]);
        notify("command-failed", "Plan update fallback", message);
      }
    },
    [activeSessionId, notify, refreshEvents, setEventsForSession],
  );

  const appendGoalEvent = useCallback(
    async (payload: Record<string, unknown>, message: string) => {
      if (!activeSessionId) {
        notify("command-failed", "No active session", "Start a chat first");
        return false;
      }
      if (!isTauriRuntime()) {
        const event = createGoalSessionEvent(activeSessionId, message, payload);
        setEvents((current) => [...current, event]);
        return true;
      }
      // The backend checks the change and words the transcript line; a
      // refusal is reported, never papered over with a local-only goal.
      try {
        await invoke<SessionEvent>("append_chat_context_event", {
          sessionId: activeSessionId,
          eventKind: "goal-updated",
          message,
          payload,
        });
        await refreshEvents(activeSessionId);
        return true;
      } catch (error) {
        notify("command-failed", "Goal not updated", String(error));
        return false;
      }
    },
    [activeSessionId, notify, refreshEvents],
  );

  const appendEditorEvent = useCallback(
    async (
      eventKind: string,
      message: string,
      payload: Record<string, unknown>,
    ) => {
      if (!activeSessionId) {
        return;
      }
      const event = createEditorSessionEvent(
        activeSessionId,
        eventKind,
        message,
        payload,
      );
      if (!isTauriRuntime()) {
        setEvents((current) => [...current, event]);
        return;
      }
      try {
        await invoke<SessionEvent>("append_editor_event", {
          sessionId: activeSessionId,
          eventKind,
          message,
          payload,
        });
        await refreshEvents(activeSessionId);
      } catch {
        setEvents((current) => [...current, event]);
      }
    },
    [activeSessionId, refreshEvents],
  );

  const openWorkspaceArtifacts = (root = workspaceActionRoot) => {
    if (!root) return;
    const path = artifactsTabPath(root);
    const owner = workbench.ide.layout.groups.find((group) =>
      group.tabs.some((tab) => tab.path === path),
    );
    if (workbench.ide.activeView === "settings") {
      dispatchWorkbench({ type: "ide-select-view", view: "explorer" });
    }
    if (owner) {
      if (owner.id !== workbench.ide.layout.activeGroupId) {
        dispatchWorkbench({ type: "ide-select-group", groupId: owner.id });
      }
      dispatchWorkbench({ type: "ide-select-tab", path });
    } else {
      dispatchWorkbench({
        type: "ide-open-tab",
        tab: { path, title: "Artifacts", dirty: false, pinned: true },
      });
    }
    setSelectedWorkspaceRoot(root);
    setSelectedFile(path);
    requestAnimationFrame(() => {
      document.querySelector<HTMLButtonElement>(
        ".gyro-editor-pane.is-active-group button.is-active[data-artifacts-workspace]",
      )?.focus();
    });
  };

  const openEditorFile = useCallback(
    (path: string) => {
      const artifactsRoot = artifactsTabWorkspace(path);
      if (artifactsRoot) {
        setSelectedWorkspaceRoot(artifactsRoot);
        setSelectedFile(path);
        dispatchWorkbench({ type: "ide-select-tab", path });
        return;
      }
      const reviewTab = workbench.ide.tabs.find(
        (tab) => tab.path === path && tab.sourceControlDiff,
      );
      if (reviewTab) {
        setSelectedFile(path);
        dispatchWorkbench({ type: "ide-open-tab", tab: reviewTab });
        dispatchWorkbench({ type: "close-tool-panel" });
        return;
      }
      const entry = files.find((file) => file.path === path);
      if (entry?.kind === "directory") {
        return;
      }
      setSelectedFile(path);
      dispatchWorkbench({
        type: "ide-open-tab",
        tab: {
          path,
          title: workspaceName(path),
          dirty: false,
          preview: true,
        },
      });
      void appendEditorEvent("editor-file-opened", `Opened ${path}`, {
        path,
      });
    },
    [appendEditorEvent, files, workbench.ide.tabs],
  );

  const openEditorLocation = useCallback(
    (path: string, lineNumber = 1, column = 1) => {
      const root = workspaceRootForPath(workspaceRoots, path);
      if (root) setSelectedWorkspaceRoot(root);
      openEditorFile(path);
      setEditorRevealTarget({
        path,
        lineNumber: Math.max(1, lineNumber),
        column: Math.max(1, column),
        nonce: Date.now(),
      });
    },
    [openEditorFile, workspaceRoots],
  );

  const revealDocumentSymbol = useCallback(
    (path: string, symbol: DocumentSymbol) =>
      openEditorLocation(
        path,
        symbol.selectionRange.startLineNumber,
        symbol.selectionRange.startColumn,
      ),
    [openEditorLocation],
  );

  const closeEditorTab = useCallback(
    async (path: string, groupId?: string) => {
      const groupsWithPath = workbench.ide.layout.groups.filter((group) =>
        group.tabs.some((tab) => tab.path === path),
      );
      const closesLastReference = !groupId || groupsWithPath.length <= 1;
      if (
        closesLastReference &&
        editorBufferHasUnsavedChanges(workbench.ide.buffers[path]) &&
        !(await confirmAction(
          `Discard unsaved changes in ${workspaceName(path)}?`,
        ))
      ) {
        return;
      }
      dispatchWorkbench({ type: "ide-close-tab", path, groupId });
      // Committed tab/buffer ownership releases the model after editors detach.
      if (
        selectedEditorPath === path &&
        (!groupId || groupId === workbench.ide.layout.activeGroupId)
      ) {
        const nextPath = groupId
          ? (workbench.ide.layout.groups
              .find((group) => group.id === groupId)
              ?.tabs.filter((tab) => tab.path !== path)
              .at(-1)?.path ??
            workbench.ide.layout.groups.find(
              (group) =>
                group.id !== groupId &&
                group.tabs.some((tab) => tab.path === path),
            )?.activePath)
          : workbench.ide.tabs.filter((tab) => tab.path !== path).at(-1)?.path;
        setSelectedFile(nextPath);
      }
    },
    [
      selectedEditorPath,
      workbench.ide.buffers,
      workbench.ide.layout.activeGroupId,
      workbench.ide.layout.groups,
      workbench.ide.tabs,
    ],
  );

  const closeEditorGroup = useCallback(
    async (groupId: string) => {
      const group = workbench.ide.layout.groups.find(
        (item) => item.id === groupId,
      );
      if (!group) {
        return;
      }
      const remaining = workbench.ide.layout.groups.filter(
        (item) => item.id !== groupId,
      );
      const pathsStillOpen = new Set(
        remaining.flatMap((item) => item.tabs.map((tab) => tab.path)),
      );
      const dirtyPaths = group.tabs
        .map((tab) => tab.path)
        .filter(
          (path) =>
            !pathsStillOpen.has(path) &&
            editorBufferHasUnsavedChanges(workbench.ide.buffers[path]),
        );
      if (
        dirtyPaths.length > 0 &&
        !(await confirmAction(
          dirtyPaths.length === 1
            ? `Discard unsaved changes in ${workspaceName(dirtyPaths[0] ?? "file")}?`
            : `Discard unsaved changes in ${dirtyPaths.length} files?`,
        ))
      ) {
        return;
      }
      const nextGroup =
        remaining.find(
          (item) => item.id === workbench.ide.layout.activeGroupId,
        ) ?? remaining[0];
      dispatchWorkbench({ type: "ide-close-group", groupId });
      if (groupId === workbench.ide.layout.activeGroupId) {
        setSelectedFile(nextGroup?.activePath);
      }
    },
    [workbench.ide.buffers, workbench.ide.layout],
  );

  const pinEditorTab = useCallback((path: string) => {
    dispatchWorkbench({ type: "ide-pin-tab", path });
  }, []);

  const updateEditorBuffer = useCallback(
    (path: string, content: string) => {
      const current = editorBuffersRef.current[path];
      if (current) {
        const next = {
          ...editorBuffersRef.current,
          [path]: {
            ...current,
            content,
            status:
              current.error ? current.status : content === current.savedContent
                ? ("ready" as const)
                : ("dirty" as const),
          },
        };
        editorBuffersRef.current = next;
        if (hasEditRecovery()) {
          try {
            writeEditRecovery(next);
          } catch (failure) {
            notify(
              "command-failed",
              "Could not update edit recovery",
              String(failure),
            );
          }
        }
      }
      dispatchWorkbench({ type: "ide-update-buffer", path, content });
    },
    [notify],
  );

  const languageRequestRef = useRef<
    | ((
        path: string,
        method: string,
        params: Record<string, unknown>,
      ) => Promise<unknown>)
    | undefined
  >(undefined);
  /**
   * Format on save: asks the language server for whole-document edits and
   * applies them only if the buffer is still the text the server formatted.
   * A slow or failing server never blocks the save itself.
   */
  const formatBufferBeforeSave = useCallback(
    async (path: string, root: string) => {
      const settings = settingsForFolder(root);
      const request = languageRequestRef.current;
      const before = editorBuffersRef.current[path]?.content;
      if (
        !settings.editorFormatOnSave ||
        !request ||
        before === undefined ||
        workbench.ide.buffers[path]?.content !== before
      )
        return;
      let timer: number | undefined;
      try {
        const edits = await Promise.race([
          request(path, "textDocument/formatting", {
            options: {
              tabSize: settings.editorTabSize ?? 2,
              insertSpaces: settings.editorInsertSpaces ?? true,
            },
          }),
          new Promise<undefined>((resolve) => {
            timer = window.setTimeout(() => resolve(undefined), 3000);
          }),
        ]);
        if (!Array.isArray(edits) || edits.length === 0) return;
        if (editorBuffersRef.current[path]?.content !== before) return;
        const formatted = applyTextEdits(before, edits);
        if (formatted !== before) updateEditorBuffer(path, formatted);
      } catch {
        // No formatter or a stale document: save the text as typed.
      } finally {
        window.clearTimeout(timer);
      }
    },
    [
      updateEditorBuffer,
      workbench.ide.buffers,
      settingsForFolder,
    ],
  );

  const saveEditorBuffer = useEditorSave({
    roots: workspaceRoots,
    buffers: editorBuffersRef,
    settingsForPath: settingsForEditor,
    formatBeforeSave: formatBufferBeforeSave,
    dispatch: dispatchWorkbench,
    notify,
    appendEvent: appendEditorEvent,
    selectedPath: selectedFileRef,
    setFileContent: setSelectedFileContent,
  });
  useAutoSave({
    settingsForPath: settingsForEditor,
    buffers: workbench.ide.buffers,
    activePath: workbench.ide.activePath,
    save: (path) => saveEditorBuffer(path, { quiet: true }),
  });

  const languageSessions = useLanguageSessions({
    roots: workspaceRoots,
    buffers: workbench.ide.buffers,
    languageOverrides,
    trust: workbench.preferences.workspaceTrust,
    onState: (server) =>
      dispatchWorkbench({ type: "ide-set-language-server", server }),
    onMessages: (messages, root) => {
      const diagnostics = diagnosticsFromLspMessages(messages, root);
      if (!diagnostics) return;
      const publishedPaths = new Set(
        (messages ?? []).flatMap((message) =>
          isRecord(message) &&
          message.method === "textDocument/publishDiagnostics" &&
          isRecord(message.params) &&
          typeof message.params.uri === "string"
            ? [lspRelativePath(message.params.uri, root)]
            : [],
        ),
      );
      dispatchWorkbench({
        type: "ide-publish-lsp-diagnostics",
        paths: [...publishedPaths].filter((path): path is string => Boolean(path)),
        diagnostics,
      });
    },
  });
  const requestLanguageFeature = languageSessions.request;
  languageRequestRef.current = requestLanguageFeature;
  const symbolsPath =
    selectedFile && workbench.ide.buffers[selectedFile] ? selectedFile : undefined;
  useDocumentSymbols({
    path: symbolsPath,
    content: symbolsPath ? workbench.ide.buffers[symbolsPath]?.content : undefined,
    request: requestLanguageFeature,
    current: workbench.ide.documentSymbols,
    onChange: (documentSymbols) =>
      dispatchWorkbench({ type: "ide-set-document-symbols", documentSymbols }),
  });
  const workspaceRename = useWorkspaceRename({
    roots: workspaceRoots,
    buffers: workbench.ide.buffers,
    trust: workbench.preferences.workspaceTrust,
    request: requestLanguageFeature,
    version: languageSessions.version,
    synchronize: languageSessions.synchronize,
    isOpen: (path) => workbench.ide.tabs.some((tab) => tab.path === path),
    capabilities: (path) => languageSessions.ready(path)?.capabilities,
    read: async (path, root) =>
      isTauriRuntime()
        ? invoke<WorkspaceFileContent>("read_workspace_file_full", {
            path,
            workspacePath: root,
          })
        : createPreviewWorkspaceFileContent(path),
    dispatch: dispatchWorkbench,
    save: saveEditorBuffer,
    notify: (message) =>
      notify("command-failed", "Could not rename symbol", message),
  });
  const openWorkspaceLocation = useCallback(
    async (
      path: string,
      lineNumber: number,
      column: number,
      source?: WorkspaceNavigationSource,
      record = true,
    ) => {
      const token = ++navigationRequestRef.current;
      try {
        const normalized = filePathFromUri(canonicalFileUri(path));
        const root = normalized
          ? workspaceRootForPath(workspaceRoots, normalized)
          : undefined;
        if (!normalized || !root)
          throw new Error("The target is outside the workspace folders.");
        if (!editorBuffersRef.current[normalized]) {
          const file = isTauriRuntime()
            ? await invoke<WorkspaceFileContent>("read_workspace_file_full", {
                path: normalized,
                workspacePath: root,
              })
            : createPreviewWorkspaceFileContent(normalized);
          if (file.truncated)
            throw new Error("The target exceeds the editable file limit.");
          if (navigationRequestRef.current !== token) return false;
          const buffer =
            editorBuffersRef.current[normalized] ?? editorBufferFromFile(file);
          if (!editorBuffersRef.current[normalized]) {
            editorBuffersRef.current = {
              ...editorBuffersRef.current,
              [normalized]: buffer,
            };
            dispatchWorkbench({
              type: "ide-apply-buffer-batch",
              updates: [{ path: normalized, buffer }],
            });
          }
        }
        if (navigationRequestRef.current !== token) return false;
        if (
          source &&
          selectedFileRef.current &&
          selectedFileRef.current !== source.path
        )
          return false;
        if (record)
          setNavigationHistory((history) => {
            const entries = history.entries.slice(0, history.index + 1);
            if (source) {
              if (entries.length) entries[entries.length - 1] = source;
              else entries.push(source);
            }
            entries.push({ path: normalized, lineNumber, column });
            return {
              entries: entries.slice(-100),
              index: Math.min(entries.length - 1, 99),
            };
          });
        openEditorLocation(normalized, lineNumber, column);
        return true;
      } catch (failure) {
        notify(
          "command-failed",
          "Could not open code location",
          String(failure),
        );
        return false;
      }
    },
    [notify, openEditorLocation, workspaceRoots],
  );
  const navigateEditorHistory = useCallback(
    async (direction: number) => {
      const index = navigationHistory.index + direction;
      const target = navigationHistory.entries[index];
      if (!target) return;
      if (
        await openWorkspaceLocation(
          target.path,
          target.lineNumber,
          target.column,
          undefined,
          false,
        )
      )
        setNavigationHistory((history) => ({ ...history, index }));
    },
    [navigationHistory, openWorkspaceLocation],
  );
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (remoteWorkspaceVisible.current) return;
      if (
        event.ctrlKey &&
        !event.metaKey &&
        (event.code === "Minus" || event.key === "-") &&
        !workspaceRename.draft
      ) {
        event.preventDefault();
        void navigateEditorHistory(event.shiftKey ? 1 : -1);
      }
      if (
        (event.metaKey || event.ctrlKey) &&
        event.shiftKey &&
        event.key.toLowerCase() === "s" &&
        !workspaceRename.draft
      ) {
        event.preventDefault();
        void workspaceRename.saveAll();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [navigateEditorHistory, workspaceRename.draft, workspaceRename.saveAll]);

  const replaceWorkspace = useRef({ roots: workspaceRoots, trust: workbench.preferences.workspaceTrust });
  replaceWorkspace.current = { roots: workspaceRoots, trust: workbench.preferences.workspaceTrust };
  const applyWorkspaceReplace = useCallback(
    async (
      query: WorkspaceSearchQuery,
      replacement: string,
      paths: string[],
    ) => {
      const searchRequest = workspaceSearchRequestRef.current;
      const searchText = query.query;
      const uniquePaths = [...new Set(paths)];
      if (!searchText || uniquePaths.length === 0) return;
      const dirtyPath = uniquePaths.find((path) =>
        editorBufferHasUnsavedChanges(editorBuffersRef.current[path]),
      );
      if (dirtyPath) {
        notify(
          "command-failed",
          "Replace blocked by unsaved changes",
          workspaceName(dirtyPath),
        );
        return;
      }
      const { roots, trust } = replaceWorkspace.current;
      const restrictedRoot = uniquePaths
        .map((path) => workspaceRootForPath(roots, path))
        .find(
          (root) =>
            root &&
            !isWorkspaceTrusted(trust, root),
        );
      if (restrictedRoot) {
        notify(
          "command-failed",
          "Replace blocked in Restricted Mode",
          workspaceName(restrictedRoot),
        );
        return;
      }
      if (
        !(await confirmAction(
          `Replace “${searchText}” in ${uniquePaths.length} selected file${uniquePaths.length === 1 ? "" : "s"}?`,
        ))
      ) {
        return;
      }
      if (!isTauriRuntime()) {
        notify(
          "tests-passed",
          "Replace preview applied",
          `${uniquePaths.length} preview files`,
        );
        return;
      }
      const writableRoot = (path: string) => {
        const current = replaceWorkspace.current;
        const root = workspaceRootForPath(current.roots, path);
        if (!root || !isWorkspaceTrusted(current.trust, root))
          throw new Error(`The file is no longer in a trusted workspace folder: ${path}`);
        return root;
      };
      let replacements = 0;
      let changedFiles = 0;
      try {
        for (const path of uniquePaths) {
          const root = writableRoot(path);
          const file = await invoke<WorkspaceFileContent>(
            "read_workspace_file_full",
            { workspacePath: root, path },
          );
          if (file.truncated || !file.contentHash)
            throw new Error(`Could not load the complete file for replacement: ${path}`);
          const replaced = await invoke<{ content: string; occurrences: number }>(
            "preview_workspace_search_replace",
            {
              request: {
                content: file.content,
                query: searchText,
                replacement,
                ...workspaceSearchRequestFlags(query),
              },
            },
          );
          if (replaced.occurrences === 0 || replaced.content === file.content) continue;
          if (writableRoot(path) !== root) throw new Error(`The workspace folder changed: ${path}`);
          if (editorBufferHasUnsavedChanges(editorBuffersRef.current[path]))
            throw new Error(`Replace stopped: ${workspaceName(path)} now has unsaved changes.`);
          const { content, occurrences } = replaced;
          const saved = await invoke<WorkspaceFileContent>(
            "write_workspace_file",
            {
              request: {
                workspacePath: root,
                path,
                content,
                expectedHash: file.contentHash,
              } satisfies WorkspaceFileWriteRequest,
            },
          );
          replacements += occurrences;
          changedFiles++;
          dispatchWorkbench({
            type: "ide-replace-buffer-saved",
            path,
            before: file.content,
            beforeHash: file.contentHash,
            buffer: workspaceContentToEditorBuffer({ ...saved, path }),
          });
          const live = editorBuffersRef.current[path];
          if (selectedFileRef.current === path && live?.content === file.content && live.contentHash === file.contentHash)
            setSelectedFileContent(saved);
        }
        notify(
          "tests-passed",
          "Workspace replace complete",
          `${replacements} replacements across ${changedFiles} ${changedFiles === 1 ? "file" : "files"}`,
        );
      } catch (error) {
        const detail = changedFiles
          ? `Saved changes to ${changedFiles} ${changedFiles === 1 ? "file" : "files"} before stopping. ${error}`
          : String(error);
        notify("command-failed", "Workspace replace stopped", detail);
      }
      if (searchRequest === workspaceSearchRequestRef.current) await runWorkspaceSearch(query);
    },
    [
      notify,
      runWorkspaceSearch,
    ],
  );

  const revertEditorBuffer = useCallback(
    (path: string) => {
      const buffer = workbench.ide.buffers[path];
      if (!buffer) {
        return;
      }
      dispatchWorkbench({
        type: "ide-upsert-buffer",
        buffer: {
          ...buffer,
          content: buffer.savedContent,
          error: undefined,
          status: "ready",
          updatedAt: new Date().toISOString(),
        },
      });
    },
    [workbench.ide.buffers],
  );

  const setEditorSelection = useCallback((selection?: EditorSelection) => {
    dispatchWorkbench({ type: "ide-set-selection", selection });
  }, []);

  const runEditorAssistantAction = useCallback(
    (action: IdeAssistantAction, instruction: string) => {
      if (!checkProviderReadiness("chat")) {
        return;
      }
      const path = artifactsTabWorkspace(workbench.ide.activePath)
        ? undefined
        : workbench.ide.activePath ?? selectedFile;
      const selection =
        workbench.ide.selection?.path === path
          ? workbench.ide.selection
          : undefined;
      const provider = providersForConfig(config).find(
        (item) => item.id === config.selectedProviderId,
      );
      // Mint the turn id here rather than letting sendDraft generate one, so
      // the Workspace can find this request's reply and stream it in place
      // instead of sending the user to the Sessions surface to read it.
      const turnId = createTurnId();
      const request: IdeAssistantRequest = {
        id: `ide-ai-${Date.now()}`,
        action,
        instruction,
        path,
        selection,
        visibleTabs: fileTabs.map((tab) => tab.path),
        providerId: provider?.id,
        model: provider?.selectedModelId,
        createdAt: new Date().toISOString(),
        turnId,
        sessionId: activeSessionId,
      };
      dispatchWorkbench({ type: "ide-record-assistant-request", request });
      void appendEditorEvent("ai-editor-requested", `AI ${action}`, {
        request,
      });
      const editsFile =
        action === "fix-selection" ||
        action === "refactor-file" ||
        action === "generate-tests" ||
        action === "apply-proposed-edit";
      const context = [
        `Workspace action: ${action}`,
        path ? `File: ${path}` : undefined,
        selection?.text ? `Selected code:\n${selection.text}` : undefined,
        instruction,
        // Ask for the edit through the propose-edit tool so it lands in the
        // diff panel as a hash-guarded proposal the user approves. Previously
        // Gyro wrote a "proposed" diff entry itself the moment the button was
        // pressed, which claimed an edit existed before the model had produced
        // one.
        editsFile && path
          ? `Produce the edit by calling ${GYRO_PROPOSE_EDIT_TOOL} for ${path}. Do not describe the change instead of proposing it.`
          : undefined,
      ]
        .filter(Boolean)
        .join("\n\n");
      void sendDraft(context, { turnId });
    },
    [
      activeSessionId,
      appendEditorEvent,
      checkProviderReadiness,
      config,
      selectedFile,
      sendDraft,
      workbench.ide.activePath,
      workbench.ide.selection,
      fileTabs,
    ],
  );

  const changePlanItemStatus = useCallback(
    (itemId: string, status: SessionPlanItemStatus) => {
      const item = activeSessionPlan.items.find((entry) => entry.id === itemId);
      void appendPlanEvent(
        {
          action: "update-item",
          item: { id: itemId, status },
          source: "user",
          turnId: workbench.activeTurn?.id,
        },
        `Plan item ${planStatusVerb(status)}: ${item?.title ?? itemId}`,
      );
    },
    [activeSessionPlan.items, appendPlanEvent, workbench.activeTurn?.id],
  );

  const changePlan = useCallback(
    (
      action: "add" | "edit" | "remove" | "move-up" | "move-down",
      itemId?: string,
      value?: string,
    ) => {
      const item = activeSessionPlan.items.find((entry) => entry.id === itemId);
      if (action === "add") {
        const title = value?.trim();
        if (title && !activeSessionId) {
          const now = new Date().toISOString();
          setPendingNewChatPlan((current) => ({
            ...current,
            items: [
              ...current.items,
              {
                id: crypto.randomUUID(),
                title,
                status: "todo",
                createdAt: now,
                updatedAt: now,
              },
            ],
          }));
        } else if (title)
          void appendPlanEvent(
            {
              action: "add-item",
              item: { id: crypto.randomUUID(), title, status: "todo" },
            },
            `Plan item added: ${title}`,
          );
        return;
      }
      if (!item) return;
      if (!activeSessionId) {
        setPendingNewChatPlan((current) => {
          if (action === "edit") {
            const title = value?.trim();
            return title
              ? {
                  ...current,
                  items: current.items.map((entry) =>
                    entry.id === item.id
                      ? { ...entry, title, updatedAt: new Date().toISOString() }
                      : entry,
                  ),
                }
              : current;
          }
          if (action === "remove")
            return {
              ...current,
              items: current.items.filter((entry) => entry.id !== item.id),
            };
          const index = current.items.findIndex(
            (entry) => entry.id === item.id,
          );
          const target = action === "move-up" ? index - 1 : index + 1;
          if (target < 0 || target >= current.items.length) return current;
          const items = [...current.items];
          const [moved] = items.splice(index, 1);
          if (!moved) return current;
          items.splice(target, 0, moved);
          return { ...current, items };
        });
        return;
      }
      if (action === "edit") {
        const title = value?.trim();
        if (title)
          void appendPlanEvent(
            { action: "update-item", item: { ...item, title } },
            `Plan item edited: ${title}`,
          );
        return;
      }
      if (action === "remove") {
        void appendPlanEvent(
          { action: "remove-item", item: { id: item.id } },
          `Plan item removed: ${item.title}`,
        );
        return;
      }
      const index = activeSessionPlan.items.findIndex(
        (entry) => entry.id === item.id,
      );
      const target = action === "move-up" ? index - 1 : index + 1;
      if (target < 0 || target >= activeSessionPlan.items.length) return;
      const items = [...activeSessionPlan.items];
      const [moved] = items.splice(index, 1);
      if (!moved) return;
      items.splice(target, 0, moved);
      void appendPlanEvent(
        { action: "replace", items },
        `Plan item reordered: ${item.title}`,
      );
    },
    [activeSessionId, activeSessionPlan.items, appendPlanEvent],
  );

  const changeGoal = useCallback(
    async (
      action:
        "set" | "edit" | "complete" | "reopen" | "clear" | "pause" | "resume",
      value?: string,
    ) => {
      if (action !== "set" && !activeSessionGoal) return false;
      if (action === "resume") {
        return sendDraftRef.current(
          "Continue the goal from its saved checkpoint.",
        ).then(chatSendAccepted);
      }
      if (action === "pause") {
        if (activeSessionId)
          stoppedChatSessionsRef.current.add(activeSessionId);
        if (
          activeSessionId &&
          sendingSessionIdsRef.current.has(activeSessionId) &&
          isTauriRuntime()
        ) {
          stopChatSession(activeSessionId);
          return true;
        }
        return appendGoalEvent({ action: "pause" }, "Goal paused");
      }
      const text =
        action === "set" || action === "edit"
          ? value?.trim()
          : activeSessionGoal?.text;
      if ((action === "set" || action === "edit") && !text) return false;
      const status =
        action === "complete"
          ? "complete"
          : action === "set" || action === "reopen" || action === "edit"
            ? "active"
            : (activeSessionGoal?.status ?? "active");
      if (!activeSessionId) {
        setPendingNewChatGoal(
          action === "clear"
            ? undefined
            : {
                ...activeSessionGoal,
                text: text!,
                status,
              },
        );
        return true;
      }
      const payload =
        action === "clear"
          ? { action: "clear" }
          : {
              action: "set",
              text,
              status,
              runLimits: activeSessionGoal?.runLimits,
            };
      const message =
        action === "clear"
          ? "Goal cleared"
          : action === "complete"
            ? `Goal completed: ${text}`
            : action === "reopen"
              ? `Goal reopened: ${text}`
              : action === "set"
                ? `Goal set: ${text}`
                : `Goal updated: ${text}`;
      // A goal is the outcome, a mode is how the turn runs. Setting one no
      // longer cancels the other — the composer shows both.
      return appendGoalEvent(payload, message);
    },
    [activeSessionGoal, activeSessionId, appendGoalEvent, stopChatSession],
  );

  const syncTerminalSnapshot = useCallback((
    snapshot: TerminalPaneSnapshot,
    outputBase?: Pick<TerminalPane, "output" | "outputCursor">,
  ) => {
    const status = terminalStatusFromSnapshot(snapshot.status);
    const selectedPaneId = selectedTerminalPaneIdRef.current;
    const currentPane = outputBase ?? terminalPanesRef.current.find(
      (pane) => pane.id === snapshot.paneId,
    );
    const { output, outputCursor } = mergeTerminalOutput(currentPane?.output ?? "", currentPane?.outputCursor, snapshot.output, snapshot.outputCursor);
    terminalOutputRevisionRef.current[snapshot.paneId] =
      snapshot.outputRevision;
    dispatchWorkbench({
      type: "sync-terminal-pane-snapshot",
      paneId: snapshot.paneId,
      command: snapshot.command,
      projectPath: snapshot.workspacePath,
      workingDirectory: snapshot.workingDirectory,
      event:
        snapshot.exitCode === null || snapshot.exitCode === undefined
          ? snapshot.status
          : `${snapshot.status} (${snapshot.exitCode})`,
      output,
      outputCursor,
      outputComplete: snapshot.outputComplete,
      status,
      hasForegroundJob: snapshot.hasForegroundJob ?? undefined,
      exitCode: snapshot.exitCode ?? null,
    });
    if (
      snapshot.output !== undefined &&
      snapshot.output !== null &&
      (!selectedPaneId || selectedPaneId === snapshot.paneId)
    ) {
      setTerminalOutput((current) => (current === output ? current : output));
    }
    return { output, outputCursor };
  }, []);

  const refreshTerminalPane = useCallback(
    async (paneId: string, catchUp = false) => {
      if (!isTauriRuntime()) {
        return;
      }
      if (terminalReadInFlightRef.current.has(paneId)) {
        if (catchUp) terminalReadQueuedRef.current.add(paneId);
        return;
      }
      terminalReadInFlightRef.current.add(paneId);
      try {
        let baseRevision: number | undefined;
        let outputBase: Pick<TerminalPane, "output" | "outputCursor"> | undefined;
        do {
          const requestedRevision = terminalOutputRevisionRef.current[paneId];
          if (!outputBase || requestedRevision !== baseRevision) {
            outputBase = terminalPanesRef.current.find((pane) => pane.id === paneId);
          }
          const snapshot = await invoke<TerminalPaneSnapshot>(
            "read_terminal_output",
            {
              paneId,
              knownOutputRevision: requestedRevision,
              knownOutputCursor: outputBase?.outputCursor,
            },
          );
          // A restart or capability event can supersede an in-flight read.
          if (terminalOutputRevisionRef.current[paneId] === requestedRevision) {
            // A trailing read can run before React commits the previous one.
            outputBase = syncTerminalSnapshot(snapshot, outputBase);
            baseRevision = snapshot.outputRevision;
          }
        } while (terminalReadQueuedRef.current.delete(paneId) && document.visibilityState === "visible");
      } catch (error) {
        if (terminalPaneProcessIsMissing(error)) {
          dispatchWorkbench({
            type: "set-terminal-pane-status",
            paneId,
            status: "restored",
            event: "not running",
          });
        } else {
          notify("command-failed", "Terminal read failed", paneId);
        }
      } finally {
        terminalReadQueuedRef.current.delete(paneId);
        terminalReadInFlightRef.current.delete(paneId);
      }
    },
    [notify, syncTerminalSnapshot],
  );

  const writeTerminalInputToPane = useCallback(
    async (paneId: string, input: string) => {
      if (!paneId) {
        return;
      }
      if (!isTauriRuntime()) {
        const pane = workbench.terminalPanes.find((item) => item.id === paneId);
        dispatchWorkbench({
          type: "sync-terminal-pane-snapshot",
          paneId,
          event: "input queued",
          output: `${pane?.output ?? ""}${pane?.output ? "\n" : ""}${input}`,
          status: pane?.status ?? "running",
        });
        setTerminalOutput(
          (current) => `${current}${current ? "\n" : ""}${input}`,
        );
        return;
      }
      const queue = terminalInputQueueRef.current;
      const queued = queue.get(paneId);
      if (queued !== undefined) {
        queue.set(paneId, queued + input);
        return;
      }
      queue.set(paneId, "");
      try {
        for (let next = input; next; next = queue.get(paneId) ?? "") {
          queue.set(paneId, "");
          await invoke<TerminalPaneSnapshot>("write_terminal_input", {
            input: next,
            paneId,
          });
        }
        window.setTimeout(() => {
          void refreshTerminalPane(paneId);
        }, 200);
      } catch {
        notify("command-failed", "Terminal input failed", paneId);
      } finally {
        queue.delete(paneId);
      }
    },
    [
      notify,
      refreshTerminalPane,
      syncTerminalSnapshot,
      workbench.terminalPanes,
    ],
  );

  const writeTerminalInput = useCallback(
    async (input: string) => {
      const paneId = workbench.selectedTerminalPaneId;
      if (!paneId) {
        return;
      }
      await writeTerminalInputToPane(paneId, input);
    },
    [workbench.selectedTerminalPaneId, writeTerminalInputToPane],
  );

  const runProfile = useCallback(
    async (
      profileId = activeProfileId,
      commandOverride?: string,
      options?: { reveal?: boolean },
    ) => {
      const profile = getCommandProfile(commandProfiles, profileId);
      const process = terminalProcessForProfile(profile, commandOverride);
      const paneId = workbench.selectedTerminalPaneId || `pane-${Date.now()}`;
      const output = `Starting ${profile.displayName}: ${process.displayCommand}`;
      const started = await launchTerminalPane({
        commandOverride,
        paneId,
        profile,
        reveal: options?.reveal,
        startingOutput: output,
      });
      if (started) {
        window.setTimeout(() => {
          void refreshTerminalPane(paneId);
        }, 350);
      } else {
        notify("command-failed", "Terminal start failed", profile.displayName);
      }
    },
    [
      activeProfileId,
      commandProfiles,
      launchTerminalPane,
      notify,
      refreshTerminalPane,
      workbench.selectedTerminalPaneId,
    ],
  );

  const runCommandProfile = useCallback(
    (profileId: string, options?: { reveal?: boolean }) => {
      setActiveProfileId(profileId);
      const profile = getCommandProfile(commandProfiles, profileId);
      void launchTerminalPane({ profile, reveal: options?.reveal, select: true }).then(
        (started) => {
          if (!started) {
            notify(
              "command-failed",
              "Terminal start failed",
              profile.displayName,
            );
          }
        },
      );
    },
    [commandProfiles, launchTerminalPane, notify],
  );

  const launchCliPreset = useCallback(
    async (options?: { reveal?: boolean }) => {
      const preset = normalizeCliLaunchPreset(
        workbench.preferences.cliLaunchPreset,
        commandProfiles,
      );
      const launches = preset.entries.flatMap((entry) => {
        const profile = getCommandProfile(commandProfiles, entry.profileId);
        return Array.from({ length: entry.count }, () => profile);
      });
      if (
        launches.length === 0 ||
        launches.length > CLI_LAUNCH_PRESET_MAX_PANES ||
        isLaunchingCliPreset
      ) {
        return;
      }

      setIsLaunchingCliPreset(true);
      const paneIds: string[] = [];
      let failures = 0;
      try {
        for (const [index, profile] of launches.entries()) {
          const paneId = `pane-${Date.now()}-${index}`;
          paneIds.push(paneId);
          const started = await launchTerminalPane({
            paneId,
            profile,
            reveal: options?.reveal,
            startingOutput: "",
          });
          if (!started) {
            failures += 1;
          }
        }
      } finally {
        setIsLaunchingCliPreset(false);
      }

      const focusedPaneId =
        preset.focus === "last" ? paneIds[paneIds.length - 1] : paneIds[0];
      if (focusedPaneId) {
        dispatchWorkbench({
          type: "select-terminal-pane",
          paneId: focusedPaneId,
        });
      }
      notify(
        failures > 0 ? "command-failed" : "terminal",
        failures > 0 ? "Preset partially started" : "Preset started",
        failures > 0
          ? `${launches.length - failures}/${launches.length} panes running`
          : `${launches.length} pane${launches.length === 1 ? "" : "s"} running`,
      );
    },
    [
      commandProfiles,
      isLaunchingCliPreset,
      launchTerminalPane,
      notify,
      workbench.preferences.cliLaunchPreset,
    ],
  );

  const stopTerminalPane = useCallback(
    async (paneId: string) => {
      const pane = terminalPanesRef.current.find((item) => item.id === paneId);
      if (pane?.keepAlive) {
        dispatchWorkbench({
          type: "set-terminal-pane-keep-alive",
          paneId,
          keepAlive: {
            ...pane.keepAlive,
            phase: "stopped",
            stopOrigin: "user",
          },
        });
      }
      if (!isTauriRuntime()) {
        dispatchWorkbench({
          type: "set-terminal-pane-status",
          paneId,
          status: "failed",
          event: "killed",
        });
        return;
      }
      try {
        const snapshot = await invoke<TerminalPaneSnapshot>(
          "stop_terminal_pane",
          { paneId },
        );
        syncTerminalSnapshot(snapshot);
      } catch {
        notify("command-failed", "Terminal stop failed", paneId);
      }
    },
    [notify, syncTerminalSnapshot],
  );

  const closeTerminalPane = useCallback(async (paneId: string) => {
    if (isTauriRuntime()) {
      try {
        await invoke("close_terminal_pane", { paneId });
      } catch (error) {
        if (!terminalPaneProcessIsMissing(error)) {
          notify("command-failed", "Terminal close failed", paneId);
          return;
        }
      }
    }
    setTerminalSourceControlByPane((current) => {
      if (!(paneId in current)) {
        return current;
      }
      const next = { ...current };
      delete next[paneId];
      return next;
    });
    dispatchWorkbench({ type: "remove-terminal-pane", paneId });
  }, [notify]);

  const requestCloseTerminalPane = useCallback(
    async (paneId: string) => {
      const pane = workbench.terminalPanes.find((item) => item.id === paneId);
      if (!pane) {
        return;
      }
      if (pane.status === "running" || pane.status === "waiting") {
        if (isPlainShellTerminal(pane)) {
          if (!isTauriRuntime()) {
            await closeTerminalPane(paneId);
            return;
          }
          try {
            const hasForegroundJob = await invoke<boolean>(
              "terminal_pane_has_foreground_job",
              { paneId },
            );
            if (!hasForegroundJob) {
              await closeTerminalPane(paneId);
              return;
            }
          } catch (error) {
            if (terminalPaneProcessIsMissing(error)) {
              await closeTerminalPane(paneId);
              return;
            }
            // If activity cannot be determined, keep the protective confirmation.
          }
        }
        setTerminalTerminateCandidate(pane);
        return;
      }
      await closeTerminalPane(paneId);
    },
    [closeTerminalPane, workbench.terminalPanes],
  );

  const confirmTerminateTerminal = useCallback(() => {
    if (!terminalTerminateCandidate) {
      return;
    }
    const paneId = terminalTerminateCandidate.id;
    setTerminalTerminateCandidate(undefined);
    void closeTerminalPane(paneId);
  }, [closeTerminalPane, terminalTerminateCandidate]);

  const modelTerminalSessionIds = useMemo(
    () =>
      workbench.terminalPanes
        .filter(
          (pane) =>
            pane.id.startsWith("model:") &&
            (pane.status === "running" || pane.status === "waiting"),
        )
        .map((pane) => pane.id.slice("model:".length))
        .filter(Boolean),
    [workbench.terminalPanes],
  );

  const closeChatPane = useCallback(
    (candidate: {
      paneId: string;
      sessionId?: string;
      workspacePath?: string;
    }) => {
      // A running-chat confirmation can outlive navigation or replacement.
      // Close only its original pane, without switching the visible project.
      const target = resolveChatPaneClose(chatGrid, candidate);
      if (!target) return;
      const {
        projectKey: layoutProjectKey,
        nextPane,
        isActiveProject,
      } = target;
      if (candidate.sessionId) {
        closedChatPaneSessionsRef.current.add(candidate.sessionId);
      }
      if (isActiveProject && nextPane?.kind === "session") {
        suppressSessionAutoSelectRef.current = false;
        activeSessionIdRef.current = nextPane.sessionId;
        setActiveSessionId(nextPane.sessionId);
        setWorkspacePath(nextPane.workspacePath);
      } else if (isActiveProject && nextPane?.kind === "draft") {
        // Leaving a draft open after closing a session pane is still a split
        // exit — keep the draft visible rather than collapsing to empty home.
        suppressSessionAutoSelectRef.current = true;
        activeSessionIdRef.current = undefined;
        setActiveSessionId(undefined);
        setWorkspacePath(nextPane.workspacePath);
      } else if (isActiveProject) {
        suppressSessionAutoSelectRef.current = true;
        activeSessionIdRef.current = undefined;
        setActiveSessionId(undefined);
      }
      dispatchCompanion({ type: "forget-pane", paneId: candidate.paneId });
      setPaneLegacyPanelByPaneId((current) => {
        const next = { ...current };
        delete next[candidate.paneId];
        return next;
      });
      if (layoutProjectKey) {
        dispatchChatGrid({
          type: "close-pane",
          projectKey: layoutProjectKey,
          paneId: candidate.paneId,
        });
        if (isActiveProject && nextPane) {
          // Explicitly focus the remaining pane after close so the grid does
          // not briefly render with no focused slot and fall through to empty.
          dispatchChatGrid({
            type: "focus-pane",
            projectKey: layoutProjectKey,
            paneId: nextPane.paneId,
          });
        }
      }
    },
    [chatGrid],
  );

  const requestCloseChatPane = useCallback(
    (pane: {
      paneId: string;
      kind: string;
      sessionId?: string;
      workspacePath?: string;
    }) => {
      const sessionId = pane.kind === "session" ? pane.sessionId : undefined;
      const isSending = Boolean(
        sessionId && sendingSessionIdsRef.current.has(sessionId),
      );
      const modelTerminal = sessionId
        ? workbench.terminalPanes.find(
            (terminal) =>
              terminal.id === `model:${sessionId}` &&
              (terminal.status === "running" || terminal.status === "waiting"),
          )
        : undefined;
      const hasModelTerminal = Boolean(modelTerminal);
      if (!isSending && !hasModelTerminal) {
        closeChatPane({
          paneId: pane.paneId,
          sessionId,
          workspacePath: pane.workspacePath,
        });
        return;
      }
      const session = sessions.find((item) => item.id === sessionId);
      setChatCloseCandidate({
        paneId: pane.paneId,
        sessionId,
        workspacePath: pane.workspacePath,
        label: session?.title?.trim() || "This chat",
        isSending,
        hasModelTerminal,
      });
    },
    [closeChatPane, sessions, workbench.terminalPanes],
  );

  const confirmKeepRunningChatClose = useCallback(() => {
    if (!chatCloseCandidate) {
      return;
    }
    const candidate = chatCloseCandidate;
    setChatCloseCandidate(undefined);
    closeChatPane(candidate);
  }, [chatCloseCandidate, closeChatPane]);

  const confirmStopAndCloseChat = useCallback(() => {
    if (!chatCloseCandidate) {
      return;
    }
    const candidate = chatCloseCandidate;
    setChatCloseCandidate(undefined);
    if (candidate.sessionId && isTauriRuntime()) {
      if (candidate.isSending) {
        void invoke("stop_provider_chat", {
          sessionId: candidate.sessionId,
        }).catch(() => undefined);
      }
      if (candidate.hasModelTerminal) {
        const modelPaneId = `model:${candidate.sessionId}`;
        void invoke("stop_terminal_pane", { paneId: modelPaneId }).catch(
          () => undefined,
        );
        void invoke("close_terminal_pane", { paneId: modelPaneId }).catch(
          () => undefined,
        );
        dispatchWorkbench({
          type: "remove-terminal-pane",
          paneId: modelPaneId,
        });
      }
    }
    closeChatPane(candidate);
  }, [chatCloseCandidate, closeChatPane]);

  const restartTerminalPane = useCallback(
    async (paneId: string) => {
      const pane = terminalPanesRef.current.find((item) => item.id === paneId);
      if (pane?.keepAlive && pane.keepAlive.phase !== "relaunching") {
        dispatchWorkbench({
          type: "set-terminal-pane-keep-alive",
          paneId,
          keepAlive: {
            ...pane.keepAlive,
            phase: "relaunching",
            stopOrigin: undefined,
          },
        });
      }
      if (!isTauriRuntime()) {
        dispatchWorkbench({
          type: "set-terminal-pane-status",
          paneId,
          status: "running",
          event: "restarted",
        });
        return;
      }
      try {
        const snapshot = await invoke<TerminalPaneSnapshot>(
          "restart_terminal_pane",
          { paneId },
        );
        syncTerminalSnapshot(snapshot);
      } catch (error) {
        // Close may have completed while restart was in flight. Never relaunch
        // from the stale render that requested the restart.
        const pane = terminalPanesRef.current.find((item) => item.id === paneId);
        if (!pane || String(error).includes("terminal launch cancelled")) return;
        const profile = getCommandProfile(
          commandProfiles,
          pane.profileId || activeProfileId,
        );
        const process = terminalProcessForProfile(profile);
        const started = await launchTerminalPane({
          paneId,
          profile,
          startingOutput: `Reconnecting ${profile.displayName}: ${process.displayCommand}`,
          // Restart is in-place: the user is already looking at this pane
          // (companion or drawer). Revealing the workspace drawer is what
          // stacked a second Shell under the chat companion on "Start again".
          reveal: false,
        });
        if (!started) {
          dispatchWorkbench({
            type: "set-terminal-pane-status",
            paneId,
            status: "failed",
            event: "process failed to reconnect",
          });
          notify("command-failed", "Terminal restart failed", String(error));
        }
      }
    },
    [
      activeProfileId,
      commandProfiles,
      launchTerminalPane,
      notify,
      syncTerminalSnapshot,
      workbench.terminalPanes,
    ],
  );

  const {
    fixIdeTaskWithAi,
    sendTerminalErrorToChat,
    sendTerminalSelectionToChat,
    terminalAttachmentActions,
  } = useTerminalAttachmentController({
    activeDraftKey,
    activeSessionId,
    chatAttachments,
    dispatchWorkbench,
    notify,
    restartTerminalPane,
    runIdeTask,
    setChatAttachments,
    setChatDrafts,
    terminalPanesRef,
    workbench,
    workspaceName,
    workspaceActionRoot,
    workspacePath,
  });

  useChatKeepAliveSupervisor({
    dispatch: dispatchWorkbench,
    panes: workbench.terminalPanes,
    restart: restartTerminalPane,
  });

  const resizeTerminalPane = useCallback(
    async (paneId: string, cols: number, rows: number) => {
      if (!isTauriRuntime()) {
        return;
      }
      try {
        await invoke<TerminalPaneSnapshot>("resize_terminal_pane", {
          cols,
          paneId,
          rows,
        });
        void refreshTerminalPane(paneId);
      } catch {
        return false;
      }
      return true;
    },
    [refreshTerminalPane],
  );

  const setTerminalTemplate = useCallback(
    async (template: TerminalTemplate) => {
      dispatchWorkbench({ type: "set-terminal-template", template });
      const paneId = workbench.selectedTerminalPaneId;
      if (!isTauriRuntime() || !paneId) {
        return;
      }
      const size = terminalSizeForTemplate(template);
      try {
        const snapshot = await invoke<TerminalPaneSnapshot>(
          "resize_terminal_pane",
          { cols: size.cols, paneId, rows: size.rows },
        );
        syncTerminalSnapshot(snapshot);
      } catch {
        notify("command-failed", "Terminal resize failed", paneId);
      }
    },
    [notify, syncTerminalSnapshot, workbench.selectedTerminalPaneId],
  );

  const handleTerminalUtilityAction = useCallback(
    (action: string) => {
      if (action === "read-screen" && workbench.selectedTerminalPaneId) {
        void refreshTerminalPane(workbench.selectedTerminalPaneId);
        return;
      }
      notify("terminal", "Terminal action", action);
    },
    [notify, refreshTerminalPane, workbench.selectedTerminalPaneId],
  );

  const openBrowserPreviewExternal = useCallback(
    async (owner?: BrowserOwner) => {
      try {
        const url = normalizedPreviewUrl(
          owner ? previewForBrowser(owner).url : browserPreview.url,
        );
        if (isTauriRuntime()) {
          await openUrl(url);
        } else {
          window.open(url, "_blank", "noopener,noreferrer");
        }
        notify("terminal", "Opened in browser", url);
      } catch (error) {
        notify("command-failed", "Browser open failed", String(error));
      }
    },
    [notify, browserPreview.url, workbench.browserPreviewsBySession],
  );

  const sessionBrowserWorkspaceKey =
    activeSession?.workspacePath ?? activeWorkspaceRoot ?? workspacePath ?? "";
  const activeBrowserOwner = useMemo<BrowserOwner>(
    () => ({
      sessionId: sessionBrowserKey,
      workspaceKey: sessionBrowserWorkspaceKey,
      draftKey: activeDraftKey,
    }),
    [sessionBrowserKey, sessionBrowserWorkspaceKey, activeDraftKey],
  );
  const previewForBrowser = (owner: BrowserOwner) => ({
    ...(workbench.browserPreviewsBySession?.[owner.sessionId] ??
      EMPTY_BROWSER_PREVIEW),
    runtime: isTauriRuntime()
      ? appPreviewClient(owner.sessionId, owner.workspaceKey)
      : undefined,
  });
  const sendBrowserAction = (owner: BrowserOwner, action: WorkbenchAction) =>
    dispatchWorkbench({
      type: "browser-session",
      sessionId: owner.sessionId,
      action,
    });
  const handleBrowserDeviceChange = (
    mode: BrowserViewportMode,
    owner = activeBrowserOwner,
  ) =>
    void changeSessionBrowserViewport(
      owner.sessionId,
      mode,
      Boolean(previewForBrowser(owner).url),
      dispatchWorkbench,
      (error) =>
        notify("command-failed", "Viewport change failed", String(error)),
    );
  const browserNativeHost = isTauriRuntime();
  const [isFirstRunTourActive, setIsFirstRunTourActive] = useState(false);
  useEffect(() => {
    if (!configLoaded || activeSessionId) return;
    const mode =
      draftWorkspaceModes.current[activeDraftKey] ??
      workbench.preferences.defaultWorkspaceMode;
    draftWorkspaceModes.current[activeDraftKey] = mode;
    dispatchWorkbench({ type: "set-workbench-mode", mode });
    setChatDraftModels((current) =>
      current[activeDraftKey]
        ? current
        : {
            ...current,
            [activeDraftKey]:
              newChatDefaultSelection(config, workbench.preferences) ??
              selectedSessionModelFromConfig(config),
          },
    );
  }, [
    activeDraftKey,
    activeSessionId,
    config,
    configLoaded,
    workbench.preferences,
  ]);
  const checkReminders = useCheckReminders(
    workbench.preferences.checkReminders === true,
    sendingSessionIds,
    sessionEventsById,
  );
  const suggestionProviderId =
    chatDraftModels[activeDraftKey]?.providerId ?? config.selectedProviderId;
  const canShowModelDefaultSuggestion =
    activeDestination === "workspace" &&
    activeWorkspaceLayout === "thread" &&
    !activeSessionId &&
    !activeChatDraft.trim() &&
    activeChatAttachments.length === 0 &&
    sendingSessionIds.length === 0 &&
    !isStartingFirstTurn &&
    !isShellOptimizing &&
    !isFirstRunTourActive &&
    !isCommandPaletteOpen &&
    !quitConfirmation.requested &&
    !branchNameRequest &&
    !serverRunsWorkspace &&
    !workspaceRename.draft &&
    !projectRemoveCandidate &&
    !terminalTerminateCandidate &&
    !chatCloseCandidate;

  useEffect(() => {
    const candidate = modelStandardPrompt ?? pendingModelDefaultCandidate;
    if (!candidate) return;
    const provider = providersForConfig(config).find(
      (item) => item.id === candidate.providerId,
    );
    const model = provider?.models?.find(
      (item) => item.id === candidate.modelId,
    );
    const status = workbench.providerStatuses.find(
      (item) => item.id === candidate.providerId,
    );
    const available = Boolean(
      provider?.enabled &&
      model &&
      (!status || status.connectionStatus === "connected"),
    );
    const matchesContext = suggestionProviderId === candidate.providerId;
    const alreadyDefault =
      provider && providerDefaultModelId(provider) === candidate.modelId;
    if (modelStandardPrompt) {
      if (
        !modelDefaultSavingRef.current &&
        (!canShowModelDefaultSuggestion ||
          !matchesContext ||
          !available ||
          (alreadyDefault && !modelDefaultSaveError))
      ) {
        setModelStandardPrompt(undefined);
        setPendingModelDefaultCandidate(undefined);
        setModelDefaultSaveError(undefined);
      }
      return;
    }
    if (
      !canShowModelDefaultSuggestion ||
      !matchesContext ||
      !provider ||
      !model ||
      !available ||
      modelSuggestionShownRef.current
    )
      return;
    let timer: number;
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (document.hidden || !document.hasFocus()) return;
        // Menus/dialogs may be owned inside a child component rather than App.
        if (
          Array.from(
            document.querySelectorAll<HTMLElement>(
              '.gyro-composer-popover, dialog[open], [role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]',
            ),
          ).some(
            (node) =>
              node.getClientRects().length > 0 &&
              getComputedStyle(node).visibility !== "hidden",
          )
        )
          return;
        const now = Date.now();
        const evidence = modelDefaultSuggestionFor(
          modelSuggestionStateRef.current!,
          {
            providerId: provider.id,
            modelId: model.id,
            defaultModelId: providerDefaultModelId(provider),
            available,
            shownThisLaunch: modelSuggestionShownRef.current,
            now,
          },
        );
        if (!evidence) return;
        modelSuggestionShownRef.current = true;
        saveModelSuggestionState(
          markModelDefaultSuggestionShown(
            modelSuggestionStateRef.current!,
            now,
          ),
        );
        setModelDefaultSaveError(undefined);
        setModelStandardPrompt({
          ...evidence,
          providerId: provider.id,
          providerLabel: provider.displayName,
          modelLabel: model.displayName,
        });
      }, 8_000);
    };
    schedule();
    document.addEventListener("pointerdown", schedule, true);
    document.addEventListener("keydown", schedule, true);
    document.addEventListener("wheel", schedule, {
      capture: true,
      passive: true,
    });
    document.addEventListener("visibilitychange", schedule);
    window.addEventListener("focus", schedule);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointerdown", schedule, true);
      document.removeEventListener("keydown", schedule, true);
      document.removeEventListener("wheel", schedule, true);
      document.removeEventListener("visibilitychange", schedule);
      window.removeEventListener("focus", schedule);
    };
  }, [
    canShowModelDefaultSuggestion,
    config,
    modelDefaultSaveError,
    modelStandardPrompt,
    pendingModelDefaultCandidate,
    saveModelSuggestionState,
    suggestionProviderId,
    workbench.providerStatuses,
    isModelDefaultSaving,
  ]);

  // The tour waits for an idle workspace: never over a draft the user is
  // writing, a turn that is starting, or another dialog or suggestion.
  const firstRunTourPaused =
    Boolean(activeChatDraft.trim()) ||
    activeChatAttachments.length > 0 ||
    sendingSessionIds.length > 0 ||
    isStartingFirstTurn ||
    Boolean(modelStandardPrompt) ||
    quitConfirmation.requested ||
    isCommandPaletteOpen ||
    Boolean(branchNameRequest) ||
    Boolean(serverRunsWorkspace) ||
    Boolean(workspaceRename.draft) ||
    Boolean(projectRemoveCandidate) ||
    Boolean(terminalTerminateCandidate) ||
    Boolean(chatCloseCandidate);

  const browserOverlayOccluded =
    isFirstRunTourActive ||
    quitConfirmation.requested ||
    isCommandPaletteOpen ||
    Boolean(branchNameRequest) ||
    Boolean(serverRunsWorkspace) ||
    Boolean(workspaceRename.draft) ||
    Boolean(projectRemoveCandidate) ||
    Boolean(terminalTerminateCandidate) ||
    Boolean(chatCloseCandidate);

  const ensureSessionBrowser = useCallback(
    async (
      url: string,
      bounds?: {
        x: number;
        y: number;
        width: number;
        height: number;
      } | null,
      owner: BrowserOwner = activeBrowserOwner,
    ) => {
      if (!isTauriRuntime()) {
        return false;
      }
      sendBrowserAction(owner, {
        type: "browser-status",
        status: "loading",
        message: "Loading…",
        nativeHost: true,
      });
      const preview = previewForBrowser(owner);
      return sessionBrowserNative.replace(
        owner.sessionId,
        async () => {
          const opened = await invoke<SessionBrowserSnapshot>(
            "session_browser_open",
            {
              request: {
                sessionId: owner.sessionId,
                workspaceKey: owner.workspaceKey,
                url: normalizedPreviewUrl(url),
                bounds: bounds ?? undefined,
                visible: bounds != null,
              },
            },
          );
          if (preview.deviceOverride && opened.viewport.mode === "auto") {
            await invoke("session_browser_set_viewport", {
              sessionId: owner.sessionId,
              request: {
                mode: preview.viewport?.mode ?? preview.device,
                width:
                  preview.viewport?.device === "responsive"
                    ? undefined
                    : preview.viewport?.width,
                height:
                  preview.viewport?.device === "responsive"
                    ? undefined
                    : preview.viewport?.height,
              },
            });
          }
          const snapshot = await invoke<SessionBrowserSnapshot | null>(
            "session_browser_snapshot",
            { sessionId: owner.sessionId },
          );
          if (!snapshot)
            throw new Error(
              "The browser closed before its open request completed",
            );
          return snapshot;
        },
        (snapshot) => {
          sendBrowserAction(owner, {
            type: "browser-native-state",
            ...snapshot,
          });
        },
        (error) => {
          notify("command-failed", "Browser open failed", String(error));
          sendBrowserAction(owner, {
            type: "browser-status",
            status: "verification-failed",
            message:
              "Gyro could not open the native browser. Retry or open it externally.",
            nativeHost: true,
          });
        },
      );
    },
    [activeBrowserOwner, notify, workbench.browserPreviewsBySession],
  );

  const [updateBrowserHostVisibility] = useState(() =>
    createBrowserHostVisibility((command, args) => invoke(command, args)),
  );
  const handleBrowserHostBoundsChange = useCallback(
    (
      bounds: { x: number; y: number; width: number; height: number } | null,
      owner: BrowserOwner = activeBrowserOwner,
    ) => {
      if (!isTauriRuntime()) return;
      return updateBrowserHostVisibility(
        owner.sessionId,
        browserOverlayOccluded ? null : bounds,
      );
    },
    [browserOverlayOccluded, activeBrowserOwner, updateBrowserHostVisibility],
  );

  const handleBrowserNavigate = useCallback(
    (url: string, owner: BrowserOwner = activeBrowserOwner) => {
      try {
        const next = normalizedPreviewUrl(url);
        sendBrowserAction(owner, { type: "browser-navigate", url: next });
        void ensureSessionBrowser(next, undefined, owner);
      } catch (error) {
        notify("command-failed", "Browser address is not valid", String(error));
      }
    },
    [ensureSessionBrowser, notify, activeBrowserOwner],
  );

  const handleBrowserBack = useCallback(
    (owner: BrowserOwner = activeBrowserOwner) => {
      sendBrowserAction(owner, { type: "browser-back" });
      if (isTauriRuntime()) {
        void sessionBrowserNative.run(
          owner.sessionId,
          () =>
            invoke("session_browser_history", {
              sessionId: owner.sessionId,
              direction: "back",
            }),
          () => {},
          (error) => {
            notify("command-failed", "Browser back failed", String(error));
            sendBrowserAction(owner, {
              type: "browser-status",
              status: "verification-failed",
              message: String(error),
            });
          },
        );
      }
    },
    [notify, activeBrowserOwner],
  );

  const handleBrowserForward = useCallback(
    (owner: BrowserOwner = activeBrowserOwner) => {
      sendBrowserAction(owner, { type: "browser-forward" });
      if (isTauriRuntime()) {
        void sessionBrowserNative.run(
          owner.sessionId,
          () =>
            invoke("session_browser_history", {
              sessionId: owner.sessionId,
              direction: "forward",
            }),
          () => {},
          (error) => {
            notify("command-failed", "Browser forward failed", String(error));
            sendBrowserAction(owner, {
              type: "browser-status",
              status: "verification-failed",
              message: String(error),
            });
          },
        );
      }
    },
    [notify, activeBrowserOwner],
  );

  const handleBrowserReload = useCallback(
    (owner: BrowserOwner = activeBrowserOwner) => {
      sendBrowserAction(owner, { type: "browser-reload" });
      if (isTauriRuntime()) {
        void sessionBrowserNative.run(
          owner.sessionId,
          () =>
            invoke("session_browser_reload", {
              sessionId: owner.sessionId,
            }),
          () => {},
          (error) => {
            notify("command-failed", "Browser reload failed", String(error));
            sendBrowserAction(owner, {
              type: "browser-status",
              status: "verification-failed",
              message: String(error),
            });
          },
        );
      }
    },
    [notify, activeBrowserOwner],
  );

  const toggleBrowserPanel = useCallback(() => {
    dispatchWorkbench({ type: "set-chat-panel" });
    dispatchCompanion({
      type: "open-tab",
      tab: "browser",
      paneId: SOLO_CHAT_PANE_ID,
    });
  }, []);

  useSessionBrowserEvents(dispatchWorkbench);

  useEffect(() => {
    if (!isTauriRuntime() || !browserOverlayOccluded) return;
    void updateBrowserHostVisibility(sessionBrowserKey, null);
  }, [browserOverlayOccluded, sessionBrowserKey, updateBrowserHostVisibility]);

  const attachBrowserCaptureToChat = useCallback(
    async (capture: BrowserPreviewCapture, owner: BrowserOwner) => {
      if (!isTauriRuntime() || !capture.path) {
        return;
      }
      try {
        const attachment = await invoke<ChatAttachment>(
          "prepare_chat_attachment",
          {
            request: {
              sessionId:
                owner.sessionId === "workbench" ||
                owner.sessionId.startsWith("workbench:")
                  ? NEW_CHAT_DRAFT_KEY
                  : owner.sessionId,
              path: capture.path,
              workspacePath: owner.workspaceKey || undefined,
              kind: "image",
              name: capture.filename || "browser-capture.png",
            },
          },
        );
        setChatAttachments((current) => {
          const existing = current[owner.draftKey] ?? [];
          const imageCount = existing.filter(
            (item) => item.kind === "image",
          ).length;
          if (imageCount >= 4) {
            return current;
          }
          // Avoid stacking identical captures if the user hammers the camera.
          if (
            existing.some(
              (item) =>
                item.path === capture.path || item.path === attachment.path,
            )
          ) {
            return current;
          }
          return {
            ...current,
            [owner.draftKey]: [
              ...existing,
              {
                ...attachment,
                previewUrl: capture.src ?? convertFileSrc(attachment.path),
              },
            ],
          };
        });
      } catch {
        // Capture view still works without composer attachment.
      }
    },
    [],
  );
  const annotationContextRef = useRef({ activeDraftKey, activeSessionId, chatDraftModels,
    sessionContextEventsById, sessionEventsById, pendingNewChatPlan, pendingNewChatGoal });
  annotationContextRef.current = { activeDraftKey, activeSessionId, chatDraftModels,
    sessionContextEventsById, sessionEventsById, pendingNewChatPlan, pendingNewChatGoal };
  const captureBrowserPreview = useCallback(
    async (
      action: BrowserScreenshotAction = "capture",
      feedback?: BrowserFeedback,
      owner: BrowserOwner = activeBrowserOwner,
    ) => {
      const preview = previewForBrowser(owner);
      if (action.startsWith("annotate-")) {
        const result = action === "annotate-native-send"
          ? await prepareNativeAppAnnotation(preview.runtime, owner, feedback)
          : await requestBrowserAnnotation({
            action, feedback, capture: preview.latestCapture, sessionId: owner.sessionId,
          });
        if (action === "annotate-send" || action === "annotate-native-send") {
          if (result.error || !result.message || !result.attachments) return result;
          const current = annotationContextRef.current;
          const isDraft = owner.sessionId === "workbench" || owner.sessionId.startsWith("workbench:");
          if (isDraft && (current.activeDraftKey !== owner.draftKey || current.activeSessionId))
            return { error: "Return to the originating draft to send this annotation." };
          const context = isDraft
            ? { plan: current.pendingNewChatPlan, goal: current.pendingNewChatGoal }
            : deriveSessionContext(current.sessionContextEventsById[owner.sessionId] ?? [], current.sessionEventsById[owner.sessionId] ?? []);
          return await new Promise<{sent?:boolean;error?:string}>((resolve) => {
            void sendDraftRef.current(result.message, {
              sessionId: isDraft ? undefined : owner.sessionId,
              workspacePath: owner.workspaceKey,
              draftModeKey: owner.draftKey,
              mode: chatDraftModesRef.current[owner.draftKey] ?? "normal",
              consumeDraftMode: false,
              sessionModel: current.chatDraftModels[owner.draftKey],
              attachments: result.attachments,
              plan: context.plan,
              goal: context.goal,
              preserveDraft: true,
              onAccepted: () => resolve({sent:true}),
            }).then(outcome => resolve(
              outcome.persisted || chatSendAccepted(outcome) ? {sent:true} :
                {error:"The message was not sent. Check the chat's model and connection, then try again."},
            )).catch(error => resolve({error:String(error)}));
          });
        }
        const added = result.attachments ?? (result.attachment ? [result.attachment] : []);
        if (added.length) {
          setChatAttachments((current) => ({
            ...current,
            [owner.draftKey]: [...(current[owner.draftKey] ?? []), ...added],
          }));
        }
        if (result.note) {
          setChatDrafts((current) => ({
            ...current,
            [owner.draftKey]: appendFeedback(current[owner.draftKey], result.note!),
          }));
        }
        if (result.fallback) {
          notify("terminal", "Annotation added as text", "The attachment could not be saved; the element details are in your draft.");
        }
        return result;
      }
      if (action === "feedback") {
        const draft = browserFeedbackDraft({
          capture: preview.latestCapture,
          feedback,
          attachments: chatAttachments[owner.draftKey] ?? [],
          fallbackUrl: preview.url,
        });
        if (!draft.ok) {
          notify("command-failed", "Browser feedback unavailable", draft.error);
          return false;
        }
        setChatDrafts((current) => ({
          ...current,
          [owner.draftKey]: appendFeedback(current[owner.draftKey], draft.note),
        }));
        return true;
      }
      if (action === "reveal") {
        const error = await revealBrowserCapture(preview.latestCapture?.path);
        if (error) notify("command-failed", "Could not reveal screenshot", error);
        return undefined;
      }
      sendBrowserAction(owner, { type: "browser-capture-start" });
      let attachment: Promise<void> | undefined;
      await sessionBrowserNative.run(
        owner.sessionId,
        () =>
          captureChatBrowserPage({
            sessionId: owner.sessionId,
            nativeHost: preview.nativeHost === true,
            device: preview.device,
            url: preview.url,
          }),
        (captureWithSrc) => {
          sendBrowserAction(owner, {
            type: "browser-capture-success",
            capture: captureWithSrc,
          });
          attachment = attachBrowserCaptureToChat(captureWithSrc, owner);
        },
        (error) => {
          const message = String(error);
          sendBrowserAction(owner, {
            type: "browser-capture-failure",
            error: message,
          });
          notify("command-failed", "Screenshot failed", message);
        },
      );
      await attachment;
      return undefined;
    },
    [
      activeBrowserOwner,
      attachBrowserCaptureToChat,
      chatAttachments,
      notify,
      workbench.browserPreviewsBySession,
    ],
  );
  useEffect(() => {
    if (browserPreview.status !== "loading") return;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 4_000);
    let disposed = false;
    const url = normalizedPreviewUrl(browserPreview.url);

    // Native button handlers already issue navigation/history/reload commands.
    // Reopening here would turn a history step into a second navigation.
    if (isTauriRuntime() && browserNativeHost) {
      if (!browserPreview.nativeHost) void ensureSessionBrowser(url);
      return () => {
        disposed = true;
        window.clearTimeout(timeout);
        controller.abort();
      };
    }

    const verification = isTauriRuntime()
      ? invoke<BrowserPreviewCheck>("check_browser_preview", {
          request: { url },
        })
      : fetch(url, {
          cache: "no-store",
          method: "GET",
          mode: "no-cors",
          signal: controller.signal,
        }).then(
          () =>
            ({
              reachable: true,
              message: browserLiveStatusMessage(url, 0),
              diagnostics: [],
              diagnosticsSupported: false,
              diagnosticsCaptured: false,
            }) satisfies BrowserPreviewCheck,
        );

    void verification
      .then((result) => {
        if (disposed) return;
        const issueCount = result.diagnostics.length;
        const status = !result.reachable
          ? "verification-failed"
          : issueCount > 0
            ? "console-error"
            : "ready";
        const message = !result.reachable
          ? browserUnreachableMessage(result.message)
          : browserLiveStatusMessage(url, issueCount);
        dispatchActiveBrowser({
          type: "browser-status",
          status,
          message,
          consoleErrors: issueCount,
          diagnostics: result.diagnostics,
          diagnosticsSupported: result.diagnosticsSupported,
          diagnosticsCaptured: result.diagnosticsCaptured,
        });
      })
      .catch((error) => {
        if (disposed) return;
        const reason =
          error instanceof DOMException && error.name === "AbortError"
            ? "connection timed out"
            : "connection refused or offline";
        dispatchActiveBrowser({
          type: "browser-status",
          status: "verification-failed",
          message: `Unreachable · ${reason}`,
        });
      })
      .finally(() => window.clearTimeout(timeout));

    return () => {
      disposed = true;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [
    browserNativeHost,
    ensureSessionBrowser,
    browserPreview.status,
    browserPreview.url,
    browserPreview.nativeHost,
  ]);

  useEffect(() => {
    const realTasks = workbench.tasks.filter((task) => task.sessionId);
    if (!realTasks.length) return;
    const metadata = loadChatTaskMetadata();
    for (const task of realTasks) metadata[task.sessionId!] = task;
    safeSetLocalStorage(CHAT_TASK_METADATA_KEY, JSON.stringify(metadata));
  }, [workbench.tasks]);
  const createAutomation = useCallback(
    async (details: {
      workspacePath?: string;
      providerId?: string;
      modelId?: string;
      workspaceMode?: "local" | "worktree";
      title: string;
      prompt: string;
      schedule: Automation["schedule"];
      calendar?: import("@gyro-dev/ui").CalendarSchedule;
      stopCondition?: string;
    }): Promise<boolean> => {
      const root =
        details.workspacePath?.trim() ||
        workspaceRootForPath(workspaceRoots, selectedFile);
      if (!root) {
        notify(
          "command-failed",
          "Choose a workspace first",
          "Automations need a concrete local folder before they can run",
        );
        return false;
      }
      const providerConfigs = providersForConfig(config);
      const provider = details.providerId
        ? providerConfigs.find(
            (item) => item.id === details.providerId && item.enabled,
          )
        : (providerConfigs.find(
            (item) => item.id === config.selectedProviderId && item.enabled,
          ) ?? providerConfigs.find((item) => item.enabled));
      if (!provider || !isProviderExecutable(provider.id)) {
        notify(
          "provider",
          "Connect a provider first",
          "Automations run through a connected executable provider",
        );
        return false;
      }
      const providerHealth = workbench.providerStatuses.find(
        (status) => status.id === provider.id,
      );
      const providerReady = isProviderRuntimeUsable(provider, providerHealth);
      if (!providerReady) {
        notify(
          "provider",
          `${provider.displayName} is not connected`,
          "Connect the provider before scheduling unattended work",
        );
        return false;
      }
      if (
        details.modelId &&
        !provider.models.some((model) => model.id === details.modelId)
      )
        throw new Error("Choose an available model");
      const draft = createAutomationDraft(
        details.workspaceMode ?? workbench.workspaceMode,
        root,
        {
          ...provider,
          selectedModelId: details.modelId ?? provider.selectedModelId,
        },
        details,
      );

      if (isTauriRuntime()) {
        try {
          const automation = await invoke<Automation>("create_automation", {
            draft,
          });
          dispatchWorkbench({ type: "upsert-automation", automation });
          notify("terminal", "Automation created", automation.title);
          return true;
        } catch (error) {
          notify("command-failed", "Automation create failed", String(error));
          throw error;
        }
      }

      const automation = createPreviewAutomation(draft);
      dispatchWorkbench({ type: "create-automation", automation });
      notify("terminal", "Automation created", automation.title);
      return true;
    },
    [
      config,
      notify,
      selectedFile,
      workbench.providerStatuses,
      workbench.workspaceMode,
      workspaceRoots,
    ],
  );

  const runAutomation = useCallback(
    async (automationId: string) => {
      const automation = workbench.automations.find(
        (item) => item.id === automationId,
      );
      if (!automation) {
        notify("command-failed", "Automation not found", automationId);
        return;
      }
      if (isTauriRuntime()) {
        try {
          const updated = await invoke<Automation>("run_automation", {
            automationId,
          });
          dispatchWorkbench({ type: "upsert-automation", automation: updated });
          notify("terminal", "Automation queued", updated.title);
        } catch {
          notify(
            "command-failed",
            "Automation run failed",
            automation?.title ?? automationId,
          );
        }
        return;
      }

      dispatchWorkbench({
        type: "run-automation",
        automationId,
        summary: "Preview automation completed",
      });
      notify("terminal", "Automation completed", automation.title);
    },
    [notify, workbench.automations],
  );

  const toggleAutomation = useCallback(
    async (automationId: string) => {
      const automation = workbench.automations.find(
        (item) => item.id === automationId,
      );
      const status =
        automation?.status === "paused" || automation?.status === "completed"
          ? "current"
          : "paused";

      if (isTauriRuntime()) {
        try {
          const updated = await invoke<Automation>("set_automation_status", {
            automationId,
            status,
          });
          dispatchWorkbench({ type: "upsert-automation", automation: updated });
          notify(
            "terminal",
            status === "paused"
              ? "Automation paused"
              : automation?.status === "completed"
                ? "Automation reactivated"
                : "Automation resumed",
            updated.title,
          );
        } catch (error) {
          notify("command-failed", "Automation status failed", String(error));
        }
        return;
      }

      dispatchWorkbench({
        type: "set-automation-status",
        automationId,
        status,
      });
      notify(
        "terminal",
        status === "paused"
          ? "Automation paused"
          : automation?.status === "completed"
            ? "Automation reactivated"
            : "Automation resumed",
        automation?.title ?? automationId,
      );
    },
    [notify, workbench.automations],
  );

  const archiveAutomation = useCallback(
    async (automationId: string) => {
      const automation = workbench.automations.find(
        (item) => item.id === automationId,
      );

      if (isTauriRuntime()) {
        try {
          const updated = await invoke<Automation>("triage_automation", {
            automationId,
            triageState: "archived",
          });
          dispatchWorkbench({ type: "upsert-automation", automation: updated });
          notify("terminal", "Automation result archived", updated.title);
        } catch {
          notify(
            "command-failed",
            "Automation archive failed",
            automation?.title ?? automationId,
          );
        }
        return;
      }

      dispatchWorkbench({
        type: "triage-automation",
        automationId,
        triageState: "archived",
      });
      notify(
        "terminal",
        "Automation result archived",
        automation?.title ?? automationId,
      );
    },
    [notify, workbench.automations],
  );

  const handleConfigChange = useCallback(
    (nextConfig: GyroConfig) => {
      void persistConfig(nextConfig);
    },
    [persistConfig],
  );

  const toggleProvider = useCallback(
    (providerId: string) => {
      if (!isProviderId(providerId)) {
        return;
      }
      const provider = providersForConfig(config).find(
        (item) => item.id === providerId,
      );
      if (provider?.authStatus === "connected") {
        setProviderAuthStatus(providerId, "not-connected");
        notify(
          "provider",
          provider.authMode === "cli"
            ? "Provider disabled in Gyro"
            : "Provider disconnected",
          provider.authMode === "cli"
            ? `${provider.displayName} was disabled in Gyro. This does not log out of the provider CLI.`
            : provider.displayName,
        );
        return;
      }
      connectProvider(providerId);
    },
    [config, connectProvider, notify, setProviderAuthStatus],
  );

  /**
   * Repair a provider Gyro still counts as connected but whose credential the
   * provider itself rejected. Distinct from the connect toggle, which reads a
   * connected provider as a request to disable it.
   */
  const signInProvider = useCallback(
    (providerId: string) => {
      if (!isProviderId(providerId)) {
        return;
      }
      void connectProvider(providerId, { forceLogin: true });
    },
    [connectProvider],
  );

  const installProvider = useCallback(
    async (providerId: string) => {
      if (!isProviderId(providerId)) {
        return { installed: false, message: "Unknown provider." };
      }
      try {
        const outcome = await invoke<{
          installed: boolean;
          output: string;
          health?: ProviderHealthCheck | null;
        }>("install_provider_cli", { providerId, confirm: true });
        recordProviderHealthOutput(
          providerId,
          outcome.output,
          outcome.health ?? undefined,
        );
        if (outcome.installed) {
          signInProvider(providerId);
        }
        const tail = outcome.output.trim().split("\n").slice(-2).join(" ");
        return {
          installed: outcome.installed,
          message: outcome.installed
            ? ""
            : tail || "The installer finished without a working binary.",
        };
      } catch (error) {
        return {
          installed: false,
          message: error instanceof Error ? error.message : String(error),
        };
      }
    },
    [recordProviderHealthOutput, signInProvider],
  );

  const testProvider = useCallback(
    async (providerId: string) => {
      if (providerId === "ollama") {
        // The readiness probe alone does not update the model picker. Reuse
        // connection discovery so newly pulled models are immediately usable.
        await connectProvider("ollama");
        return;
      }
      const provider = providersForConfig(config).find(
        (item) => item.id === providerId,
      );
      dispatchWorkbench({
        type: "set-provider-status",
        providerId,
        status: "checking",
      });
      notify(
        "provider",
        "Testing provider",
        provider?.displayName ?? providerId,
      );

      // A desktop probe failure is meaningful. Falling back to the preview
      // fixture here used to turn a failed native request into a fabricated
      // "authenticated" result, which could make an unavailable provider look
      // ready and send the next turn into the same failure. Preview still uses
      // the fixture; the desktop always reports the actual probe outcome.
      let check: ProviderHealthCheck | undefined;
      let output: string;
      if (isProviderId(providerId) && isTauriRuntime()) {
        try {
          check = await invoke<ProviderHealthCheck>("check_provider_health", {
            // "Test provider" means now, not a cached answer.
            request: providerHealthRequest(provider, providerId, {
              force: true,
            }),
          });
          output = check.output;
        } catch (error) {
          output = `Provider health check unavailable: ${String(error)}`;
        }
      } else {
        output = createProviderHealthOutput(providerId, provider);
      }
      const result = isProviderId(providerId)
        ? recordProviderHealthOutput(providerId, output, check)
        : parseProviderHealthOutput(providerId, output);

      if (!isProviderId(providerId)) {
        dispatchWorkbench({
          type: "record-provider-health",
          providerId,
          status: result.connectionStatus,
          summary: result.healthSummary ?? "Health check complete.",
          details: result.healthDetails,
          output,
        });
      }
      notify(
        result.connectionStatus === "connected" ? "provider" : "command-failed",
        result.connectionStatus === "connected"
          ? providerId === "openai"
            ? "Codex sign-in verified"
            : "Provider ready"
          : "Provider needs setup",
        result.healthSummary ?? providerId,
      );
    },
    [config, connectProvider, notify, recordProviderHealthOutput],
  );
  const providerApiKeyProps = useProviderApiKeys(
    config,
    isTauriRuntime(),
    notify,
    testProvider,
    persistConfig, // lets the hook add or remove a custom provider
  );

  const runCommandPaletteCommand = useCallback(
    (commandId: string) => {
      dispatchWorkbench({ type: "record-command", commandId });
      switch (commandId) {
        case "new-chat":
          startNewChat();
          break;
        case "open-workspace":
          void openWorkspace();
          break;
        case "add-workspace-folder":
          void addWorkspaceFolder();
          break;
        case "open-workspace-file":
          void openWorkspaceConfiguration();
          break;
        case "save-workspace-file":
          void saveWorkspaceConfiguration();
          break;
        case "toggle-workspace-trust": {
          if (!workspaceActionRoot) break;
          const decision = workspaceTrusted ? "restricted" : "trusted";
          dispatchWorkbench({
            type: "set-workspace-trust",
            path: workspaceActionRoot,
            decision,
          });
          notify(
            decision === "trusted" ? "terminal" : "approval",
            decision === "trusted"
              ? "Workspace trusted"
              : "Restricted Mode enabled",
            workspaceName(workspaceActionRoot),
          );
          if (decision === "trusted") refreshIdeServices(workspaceActionRoot);
          break;
        }
        case "new-terminal":
          addTerminalPane();
          break;
        case "run-codex":
          runCommandProfile("codex");
          dispatchWorkbench({
            type: "select-workspace-layout",
            layout: "terminal-grid",
          });
          break;
        case "server-runs":
          if (import.meta.env.DEV && isTauriRuntime() && workspaceActionRoot && workspaceTrusted) {
            setServerRunsWorkspace(workspaceActionRoot);
          }
          break;
        case "run-claude":
          runCommandProfile("claude");
          dispatchWorkbench({
            type: "select-workspace-layout",
            layout: "terminal-grid",
          });
          break;
        case "run-tests":
          runProfile("shell", "pnpm check");
          dispatchWorkbench({
            type: "select-workspace-layout",
            layout: "terminal-grid",
          });
          break;
        case "split-terminal":
          splitTerminalPane(2);
          break;
        case "search-files":
          dispatchWorkbench({
            type: "select-workspace-layout",
            layout: "code",
          });
          dispatchWorkbench({ type: "ide-select-view", view: "search" });
          notify("terminal", "Search ready", "Workspace file tree focused");
          break;
        case "view-explorer":
          dispatchWorkbench({ type: "ide-select-view", view: "explorer" });
          break;
        case "view-source-control":
          dispatchWorkbench({
            type: "ide-select-view",
            view: "source-control",
          });
          break;
        case "view-run-test":
          dispatchWorkbench({ type: "ide-select-view", view: "run-test" });
          break;
        case "view-ai":
          dispatchWorkbench({ type: "ide-select-view", view: "ai" });
          break;
        case "show-problems":
          dispatchWorkbench({ type: "open-tool-panel", tab: "problems" });
          break;
        case "show-output":
          dispatchWorkbench({ type: "open-tool-panel", tab: "output" });
          break;
        case "open-browser-preview":
          if (browserPreview.url.trim()) {
            handleBrowserNavigate(browserPreview.url);
          }
          break;
        case "show-diffs":
          dispatchWorkbench({
            type: "open-tool-panel",
            tab: "diff",
          });
          break;
        case "open-settings":
          dispatchWorkbench({
            type: "select-destination",
            destination: "settings",
          });
          break;
        case "configure-cli-launcher":
          dispatchWorkbench({
            type: "set-settings-section",
            section: "cli-profiles",
          });
          dispatchWorkbench({
            type: "select-destination",
            destination: "settings",
          });
          break;
        case "toggle-theme":
          dispatchWorkbench({
            type: "set-theme",
            theme: resolvedTheme === "dark" ? "light" : "dark",
          });
          break;
        case "open-automations":
          dispatchWorkbench({
            type: "select-destination",
            destination: "automations",
          });
          break;
        case "create-automation":
          setAutomationCreateRequestToken((current) => current + 1);
          dispatchWorkbench({
            type: "select-destination",
            destination: "automations",
          });
          break;
        case "run-automation":
          if (workbench.selectedAutomationId) {
            void runAutomation(workbench.selectedAutomationId);
          }
          break;
        case "editor.action.quickOutline":
          // After the palette that ran this command has closed.
          window.setTimeout(() => openGlobalSearch("files", "@"), 0);
          break;
        default:
          runEditorCommandLater(commandId, () =>
            notify("command-failed", "No editor to run this in", "Open a file in the editor first."),
          );
      }
    },
    [
      openGlobalSearch,
      addTerminalPane,
      addWorkspaceFolder,
      handleBrowserNavigate,
      notify,
      openWorkspace,
      openWorkspaceConfiguration,
      refreshIdeServices,
      runAutomation,
      runCommandProfile,
      runProfile,
      saveWorkspaceConfiguration,
      splitTerminalPane,
      startNewChat,
      browserPreview.url,
      resolvedTheme,
      workbench.selectedAutomationId,
      workbench.selectedTaskId,
      workspaceActionRoot,
      workspaceTrusted,
    ],
  );

  useJourneyShell({
    warmCommand: "warm_desktop_shell",
    isShellOptimizing,
    setIsShellOptimizing,
    refreshConfig,
    refreshSessions,
    refreshAutomations,
    notify,
    openWorkspaceFolder,
  });

  useModelCatalog(isShellOptimizing, setConfig, withCouncilConfig, notify);

  useEffect(() => {
    if (!isTauriRuntime() || isShellOptimizing) return;
    const providers = providersForConfig(config).filter(
      (provider) => provider.enabled && isProviderExecutable(provider.id),
    );
    if (providers.length === 0) return;
    let cancelled = false;
    void Promise.all(
      providers.map(async (provider) => {
        const check = await invoke<ProviderHealthCheck>(
          "check_provider_health",
          { request: providerHealthRequest(provider, provider.id) },
        );
        if (!cancelled) {
          recordProviderHealthOutput(provider.id, check.output, check);
        }
      }),
    ).catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // Keyed on what a probe reads rather than on the provider array identity: a
    // config write that leaves readiness alone — the background Ollama model
    // discovery, a preference change — must not restart the sweep and re-spawn
    // every provider CLI behind it.
  }, [
    providerProbeKeyFor(config.modelProviders),
    isShellOptimizing,
    recordProviderHealthOutput,
  ]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    const created = listen<TerminalPaneSnapshot>("gyro://shared-terminal-created", ({payload}) => {
      if (disposed) return;
      dispatchWorkbench({type: "upsert-restored-terminal-pane",
        pane: terminalPaneFromSnapshot(payload, initialTerminalRestoreModeRef.current)});
      syncTerminalSnapshot(payload);
    });
    const closed = listen<string>("gyro://shared-terminal-closed", ({payload}) => {
      if (!disposed) dispatchWorkbench({type: "remove-terminal-pane", paneId: payload});
    });
    return () => {
      disposed = true;
      for (const subscription of [created, closed]) void subscription.then(stop => stop()).catch(() => {});
    };
  }, [syncTerminalSnapshot]);

  useEffect(() => {
    if (!isTauriRuntime()) {
      return;
    }
    let cancelled = false;
    void invoke<TerminalPaneSnapshot[]>("restore_terminal_panes")
      .then((snapshots) => {
        if (cancelled) {
          return;
        }
        const livePaneIds = new Set(
          snapshots
            .filter((snapshot) => snapshot.status === "running")
            .map((snapshot) => snapshot.paneId),
        );
        for (const pane of terminalPanesRef.current) {
          if (
            (pane.status === "running" || pane.status === "waiting") &&
            !livePaneIds.has(pane.id)
          ) {
            dispatchWorkbench({
              type: "set-terminal-pane-status",
              paneId: pane.id,
              status: "restored",
              event: "restored snapshot; restart to reconnect",
            });
          }
        }
        for (const snapshot of snapshots) {
          dispatchWorkbench({
            type: "upsert-restored-terminal-pane",
            pane: terminalPaneFromSnapshot(
              snapshot,
              initialTerminalRestoreModeRef.current,
            ),
          });
          syncTerminalSnapshot(snapshot);
        }
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, [syncTerminalSnapshot]);

  useEffect(() => {
    pendingWorkbenchPersistRef.current = persistableWorkbench;
    if (
      workbenchPersistTimerRef.current !== undefined ||
      workbenchPersistIdleRef.current !== undefined
    ) {
      return;
    }
    workbenchPersistTimerRef.current = window.setTimeout(() => {
      workbenchPersistTimerRef.current = undefined;
      schedulePersistedWorkbenchStateFlush(
        pendingWorkbenchPersistRef,
        workbenchPersistIdleRef,
        onAppearancePersisted,
      );
    }, WORKBENCH_PERSIST_DEBOUNCE_MS);
  }, [persistableWorkbench, onAppearancePersisted]);

  useEffect(() => {
    const persist = () => void persistDurableEditRecovery(editorBuffersRef.current).catch(error =>
      notify("command-failed", "Unsaved edits could not be backed up", String(error)));
    const timer = window.setTimeout(persist, 500);
    const onHidden = () => { if (document.visibilityState === "hidden") persist(); };
    document.addEventListener("visibilitychange", onHidden);
    return () => { window.clearTimeout(timer); document.removeEventListener("visibilitychange", onHidden); };
  }, [workbench.ide.buffers, notify]);

  useEffect(
    () => () => {
      if (workbenchPersistTimerRef.current !== undefined) {
        window.clearTimeout(workbenchPersistTimerRef.current);
        workbenchPersistTimerRef.current = undefined;
      }
      cancelPersistedWorkbenchStateFlush(workbenchPersistIdleRef);
      flushPersistedWorkbenchState(
        pendingWorkbenchPersistRef,
        onAppearancePersisted,
      );
    },
    [onAppearancePersisted],
  );

  useEffect(() => {
    safeSetLocalStorage(
      PINNED_SESSIONS_STORAGE_KEY,
      JSON.stringify(pinnedSessionIds),
    );
  }, [pinnedSessionIds]);

  useEffect(() => {
    safeSetLocalStorage(
      REMOVED_PROJECTS_STORAGE_KEY,
      JSON.stringify(removedProjectPaths),
    );
  }, [removedProjectPaths]);

  useEffect(() => {
    safeSetLocalStorage(
      RECENT_PROJECTS_STORAGE_KEY,
      JSON.stringify(recentProjectPaths),
    );
  }, [recentProjectPaths]);

  useEffect(() => {
    const selectedPane = workbench.terminalPanes.find(
      (pane) => pane.id === workbench.selectedTerminalPaneId,
    );
    if (!selectedPane) {
      return;
    }
    setTerminalOutput((current) =>
      current === selectedPane.output ? current : selectedPane.output,
    );
  }, [workbench.selectedTerminalPaneId, workbench.terminalPanes]);

  const appShortcutHandler = useRef<(event: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (remoteWorkspaceVisible.current) return;
      const isCommand = event.metaKey || event.ctrlKey;
      if (event.defaultPrevented) return;
      if (event.key === "Escape") {
        if (event.defaultPrevented) return;
        closeGlobalSearch();
        dismissModelStandardPrompt();
        setProjectRemoveCandidate(undefined);
        return;
      }
      if (!isCommand) {
        return;
      }
      const workspaceCommand = workspaceCommandForKeybinding(
        event,
        /Mac|iPhone|iPad|iPod/i.test(navigator.platform) ? "mac" : "other",
        workbench.preferences.workspaceKeybindings,
      );
      if (
        event.key.toLowerCase() === "s" &&
        workbench.activeWorkspaceLayout === "code" &&
        workbench.ide.activePath
      ) {
        event.preventDefault();
        if (!event.shiftKey && !artifactsTabWorkspace(workbench.ide.activePath)) void saveEditorBuffer(workbench.ide.activePath);
      } else if (event.key.toLowerCase() === "p" && event.shiftKey) {
        event.preventDefault();
        openGlobalSearch("commands");
      } else if (event.key.toLowerCase() === "p") {
        event.preventDefault();
        openGlobalSearch("files");
      } else if (event.key.toLowerCase() === "k") {
        event.preventDefault();
        if (event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && clearFocusedTerminal()) return;
        openGlobalSearch("global");
      } else if (
        workspaceCommand &&
        !editorCommandWouldStealTyping(workspaceCommand.id) &&
        (!workspaceCommand.requiresWorkspace ||
          Boolean(activeSession?.workspacePath ?? workspacePath)) &&
        (!workspaceCommand.requiresTrust || workspaceTrusted)
      ) {
        event.preventDefault();
        runCommandPaletteCommand(workspaceCommand.id);
        if (workspaceCommand.destination) {
          selectDestination(workspaceCommand.destination);
        }
        if (workspaceCommand.layout) {
          selectWorkspaceLayout(workspaceCommand.layout);
        }
        if (workspaceCommand.panel) {
          openToolPanel(workspaceCommand.panel);
        }
      } else if (event.key.toLowerCase() === "n") {
        event.preventDefault();
        startNewChat();
      } else if (event.key.toLowerCase() === "t") {
        event.preventDefault();
        if (
          event.metaKey &&
          !event.ctrlKey &&
          !event.altKey &&
          !event.shiftKey &&
          workbench.activeDestination === "workspace" &&
          workbench.activeWorkspaceLayout === "thread"
        ) {
          clearPaneLegacyPanel(companionFocusPaneId);
          openCompanionTab("browser", companionFocusPaneId);
        } else {
          addTerminalPane();
        }
      } else if (event.key === ",") {
        event.preventDefault();
        dispatchWorkbench({
          type: "select-destination",
          destination: "settings",
        });
      } else if (event.key === "1") {
        event.preventDefault();
        dispatchWorkbench({
          type: "select-workspace-layout",
          layout: "thread",
        });
      } else if (event.key === "2") {
        event.preventDefault();
        dispatchWorkbench({
          type: "select-workspace-layout",
          layout: "terminal-grid",
        });
      } else if (event.key === "3") {
        event.preventDefault();
        dispatchWorkbench({ type: "select-workspace-layout", layout: "code" });
      }
    };
    appShortcutHandler.current = onKeyDown;
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    activeSession?.workspacePath,
    addTerminalPane,
    clearPaneLegacyPanel,
    companionFocusPaneId,
    closeGlobalSearch,
    dismissModelStandardPrompt,
    openGlobalSearch,
    openCompanionTab,
    openToolPanel,
    runCommandPaletteCommand,
    saveEditorBuffer,
    selectDestination,
    selectWorkspaceLayout,
    startNewChat,
    workbench.activeWorkspaceLayout,
    workbench.activeDestination,
    workbench.ide.activePath,
    workbench.preferences.workspaceKeybindings,
    workspacePath,
    workspaceTrusted,
  ]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    const pending = listen<{ key: string }>("desktop-shortcut", ({ payload }) => {
      if (!disposed && payload.key === "k") {
        appShortcutHandler.current(
          new KeyboardEvent("keydown", { key: "k", metaKey: true }),
        );
      }
    }).catch(() => undefined);
    return () => {
      disposed = true;
      void pending.then((unlisten) => unlisten?.());
    };
  }, []);

  useEffect(() => {
    if (activeSessionId) {
      void refreshEvents(activeSessionId);
    } else {
      setEvents([]);
    }
  }, [activeSessionId, refreshEvents]);

  useEffect(() => {
    if (!activeSession) {
      workspaceTreeRequestRef.current += 1;
      if (
        workspacePath &&
        workspacePreparationPathRef.current !==
          normalizeProjectPath(workspacePath)
      ) {
        void prepareWorkspace(workspacePath);
      }
      return;
    }
    setWorkspacePath(activeSession.workspacePath);
    if (activeSession.workspaceMode) {
      dispatchWorkbench({
        type: "set-workbench-mode",
        mode: activeSession.workspaceMode,
      });
    }
    if (
      activeSession.providerId &&
      isProviderId(activeSession.providerId) &&
      activeSession.modelId
    ) {
      setConfig((current) => {
        const providers = providersForConfig(current).map((provider) =>
          provider.id === activeSession.providerId
            ? {
                ...provider,
                selectedModelId: activeSession.modelId,
                selectedReasoningEffort:
                  activeSession.reasoningEffort ??
                  provider.selectedReasoningEffort,
              }
            : provider,
        );
        return withCouncilConfig({
          ...current,
          selectedProviderId: activeSession.providerId,
          modelProviders: providers,
        });
      });
      dispatchWorkbench({
        type: "set-provider-model",
        providerId: activeSession.providerId,
        model: activeSession.modelLabel ?? activeSession.modelId,
      });
    }
    if (!isTauriRuntime()) {
      setFiles(
        workspaceFilesForRoot(activeSession.workspacePath, previewFiles),
      );
      refreshIdeServices(activeSession.workspacePath);
      return;
    }
    if (!activeSession.workspacePath) {
      workspaceTreeRequestRef.current += 1;
      setFiles([]);
      return;
    }
    if (
      workspacePreparationPathRef.current ===
      normalizeProjectPath(activeSession.workspacePath)
    ) {
      return;
    }
    setFiles([]);
    void prepareWorkspace(activeSession.workspacePath);
  }, [activeSession, prepareWorkspace, refreshIdeServices, workspacePath]);

  useEffect(() => {
    if (!selectedFile || selectedFile.startsWith("gyro-diff:")) {
      setSelectedFileContent(undefined);
      setSelectedFileError("");
      setSelectedFileLoadState("idle");
      return;
    }

    const existingBuffer = workbench.ide.buffers[selectedFile];
    if (existingBuffer && editorBufferHasUnsavedChanges(existingBuffer)) {
      setSelectedFileContent({
        path: selectedFile,
        content: existingBuffer.content,
        contentHash: existingBuffer.contentHash,
        sizeBytes: existingBuffer.sizeBytes,
        truncated: existingBuffer.truncated,
      });
      setSelectedFileLoadState("ready");
      setSelectedFileError("");
      return;
    }
    if (
      existingBuffer &&
      (existingBuffer.status === "ready" ||
        existingBuffer.status === "saved" ||
        existingBuffer.status === "saving")
    ) {
      setSelectedFileContent({
        path: selectedFile,
        content: existingBuffer.content,
        contentHash: existingBuffer.contentHash,
        sizeBytes: existingBuffer.sizeBytes,
        truncated: existingBuffer.truncated,
      });
      setSelectedFileLoadState("ready");
      setSelectedFileError("");
      return;
    }

    const selectedEntry = files.find((file) => file.path === selectedFile);
    if (selectedEntry?.kind === "directory") {
      setSelectedFileContent(undefined);
      setSelectedFileError("Select a file to preview its contents.");
      setSelectedFileLoadState("error");
      return;
    }

    if (!isTauriRuntime()) {
      const content = createPreviewWorkspaceFileContent(selectedFile);
      setSelectedFileContent(content);
      dispatchWorkbench({
        type: "ide-upsert-buffer",
        buffer: workspaceContentToEditorBuffer(content),
      });
      setSelectedFileError("");
      setSelectedFileLoadState("ready");
      return;
    }

    const root = workspaceRootForPath(workspaceRoots, selectedFile);
    if (!root) {
      setSelectedFileContent(undefined);
      setSelectedFileError("Open a workspace before previewing files.");
      setSelectedFileLoadState("error");
      return;
    }

    let cancelled = false;
    setSelectedFileLoadState("loading");
    setSelectedFileError("");
    void invoke<WorkspaceFileContent>("read_workspace_file_full", {
      path: selectedFile,
      workspacePath: root,
    })
      .then((content) => {
        if (cancelled) {
          return;
        }
        setSelectedFileContent(content);
        dispatchWorkbench({
          type: "ide-upsert-buffer",
          buffer: workspaceContentToEditorBuffer(content),
        });
        setSelectedFileLoadState("ready");
      })
      .catch((error) => {
        if (cancelled) {
          return;
        }
        setSelectedFileContent(undefined);
        setSelectedFileError(String(error));
        setSelectedFileLoadState("error");
      });

    return () => {
      cancelled = true;
    };
  }, [files, selectedFile, workbench.ide.buffers, workspaceRoots]);

  useEffect(() => {
    refreshedFileActivityKeysRef.current.clear();
  }, [activeSessionId]);

  useEffect(() => {
    const primaryRoot = workspaceRoots[0];
    if (!primaryRoot) return;
    const legacyPaths = workbench.ide.tabs
      .map((tab) => tab.path)
      .filter(
        (path) =>
          !artifactsTabWorkspace(path) &&
          !path.startsWith("gyro-diff:") &&
          !workspaceRootForPath(workspaceRoots, path) &&
          !/^(?:[a-z]:)?[/\\]/i.test(path),
      );
    for (const path of legacyPaths) {
      dispatchWorkbench({
        type: "ide-rename-path",
        fromPath: path,
        toPath: absoluteWorkspaceFilePath(primaryRoot, path),
      });
    }
    if (selectedFile && legacyPaths.includes(selectedFile)) {
      setSelectedFile(absoluteWorkspaceFilePath(primaryRoot, selectedFile));
    }
  }, [selectedFile, workbench.ide.tabs, workspaceRoots]);

  useEffect(() => {
    if (!isTauriRuntime() || workbench.activeDestination !== "workspace" ||
        workspaceRoots.length === 0) return;
    return watchWorkspaceTrees({
      roots: workspaceRoots,
      priorities: readPriorityRef,
      version: workspaceFilesVersionRef,
      mode: workspaceWatchMode,
      refreshSelected: refreshTreePriorityRef,
      read: (workspacePath, knownGeneration) =>
        invoke("watch_workspace_update", { workspacePath, knownGeneration }),
      apply: (root, files) => setWorkspaceFiles(current => {
        const next = mergeWorkspaceRootFiles(current, workspaceRoots, root, files);
        return workspaceTreeSignature(current) === workspaceTreeSignature(next) ? current : next;
      }),
    });
  }, [workbench.activeDestination, workspaceRoots, workspaceWatchMode]);

  const hasOpenWorkspaceBuffers = Object.keys(workbench.ide.buffers).some(
    (path) => Boolean(workspaceRootForPath(workspaceRoots, path)),
  );
  useEffect(() => {
    if (!isTauriRuntime() || !hasOpenWorkspaceBuffers) return;
    let cancelled = false;
    let running = false;
    const queued = new Set<string>();
    const drain = async () => {
      if (running || cancelled || queued.size === 0 || document.visibilityState !== "visible" || !document.hasFocus()) return;
      const batch = [...queued];
      queued.clear();
      running = true;
      try {
        await refreshOpenEditorBuffers({
          paths: batch,
          getBuffer: (path) => editorBuffersRef.current[path],
          cancelled: () => cancelled,
          stat: (path) => invoke<WorkspaceFileStat>("stat_workspace_file", {
            path, workspacePath: workspaceRootForPath(workspaceRoots, path),
          }),
          read: async (path) => workspaceContentToEditorBuffer(await invoke<WorkspaceFileContent>(
            "read_workspace_file_full", { path, workspacePath: workspaceRootForPath(workspaceRoots, path) },
          )),
          apply: (before, buffer) => dispatchWorkbench({ type: "ide-refresh-buffer", before, buffer }),
          conflict: (path, error) => {
            if (editorBuffersRef.current[path]?.error === error) return;
            dispatchWorkbench({ type: "ide-mark-buffer-error", path, error });
            if (path === selectedFileRef.current && error.includes("changed on disk")) {
              notify("command-failed", "File changed on disk", `${path} has external changes`);
            }
          },
        });
      } finally {
        running = false;
        if (queued.size) void drain();
      }
    };
    const enqueue = (root?: string, changes?: readonly string[]) => {
      if (document.visibilityState !== "visible" || !document.hasFocus()) return;
      for (const path of Object.keys(editorBuffersRef.current)) {
        const bufferRoot = workspaceRootForPath(workspaceRoots, path);
        if (!bufferRoot || (root && bufferRoot !== root)) continue;
        if (!changes || changes.some((change) =>
          path === change || path.startsWith(change.endsWith("/") ? change : `${change}/`),
        )) queued.add(path);
      }
      void drain();
    };
    refreshEditorFilesRef.current = enqueue;
    const reconcile = () => enqueue();
    reconcile();
    const stop = routineRefresh(reconcile, workspaceWatchMode === "event" ? 15_000 : 3_000, workspaceWatchMode !== "event");
    const stopFocus = onWorkbenchReturn(reconcile);
    return () => {
      cancelled = true;
      refreshEditorFilesRef.current = undefined;
      stop();
      stopFocus();
    };
  }, [hasOpenWorkspaceBuffers, notify, workspaceRoots, workspaceWatchMode]);

  const hasRunningFileEdit = useMemo(
    () => isActiveSessionSending && deferredEventsForTurn.some((event) => {
      const payload = recordFromUnknown(event.payload);
      return (
        event.kind === "system-event" &&
        payload?.kind === "provider-activity" &&
        payload.activityKind === "file" &&
        stringFromRecord(payload, "status") === "running"
      );
    }),
    [deferredEventsForTurn, isActiveSessionSending],
  );
  useEffect(() => {
    const root =
      workspaceRootForPath(workspaceRoots, selectedFile) ??
      activeSession?.workspacePath ??
      workspacePath;
    if (!root || !hasRunningFileEdit) return;
    const refresh = () => {
      if (document.visibilityState === "visible" && document.hasFocus())
        void refreshIdeSourceControl(root);
    };
    refresh();
    if (workspaceWatchMode === "event") {
      return;
    }
    const stop = routineRefresh(refresh, 2500, true);
    return () => stop();
  }, [
    activeSession?.workspacePath,
    hasRunningFileEdit,
    refreshIdeSourceControl,
    selectedFile,
    workspacePath,
    workspaceRoots,
    workspaceWatchMode,
  ]);

  useEffect(() => {
    if (!isTauriRuntime() || !terminalPanePollKey) return;
    return watchTerminalOutput(terminalPanePollKey.split("\n"), refreshTerminalPane, adaptiveRender, outputPacer);
  }, [refreshTerminalPane, terminalPanePollKey]);

  // Live Run and Test commands complete through terminal snapshots instead of
  // the bounded task RPC. Reflect that final state back in the command list.
  useEffect(() => {
    for (const pane of workbench.terminalPanes) {
      if (
        !pane.workspaceTaskId ||
        (pane.status !== "done" && pane.status !== "failed")
      ) {
        continue;
      }
      const task = workbench.ide.taskDefinitions.find(
        (item) => item.id === pane.workspaceTaskId,
      );
      if (task?.status !== "running") {
        continue;
      }
      dispatchWorkbench({
        type: "ide-set-task-status",
        taskId: task.id,
        status: pane.status === "done" ? "done" : "failed",
        lastRunAt: new Date().toISOString(),
        workspacePath: pane.projectPath,
        commandLine: [task.command, ...task.args].join(" "),
      });
    }
  }, [workbench.ide.taskDefinitions, workbench.terminalPanes]);

  useEffect(() => {
    const pane = selectedTerminalPane;
    const cliIsVisible =
      activeDestination === "workspace" &&
      activeWorkspaceLayout === "terminal-grid";
    if (!pane || !cliIsVisible) {
      return;
    }

    void refreshTerminalSourceControl(pane.id);
    const handleFocus = () => void refreshTerminalSourceControl(pane.id);
    const stopFocus = onWorkbenchReturn(handleFocus);
    const stopTimer = pane.status === "running" || pane.status === "waiting"
      ? routineRefresh(handleFocus, 6000)
      : undefined;
    return () => {
      stopFocus();
      stopTimer?.();
    };
  }, [
    activeDestination,
    activeWorkspaceLayout,
    refreshTerminalSourceControl,
    selectedTerminalPane?.id,
    selectedTerminalPane?.status,
    selectedTerminalPane?.workingDirectory,
  ]);

  useEffect(() => {
    const pane = selectedTerminalPane;
    if (
      !pane ||
      activeDestination !== "workspace" ||
      activeWorkspaceLayout !== "terminal-grid"
    ) {
      return;
    }
    const timeout = window.setTimeout(
      () => void refreshTerminalSourceControl(pane.id),
      900,
    );
    return () => window.clearTimeout(timeout);
  }, [
    activeDestination,
    activeWorkspaceLayout,
    refreshTerminalSourceControl,
    selectedTerminalPane?.id,
    selectedTerminalPane?.output,
  ]);

  useEffect(() => {
    const nextTurn = derivedActiveTurn;
    if (areWorkbenchTurnsEqual(workbench.activeTurn, nextTurn)) {
      return;
    }
    dispatchWorkbench({
      type: "reconcile-active-turn",
      turn: nextTurn,
    });
  }, [derivedActiveTurn, workbench.activeTurn]);

  useEffect(() => {
    const turn = workbench.activeTurn;
    if (
      !turn ||
      turn.status === "done" ||
      turn.status === "failed" ||
      (turn.status === "waiting" && turn.approvalsPending > 0)
    ) {
      return;
    }
    // While the provider invoke is still open the backend owns the turn.
    // Marking it stale only confuses the rail into looking "stopped" even
    // though the model is still running (heartbeats can lag during long tools).
    if (sendingSessionIdsRef.current.has(turn.sessionId)) {
      return;
    }
    const updatedAt = new Date(turn.updatedAt).getTime();
    if (Number.isNaN(updatedAt)) {
      return;
    }
    const delay = Math.max(
      1000,
      ACTIVE_TURN_IDLE_MS - (Date.now() - updatedAt),
    );
    const timeout = window.setTimeout(() => {
      // Re-check at fire time: the turn may have started sending again.
      if (sendingSessionIdsRef.current.has(turn.sessionId)) {
        return;
      }
      dispatchWorkbench({
        type: "reconcile-active-turn-timeout",
        idleMs: ACTIVE_TURN_IDLE_MS,
        now: new Date().toISOString(),
      });
    }, delay);
    return () => window.clearTimeout(timeout);
  }, [
    workbench.activeTurn?.approvalsPending,
    workbench.activeTurn?.id,
    workbench.activeTurn?.sessionId,
    workbench.activeTurn?.status,
    workbench.activeTurn?.updatedAt,
    sendingSessionIds,
  ]);

  useEffect(() => {
    const root = activeSession?.workspacePath ?? workspacePath;
    if (!root) {
      return;
    }
    const freshKeys = deferredEventsForTurn
      .map((event) => {
        const payload = recordFromUnknown(event.payload);
        if (
          event.kind !== "system-event" ||
          payload?.kind !== "provider-activity" ||
          payload.activityKind !== "file"
        ) {
          return undefined;
        }
        const status = stringFromRecord(payload, "status") ?? "done";
        return `${event.id}:${status}`;
      })
      .filter(
        (key): key is string =>
          typeof key === "string" &&
          !refreshedFileActivityKeysRef.current.has(key),
      );
    if (freshKeys.length === 0) {
      return;
    }
    freshKeys.forEach((key) => refreshedFileActivityKeysRef.current.add(key));
    const timeout = window.setTimeout(() => refreshIdeSourceControl(root), 100);
    return () => window.clearTimeout(timeout);
  }, [
    activeSession?.workspacePath,
    deferredEventsForTurn,
    refreshIdeSourceControl,
    workspacePath,
  ]);

  useEffect(() => {
    const activeTurnId = workbench.activeTurn?.id ?? derivedActiveTurn?.id;
    const resolvedMutationProposalIds = new Set(
      deferredEventsForTurn
        .filter((event) => event.kind === "system-event")
        .map((event) => recordFromUnknown(event.payload))
        .filter(
          (payload) =>
            stringFromRecord(payload, "kind") === "mutation-approval" &&
            stringFromRecord(payload, "status") !== "pending",
        )
        .map((payload) => stringFromRecord(payload, "proposalId"))
        .filter((proposalId): proposalId is string => Boolean(proposalId)),
    );
    const freshEvents = deferredEventsForTurn.filter((event) => {
      if (
        (event.kind !== "file-edit-proposed" &&
          event.kind !== "approval-requested") ||
        ingestedSessionEventIds.current.has(event.id)
      ) {
        return false;
      }
      const payload = recordFromUnknown(event.payload);
      const proposalId = stringFromRecord(payload, "proposalId");
      return !proposalId || !resolvedMutationProposalIds.has(proposalId);
    });
    if (freshEvents.length === 0) {
      return;
    }

    freshEvents.forEach((event) => {
      ingestedSessionEventIds.current.add(event.id);
      const eventTurnId = turnIdFromSessionEvent(event);
      if (activeTurnId && eventTurnId && eventTurnId !== activeTurnId) {
        return;
      }
      if (event.kind === "file-edit-proposed") {
        dispatchWorkbench({
          type: "sync-diff-event",
          proposalId: stringFromRecord(recordFromUnknown(event.payload), "proposalId"),
          path: pathFromSessionEvent(
            event,
            activeSession?.workspacePath ?? workspacePath,
          ),
          message: event.message,
          source: "agent-generated",
          turnId: eventTurnId,
        });
        notify("diff-ready", "Diff proposal received", event.message);
      } else {
        notify("approval", "Approval requested", event.message);
      }
    });
  }, [
    activeSession?.workspacePath,
    derivedActiveTurn?.id,
    deferredEventsForTurn,
    notify,
    workbench.activeTurn?.id,
    workspacePath,
  ]);

  useEffect(() => {
    if (!isTauriRuntime()) {
      return;
    }
    let unlisten: Promise<(() => void) | undefined>;
    try {
      unlisten = listen<AppNotification>("gyro://app-notification", (event) => {
        suppressSessionAutoSelectRef.current = false;
        setActiveSessionId(event.payload.sessionId);
        setWorkspacePath(event.payload.workspacePath);
        if (event.payload.workspaceMode) {
          dispatchWorkbench({
            type: "set-workbench-mode",
            mode: event.payload.workspaceMode,
          });
        }
        dispatchWorkbench({
          type: "select-workspace-layout",
          layout:
            event.payload.kind === "attach-session"
              ? "terminal-grid"
              : "thread",
        });
        setTerminalOutput(
          (current) =>
            `${current}${current ? "\n" : ""}${event.payload.kind} ${event.payload.sessionId}`,
        );
        notify("terminal", "CLI session attached", event.payload.sessionId);
        void refreshSessions();
        void refreshEvents(event.payload.sessionId);
      }).catch(() => undefined);
    } catch {
      unlisten = Promise.resolve(undefined);
    }
    return () => {
      void unlisten.then((dispose) => dispose?.());
    };
  }, [notify, refreshEvents, refreshSessions]);

  const pickProjectPaths = async (directory: boolean) => {
    if (!isTauriRuntime()) return [];
    const selected = await open({
      directory,
      multiple: true,
      title: directory ? "Add folders to project" : "Add project files",
    });
    return typeof selected === "string" ? [selected] : (selected ?? []);
  };

  const renderProjects = () => (
    <ProjectsPage
      projects={workbench.preferences.projects ?? []}
      folders={savedProjects}
      sessions={visibleSessions}
      onSaveProject={(project) =>
        dispatchWorkbench({ type: "save-project", project })
      }
      onDeleteProject={(id) => dispatchWorkbench({ type: "delete-project", id })}
      pickFolders={() => pickProjectPaths(true)}
      pickFiles={() => pickProjectPaths(false)}
      onOpenSession={(id) => {
        void refreshSessions().then(() => {
          selectDestination("workspace");
          selectSession(id);
        });
      }}
      composer={(project) =>
        // The draft keeps the folder it opened with; re-open it when the
        // project's first folder changes (e.g. folders added after creation).
        activeDraftKey === projectDraftKey(project.id) &&
        activeChatPane?.workspacePath === (project.folders[0] ?? "") ? (
          renderWorkspaceChat(true)
        ) : (
          <RunOnMount
            key={`${project.id}:${project.folders[0] ?? ""}`}
            run={() => void startProjectChat(project, undefined, false)}
          />
        )
      }
    />
  );

  const renderArtifacts = (root?: string) => (
    <ArtifactsPage
      runtime={isTauriRuntime() ? artifactsClient : undefined}
      activeWorkspacePath={root ?? workspaceRootForPath(workspaceRoots, selectedFile)}
      activeSessionId={activeSessionId}
      sessions={visibleSessions}
      initialSelection={artifactsSelection}
      onSelectionConsumed={() => setArtifactsSelection(undefined)}
      onOpenSession={(id) => {
        void refreshSessions().then(() => {
          selectDestination("workspace");
          selectSession(id);
        });
      }}
      onChooseDecisionOption={(sessionId, prompt) => {
        if (sessionId === activeSessionId) {
          selectDestination("workspace");
          void sendDraft(prompt, { sessionId });
          return;
        }
        selectDestination("workspace");
        // An unloaded chat only opens: a queued send could fire much later.
        if (sessions.some((s) => s.id === sessionId)) {
          pendingArtifactSendRef.current = { sessionId, message: prompt };
        }
        selectSession(sessionId);
      }}
    />
  );

  const renderWorkspaceToolPanel = (isPrimary = false) => (
    <WorkspaceToolPanel
      onSendProblemToChat={(diagnostic) => {
        attachDroppedProblem({ diagnostic, workspacePath: workspaceActionRoot });
        dispatchWorkbench({ type: "select-workspace-layout", layout: "thread" });
      }}
      activePaneTab={workbench.activePaneTab}
      activeProfileId={activeProfileId}
      browserPreview={browserPreview}
      browserNativeHost={browserNativeHost}
      browserOverlayOccluded={browserOverlayOccluded}
      cliLaunchPreset={workbench.preferences.cliLaunchPreset}
      diffReview={workbench.diffReview}
      workspacePath={activeSession?.workspacePath ?? workspacePath}
      terminalSourceControl={selectedTerminalSourceControl}
      isTerminalSourceControlLoading={
        terminalSourceControlLoadingPaneId === selectedTerminalPane?.id
      }
      height={isPrimary ? undefined : toolPanelHeight}
      ide={scopedIde}
      isPrimary={isPrimary}
      isLaunchingCliPreset={isLaunchingCliPreset}
      isResizable={!isPrimary}
      onAcceptAllDiffs={() =>
        dispatchWorkbench({
          type: "set-diff-review-state",
          state: "approved",
          action: "all files marked reviewed",
        })
      }
      onAcceptDiffFile={(path) =>
        dispatchWorkbench({
          type: "set-diff-file-state",
          path,
          state: "accepted",
          action: `${path} marked reviewed`,
        })
      }
      onAddTerminalPane={addTerminalPane}
      onBrowserBack={() => handleBrowserBack()}
      onBrowserDeviceChange={(device) => handleBrowserDeviceChange(device)}
      onBrowserForward={() => handleBrowserForward()}
      onBrowserHostBoundsChange={handleBrowserHostBoundsChange}
      onBrowserNavigate={handleBrowserNavigate}
      onBrowserOpenExternal={() => openBrowserPreviewExternal()}
      onBrowserReload={() => handleBrowserReload()}
      onBrowserScreenshot={captureBrowserPreview}
      onBrowserUrlChange={(url) =>
        dispatchActiveBrowser({ type: "set-browser-url", url })
      }
      onCollapse={() => dispatchWorkbench({ type: "close-tool-panel" })}
      onCloseTerminalPane={requestCloseTerminalPane}
      onClose={() => dispatchWorkbench({ type: "close-tool-panel" })}
      onCommentDiff={(path) =>
        dispatchWorkbench({ type: "add-diff-comment", path })
      }
      onHeightChange={(height) =>
        dispatchWorkbench({ type: "set-workspace-panel-height", height })
      }
      onKillTerminalPane={stopTerminalPane}
      onMoveTerminalPane={(sourcePaneId, targetPaneId) =>
        dispatchWorkbench({
          type: "move-terminal-pane",
          sourcePaneId,
          targetPaneId,
        })
      }
      onSetTerminalPaneLayout={(paneId, layout) =>
        dispatchWorkbench({
          type: "set-terminal-pane-layout",
          paneId,
          layout,
        })
      }
      onOpenDiffInEditor={(path, lineNumber, column) => {
        openEditorLocation(path, lineNumber, column);
        dispatchWorkbench({
          type: "select-workspace-layout",
          layout: "code",
        });
      }}
      onOpenCommandPalette={() => openGlobalSearch("commands")}
      onPaneTabChange={(tab) => {
        if (tab === "browser") {
          openToolPanel("browser");
          return;
        }
        dispatchWorkbench({ type: "set-pane-tab", tab });
      }}
      onLaunchCliPreset={launchCliPreset}
      onRunTestTask={(taskId) => {
        const task = workbench.ide.taskDefinitions.find(
          (item) => item.id === taskId,
        );
        if (task) void runIdeTask(task);
      }}
      onSelectOutputChannel={(channelId) =>
        dispatchWorkbench({ type: "ide-select-output-channel", channelId })
      }
      onProfileChange={setActiveProfileId}
      onRejectAllDiffs={() =>
        dispatchWorkbench({
          type: "set-diff-review-state",
          state: "rejected",
          action: "all files flagged for follow-up",
        })
      }
      onRejectDiffFile={(path) =>
        dispatchWorkbench({
          type: "set-diff-file-state",
          path,
          state: "rejected",
          action: `${path} flagged for follow-up`,
        })
      }
      onRenameTerminalPane={renameTerminalPane}
      onRestartTerminalPane={restartTerminalPane}
      onRefreshTerminalSourceControl={() => {
        if (selectedTerminalPane) {
          void refreshTerminalSourceControl(selectedTerminalPane.id);
        }
      }}
      onReviewTerminalChanges={reviewTerminalChanges}
      onSendTerminalErrorToChat={sendTerminalErrorToChat}
      onRunGitReviewAction={(actionId) => void runGitReviewAction(actionId)}
      onReviewWorkspaceWithAgent={isTauriRuntime() && activeSession ? reviewWorkspaceWithAgent : undefined}
      onRunCommandProfile={runCommandProfile}
      onRunProfile={runProfile}
      onSelectDiffFile={(path) =>
        dispatchWorkbench({ type: "select-diff-file", path })
      }
      onSelectTerminalPane={(paneId) =>
        dispatchWorkbench({ type: "select-terminal-pane", paneId })
      }
      onSplitTerminalPane={splitTerminalPane}
      onTerminalUtilityAction={handleTerminalUtilityAction}
      onToggleDiffDirectory={(directory) =>
        dispatchWorkbench({ type: "toggle-diff-directory", directory })
      }
      onUndoDiff={() =>
        dispatchWorkbench({
          type: "undo-diff-action",
          action: "diff review reset",
        })
      }
      onWriteTerminalInput={writeTerminalInput}
      profiles={commandProfiles}
      renderTerminalPaneBody={(pane) => (
        <LiveTerminalPaneBody
          isActive={pane.id === selectedTerminalPane?.id}
          onBell={(paneId) => {
            if (paneId !== selectedTerminalPaneIdRef.current) {
              dispatchWorkbench({
                type: "set-terminal-pane-attention",
                paneId,
                attention: "waiting",
              });
            }
          }}
          onReconnect={restartTerminalPane}
          onResize={resizeTerminalPane}
          onSelect={(paneId) =>
            dispatchWorkbench({ type: "select-terminal-pane", paneId })
          }
          onSendSelection={sendTerminalSelectionToChat}
          onWrite={writeTerminalInputToPane}
          pane={pane}
          theme={resolvedTheme}
        />
      )}
      selectedTerminalPaneId={workbench.selectedTerminalPaneId}
      terminalOutput={terminalOutput}
      terminalPanes={workbench.terminalPanes}
      terminalTemplate={workbench.terminalTemplate}
    />
  );

  // The chat rail hosts Changes and Terminal itself now, so it needs the same
  // handlers the workspace panel runs on. Bundled per tool because the rail
  // reaches every ChatSurface, and loose props would multiply across them.
  const railDiffTools: ChatRailDiffTools = {
    onAcceptAll: () =>
      dispatchWorkbench({
        type: "set-diff-review-state",
        state: "approved",
        action: "all files marked reviewed",
      }),
    onAcceptFile: (path) =>
      dispatchWorkbench({
        type: "set-diff-file-state",
        path,
        state: "accepted",
        action: `${path} marked reviewed`,
      }),
    onComment: (path) => dispatchWorkbench({ type: "add-diff-comment", path }),
    onOpenInEditor: (path, lineNumber) => {
      if (lineNumber === undefined) openEditorFile(path);
      else openEditorLocation(path, lineNumber);
      dispatchWorkbench({ type: "select-workspace-layout", layout: "code" });
    },
    onRejectAll: () =>
      dispatchWorkbench({
        type: "set-diff-review-state",
        state: "rejected",
        action: "all files flagged for follow-up",
      }),
    onRejectFile: (path) =>
      dispatchWorkbench({
        type: "set-diff-file-state",
        path,
        state: "rejected",
        action: `${path} flagged for follow-up`,
      }),
    onRunGitAction: (actionId) => void runGitReviewAction(actionId),
    onSelectFile: (path) =>
      dispatchWorkbench({ type: "select-diff-file", path }),
    onToggleDirectory: (directory) =>
      dispatchWorkbench({ type: "toggle-diff-directory", directory }),
    onUndo: () =>
      dispatchWorkbench({
        type: "undo-diff-action",
        action: "diff review reset",
      }),
  };

  const railTerminalTools: ChatRailTerminalTools = {
    activeProfileId,
    cliLaunchPreset: workbench.preferences.cliLaunchPreset,
    isLaunchingCliPreset,
    isTerminalSourceControlLoading:
      terminalSourceControlLoadingPaneId === selectedTerminalPane?.id,
    onAddTerminalPane: addTerminalPane,
    onCloseTerminalPane: requestCloseTerminalPane,
    onKillTerminalPane: stopTerminalPane,
    onLaunchCliPreset: launchCliPreset,
    onMoveTerminalPane: (sourcePaneId, targetPaneId) =>
      dispatchWorkbench({
        type: "move-terminal-pane",
        sourcePaneId,
        targetPaneId,
      }),
    onOpenCommandPalette: () => openGlobalSearch("commands"),
    onProfileChange: setActiveProfileId,
    onRefreshTerminalSourceControl: () => {
      if (selectedTerminalPane) {
        void refreshTerminalSourceControl(selectedTerminalPane.id);
      }
    },
    onRenameTerminalPane: renameTerminalPane,
    onRestartTerminalPane: restartTerminalPane,
    onReviewTerminalChanges: reviewTerminalChanges,
    onSendTerminalErrorToChat: sendTerminalErrorToChat,
    onRunCommandProfile: runCommandProfile,
    onRunProfile: runProfile,
    onSelectTerminalPane: (paneId) =>
      dispatchWorkbench({ type: "select-terminal-pane", paneId }),
    onSetTerminalPaneLayout: (paneId, layout) =>
      dispatchWorkbench({ type: "set-terminal-pane-layout", paneId, layout }),
    onSplitTerminalPane: splitTerminalPane,
    onTerminalUtilityAction: handleTerminalUtilityAction,
    onWriteTerminalInput: writeTerminalInput,
    output: terminalOutput,
    profiles: commandProfiles,
    renderTerminalPaneBody: (pane) => (
      <LiveTerminalPaneBody
        isActive={pane.id === selectedTerminalPane?.id}
        onBell={(paneId) => {
          if (paneId !== selectedTerminalPaneIdRef.current) {
            dispatchWorkbench({
              type: "set-terminal-pane-attention",
              paneId,
              attention: "waiting",
            });
          }
        }}
        onReconnect={restartTerminalPane}
        onResize={resizeTerminalPane}
        onSelect={(paneId) =>
          dispatchWorkbench({ type: "select-terminal-pane", paneId })
        }
        onSendSelection={sendTerminalSelectionToChat}
        onWrite={writeTerminalInputToPane}
        pane={pane}
        theme={resolvedTheme}
      />
    ),
    selectedTerminalPaneId: workbench.selectedTerminalPaneId,
    terminalTemplate: workbench.terminalTemplate,
  };

  // Provider CLI updates (Claude, Codex, Grok, …) — separate from Gyro.app.
  const [cliUpdateOffers, setCliUpdateOffers] = useState<CliUpdateOffer[]>([]);
  const [cliUpdatePhase, setCliUpdatePhase] = useState<CliUpdatePhase>("idle");
  // Snapshot the requested providers; offers and notice dismissal can change in flight.
  const [cliUpdatingProviderIds, setCliUpdatingProviderIds] = useState<
    readonly string[]
  >([]);
  const cliUpdatingProvidersRef = useRef<readonly string[]>([]);
  // Only an update (or a check) the user pressed can fail the notice; a
  // background check that times out keeps the last known offers silently.
  const [cliUpdateFailure, setCliUpdateFailure] = useState<{
    message: string;
    providerIds: string[];
  }>();
  const cliUpdateCheckingRef = useRef(false);
  const checkCliUpdates = useCallback(
    async (userInitiated = false) => {
      if (!isTauriRuntime() || cliUpdateCheckingRef.current) {
        return;
      }
      if (cliUpdatingProvidersRef.current.length > 0) {
        return;
      }
      cliUpdateCheckingRef.current = true;
      if (userInitiated) {
        setCliUpdatePhase("checking");
      }
      try {
        const report = await invoke<CliUpdateCheckReport>(
          "check_cli_updates_command",
        );
        const offers = report.offers.filter((offer) => offer.updateAvailable);
        const dismissKey = cliUpdateDismissKey(offers);
        const dismissed =
          typeof localStorage !== "undefined"
            ? localStorage.getItem("gyro.cli-updates.dismissed.v1")
            : null;
        setCliUpdateOffers(dismissed && dismissed === dismissKey ? [] : offers);
        // Keep a failure visible while the CLI it names still needs updating;
        // clear it once another path (terminal, auto-update) resolved it.
        setCliUpdateFailure((failure) =>
          failure &&
          offers.some((offer) => failure.providerIds.includes(offer.providerId))
            ? failure
            : undefined,
        );
        setCliUpdatePhase((phase) => (phase === "checking" ? "idle" : phase));
      } catch (error) {
        if (userInitiated) {
          setCliUpdatePhase("idle");
          notify("command-failed", "CLI update check failed", String(error));
        }
      } finally {
        cliUpdateCheckingRef.current = false;
      }
    },
    [notify],
  );

  const applyCliUpdates = useCallback(async () => {
    if (
      !isTauriRuntime() ||
      cliUpdateOffers.length === 0 ||
      cliUpdatingProvidersRef.current.length > 0
    ) {
      return;
    }
    const providerIds = cliUpdateOffers.map((offer) => offer.providerId);
    cliUpdatingProvidersRef.current = providerIds;
    setCliUpdatingProviderIds(providerIds);
    setCliUpdatePhase("updating");
    setCliUpdateFailure(undefined);
    try {
      const results = await invoke<CliUpdateApplyResult[]>(
        "apply_cli_updates_command",
        { providerIds },
      );
      const failed = results.filter((result) => !result.ok);
      if (failed.length > 0) {
        setCliUpdateFailure({
          message: failed
            .map((item) => `${item.displayName}: ${item.message}`)
            .join("\n"),
          providerIds: failed.map((item) => item.providerId),
        });
        notify(
          "command-failed",
          failed.length === results.length
            ? "CLI update failed"
            : "Some CLI updates failed",
          failed
            .map((item) => `${item.displayName}: ${item.message}`)
            .join("\n"),
        );
      } else {
        notify(
          "tests-passed",
          results.length === 1
            ? `${results[0]!.displayName} updated`
            : `${results.length} CLIs updated`,
          results.map((item) => item.message).join("\n"),
        );
        setCliUpdateOffers([]);
        localStorage.removeItem("gyro.cli-updates.dismissed.v1");
      }
    } catch (error) {
      setCliUpdateFailure({
        message: String(error),
        providerIds,
      });
      notify("command-failed", "CLI update failed", String(error));
    } finally {
      cliUpdatingProvidersRef.current = [];
      setCliUpdatingProviderIds([]);
      setCliUpdatePhase("idle");
      // Re-check after releasing the in-flight guard, including partial failures.
      void checkCliUpdates(false);
    }
  }, [checkCliUpdates, cliUpdateOffers, notify]);

  const dismissCliUpdates = useCallback(() => {
    const key = cliUpdateDismissKey(cliUpdateOffers);
    if (key) {
      localStorage.setItem("gyro.cli-updates.dismissed.v1", key);
    }
    setCliUpdateOffers([]);
    setCliUpdatePhase(
      cliUpdatingProvidersRef.current.length > 0 ? "updating" : "idle",
    );
    setCliUpdateFailure(undefined);
  }, [cliUpdateOffers]);

  useEffect(() => {
    if (!isTauriRuntime()) {
      return;
    }
    const launchTimer = window.setTimeout(() => {
      void checkCliUpdates(false);
    }, 8_000);
    const interval = window.setInterval(
      () => {
        void checkCliUpdates(false);
      },
      30 * 60 * 1_000,
    );
    const onFocus = () => {
      void checkCliUpdates(false);
    };
    window.addEventListener("focus", onFocus);
    return () => {
      window.clearTimeout(launchTimer);
      window.clearInterval(interval);
      window.removeEventListener("focus", onFocus);
    };
  }, [checkCliUpdates]);

  const checkForUpdatesWithFeedback = useCallback(async () => {
    const result = await updater.checkForUpdate(true);
    if (result.status === "current") {
      notify(
        "tests-passed",
        "Gyro is up to date",
        `Version ${result.currentVersion} is the latest public Alpha verified by Gyro's updater signature`,
      );
    } else if (result.status === "available") {
      notify(
        "terminal",
        `Gyro ${result.nextVersion} is available`,
        automaticUpdates
          ? "Gyro will download this update and install it when you quit"
          : "Use the update button at the bottom of the sidebar to download it",
      );
    } else if (result.status === "failed") {
      notify("command-failed", "Update check failed", result.error);
    }
  }, [automaticUpdates, notify, updater]);
  const runUpdateAction = useCallback(
    (state: UpdateState = updater.state) => {
      if (state.status === "available") {
        void updater.downloadUpdate();
      } else if (state.status === "ready") {
        void updater.restartAndInstallUpdate();
      } else if (state.status === "failed") {
        void updater.downloadUpdate();
      } else if (state.status === "current" || state.status === "checking") {
        void updater.checkForUpdate(true);
      }
    },
    [updater],
  );

  const activeComposerModel = activeSession
    ? sessionModelSelectionFromSession(activeSession)
    : chatDraftModels[activeDraftKey];
  const activeComposerCliUpdating = isComposerCliUpdating(
    cliUpdatingProviderIds,
    activeComposerModel,
    config.selectedProviderId,
  );

  const renderChatPane = (
    pane: ChatPaneRef,
    options: {
      isMaximized: boolean;
      isTiled: boolean;
      onPaneDragEnd: () => void;
      onPaneDragStart: (event: ReactDragEvent<HTMLSpanElement>) => void;
      onPanePointerDown: (event: ReactPointerEvent<HTMLSpanElement>) => void;
    },
  ) => {
    const paneSession =
      pane.kind === "session"
        ? sessions.find((session) => session.id === pane.sessionId)
        : undefined;
    const sourceDiffTarget =
      changeOriginNavigation &&
      changeOriginNavigation.sessionId === paneSession?.id &&
      !changeOriginNavigation.returning
        ? changeOriginNavigation
        : undefined;
    const paneWorkspace = normalizeProjectPath(pane.workspacePath);
    const paneBranchCatalog = branchCatalogs.get(paneWorkspace);
    const paneFiles = files.filter((file) =>
      normalizeProjectPath(file.workspacePath ?? workspacePath) === paneWorkspace,
    );
    const paneEvents =
      pane.kind === "session" ? (sessionEventsById[pane.sessionId] ?? []) : [];
    const paneContext =
      pane.kind === "session"
        ? deriveSessionContext(
            sessionContextEventsById[pane.sessionId] ?? [],
            paneEvents,
            pane.sessionId,
          )
        : undefined;
    const paneDraftKey =
      pane.kind === "session" ? pane.sessionId : pane.draftKey;
    const paneComposerModel =
      pane.kind === "session"
        ? sessionModelSelectionFromSession(paneSession)
        : chatDraftModels[paneDraftKey];
    const paneComposerCliUpdating = isComposerCliUpdating(
      cliUpdatingProviderIds,
      paneComposerModel,
      config.selectedProviderId,
    );
    const panePlan = paneContext?.plan ?? pendingNewChatPlan;
    const paneGoal =
      pane.kind === "session" ? paneContext?.goal : pendingNewChatGoal;
    const paneSelectedMode = chatDraftModes[paneDraftKey] ?? "normal";
    const paneMode = paneSelectedMode;
    const paneSessionUsage =
      pane.kind === "session" ? sessionUsageById[pane.sessionId] : undefined;
    // Plan still takes the rail on its own; the dock's tab shows through when
    // it is closed, and the Environment shows through when both are.
    const paneLegacyPanel = paneLegacyPanelByPaneId[pane.paneId];
    const paneCompanionPanel = activeChatCompanionPanel(companion, pane.paneId);
    const paneEnvironmentVisible = paneEnvironment.isVisible(
      pane.paneId,
      options.isTiled,
    );
    const panePanel: ChatSidePanelId | undefined = resolveChatRailPanel({
      companionPanel: paneCompanionPanel,
      isEnvironmentVisible: paneEnvironmentVisible,
      legacyPanel: paneLegacyPanel,
    });
    const isFocused = pane.paneId === activeChatLayout?.focusedPaneId;
    const queue =
      pane.kind === "session" ? (chatMessageQueues[pane.sessionId] ?? []) : [];
    const requestSend = (
      message: string,
      context?: ChatTurnContextSnapshot,
    ) => {
      const targetContext = {
        ...context,
        sessionId: pane.kind === "session" ? pane.sessionId : undefined,
        workspacePath: pane.workspacePath,
      };
      if (isFocused) {
        void sendDraft(message, targetContext);
        return;
      }
      pendingPaneSendRef.current = {
        paneId: pane.paneId,
        message,
        context: {
          ...targetContext,
          mode: context?.mode ?? paneMode,
          draftModeKey: paneDraftKey,
          draftModeRevision:
            chatDraftModeRevisionsRef.current[paneDraftKey] ?? 0,
          consumeDraftMode:
            context?.consumeDraftMode ??
            (context?.mode === undefined && !context?.preserveDraft),
        },
      };
      focusChatPane(pane);
    };
    const togglePanePanel = (panel: ChatSidePanelId) => {
      focusChatPane(pane);
      setPaneLegacyPanelByPaneId((current) => ({
        ...current,
        [pane.paneId]: current[pane.paneId] === panel ? undefined : panel,
      }));
    };
    const paneEnvironmentControls = chatPaneEnvironmentControls({
      clearLegacyPanel: () => clearPaneLegacyPanel(pane.paneId),
      closeDock: () =>
        dispatchCompanion({ type: "close-dock", paneId: pane.paneId }),
      companionPanel: paneCompanionPanel,
      focusPane: () => focusChatPane(pane),
      isTiled: options.isTiled,
      isVisible: paneEnvironmentVisible,
      legacyPanel: paneLegacyPanel,
      paneId: pane.paneId,
      visibility: paneEnvironment,
    });
    const selectPanePanel = (panel: ChatSidePanelId) => {
      if (panel === "environment") {
        paneEnvironmentControls.show();
        return;
      }
      focusChatPane(pane);
      if (isChatCompanionTabId(panel)) {
        clearPaneLegacyPanel(pane.paneId);
        openCompanionTab(panel, pane.paneId);
        return;
      }
      setPaneLegacyPanelByPaneId((current) => ({
        ...current,
        [pane.paneId]: panel,
      }));
    };
    const paneCompanionProps = {
      ...companionSurfaceProps(pane.paneId),
      onOpenCompanionTab: (tab: ChatCompanionTabId) => {
        focusChatPane(pane);
        clearPaneLegacyPanel(pane.paneId);
        openCompanionTab(tab, pane.paneId);
      },
      onReopenCompanionDock: () => {
        focusChatPane(pane);
        clearPaneLegacyPanel(pane.paneId);
        dispatchCompanion({ type: "reopen-dock", paneId: pane.paneId });
      },
      onShowCompanionLauncher: () => {
        focusChatPane(pane);
        clearPaneLegacyPanel(pane.paneId);
        dispatchCompanion({ type: "show-launcher", paneId: pane.paneId });
      },
    };
    const paneBrowserOwner: BrowserOwner = {
      sessionId:
        pane.kind === "session"
          ? pane.sessionId
          : pane.workspacePath
            ? `workbench:${pane.workspacePath}`
            : "workbench",
      workspaceKey: pane.workspacePath,
      draftKey: paneDraftKey,
    };
    return (
      <ChatFileScopeContext.Provider
        value={{
          sessionId: pane.kind === "session" ? pane.sessionId : undefined,
          workspacePath: pane.workspacePath,
        }}
      >
        <ChatSurface
          {...projectImport.chatProps(paneSession)}
          {...taskHandoff.chatProps(paneSession)}
          browserTrace={browserTraceRuntime(paneSession, openEditorLocation)}
          questionState={questionStateForSession(paneSession?.id)}
          activeChatPanel={panePanel}
          paneKey={paneDraftKey}
          sourceDiffTarget={sourceDiffTarget}
          onReturnToSourceDiff={sourceDiffTarget ? returnToOriginDiff : undefined}
          onSelectChatPanel={selectPanePanel}
          {...paneCompanionProps}
          backupReview={backupReviewFor(paneSession?.id)}
          railDiffTools={isFocused ? railDiffTools : undefined}
          railTerminalTools={railTerminalTools}
          browserPreview={previewForBrowser(paneBrowserOwner)}
          browserNativeHost={browserNativeHost}
          browserOverlayOccluded={browserOverlayOccluded}
          onBrowserBack={() => handleBrowserBack(paneBrowserOwner)}
          onBrowserDeviceChange={(device) =>
            handleBrowserDeviceChange(device, paneBrowserOwner)
          }
          onBrowserForward={() => handleBrowserForward(paneBrowserOwner)}
          onBrowserHostBoundsChange={(bounds) =>
            handleBrowserHostBoundsChange(
              bounds,
              paneBrowserOwner,
            )
          }
          onBrowserNavigate={(url) =>
            handleBrowserNavigate(url, paneBrowserOwner)
          }
          onBrowserOpenExternal={() =>
            openBrowserPreviewExternal(paneBrowserOwner)
          }
          onBrowserReload={() => handleBrowserReload(paneBrowserOwner)}
          onBrowserScreenshot={(action, feedback) =>
            captureBrowserPreview(action, feedback, paneBrowserOwner)
          }
          onBrowserUrlChange={(url) =>
            sendBrowserAction(paneBrowserOwner, {
              type: "set-browser-url",
              url,
            })
          }
          onToggleBrowserPanel={() =>
            paneCompanionProps.onOpenCompanionTab("browser")
          }
          capabilityActivities={
            pane.kind === "session"
              ? Object.values(capabilityRunsBySessionId[pane.sessionId] ?? {})
              : []
          }
          capabilityPolicy={
            capabilityPoliciesByProject[
              normalizeProjectPath(pane.workspacePath)
            ]
          }
          config={configForChat(paneSession, paneDraftKey)}
          files={paneFiles}
          onOpenCompanionFile={openEditorFile}
          modelFocus={
            pane.kind === "session" &&
            workbench.modelFocus?.sessionId === pane.sessionId
              ? workbench.modelFocus
              : undefined
          }
          modelFollow={workbench.preferences.modelFollow}
          onLoadModelFocusPeek={loadModelFocusPeek}
          onOpenModelFocus={openModelFocus}
          providerUsageByProvider={providerUsageByProvider}
          sessionUsage={paneSessionUsage}
          usageSafety={usageSafety}
          onResumeUsage={() => void resumeUsage()}
          attachments={chatAttachments[paneDraftKey] ?? []}
          chatMode={paneMode}
          councilScope={chatCouncilSticky[paneDraftKey] ? "chat" : undefined}
          submittedChatMode={paneContext?.mode ?? "normal"}
          diffReview={isFocused ? workbench.diffReview : undefined}
          draftResetToken={draftResetToken}
          draft={chatDrafts[paneDraftKey] ?? ""}
          events={paneEvents}
          branchName={
            workbench.workspaceMode === "local"
              ? (paneBranchCatalog?.current ?? paneSession?.branch)
              : paneSession?.branch
          }
          branchCatalog={paneBranchCatalog}
          isEnvironmentRailOpen={panePanel === "environment"}
          isGoalComposerActive={isFocused && isGoalComposerActive}
          isGoalModeActive={isFocused && activeGoalMode}
          isComposerSending={
            pane.kind === "session"
              ? sendingSessionIds.includes(pane.sessionId)
              : isFocused && isStartingFirstTurn
          }
          isCliUpdating={paneComposerCliUpdating}
          shellReady={!isShellOptimizing}
          isBranchLoading={isBranchLoading}
          isToolPanelOpen={isFocused && workbench.isToolPanelOpen}
          isToolPanelAvailable={isBottomDrawerAvailable}
          isTiled={options.isTiled}
          onPaneDragStart={options.onPaneDragStart}
          onPaneDragEnd={options.onPaneDragEnd}
          onPanePointerDown={options.onPanePointerDown}
          maxDraftLength={MAX_CHAT_MESSAGE_CHARS}
          onAgentAction={(action) => notify("terminal", "Agent action", action)}
          canAttachEditorSnapshot={canAttachEditorSnapshot}
          onAttachProblem={(problem) => {
            focusChatPane(pane);
            attachDroppedProblem(problem, {
              draftKey: paneDraftKey,
              sessionId: pane.kind === "session" ? pane.sessionId : undefined,
              workspacePath: pane.workspacePath,
            });
          }}
          onAttachMediaFiles={(files) => {
            focusChatPane(pane);
            void attachDroppedMedia(files, {
              draftKey: paneDraftKey,
              sessionId: pane.kind === "session" ? pane.sessionId : undefined,
              workspacePath: pane.workspacePath,
            });
          }}
          onAttachMediaPaths={(paths) => {
            const target = {
              draftKey: paneDraftKey,
              sessionId: pane.kind === "session" ? pane.sessionId : undefined,
              workspacePath: pane.workspacePath,
            };
            focusChatPane(pane);
            void (async () => {
              for (const path of paths) {
                await selectChatAttachment("media", path, target);
              }
            })();
          }}
          onMediaDropError={(message) =>
            notify("command-failed", "Image could not be attached", message)
          }
          onComposerAction={(action) => {
            if (action === "open-memory") { paneCompanionProps.onOpenCompanionTab("memory"); return; }
            focusChatPane(pane);
            handleComposerAction(action, paneDraftKey, {
              draftKey: paneDraftKey,
              sessionId: pane.kind === "session" ? pane.sessionId : undefined,
              workspacePath: pane.workspacePath,
            });
          }}
          draftReviewer={draftReviewers[paneDraftKey]}
          onDraftChange={(value, reviewer) => updateComposerDraft(paneDraftKey, value, reviewer)}
          onRemoveAttachment={(attachmentId) =>
            setChatAttachments((current) => ({
              ...current,
              [paneDraftKey]: (current[paneDraftKey] ?? []).filter(
                (attachment) => attachment.id !== attachmentId,
              ),
            }))
          }
          onReusePrompt={(message) =>
            setChatDrafts((current) => ({
              ...current,
              [paneDraftKey]: message,
            }))
          }
          isStoppingChat={pane.kind === "session" && stoppingSessionIds.includes(pane.sessionId)}
          onStopChat={() => {
            focusChatPane(pane);
            if (pane.kind === "session" && isTauriRuntime()) {
              stopChatSession(pane.sessionId);
            }
          }}
          onContinueChat={() => requestSend("Continue")}
          onCouncilAction={handleCouncilAction}
          hasMoreBefore={
            pane.kind === "session"
              ? Boolean(hasMoreBeforeBySession[pane.sessionId])
              : false
          }
          isLoadingEarlier={
            pane.kind === "session" &&
            loadingEarlierSessionIds.includes(pane.sessionId)
          }
          onLoadEarlier={
            pane.kind === "session"
              ? () => void loadEarlierEvents(pane.sessionId)
              : undefined
          }
          onCloseChat={() => {
            // Do not focus the pane being closed. Focusing first raced
            // activeSessionId against closeChatPane's handoff to the remaining
            // pane and could empty a split grid when the X was clicked.
            requestCloseChatPane(pane);
          }}
          onOpenToolPanel={(tab) => {
            focusChatPane(pane);
            openToolPanel(tab);
          }}
          onToggleToolPanel={() => {
            focusChatPane(pane);
            toggleChatToolPanel();
          }}
          onPlanItemStatusChange={(itemId, status) => {
            focusChatPane(pane);
            changePlanItemStatus(itemId, status);
          }}
          onPlanAction={(action, itemId, value) => {
            focusChatPane(pane);
            changePlan(action, itemId, value);
          }}
          onPlanDecision={async (decision) => {
            focusChatPane(pane);
            return handlePlanDecision(decision, {
              draftKey: paneDraftKey,
              sessionId: pane.kind === "session" ? pane.sessionId : undefined,
              plan: panePlan,
              goal: paneGoal,
            });
          }}
          planEditorRequest={isFocused ? planEditorRequest : undefined}
          onPlanEditorRequestHandled={() => setPlanEditorRequest(undefined)}
          onGoalAction={(action, value) => {
            focusChatPane(pane);
            return changeGoal(action, value);
          }}
          onStartGoalChat={(goal) =>
            requestSend(goal, {
              goal: { text: goal, status: "active" },
              preserveDraft: false,
              consumeDraftMode: true,
            })
          }
          onCancelGoalComposer={dismissGoalComposer}
          onCloseGoalComposer={closeGoalComposer}
          fileReview={
            // The summaries and the Keep both belong to the focused session, so a
            // background pane keeps the plain summary card rather than showing
            // another chat's reading state.
            pane.kind === "session" && pane.sessionId === activeSessionId
              ? fileReviewTools
              : undefined
          }
          onLoadComparisonDiff={(file, comparison) =>
            loadGitComparisonDiff(pane.workspacePath, file, comparison, isTauriRuntime())
          }
          onEditQueuedMessage={(messageId) => {
            focusChatPane(pane);
            editQueuedChatMessage(messageId);
          }}
          onRemoveQueuedMessage={(messageId) => {
            focusChatPane(pane);
            removeQueuedChatMessage(messageId);
          }}
          onSteerQueuedMessage={(messageId) => {
            focusChatPane(pane);
            steerQueuedChatMessage(messageId);
          }}
          onUndoRecordedEdit={undoRecordedEdit}
          onMutationApprovalAction={(proposalId, decision) => {
            focusChatPane(pane);
            return handleMutationApprovalAction(proposalId, decision);
          }}
          onProviderApprovalAction={(approvalId, decision) => {
            focusChatPane(pane);
            handleProviderApprovalAction(approvalId, decision);
          }}
          onProviderStatusAction={(action, event) => {
            focusChatPane(pane);
            handleProviderStatusAction(action, event);
          }}
          onSend={requestSend}
          onToggleEnvironmentRail={paneEnvironmentControls.toggle}
          onTogglePlanPanel={() => togglePanePanel("plan")}
          providerReadiness={workbench.providerReadiness}
          providerStatuses={workbench.providerStatuses}
          queuedMessages={queue.map((item) => ({
            attachmentCount: item.context.attachments?.length ?? 0,
            hasFailed: item.status === "failed",
            id: item.id,
            isDispatching: item.status === "sending",
            message: item.message,
          }))}
          savedProjects={savedProjects}
          sessionModel={paneComposerModel}
          sessionPlan={panePlan}
          sessionGoal={paneGoal}
          sessionSummary={paneSession?.summary}
          sessionTitle={paneSession?.title}
          sourceControl={sourceControlForWorkspace(
            workbench.ide.sourceControl,
            pane.workspacePath,
          )}
          terminalPanes={workbench.terminalPanes}
          turnSourceControlBaselines={turnSourceControlBaselines}
          worktreeName={paneSession?.worktreeName}
          workspaceMode={workbench.workspaceMode}
          workspacePath={pane.workspacePath}
        />
      </ChatFileScopeContext.Provider>
    );
  };

  // Draft panes and the cold-launch start screen are not sessions. List
  // them anyway so an unsent chat is visible before the first message.
  // Abandoned placeholder sessions stay out of this list.
  const sidebarDraftChats = useMemo(() => {
    const drafts: Array<{
      id: string;
      title: string;
      workspacePath: string;
      projectId?: string;
    }> = [];
    const seen = new Set<string>();
    for (const layout of Object.values(chatGrid.layouts)) {
      for (const pane of layout.slots) {
        if (pane?.kind !== "draft" || seen.has(pane.paneId)) continue;
        seen.add(pane.paneId);
        drafts.push({
          id: pane.paneId,
          title: "New chat",
          workspacePath: pane.workspacePath,
          projectId: projectIdFromDraftKey(pane.draftKey),
        });
      }
    }
    const occupied = activeChatLayout?.slots.some(Boolean) ?? false;
    if (!occupied && !activeSessionId) {
      drafts.unshift({
        id: `start:${currentChatProjectKey}`,
        title: "New chat",
        workspacePath: workspacePath ?? "",
      });
    }
    return drafts;
  }, [
    activeChatLayout,
    activeSessionId,
    chatGrid.layouts,
    currentChatProjectKey,
    workspacePath,
  ]);
  const activeDraftChatId =
    activeChatPane?.kind === "draft"
      ? activeChatPane.paneId
      : !activeChatLayout?.slots.some(Boolean) && !activeSessionId
        ? `start:${currentChatProjectKey}`
        : undefined;
  const selectSidebarDraft = useCallback(
    (draftId: string, options: { keepLayout?: boolean } = {}) => {
      const showThread = () => {
        dispatchWorkbench({ type: "set-chat-panel" });
        if (!options.keepLayout) {
          dispatchWorkbench({
            type: "select-workspace-layout",
            layout: "thread",
          });
        }
      };
      // The cold-launch row is the start screen itself. Focusing it must not
      // run startNewChat, which resets the unsent composer.
      if (draftId.startsWith("start:")) {
        showThread();
        return;
      }
      for (const layout of Object.values(chatGrid.layouts)) {
        const pane = layout.slots.find(
          (slot) => slot?.kind === "draft" && slot.paneId === draftId,
        );
        if (!pane) continue;
        focusChatPane(pane);
        showThread();
        return;
      }
    },
    [chatGrid.layouts, focusChatPane],
  );

  // The workspace chat lives in the AI sidebar view — the same surface the
  // Sessions destination renders, at sidebar width.
  // Recent chats for the project the workspace is on, newest first, so the AI
  // view can switch chats without the Sessions sidebar.
  const workspaceChatSwitcher = {
    chats: [
      ...sidebarDraftChats
        .filter(
          (draft) =>
            chatProjectKey(draft.workspacePath) ===
            chatProjectKey(activeSession?.workspacePath ?? workspacePath),
        )
        .map((draft) => ({
          id: draft.id,
          title: draft.title || "New chat",
        })),
      ...sessions
        .filter(
          (session) =>
            chatProjectKey(session.workspacePath) ===
            chatProjectKey(activeSession?.workspacePath ?? workspacePath),
        )
        .sort((first, second) =>
          second.updatedAt.localeCompare(first.updatedAt),
        )
        .slice(0, 8)
        .map((session) => ({
          id: session.id,
          title: session.title || "Untitled chat",
          meta: session.branch,
        })),
    ],
    activeChatId: activeDraftChatId ?? activeSessionId,
    onSelect: (chatId: string) => {
      if (sidebarDraftChats.some((draft) => draft.id === chatId)) {
        selectSidebarDraft(chatId, { keepLayout: true });
        return;
      }
      selectSession(chatId, { keepLayout: true });
    },
    onNewChat: () => startNewChat({ keepLayout: true }),
  };

  const renderWorkspaceChat = (composerOnly = false) => (
    <ChatSurface
      composerOnly={composerOnly}
      {...projectImport.chatProps(activeSession)}
      {...taskHandoff.chatProps(activeSession)}
      browserTrace={browserTraceRuntime(activeSession, openEditorLocation)}
      questionState={questionStateForSession(activeSessionId)}
      chatSwitcher={workspaceChatSwitcher}
      paneKey={activeDraftKey}
      activeChatPanel={activeChatPanel}
      onSelectChatPanel={selectSoloChatPanel}
      {...companionSurfaceProps(SOLO_CHAT_PANE_ID)}
      backupReview={backupReviewFor(activeSession?.id)}
      railDiffTools={railDiffTools}
      railTerminalTools={railTerminalTools}
      browserPreview={browserPreview}
      browserNativeHost={browserNativeHost}
      browserOverlayOccluded={browserOverlayOccluded}
      onBrowserBack={() => handleBrowserBack()}
      onBrowserDeviceChange={(device) => handleBrowserDeviceChange(device)}
      onBrowserForward={() => handleBrowserForward()}
      onBrowserHostBoundsChange={handleBrowserHostBoundsChange}
      onBrowserNavigate={handleBrowserNavigate}
      onBrowserOpenExternal={() => openBrowserPreviewExternal()}
      onBrowserReload={() => handleBrowserReload()}
      onBrowserScreenshot={captureBrowserPreview}
      onBrowserUrlChange={(url) =>
        dispatchActiveBrowser({ type: "set-browser-url", url })
      }
      onToggleBrowserPanel={toggleBrowserPanel}
      capabilityPolicy={activeCapabilityPolicy}
      config={configForChat(activeSession, activeDraftKey)}
      files={files}
      onOpenCompanionFile={openEditorFile}
      modelFocus={
        workbench.modelFocus?.sessionId === activeSessionId
          ? workbench.modelFocus
          : undefined
      }
      modelFollow={workbench.preferences.modelFollow}
      onLoadModelFocusPeek={loadModelFocusPeek}
      onOpenModelFocus={openModelFocus}
      providerUsageByProvider={providerUsageByProvider}
      sessionUsage={activeSessionUsage}
      usageSafety={usageSafety}
      onResumeUsage={() => void resumeUsage()}
      capabilityActivities={
        activeSessionId
          ? Object.values(capabilityRunsBySessionId[activeSessionId] ?? {})
          : []
      }
      attachments={activeChatAttachments}
      chatMode={activeChatMode}
      councilScope={chatCouncilSticky[activeDraftKey] ? "chat" : undefined}
      submittedChatMode={persistedSessionContext.mode}
      diffReview={workbench.diffReview}
      draftResetToken={draftResetToken}
      draft={activeChatDraft}
      events={events}
      hasMoreBefore={Boolean(
        activeSessionId && hasMoreBeforeBySession[activeSessionId],
      )}
      isLoadingEarlier={Boolean(
        activeSessionId && loadingEarlierSessionIds.includes(activeSessionId),
      )}
      onLoadEarlier={
        activeSessionId
          ? () => void loadEarlierEvents(activeSessionId)
          : undefined
      }
      branchName={
        workbench.workspaceMode === "local"
          ? (branchCatalog?.current ?? activeSession?.branch)
          : activeSession?.branch
      }
      branchCatalog={branchCatalog}
      isEnvironmentRailOpen={activeChatPanel === "environment"}
      isGoalComposerActive={isGoalComposerActive}
      isGoalModeActive={activeGoalMode}
      isComposerSending={isActiveSessionSending}
      isCliUpdating={activeComposerCliUpdating}
      shellReady={!isShellOptimizing}
      isBranchLoading={isBranchLoading}
      isToolPanelOpen={workbench.isToolPanelOpen}
      isToolPanelAvailable={isBottomDrawerAvailable}
      maxDraftLength={MAX_CHAT_MESSAGE_CHARS}
      canAttachEditorSnapshot={canAttachEditorSnapshot}
      onAttachProblem={attachDroppedProblem}
      onAttachMediaFiles={attachDroppedMedia}
      onAttachMediaPaths={(paths) => {
        void (async () => {
          for (const path of paths) await selectChatAttachment("media", path);
        })();
      }}
      onMediaDropError={(message) =>
        notify("command-failed", "Image could not be attached", message)
      }
      onComposerAction={handleComposerAction}
      draftReviewer={draftReviewers[activeDraftKey]}
      onDraftChange={updateActiveChatDraft}
      onRemoveAttachment={removeChatAttachment}
      onReusePrompt={updateActiveChatDraft}
      isStoppingChat={Boolean(activeSessionId && stoppingSessionIds.includes(activeSessionId))}
          onStopChat={stopActiveChat}
      onContinueChat={continueChat}
      onCouncilAction={handleCouncilAction}
      onOpenToolPanel={openToolPanel}
      onToggleToolPanel={toggleChatToolPanel}
      onPlanItemStatusChange={changePlanItemStatus}
      onPlanAction={changePlan}
      onPlanDecision={handlePlanDecision}
      planEditorRequest={planEditorRequest}
      onPlanEditorRequestHandled={() => setPlanEditorRequest(undefined)}
      onGoalAction={changeGoal}
      onStartGoalChat={startNewGoalChat}
      onCancelGoalComposer={dismissGoalComposer}
      onCloseGoalComposer={closeGoalComposer}
      fileReview={fileReviewTools}
      onLoadComparisonDiff={loadComparisonDiff}
      onEditQueuedMessage={editQueuedChatMessage}
      onRemoveQueuedMessage={removeQueuedChatMessage}
      onSteerQueuedMessage={steerQueuedChatMessage}
      onUndoRecordedEdit={undoRecordedEdit}
      onMutationApprovalAction={handleMutationApprovalAction}
      onProviderApprovalAction={handleProviderApprovalAction}
      onProviderStatusAction={handleProviderStatusAction}
      onSend={
        composerOnly
          ? (...args: Parameters<typeof sendDraft>) => {
              // A message sent from a project page continues in the chat.
              selectDestination("workspace");
              return sendDraft(...args);
            }
          : sendDraft
      }
      onToggleEnvironmentRail={soloEnvironment.toggle}
      onTogglePlanPanel={() => dispatchWorkbench({ type: "toggle-chat-plan" })}
      providerReadiness={workbench.providerReadiness}
      providerStatuses={workbench.providerStatuses}
      queuedMessages={activeQueuedChatMessages.map((item) => ({
        attachmentCount: item.context.attachments?.length ?? 0,
        hasFailed: item.status === "failed",
        id: item.id,
        isDispatching: item.status === "sending",
        message: item.message,
      }))}
      savedProjects={savedProjects}
      sessionModel={
        activeSession
          ? sessionModelSelectionFromSession(activeSession)
          : chatDraftModels[activeDraftKey]
      }
      sessionPlan={activeSessionPlan}
      sessionGoal={activeSessionGoal}
      sessionSummary={activeSession?.summary}
      sessionTitle={activeSession?.title}
      sourceControl={scopedIde.sourceControl}
      terminalPanes={workbench.terminalPanes}
      turnSourceControlBaselines={turnSourceControlBaselines}
      worktreeName={activeSession?.worktreeName}
      workspaceMode={workbench.workspaceMode}
      workspacePath={activeSession?.workspacePath ?? workspacePath}
    />
  );

  const chatFileActions = useMemo(
    () =>
      createChatFileActions({
        invoke,
        convertFileSrc,
        open: (path) => {
          void revealItemInDir(path).catch((error) =>
            notify("command-failed", "Could not show the file", String(error)),
          );
        },
      }),
    [notify],
  );

  const composerPlugins = useMemo<React.ComponentProps<typeof PluginProvider>["value"]>(
    () => ({
      preferences: workbench.preferences.plugins,
      contributions: workbench.ide.contributions,
      activePath: activeWorkspaceRoot,
      save: (plugins) => dispatchWorkbench({ type: "set-settings-preferences", patch: { plugins } }),
      manage: () => openSettingsSection("plugins"),
      openView: (view) => {
        dispatchWorkbench({ type: "select-workspace-layout", layout: "code" });
        dispatchWorkbench({ type: "ide-select-view", view });
      },
    }),
    [activeWorkspaceRoot, dispatchWorkbench, openSettingsSection, workbench.ide.contributions, workbench.preferences.plugins],
  );
  const appChrome = (
    <AppChrome
      sidebarProjectsReady={sessionsLoadedRef.current}
      onRetrySessionLoad={refreshSessions}
      renderAiChat={() => renderWorkspaceChat()}
      activePaneTab={workbench.activePaneTab}
      activeDestination={activeDestination}
      activeSessionId={sidebarActiveSessionId}
      sendingSessionIds={sendingSessionIds}
      completedSessionIds={unreadCompletedSessionIds}
      approvalCountsBySessionId={approvalCountsBySessionId}
      questionCountsBySessionId={questionCountsBySessionId}
      modelTerminalSessionIds={modelTerminalSessionIds}
      accountNavigation={cloudV3Enabled ? <CloudV3Navigation selected={workbench.preferences.lastSettingsSection} onSelect={section => dispatchWorkbench({ type: "set-settings-section", section })} /> :
        <AccountNavigation
          account={cloudConnection}
          selected={workbench.preferences.lastSettingsSection}
          onSelect={(section) =>
            dispatchWorkbench({ type: "set-settings-section", section })
          }
        />
      }
      activeSettingsSection={workbench.preferences.lastSettingsSection}
      activeWorkspaceLayout={activeWorkspaceLayout}
      commandProfiles={commandProfiles}
      updateState={updater.state}
      cliUpdateOffers={cliUpdateOffers}
      cliUpdateFailure={cliUpdateFailure}
      cliUpdatePhase={
        cliUpdatePhase === "idle" && cliUpdateFailure
          ? "failed"
          : cliUpdatePhase
      }
      onUpdateClis={() => void applyCliUpdates()}
      onDismissCliUpdates={dismissCliUpdates}
      providerReadinessNotice={providerReadinessNotice}
      onProviderReadinessAction={() => {
        if (providerReadinessNotice) {
          handleComposerAction(providerReadinessNotice.action);
        }
      }}
      workspaceSidebarHidden={workbench.preferences.workspaceSidebarHidden}
      companionDockOpen={
        activeChatCompanionPanel(companion, companionFocusPaneId) !== undefined
      }
      onToggleCompanionDock={() => {
        if (activeChatCompanionPanel(companion, companionFocusPaneId)) {
          dispatchCompanion({
            type: "close-dock",
            paneId: companionFocusPaneId,
          });
          return;
        }
        closeLegacyRail();
        dispatchCompanion({
          type: "reopen-dock",
          paneId: companionFocusPaneId,
        });
      }}
      workspaceSidebarWidth={workbench.preferences.workspaceSidebarWidth}
      chatSidebarWidth={workbench.preferences.chatSidebarWidth}
      workspacePreparation={workspacePreparation}
      files={visibleWorkspaceFiles}
      ide={scopedIde}
      isChatsCollapsed={workbench.preferences.sidebarChatsCollapsed}
      isShellOptimizing={isShellOptimizing}
      notifications={workbench.notifications}
      onAddTerminalPane={addTerminalPane}
      onCloseTerminalPane={requestCloseTerminalPane}
      onCreateSession={startNewSessionChat}
      onSelectNewSessionProject={(path, draft) =>
        startNewChat({ workspacePath: path ?? "", initialDraft: draft })
      }
      onCreateCliSession={createCliSession}
      onDeleteSession={deleteSession}
      onDismissNotification={(id) =>
        dispatchWorkbench({ type: "dismiss-notification", id })
      }
      onOpenCommandPalette={() => openGlobalSearch("global")}
      onOpenSettings={() =>
        dispatchWorkbench({
          type: "select-destination",
          destination: "settings",
        })
      }
      onOpenSettingsSection={openSettingsSection}
      onOpenWorkspace={openWorkspace}
      onOpenWorkspacePath={openWorkspaceFolder}
      onAddWorkspaceFolder={addWorkspaceFolder}
      onRevealSymbol={revealDocumentSymbol}
      onRemoveWorkspaceFolder={removeWorkspaceFolder}
      workspaceRootIssues={workspaceRootIssues}
      onSelectWorkspaceFolder={setSelectedWorkspaceRoot}
      onUpdateAction={runUpdateAction}
      onWorkspaceSidebarHiddenChange={(hidden) =>
        dispatchWorkbench({ type: "set-workspace-sidebar-hidden", hidden })
      }
      onWorkspaceSidebarWidthChange={(width) =>
        dispatchWorkbench({ type: "set-workspace-sidebar-width", width })
      }
      onChatSidebarWidthChange={(width) =>
        dispatchWorkbench({ type: "set-chat-sidebar-width", width })
      }
      onRetryWorkspacePreparation={() => {
        const root = activeSession?.workspacePath ?? workspacePath;
        if (!root || workspacePreparation?.gitRetrying) return;
        if (!hasOnlyGitWarnings(workspacePreparation)) {
          void prepareWorkspace(root);
          return;
        }
        const runId = workspacePreparationRunRef.current;
        setWorkspacePreparation((current) => current?.runId === runId
          ? { ...current, gitRetrying: true } : current);
        void Promise.all([refreshIdeSourceControl(root), refreshWorkspaceBranches(root)])
          .finally(() => setWorkspacePreparation((current) => current?.runId === runId
            ? { ...current, gitRetrying: false } : current));
      }}
      onExpandedWorkspaceDirectoriesChange={onExpandedDirectoriesChange}
      onOpenWorkspaceArtifacts={openWorkspaceArtifacts}
      onOpenWorkspaceFile={openEditorLocation}
      onPinEditorTab={pinEditorTab}
      onRefreshWorkspace={refreshWorkspaceTree}
      onCreateWorkspacePath={createWorkspacePath}
      onRenameWorkspacePath={renameWorkspacePath}
      onDeleteWorkspacePath={deleteWorkspacePath}
      onMoveWorkspacePath={moveWorkspacePath}
      onDuplicateWorkspacePath={duplicateWorkspacePath}
      onRevealWorkspacePath={revealWorkspacePath}
      onAskWorkspacePath={(path) => askWorkspacePath(path)}
      onOpenToolPanel={openToolPanel}
      onOpenSourceControlDiff={openSourceControlDiff}
      onReviewWithAgent={isTauriRuntime() && activeSession ? reviewWorkspaceWithAgent : undefined}
      onCommitSourceControl={commitSourceControl}
      onPullSourceControl={() => void pullSourceControl()}
      onPushSourceControl={() => void pushSourceControl()}
      onCheckRemote={() => void checkRemoteChanges()}
      isRemoteChecking={isRemoteChecking}
      remoteCheckMessage={remoteCheckMessage}
      remoteCheckFailed={remoteCheckFailed}
      isSourceControlSyncing={sourceControlSyncing}
      onRefreshSourceControl={refreshSourceControl}
      onStageAllSourceControl={stageAllSourceControl}
      branchCatalog={workspaceBranchCatalog}
      isBranchLoading={isBranchLoading}
      onOpenBranchPicker={() => void refreshWorkspaceBranches(workspaceActionRoot, true)}
      onSelectWorkspaceBranch={(branch) => void switchWorkspaceBranch(branch, workspaceActionRoot)}
      onCreateWorkspaceBranch={(startPoint) =>
        void createWorkspaceBranch(startPoint, false, workspaceActionRoot)
      }
      onRefreshGithub={() =>
        workspaceActionRoot
          ? void refreshGithub(workspaceActionRoot)
          : undefined
      }
      onGithubSetup={runGithubSetup}
      githubSetupRunning={githubSetupRunning}
      onSelectGithubRun={selectGithubRun}
      onViewGithubRunLogs={viewGithubRunLogs}
      onRerunGithubRun={rerunGithubRun}
      onOpenGithubUrl={openGithubUrl}
      onDiscardSourceControlFile={discardSourceControlFile}
      onRunIdeTask={runIdeTask}
      onFixIdeTaskWithAi={fixIdeTaskWithAi}
      onStopIdeTask={stopIdeTask}
      onRefreshIdeTasks={() => refreshIdeServices(workspaceActionRoot)}
      onCreateCustomTask={createCustomIdeTask}
      onDeleteCustomTask={deleteCustomIdeTask}
      onStartDebugSession={startIdeDebugSession}
      onSendDebugCommand={sendIdeDebugCommand}
      onStopDebugSession={stopIdeDebugSession}
      onRunWorkspaceSearch={(query) => void runWorkspaceSearch(query)}
      onApplyWorkspaceReplace={applyWorkspaceReplace}
      onSelectIdeView={(view) =>
        dispatchWorkbench({ type: "ide-select-view", view })
      }
      onToggleSourceControlFile={stageSourceControlFile}
      onPinSession={pinSession}
      onRenameSession={renameSession}
      onUploadCloudChat={
        cloudConnection.actions.cloud
          ? () =>
              dispatchWorkbench({
                type: "set-settings-section",
                section: "cloud",
              })
          : undefined
      }
      projectSettings={{
        memory: isTauriRuntime() ? projectMemoryClient : undefined,
        details: workbench.preferences.projectDetails ?? {},
        folders: workbench.preferences.workspaceFolders,
        pickFolder: async () => {
          if (!isTauriRuntime()) return "/preview/Components";
          const chosen = await open({
            directory: true,
            multiple: false,
            title: "Add source folder",
          });
          return typeof chosen === "string" ? chosen : null;
        },
        validateFolders: (path, folders, candidates, allowNested) =>
          admitWorkspaceFolders([path, ...folders], candidates, allowNested),
        save: (path, name, pinned, folders, primaryFolder, allowNested) => {
          dispatchWorkbench({
            type: "set-project-details",
            path,
            name,
            pinned,
            primaryFolder,
            allowNestedFolders: allowNested,
          });
          dispatchWorkbench({
            type: "set-workspace-folders",
            workspacePath: path,
            paths: folders,
          });
          if (path === activeWorkspaceRoot)
            setSelectedWorkspaceRoot(primaryFolder ?? path);
        },
      }}
      onRemoveProject={requestRemoveProject}
      onSelectDestination={selectDestination}
      onAddSessionToGrid={addSessionToChatGrid}
      onSelectSession={selectSession}
      onSelectSessions={() => dispatchWorkbench({ type: "select-sessions" })}
      onSelectTerminalPane={(paneId) => {
        dispatchWorkbench({ type: "select-terminal-pane", paneId });
        dispatchWorkbench({
          type: "select-workspace-layout",
          layout: "terminal-grid",
        });
      }}
      onSelectWorkspaceLayout={selectWorkspaceLayout}
      onSettingsBack={returnFromSettings}
      settingsBackLabel={
        activeWorkspaceLayout === "code" ? "Workspace" : "Sessions"
      }
      onSettingsSectionChange={(section: SettingsSectionId) =>
        dispatchWorkbench({ type: "set-settings-section", section })
      }
      onToggleChatsCollapsed={() =>
        dispatchWorkbench({ type: "toggle-sidebar-chats" })
      }
      pinnedSessionIds={pinnedSessionIds}
      openChatSessionIds={(activeChatLayout?.slots ?? []).flatMap((pane) =>
        pane?.kind === "session" ? [pane.sessionId] : [],
      )}
      draftChats={sidebarDraftChats}
      projects={workbench.preferences.projects ?? []}
      branchCatalogs={branchCatalogs}
      projectBranchHeads={projectBranchHeads}
      onNewProjectChat={(projectId, draft) => {
        const project = workbench.preferences.projects?.find(
          (item) => item.id === projectId,
        );
        if (project) void startProjectChat(project, draft ?? "");
      }}
      activeProjectId={activeChatProject?.id}
      activeDraftId={activeDraftChatId}
      onSelectDraftChat={selectSidebarDraft}
      savedProjects={savedProjects}
      selectedTerminalPaneId={workbench.selectedTerminalPaneId}
      sessions={visibleSessions}
      terminalPanes={workbench.terminalPanes}
      workspacePath={activeSession?.workspacePath ?? workspacePath}
    >
      {activeDestination === "workspace" ? (
        <div
          className={[
            "gyro-workspace-route",
            `is-${activeWorkspaceLayout}`,
            isBrowserFocusLayout ? "is-browser-focus" : "",
            isBrowserFocusLayout && !selectedEditorPath
              ? "is-browser-focus-empty-editor"
              : "",
          ]
            .filter(Boolean)
            .join(" ")}
        >
          {activeWorkspaceLayout === "thread" ? (
            <section className="gyro-workspace-primary" aria-label="Thread">
              <ChatGridSurface
                layout={displayedChatLayout}
                maximizedPaneId={chatGrid.maximizedPaneId}
                onDropSession={(
                  sessionId,
                  sourceProjectKey,
                  slotIndex,
                  placement,
                ) => {
                  const session = sessions.find(
                    (item) => item.id === sessionId,
                  );
                  if (!session) return false;
                  // Validate the source against the saved session, then place it
                  // in the visible layout without changing its workspace.
                  if (chatProjectKey(sourceProjectKey) !== chatProjectKey(session.workspacePath))
                    return false;
                  const action = {
                    type: "select-pane" as const,
                    projectKey: displayedChatLayout.projectKey,
                    mode: "drop" as const,
                    slotIndex,
                    ...placement,
                    pane: chatPaneForSession(session),
                  };
                  if (!dispatchChatGrid(action)) return false;
                  activeSessionIdRef.current = session.id;
                  setActiveSessionId(session.id);
                  setWorkspacePath(session.workspacePath);
                  void refreshEvents(session.id);
                  return true;
                }}
                onFocusPane={focusChatPane}
                onMovePane={(paneId, slotIndex, placement) => {
                  const action = {
                    type: "move-pane" as const,
                    projectKey: displayedChatLayout.projectKey,
                    paneId,
                    slotIndex,
                    ...placement,
                  };
                  return dispatchChatGrid(action);
                }}
                onToggleMaximize={(paneId) =>
                  dispatchChatGrid({
                    type: "toggle-maximize-pane",
                    paneId,
                  })
                }
                renderPane={renderChatPane}
              >
                {!activeChatLayout?.slots.some(Boolean) ? (
                  <ChatSurface
                    {...projectImport.chatProps(activeSession)}
                    {...taskHandoff.chatProps(activeSession)}
                    browserTrace={browserTraceRuntime(activeSession, openEditorLocation)}
                    questionState={questionStateForSession(activeSessionId)}
                    activeChatPanel={activeChatPanel}
                    paneKey={activeDraftKey}
                    onSelectChatPanel={selectSoloChatPanel}
                    {...companionSurfaceProps(SOLO_CHAT_PANE_ID)}
                    backupReview={backupReviewFor(activeSession?.id)}
                    railDiffTools={railDiffTools}
                    railTerminalTools={railTerminalTools}
                    browserPreview={browserPreview}
                    capabilityPolicy={activeCapabilityPolicy}
                    config={configForChat(activeSession, activeDraftKey)}
                    files={files}
                    onOpenCompanionFile={openEditorFile}
                    modelFocus={
                      workbench.modelFocus?.sessionId === activeSessionId
                        ? workbench.modelFocus
                        : undefined
                    }
                    modelFollow={workbench.preferences.modelFollow}
                    onLoadModelFocusPeek={loadModelFocusPeek}
                    onOpenModelFocus={openModelFocus}
                    providerUsageByProvider={providerUsageByProvider}
                    sessionUsage={activeSessionUsage}
                    usageSafety={usageSafety}
                    onResumeUsage={() => void resumeUsage()}
                    capabilityActivities={
                      activeSessionId
                        ? Object.values(
                            capabilityRunsBySessionId[activeSessionId] ?? {},
                          )
                        : []
                    }
                    attachments={activeChatAttachments}
                    chatMode={activeChatMode}
                    councilScope={chatCouncilSticky[activeDraftKey] ? "chat" : undefined}
                    submittedChatMode={persistedSessionContext.mode}
                    diffReview={workbench.diffReview}
                    draftResetToken={draftResetToken}
                    draft={activeChatDraft}
                    events={events}
                    hasMoreBefore={Boolean(
                      activeSessionId &&
                      hasMoreBeforeBySession[activeSessionId],
                    )}
                    isLoadingEarlier={Boolean(
                      activeSessionId &&
                      loadingEarlierSessionIds.includes(activeSessionId),
                    )}
                    onLoadEarlier={
                      activeSessionId
                        ? () => void loadEarlierEvents(activeSessionId)
                        : undefined
                    }
                    branchName={
                      workbench.workspaceMode === "local"
                        ? (branchCatalog?.current ?? activeSession?.branch)
                        : activeSession?.branch
                    }
                    branchCatalog={branchCatalog}
                    isEnvironmentRailOpen={activeChatPanel === "environment"}
                    isGoalComposerActive={isGoalComposerActive}
                    isGoalModeActive={activeGoalMode}
                    isComposerSending={isActiveSessionSending}
                    isCliUpdating={activeComposerCliUpdating}
                    shellReady={!isShellOptimizing}
                    isBranchLoading={isBranchLoading}
                    isToolPanelOpen={workbench.isToolPanelOpen}
                    isToolPanelAvailable={isBottomDrawerAvailable}
                    maxDraftLength={MAX_CHAT_MESSAGE_CHARS}
                    onAgentAction={(action) =>
                      notify("terminal", "Agent action", action)
                    }
                    canAttachEditorSnapshot={canAttachEditorSnapshot}
                    onAttachProblem={attachDroppedProblem}
                    onAttachMediaFiles={attachDroppedMedia}
                    onAttachMediaPaths={(paths) => {
                      void (async () => {
                        for (const path of paths)
                          await selectChatAttachment("media", path);
                      })();
                    }}
                    onMediaDropError={(message) =>
                      notify(
                        "command-failed",
                        "Image could not be attached",
                        message,
                      )
                    }
                    onComposerAction={handleComposerAction}
                    draftReviewer={draftReviewers[activeDraftKey]}
                    onDraftChange={updateActiveChatDraft}
                    onRemoveAttachment={removeChatAttachment}
                    onReusePrompt={updateActiveChatDraft}
                    isStoppingChat={Boolean(activeSessionId && stoppingSessionIds.includes(activeSessionId))}
          onStopChat={stopActiveChat}
                    onContinueChat={continueChat}
                    onCouncilAction={handleCouncilAction}
                    onOpenToolPanel={openToolPanel}
                    onToggleToolPanel={toggleChatToolPanel}
                    onPlanItemStatusChange={changePlanItemStatus}
                    onPlanAction={changePlan}
                    onPlanDecision={handlePlanDecision}
                    planEditorRequest={planEditorRequest}
                    onPlanEditorRequestHandled={() =>
                      setPlanEditorRequest(undefined)
                    }
                    onGoalAction={changeGoal}
                    onStartGoalChat={startNewGoalChat}
                    onCancelGoalComposer={dismissGoalComposer}
                    onCloseGoalComposer={closeGoalComposer}
                    fileReview={fileReviewTools}
                    onLoadComparisonDiff={loadComparisonDiff}
                    onEditQueuedMessage={editQueuedChatMessage}
                    onRemoveQueuedMessage={removeQueuedChatMessage}
                    onSteerQueuedMessage={steerQueuedChatMessage}
                    onUndoRecordedEdit={undoRecordedEdit}
                    onMutationApprovalAction={handleMutationApprovalAction}
                    onProviderApprovalAction={handleProviderApprovalAction}
                    onProviderStatusAction={handleProviderStatusAction}
                    onSend={sendDraft}
                    onToggleEnvironmentRail={soloEnvironment.toggle}
                    onTogglePlanPanel={() =>
                      dispatchWorkbench({ type: "toggle-chat-plan" })
                    }
                    providerReadiness={workbench.providerReadiness}
                    providerStatuses={workbench.providerStatuses}
                    queuedMessages={activeQueuedChatMessages.map((item) => ({
                      attachmentCount: item.context.attachments?.length ?? 0,
                      hasFailed: item.status === "failed",
                      id: item.id,
                      isDispatching: item.status === "sending",
                      message: item.message,
                    }))}
                    savedProjects={savedProjects}
                    sessionModel={
                      activeSession
                        ? sessionModelSelectionFromSession(activeSession)
                        : chatDraftModels[activeDraftKey]
                    }
                    sessionPlan={activeSessionPlan}
                    sessionGoal={activeSessionGoal}
                    sessionSummary={activeSession?.summary}
                    sessionTitle={activeSession?.title}
                    sourceControl={scopedIde.sourceControl}
                                  terminalPanes={workbench.terminalPanes}
                    turnSourceControlBaselines={turnSourceControlBaselines}
                    worktreeName={activeSession?.worktreeName}
                    workspaceMode={workbench.workspaceMode}
                    workspacePath={
                      activeSession?.workspacePath ?? workspacePath
                    }
                  />
                ) : null}
              </ChatGridSurface>
            </section>
          ) : null}

          {activeWorkspaceLayout === "terminal-grid"
            ? renderWorkspaceToolPanel(true)
            : null}

          {activeWorkspaceLayout === "code" ? (
            <section className="gyro-workspace-primary" aria-label="Workspace">
              <WorkspaceEditBar
                paths={workspaceRename.paths}
                canUndo={workspaceRename.canUndo}
                busy={workspaceRename.busy}
                error={workspaceRename.error}
                onUndo={workspaceRename.undo}
                onSaveAll={() => void workspaceRename.saveAll()}
                onOpenFile={openEditorFile}
              />
              <IdeSurface
                editorNavigation={{
                  canBack: navigationHistory.index > 0,
                  canForward:
                    navigationHistory.index <
                    navigationHistory.entries.length - 1,
                  onBack: () => void navigateEditorHistory(-1),
                  onForward: () => void navigateEditorHistory(1),
                }}
                activePaneTab={workbench.activePaneTab}
                isToolPanelOpen={workbench.isToolPanelOpen}
                browserPreview={browserPreview}
                diffReview={workbench.diffReview}
                activeBuffer={activeEditorBuffer}
                editorSelection={workbench.ide.selection}
                editorRevealTarget={editorRevealTarget}
                editorTabs={workbench.ide.tabs}
                renderArtifacts={renderArtifacts}
                fileContent={selectedFileContent}
                fileError={selectedFileError}
                fileLoadState={selectedFileLoadState}
                files={visibleWorkspaceFiles}
                ide={scopedIde}
                settingsForEditor={settingsForEditor}
                effectiveMinimapEnabled={
                  effectiveWorkspaceSettings.editorMinimapEnabled
                }
                breadcrumbsEnabled={
                  effectiveWorkspaceSettings.editorBreadcrumbs !== false
                }
                onRevealSymbol={revealDocumentSymbol}
                workspacePath={activeWorkspaceRoot}
                workspaceTrusted={workspaceTrusted}
                onOpenWorkspace={openWorkspace}
                recentProjects={savedProjects}
                onOpenRecentProject={(path) =>
                  void activateWorkspacePath(path, "Project opened").catch(
                    (error) =>
                      notify(
                        "command-failed",
                        "Project unavailable",
                        String(error),
                      ),
                  )
                }
                onTrustWorkspace={() => {
                  if (!workspaceActionRoot) return;
                  dispatchWorkbench({
                    type: "set-workspace-trust",
                    path: workspaceActionRoot,
                    decision: "trusted",
                  });
                  notify(
                    "terminal",
                    "Workspace trusted",
                    workspaceName(workspaceActionRoot),
                  );
                  refreshIdeServices(workspaceActionRoot);
                }}
                onAcceptAllDiffs={() =>
                  dispatchWorkbench({
                    type: "set-diff-review-state",
                    state: "approved",
                    action: "all files marked reviewed",
                  })
                }
                onAcceptDiffFile={(path) =>
                  dispatchWorkbench({
                    type: "set-diff-file-state",
                    path,
                    state: "accepted",
                    action: `${path} marked reviewed`,
                  })
                }
                onAddTerminalPane={addTerminalPane}
                onBrowserBack={() => handleBrowserBack()}
                onBrowserDeviceChange={(device) =>
                  handleBrowserDeviceChange(device)
                }
                onBrowserForward={() => handleBrowserForward()}
                onBrowserNavigate={handleBrowserNavigate}
                onBrowserOpenExternal={() => openBrowserPreviewExternal()}
                onBrowserReload={() => handleBrowserReload()}
                onBrowserScreenshot={captureBrowserPreview}
                onBrowserUrlChange={(url) =>
                  dispatchActiveBrowser({ type: "set-browser-url", url })
                }
                onAssistantAction={runEditorAssistantAction}
                onCommentDiff={(path) =>
                  dispatchWorkbench({ type: "add-diff-comment", path })
                }
                onCloseEditorTab={closeEditorTab}
                onEditorChange={updateEditorBuffer}
                onEditorRevert={revertEditorBuffer}
                onEditorSave={saveEditorBuffer}
                onEditorSelectionChange={setEditorSelection}
                onKillTerminalPane={stopTerminalPane}
                onPaneTabChange={(tab) => {
                  if (tab === "browser") {
                    openToolPanel("browser");
                    return;
                  }
                  dispatchWorkbench({ type: "set-pane-tab", tab });
                }}
                onOpenDiffInEditor={(path, lineNumber, column) => {
                  openEditorLocation(path, lineNumber, column);
                  dispatchWorkbench({
                    type: "select-workspace-layout",
                    layout: "code",
                  });
                }}
                onRejectAllDiffs={() =>
                  dispatchWorkbench({
                    type: "set-diff-review-state",
                    state: "rejected",
                    action: "all files flagged for follow-up",
                  })
                }
                onRejectDiffFile={(path) =>
                  dispatchWorkbench({
                    type: "set-diff-file-state",
                    path,
                    state: "rejected",
                    action: `${path} flagged for follow-up`,
                  })
                }
                onRenameTerminalPane={renameTerminalPane}
                onRunGitReviewAction={(actionId) =>
                  void runGitReviewAction(actionId)
                }
                onReviewWorkspaceWithAgent={isTauriRuntime() && activeSession ? reviewWorkspaceWithAgent : undefined}
                onRestartTerminalPane={restartTerminalPane}
                onSelectDiffFile={(path) =>
                  dispatchWorkbench({ type: "select-diff-file", path })
                }
                onSelectFile={openEditorFile}
                onPinEditorTab={pinEditorTab}
                onSelectEditorGroup={(groupId) => {
                  const group = workbench.ide.layout.groups.find(
                    (item) => item.id === groupId,
                  );
                  dispatchWorkbench({ type: "ide-select-group", groupId });
                  if (group?.activePath) {
                    setSelectedFile(group.activePath);
                  }
                }}
                onMoveEditorTab={(path, toGroupId, fromGroupId) =>
                  dispatchWorkbench({
                    type: "ide-move-tab",
                    path,
                    toGroupId,
                    fromGroupId,
                  })
                }
                onSelectTerminalPane={(paneId) =>
                  dispatchWorkbench({ type: "select-terminal-pane", paneId })
                }
                onCloseEditorGroup={closeEditorGroup}
                onSplitEditorGroup={(direction) =>
                  dispatchWorkbench({ type: "ide-split-group", direction })
                }
                onSplitTerminalPane={splitTerminalPane}
                onTerminalUtilityAction={handleTerminalUtilityAction}
                onToggleDiffDirectory={(directory) =>
                  dispatchWorkbench({
                    type: "toggle-diff-directory",
                    directory,
                  })
                }
                onUndoDiff={() =>
                  dispatchWorkbench({
                    type: "undo-diff-action",
                    action: "diff review reset",
                  })
                }
                onWriteTerminalInput={writeTerminalInput}
                selectedPath={selectedFile}
                selectedTerminalPaneId={workbench.selectedTerminalPaneId}
                showEmbeddedPanel={false}
                terminalOutput={terminalOutput}
                terminalPanes={workbench.terminalPanes}
                terminalTemplate={workbench.terminalTemplate}
                renderEditor={(props) => {
                  const diffTab = workbench.ide.tabs.find(
                    (tab) => tab.path === props.path,
                  );
                  const review = diffTab?.sourceControlDiff;
                  return review && diffTab ? (
                    <Suspense
                      fallback={
                        <div className="gyro-code-empty">
                          Loading diff editor...
                        </div>
                      }
                    >
                      <SourceControlDiffEditor
                        key={props.path}
                        review={review}
                        readOriginHistory={
                          isTauriRuntime() ? readScmOriginHistory : undefined
                        }
                        onOpenOriginChat={openScmOriginChat}
                        originTab={diffTab}
                        restoreOrigin={
                          changeOriginNavigation?.returning &&
                          changeOriginNavigation.tab.path === props.path
                            ? changeOriginNavigation.hunk
                            : undefined
                        }
                        onDetectedLanguage={(id) => {
                          const key = props.path;
                          if (key)
                            setDetectedDiffLanguages((previous) =>
                              previous[key] === id
                                ? previous
                                : { ...previous, [key]: id },
                            );
                        }}
                        refreshKey={scopedIde.sourceControl.lastCheckedAt}
                        languageOverride={
                          languageOverrides[
                            absoluteWorkspaceFilePath(
                              review.workspacePath,
                              review.path,
                            )
                          ]
                        }
                        theme={resolvedTheme}
                        onOpenFile={() =>
                          openEditorFile(
                            absoluteWorkspaceFilePath(
                              review.workspacePath,
                              review.path,
                            ),
                          )
                        }
                      />
                    </Suspense>
                  ) : (
                    <MonacoEditorPane
                      {...props}
                      languageOverride={
                        props.path ? languageOverrides[props.path] : undefined
                      }
                      fileError={selectedFileError}
                      semanticReady={
                        languageSessions.ready(props.path)?.serverId
                      }
                      onOpenLocation={openWorkspaceLocation}
                      onRenameSymbol={workspaceRename.begin}
                      onLspRequest={requestLanguageFeature}
                      editorSettings={props.path ? settingsForEditor(props.path) : effectiveWorkspaceSettings}
                      theme={resolvedTheme}
                    />
                  );
                }}
              />
            </section>
          ) : null}

          {/* The bottom drawer is a Workspace surface. A Chat (thread) layout
              never draws it: terminals, review and the browser live on the
              chat's own rail there. */}
          {activeWorkspaceLayout === "code" &&
          Boolean(activeSession?.workspacePath ?? workspacePath)
            ? // Closed, the panel costs no row: its toggle sits in the status bar.
              workbench.isToolPanelOpen
              ? renderWorkspaceToolPanel(false)
              : null
            : null}
          {activeWorkspaceLayout === "code" &&
          Boolean(activeSession?.workspacePath ?? workspacePath) ? (
            <IdeStatusBar
              detectedLanguage={
                selectedFile ? detectedDiffLanguages[selectedFile] : undefined
              }
              languageOverride={(() => {
                const review = workbench.ide.tabs.find(
                  (tab) => tab.path === selectedFile,
                )?.sourceControlDiff;
                const path = review
                  ? absoluteWorkspaceFilePath(review.workspacePath, review.path)
                  : selectedFile;
                return path ? languageOverrides[path] : undefined;
              })()}
              onLanguageChange={(id) => {
                const review = workbench.ide.tabs.find(
                  (tab) => tab.path === selectedFile,
                )?.sourceControlDiff;
                const path = review
                  ? absoluteWorkspaceFilePath(review.workspacePath, review.path)
                  : selectedFile;
                if (path)
                  setLanguageOverrides((previous) => {
                    const next = { ...previous };
                    if (id) next[path] = id;
                    else delete next[path];
                    return next;
                  });
              }}
              activeBuffer={activeEditorBuffer}
              branchCatalog={workspaceBranchCatalog}
              editorSelection={workbench.ide.selection}
              fileContent={selectedFileContent}
              fileLoadState={selectedFileLoadState}
              groupCount={Math.max(workbench.ide.layout.groups.length, 1)}
              ide={scopedIde}
              isBranchLoading={isBranchLoading}
              isPanelOpen={workbench.isToolPanelOpen}
              onShowProblems={() =>
                dispatchWorkbench({ type: "open-tool-panel", tab: "problems" })
              }
              onTogglePanel={toggleChatToolPanel}
              onDragPanel={(height, phase) => {
                // Past a short pull the panel snaps open at its minimum and
                // then follows the pointer; letting go low puts it away.
                if (height < (phase === "end" ? 96 : 48)) {
                  dispatchWorkbench({ type: "close-tool-panel" });
                  return;
                }
                dispatchWorkbench({
                  type: "set-workspace-panel-height",
                  height,
                });
                dispatchWorkbench({ type: "open-tool-panel" });
              }}
              onCreateBranch={() =>
                void createWorkspaceBranch(
                  scopedIde.sourceControl.branch ?? workspaceBranchCatalog?.current,
                  false,
                  workspaceActionRoot,
                )
              }
              onOpenBranchPicker={() => void refreshWorkspaceBranches(workspaceActionRoot, true)}
              onSelectBranch={(branch) => void switchWorkspaceBranch(branch, workspaceActionRoot)}
              selectedPath={selectedFile}
            />
          ) : null}
        </div>
      ) : null}
      {activeDestination === "settings" || activeDestination === "providers" ? (
        <SettingsSurface
          billingSettings={cloudV3Enabled ? <CloudV3Settings page="billing" /> : undefined}
          accountSettings={cloudV3Enabled ? <CloudV3Settings page="account" /> : <AccountSettings account={cloudConnection} />}
          cloudSettings={cloudV3Enabled ? <CloudV3Settings /> : undefined}
          billingSnapshot={cloudConnection.snapshot}
          billingActions={{
            ...cloudConnection.actions,
            autoBackup: automaticBackup.preference,
          }}
          preferences={workbench.preferences}
          onSettingsPreferencesChange={(patch) =>
            dispatchWorkbench({ type: "set-settings-preferences", patch })
          }
          onImportSettings={(settings) =>
            dispatchWorkbench({ type: "import-portable-settings", settings })
          }
          projectImport={projectImport.settingsProps}
          projectSitePermissions={isTauriRuntime() ? {
            workspacePath: activeWorkspaceRoot,
            load: loadProjectSitePermissions,
            revoke: revokeProjectSitePermission,
          } : undefined}
          activeSection={
            activeDestination === "providers"
              ? "providers"
              : workbench.preferences.lastSettingsSection
          }
          activeWorkspaceRoot={workspaceActionRoot}
          cliLaunchPreset={workbench.preferences.cliLaunchPreset}
          config={config}
          density={workbench.preferences.density}
          interfaceSize={workbench.preferences.interfaceSize}
          motionSpeed={workbench.preferences.motionSpeed}
          launchView={workbench.preferences.launchView}
          reduceMotion={reduceMotion}
          persistenceError={workbenchSaveError}
          onRetryPersistence={() => flushPersistedWorkbenchState(pendingWorkbenchPersistRef, onAppearancePersisted)}
          appearanceSaveStatus={appearanceSaveStatus}
          onRetryAppearanceSave={() => {
            retryAppearanceSave();
            pendingWorkbenchPersistRef.current = persistableWorkbench;
            flushPersistedWorkbenchState(
              pendingWorkbenchPersistRef,
              onAppearancePersisted,
            );
          }}
          onInterfaceSizeChange={(interfaceSize) =>
            dispatchWorkbench({ type: "set-interface-size", interfaceSize })
          }
          onMotionSpeedChange={(motionSpeed) =>
            dispatchWorkbench({ type: "set-motion-speed", motionSpeed })
          }
          onLaunchViewChange={(view) =>
            dispatchWorkbench({ type: "set-launch-view", view })
          }
          mainColor={workbench.preferences.mainColor}
          secondaryColor={workbench.preferences.secondaryColor}
          showMenuBarIcon={workbench.preferences.showMenuBarIcon}
          desktopNotifications={workbench.preferences.desktopNotifications}
          onDesktopNotificationsChange={(notifications) =>
            dispatchWorkbench({
              type: "set-desktop-notifications",
              notifications,
            })
          }
          onConfigChange={handleConfigChange}
          onDefaultApprovalModeChange={(mode) =>
            void chatAccess.changeDefaultApprovalMode(mode)
          }
          onEfficiencyRoute={async (phase, escalate) => {
            if (!activeSessionId)
              throw new Error("Select a chat before applying a phase route.");
            if (!isTauriRuntime())
              throw new Error("Phase handoffs require the desktop app.");
            await invoke("route_efficiency_phase", {
              sessionId: activeSessionId,
              phase,
              escalate,
            });
            await refreshSessions();
            await refreshEvents(activeSessionId);
          }}
          onEfficiencyChange={async (value) => {
            const next = isTauriRuntime()
              ? await invoke<typeof value>("set_efficiency_config", { value })
              : value;
            setConfig((current) => ({ ...current, efficiency: next }));
          }}
          onCheckForUpdates={() => void checkForUpdatesWithFeedback()}
          onUpdateAction={runUpdateAction}
          onCliLaunchPresetChange={(preset: CliLaunchPreset) =>
            dispatchWorkbench({ type: "set-cli-launch-preset", preset })
          }
          onDensityChange={(density) =>
            dispatchWorkbench({ type: "set-density", density })
          }
          onMenuBarVisibilityChange={(visible) =>
            dispatchWorkbench({ type: "set-menu-bar-visible", visible })
          }
          modelFollow={workbench.preferences.modelFollow}
          onModelFollowChange={(mode: ModelFollowMode) =>
            dispatchWorkbench({ type: "set-model-follow", mode })
          }
          onExportDiagnostics={() =>
            isTauriRuntime()
              ? void invoke<DiagnosticsExportResult>("export_diagnostics")
                  .then((result) =>
                    notify("terminal", "Diagnostics exported", result.path),
                  )
                  .catch((error) =>
                    notify(
                      "command-failed",
                      "Diagnostics export failed",
                      String(error),
                    ),
                  )
              : notify("terminal", "Diagnostics exported", "Preview bundle")
          }
          isTestingNotification={isTestingNotification}
          notificationPermission={notificationPermission}
          onTestNotification={() => void testSystemNotification()}
          systemAccess={systemAccess}
          isCheckingSystemAccess={isCheckingSystemAccess}
          onRecheckSystemAccess={() => void checkSystemAccess()}
          onOpenSystemAccessSettings={(scope: SystemAccessScopeId) =>
            void openSystemAccessSettings(scope)
          }
          onResetUiState={() =>
            dispatchWorkbench({ type: "reset-ui-preferences" })
          }
          onSectionChange={(section: SettingsSectionId) =>
            dispatchWorkbench({ type: "set-settings-section", section })
          }
          onThemeChange={(theme) =>
            dispatchWorkbench({ type: "set-theme", theme })
          }
          onAppearanceColorsChange={(mainColor, secondaryColor) =>
            dispatchWorkbench({
              type: "set-appearance-colors",
              mainColor,
              secondaryColor,
            })
          }
          connectingProviderIds={connectingProviderIds}
          onUseProvider={(providerId, modelId) => {
            selectProviderModel(providerId, modelId);
            dispatchWorkbench({
              type: "select-workspace-layout",
              layout: "thread",
            });
            selectDestination("workspace");
          }}
          onSelectProviderDefaultModel={selectProviderDefaultModel}
          onSignInProvider={signInProvider}
          onInstallProvider={installProvider}
          {...providerApiKeyProps}
          onTestProvider={testProvider}
          onToggleProvider={toggleProvider}
          providerStatuses={workbench.providerStatuses}
          providerUsageByProvider={providerUsageByProvider}
          selectedUsageProviderId={selectedUsageProviderId}
          usageVisualization={workbench.preferences.usageVisualization}
          dailyPaceWarning={workbench.preferences.dailyPaceWarning}
          onUsageProviderChange={(providerId) => {
            dispatchWorkbench({ type: "set-usage-provider", providerId });
          }}
          onUsageVisualizationChange={(visualization) =>
            dispatchWorkbench({
              type: "set-usage-visualization",
              visualization,
            })
          }
          onDailyPaceWarningChange={(enabled) =>
            dispatchWorkbench({ type: "set-daily-pace-warning", enabled })
          }
          onRefreshProviderUsage={(providerId) =>
            void refreshProviderUsage(providerId, true)
          }
          providerUsage={
            selectedUsageProviderId
              ? providerUsageByProvider[selectedUsageProviderId]
              : undefined
          }
          providerLedger={
            selectedUsageProviderId
              ? providerLedgerById[selectedUsageProviderId]
              : undefined
          }
          usageSafety={usageSafety}
          onProviderBudgetChange={(providerId, maxTokens) =>
            void setProviderBudget(providerId, maxTokens)
          }
          onUsagePauseChange={(paused) => void setUsagePaused(paused)}
          onAutoCompactPercentChange={(percent) =>
            void setAutoCompactPercent(percent)
          }
          onSavingModeChange={(savingMode) =>
            void persistConfig(
              { ...configRef.current, savingMode },
              { notifySuccess: false },
            )
          }
          themeMode={workbench.preferences.theme}
          defaultWorkspaceMode={workbench.preferences.defaultWorkspaceMode}
          onDefaultWorkspaceModeChange={(mode) =>
            dispatchWorkbench({ type: "set-default-workspace-mode", mode })
          }
          updateState={updater.state}
          workspaceContributions={workbench.ide.contributions}
          workspaceKeybindings={workbench.preferences.workspaceKeybindings}
          workspaceLanguageServers={workbench.ide.languageServers}
          workspacePath={activeWorkspaceRoot}
          workspaceRoots={workspaceRoots}
          workspaceSettingsByFolder={
            workbench.preferences.workspaceSettingsByFolder
          }
          workspaceSettingsByWorkspace={
            workbench.preferences.workspaceSettingsByWorkspace
          }
          workspaceUserSettings={workbench.preferences.workspaceUserSettings}
          onWorkspaceSettingsChange={(scope, path, settings) =>
            dispatchWorkbench({
              type: "set-workspace-settings",
              scope,
              path,
              settings,
            })
          }
          onWorkspaceKeybindingChange={(commandId, keybinding) =>
            dispatchWorkbench({
              type: "set-workspace-keybinding",
              commandId,
              keybinding,
            })
          }
          onRegisterWorkspaceContribution={(contribution) =>
            dispatchWorkbench({
              type: "ide-register-contribution",
              contribution,
            })
          }
          onToggleWorkspaceContribution={(id, enabled) =>
            dispatchWorkbench({
              type: "ide-set-contribution-enabled",
              id,
              enabled,
            })
          }
          onRemoveWorkspaceContribution={(id) =>
            dispatchWorkbench({ type: "ide-remove-contribution", id })
          }
        />
      ) : null}
      {activeDestination === "tools" ? (
        <ToolsSurface
          automationCount={workbench.automations.length}
          connectedProviderCount={
            workbench.providerStatuses.filter(
              (provider) => provider.connectionStatus === "connected",
            ).length
          }
          onSelectDestination={selectDestination}
        />
      ) : null}
      {activeDestination === "cloud" ? (
        <div className="gyro-settings-surface gyro-cloud-workspace">
          <div className="gyro-settings-content">
            {cloudV3Enabled ? <CloudV3Settings /> : <CloudSettings
              workspace
              snapshot={cloudConnection.snapshot}
              actions={cloudConnection.actions}
              onOpenBilling={() => openSettingsSection("billing")}
              onManageCloud={() => openSettingsSection("cloud")}
            />}
          </div>
        </div>
      ) : null}
      {activeDestination === "artifacts" ? renderArtifacts(activeWorkspaceRoot) : null}
      {activeDestination === "projects" ? renderProjects() : null}
      {activeDestination === "automations" ? (
        <WorkflowDestination runtime={isTauriRuntime()?workflowClient:undefined} initialSessionId={activeSessionId} onOpenSession={id=>{void refreshSessions().then(()=>selectSession(id));}} openSchedulesToken={automationCreateRequestToken} extractionRequest={workflowExtractionRequest} onExtractionHandled={()=>setWorkflowExtractionRequest(undefined)} renderSchedules={(renderScheduleIndex) => (
        <AutomationsSurface
          renderScheduleIndex={renderScheduleIndex} embedded
          providerChoices={providersForConfig(config)
            .filter(
              (provider) =>
                provider.enabled && isProviderExecutable(provider.id),
            )
            .map((provider) => ({
              id: provider.id,
              label: provider.displayName,
              ready: isProviderRuntimeUsable(
                provider,
                workbench.providerStatuses.find(
                  (item) => item.id === provider.id,
                ),
              ),
              models: provider.models.map((model) => ({
                id: model.id,
                label: model.displayName,
              })),
            }))}
          onChooseProject={async () => {
            const path = await open({
              directory: true,
              multiple: false,
              title: "Choose automation project",
            });
            return typeof path === "string" ? path : undefined;
          }}
          automations={workbench.automations.filter(item=>!item.execution?.workflowBinding)}
          createRequestToken={automationCreateRequestToken}
          creationWorkspace={workspaceRootForPath(workspaceRoots, selectedFile)}
          creationWorkspaceMode={workbench.workspaceMode}
          creationModel={(() => {
            const providers = providersForConfig(config);
            const provider =
              providers.find(
                (item) => item.id === config.selectedProviderId && item.enabled,
              ) ?? providers.find((item) => item.enabled);
            return provider
              ? (getProviderModel(provider)?.displayName ??
                  provider.selectedModelId)
              : undefined;
          })()}
          creationProvider={(() => {
            const providers = providersForConfig(config);
            const provider =
              providers.find(
                (item) => item.id === config.selectedProviderId && item.enabled,
              ) ?? providers.find((item) => item.enabled);
            const health = workbench.providerStatuses.find(
              (status) => status.id === provider?.id,
            );
            return provider &&
              isProviderExecutable(provider.id) &&
              isProviderRuntimeUsable(provider, health)
              ? provider.displayName
              : undefined;
          })()}
          onArchiveAutomation={archiveAutomation}
          onCreateAutomation={createAutomation}
          onOpenSession={(id) => {
            void refreshSessions().then(() => selectSession(id));
          }}
          onEditAutomation={async (id, details) => {
            const existing = workbench.automations.find(
              (item) => item.id === id,
            );
            if (!existing || !isTauriRuntime()) return false;
            const provider = providersForConfig(config).find(
              (item) => item.id === details.providerId && item.enabled,
            );
            if (
              !provider ||
              !isProviderExecutable(provider.id) ||
              !isProviderRuntimeUsable(
                provider,
                workbench.providerStatuses.find(
                  (item) => item.id === provider.id,
                ),
              )
            )
              throw new Error("Connect the selected provider before saving");
            if (
              !details.workspacePath?.trim() ||
              !provider.models.some((model) => model.id === details.modelId)
            )
              throw new Error("Choose a project and available model");
            const draft = createAutomationDraft(
              details.workspaceMode ?? "local",
              details.workspacePath,
              { ...provider, selectedModelId: details.modelId! },
              details,
            );
            if (
              existing.execution?.workspacePath === details.workspacePath &&
              existing.workspaceMode === details.workspaceMode
            ) {
              draft.branch = existing.branch;
              draft.worktreeName = existing.worktreeName;
            }
            try {
              const automation = await invoke<Automation>("edit_automation", {
                automationId: id,
                draft,
              });
              dispatchWorkbench({ type: "upsert-automation", automation });
              return true;
            } catch (error) {
              notify("command-failed", "Automation edit failed", String(error));
              throw error;
            }
          }}
          onCreateRequestHandled={() => setAutomationCreateRequestToken(0)}
          onOpenWorkspace={() =>
            dispatchWorkbench({
              type: "select-destination",
              destination: "workspace",
            })
          }
          onOpenProviders={() => {
            dispatchWorkbench({
              type: "set-settings-section",
              section: "providers",
            });
            dispatchWorkbench({
              type: "select-destination",
              destination: "settings",
            });
          }}
          onRunAutomation={runAutomation}
          onSelectAutomation={(automationId) =>
            dispatchWorkbench({ type: "select-automation", automationId })
          }
          onToggleAutomation={toggleAutomation}
          selectedAutomationId={workbench.selectedAutomationId}
        />
        )} />
      ) : null}
      {activeDestination === "onboarding" ? (
        <ChatSurface
          {...projectImport.chatProps(activeSession)}
          {...taskHandoff.chatProps(activeSession)}
          questionState={questionStateForSession(activeSessionId)}
          activeChatPanel={activeChatPanel}
          paneKey={activeDraftKey}
          onSelectChatPanel={selectSoloChatPanel}
          {...companionSurfaceProps(SOLO_CHAT_PANE_ID)}
          railDiffTools={railDiffTools}
          railTerminalTools={railTerminalTools}
          capabilityActivities={
            activeSessionId
              ? Object.values(capabilityRunsBySessionId[activeSessionId] ?? {})
              : []
          }
          capabilityPolicy={activeCapabilityPolicy}
          config={configForChat(activeSession, activeDraftKey)}
          files={files}
          onOpenCompanionFile={openEditorFile}
          providerUsageByProvider={providerUsageByProvider}
          sessionUsage={activeSessionUsage}
          usageSafety={usageSafety}
          onResumeUsage={() => void resumeUsage()}
          attachments={activeChatAttachments}
          chatMode={activeChatMode}
          councilScope={chatCouncilSticky[activeDraftKey] ? "chat" : undefined}
          submittedChatMode={persistedSessionContext.mode}
          draftResetToken={draftResetToken}
          draft={activeChatDraft}
          events={[]}
          branchCatalog={branchCatalog}
          branchName={
            workbench.workspaceMode === "local"
              ? (branchCatalog?.current ?? activeSession?.branch)
              : activeSession?.branch
          }
          isEnvironmentRailOpen={activeChatPanel === "environment"}
          isGoalComposerActive={isGoalComposerActive}
          isGoalModeActive={activeGoalMode}
          isComposerSending={isActiveSessionSending}
          isCliUpdating={activeComposerCliUpdating}
          shellReady={!isShellOptimizing}
          isBranchLoading={isBranchLoading}
          isToolPanelOpen={workbench.isToolPanelOpen}
          isToolPanelAvailable={isBottomDrawerAvailable}
          maxDraftLength={MAX_CHAT_MESSAGE_CHARS}
          canAttachEditorSnapshot={canAttachEditorSnapshot}
          onAttachProblem={attachDroppedProblem}
          onAttachMediaFiles={attachDroppedMedia}
          onAttachMediaPaths={(paths) => {
            void (async () => {
              for (const path of paths)
                await selectChatAttachment("media", path);
            })();
          }}
          onMediaDropError={(message) =>
            notify("command-failed", "Image could not be attached", message)
          }
          onComposerAction={handleComposerAction}
          draftReviewer={draftReviewers[activeDraftKey]}
          onDraftChange={updateActiveChatDraft}
          onRemoveAttachment={removeChatAttachment}
          onReusePrompt={updateActiveChatDraft}
          isStoppingChat={Boolean(activeSessionId && stoppingSessionIds.includes(activeSessionId))}
          onStopChat={stopActiveChat}
          onContinueChat={continueChat}
          onCouncilAction={handleCouncilAction}
          onOpenToolPanel={openToolPanel}
          onToggleToolPanel={toggleChatToolPanel}
          onPlanItemStatusChange={changePlanItemStatus}
          onPlanAction={changePlan}
          onPlanDecision={handlePlanDecision}
          planEditorRequest={planEditorRequest}
          onPlanEditorRequestHandled={() => setPlanEditorRequest(undefined)}
          onGoalAction={changeGoal}
          onStartGoalChat={startNewGoalChat}
          onCancelGoalComposer={dismissGoalComposer}
          onCloseGoalComposer={closeGoalComposer}
          onEditQueuedMessage={editQueuedChatMessage}
          onRemoveQueuedMessage={removeQueuedChatMessage}
          onSteerQueuedMessage={steerQueuedChatMessage}
          onUndoRecordedEdit={undoRecordedEdit}
          onMutationApprovalAction={handleMutationApprovalAction}
          onProviderApprovalAction={handleProviderApprovalAction}
          onProviderStatusAction={handleProviderStatusAction}
          onSend={sendDraft}
          sessionModel={
            activeSession
              ? sessionModelSelectionFromSession(activeSession)
              : chatDraftModels[activeDraftKey]
          }
          workspaceMode={workbench.workspaceMode}
          onToggleEnvironmentRail={soloEnvironment.toggle}
          onTogglePlanPanel={() =>
            dispatchWorkbench({ type: "toggle-chat-plan" })
          }
          providerReadiness={workbench.providerReadiness}
          providerStatuses={workbench.providerStatuses}
          queuedMessages={activeQueuedChatMessages.map((item) => ({
            attachmentCount: item.context.attachments?.length ?? 0,
            hasFailed: item.status === "failed",
            id: item.id,
            isDispatching: item.status === "sending",
            message: item.message,
          }))}
          savedProjects={savedProjects}
          sessionPlan={activeSessionPlan}
          sessionGoal={activeSessionGoal}
          sourceControl={scopedIde.sourceControl}
          turnSourceControlBaselines={turnSourceControlBaselines}
          workspacePath={workspacePath}
        />
      ) : null}
      {workspaceRename.draft ? (
        <WorkspaceRenameDialog
          name={workspaceRename.draft.name}
          files={workspaceRename.draft.plan?.files}
          busy={workspaceRename.draft.busy}
          error={workspaceRename.draft.error}
          onPreview={(name) => void workspaceRename.preview(name)}
          onApply={() => void workspaceRename.apply()}
          onCancel={workspaceRename.cancel}
          renderDiff={(file) => (
            <ManagedDiffEditor
              height="100%"
              original={file.before}
              modified={file.after}
              language={
                resolveLanguage({ path: file.path }).syntax.type === "monaco"
                  ? (
                      resolveLanguage({ path: file.path }).syntax as {
                        language: string;
                      }
                    ).language
                  : "plaintext"
              }
              theme={resolvedTheme === "light" ? "gyro-light" : "gyro-dark"}
              options={{
                readOnly: true,
                originalEditable: false,
                minimap: { enabled: false },
                automaticLayout: true,
                renderSideBySide: false,
              }}
            />
          )}
        />
      ) : null}
      {branchNameRequest ? (
        <BranchNameDialog
          startPoint={branchNameRequest.startPoint}
          initialValue={branchNameRequest.initialValue}
          mode={branchNameRequest.mode}
          onFinish={finishBranchNameRequest}
        />
      ) : null}
      {serverRunsWorkspace ? (
        <ServerRunsDialog
          key={serverRunsWorkspace}
          workspacePath={serverRunsWorkspace}
          onClose={() => setServerRunsWorkspace(undefined)}
          onBranchFetched={() => void refreshWorkspaceBranches(serverRunsWorkspace, true)}
        />
      ) : null}
      {quitConfirmation.requested ? (
        <QuitConfirmDialog
          onResolve={quitConfirmation.resolve}
          willInstallUpdate={
            automaticUpdates &&
            (updater.state.status === "ready" || updater.state.status === "installing")
          }
        />
      ) : null}
      {modelStandardPrompt && canShowModelDefaultSuggestion ? (
        <ModelStandardPromptOverlay
          modelLabel={modelStandardPrompt.modelLabel}
          onAccept={acceptModelStandardPrompt}
          onDismiss={() => dismissModelStandardPrompt()}
          onNeverSuggest={() => dismissModelStandardPrompt(true)}
          isSaving={isModelDefaultSaving}
          error={modelDefaultSaveError}
          providerId={modelStandardPrompt.providerId}
          providerLabel={modelStandardPrompt.providerLabel}
          usageCount={modelStandardPrompt.usageCount}
          chatCount={modelStandardPrompt.chatCount}
        />
      ) : null}
      {projectRemoveCandidate ? (
        <ProjectRemoveConfirmOverlay
          onKeep={() => setProjectRemoveCandidate(undefined)}
          onRemove={confirmRemoveProject}
          projectLabel={projectRemoveCandidate.label}
          projectPath={projectRemoveCandidate.path}
          sessionCount={projectRemoveCandidate.sessionCount}
        />
      ) : null}
      {terminalTerminateCandidate ? (
        <TerminalTerminateConfirmOverlay
          onCancel={() => setTerminalTerminateCandidate(undefined)}
          onTerminate={confirmTerminateTerminal}
          terminalLabel={
            commandProfiles.find(
              (profile) => profile.id === terminalTerminateCandidate.profileId,
            )?.displayName ?? terminalTerminateCandidate.title
          }
        />
      ) : null}
      {chatCloseCandidate ? (
        <ChatCloseConfirmOverlay
          chatLabel={chatCloseCandidate.label}
          hasModelTerminal={chatCloseCandidate.hasModelTerminal}
          onCancel={() => setChatCloseCandidate(undefined)}
          onKeepRunning={confirmKeepRunningChatClose}
          onStopAndClose={confirmStopAndCloseChat}
        />
      ) : null}
      {pullRequestDraft ? (
        <PullRequestForm
          initial={pullRequestDraft}
          onClose={(draft) => {
            setPullRequestDraft(undefined);
            pullRequestResolver.current?.(draft);
            pullRequestResolver.current = undefined;
          }}
        />
      ) : null}
      {isCommandPaletteOpen ? (
        <CommandPaletteOverlay
          additionalActions={import.meta.env.DEV && isTauriRuntime() ? [{
            id: "server-runs",
            label: "Server runs",
            meta: "Run Codex on your Linux server",
            keywords: "ssh remote host run on server",
            icon: TerminalIcon,
            requiresWorkspace: true,
            requiresTrust: true,
          }] : undefined}
          onClose={closeGlobalSearch}
          onCommand={runCommandPaletteCommand}
          onQueryChange={setCommandPaletteQuery}
          onSelectDestination={selectDestination}
          onOpenToolPanel={openToolPanel}
          onSelectProject={(path) => {
            void activateWorkspacePath(path, "Project selected")
              .then(() => startNewChat())
              .catch((error) =>
                notify("command-failed", "Project unavailable", String(error)),
              );
          }}
          onSelectFile={(path) => openEditorLocation(path)}
          onSelectSymbol={revealDocumentSymbol}
          symbols={workbench.ide.documentSymbols}
          onSelectSession={selectSession}
          onSelectWorkspaceLayout={selectWorkspaceLayout}
          hasWorkspace={Boolean(activeSession?.workspacePath ?? workspacePath)}
          workspaceTrusted={workspaceTrusted}
          mode={commandPaletteMode}
          pinnedSessionIds={pinnedSessionIds}
          files={visibleWorkspaceFiles}
          recentFilePaths={paletteFilePaths}
          projects={paletteProjects}
          query={commandPaletteQuery}
          recents={workbench.preferences.commandPaletteRecents}
          sessions={visibleSessions}
        />
      ) : null}
    </AppChrome>
  );
  const workspacePathUndoValue = useMemo(
    () => ({
      offer: workspacePathUndo,
      roots: workspaceRoots,
      undo: () => {
        void undoWorkspacePathChange();
      },
    }),
    [undoWorkspacePathChange, workspacePathUndo, workspaceRoots],
  );
  return (
    <ChatRetryContext.Provider value={chatAutoRetry}>
      {configError && <ConfigRecoveryDialog retry={refreshConfig} recover={async () => {
        const backup = await invoke<string | null>("recover_config");
        await refreshConfig();
        if (backup) notify("update", "Configuration recovered", `Original settings saved to ${backup}`);
      }} />}
      <ProviderSignInContext.Provider value={providerSignInState}>
        <WorkspacePathUndoContext.Provider value={workspacePathUndoValue}>
          <ChatFileActionsContext.Provider value={chatFileActions}>
            <ChatFileScopeContext.Provider
              value={{
                sessionId: activeSessionId,
                workspacePath: activeSession?.workspacePath ?? workspacePath,
              }}
            >
              <TerminalAttachmentActionsContext.Provider
                value={terminalAttachmentActions}
              >
                <ComposerContextCandidates.Provider
                  value={[
                    ...visibleWorkspaceFiles
                      .filter((file) => file.kind === "file")
                      .map((file) => ({
                        path: file.path,
                        label: file.relativePath ?? file.path,
                        workspacePath: file.workspacePath,
                        kind: "file" as const,
                      })),
                    ...fileTabs.map((tab) => ({
                      path: tab.path,
                      label: tab.path,
                      workspacePath: workspaceRootForPath(
                        workspaceRoots,
                        tab.path,
                      ),
                      kind: "open-tab" as const,
                    })),
                  ]}
                >
                  <AppearanceContext.Provider value={appearance}>
                    <LocalCheckHost
                      sessions={sessions} events={sessionEventsById}
                      reminders={checkReminders.reminders}
                      onDismissReminder={checkReminders.dismiss}
                      cloudRequest={
                        cloudConnection.snapshot.cloudCapabilities?.sharing
                          ?.allowed
                          ? cloudConnection.actions.cloud?.request
                          : undefined
                      }
                      cloudUnavailableReason={
                        !(
                          cloudConnection.snapshot.cloudV2 ||
                          cloudConnection.snapshot.productionCloud
                        )
                          ? "Report sharing is unavailable in this build. Your local Check report remains available."
                          : cloudConnection.snapshot.status === "signed-out"
                            ? "Sign in through Cloud settings to share a report. Your local Check report remains available."
                            : ["no-subscription", "checkout-pending"].includes(
                                  cloudConnection.snapshot.status,
                                )
                              ? "Report sharing needs an active Cloud plan. Open Cloud settings to check your plan."
                              : cloudConnection.snapshot.status === "offline"
                                ? "Cloud status is cached while offline. You can review this report; sending it may need an explicit retry."
                                : "Report sharing is paused for this Cloud account. Open Cloud settings to refresh access or resolve the plan status."
                      }
                    >
                      <PluginProvider value={composerPlugins}>{appChrome}</PluginProvider>
                      <FirstRunTour
                        destination={activeDestination}
                        onStartFirstTask={async (initialDraft) => {
                          const selected = isUserSelectedWorkspacePath(workspaceActionRoot)
                            ? workspaceActionRoot : await openWorkspace();
                          if (!selected) return;
                          startNewChat({
                            workspacePath: selected, initialDraft,
                            draftKey: `first-task:${crypto.randomUUID()}`,
                            preserveOpenPanes: true,
                          });
                        }}
                        onActiveChange={setIsFirstRunTourActive}
                        providerConfigured={workbench.providerStatuses.some(
                          (provider) =>
                            provider.connectionStatus === "connected",
                        )}
                        paused={firstRunTourPaused}
                        onConnectProvider={() => {
                          dispatchWorkbench({
                            type: "select-destination",
                            destination: "settings",
                          });
                          dispatchWorkbench({
                            type: "set-settings-section",
                            section: "providers",
                          });
                        }}
                      />
                    </LocalCheckHost>
                  </AppearanceContext.Provider>
                </ComposerContextCandidates.Provider>
              </TerminalAttachmentActionsContext.Provider>
            </ChatFileScopeContext.Provider>
          </ChatFileActionsContext.Provider>
        </WorkspacePathUndoContext.Provider>
      </ProviderSignInContext.Provider>
    </ChatRetryContext.Provider>
  );
}

/** Runs `run` once when mounted, for starting work from render. */
function RunOnMount({ run }: { run: () => void }) {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(run, []);
  return null;
}

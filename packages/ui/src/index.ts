export { problemAttachmentText, problemAttachmentName, type ProblemDragPayload } from "./problem-drag";
export { reconcileGitPreparation, hasOnlyGitWarnings } from "./workspace-preparation";
export { applyGoogleModelDiscovery } from "./google-models";
export { githubSetupStep, type GithubSetupAction, type GithubSetupStep } from "./github-setup";
export { ProjectMemoryPanel } from "./project-memory/panel";
export type { ProjectInstructions, ProjectMemoryRuntime, MemorySnapshot, MemoryEntry, MemoryDraft, MemorySettings, MemoryReceipt, MemoryCandidate } from "./project-memory/types";
export type { GoogleModelDiscovery } from "./google-models";
export type { ChatEnvironmentRemote } from "./chat-environment-card";
export {
  applyModelContextWindows,
  liveModelContextTokens,
} from "./live-model-context";
export type {
  ModelContextWindow,
  LiveModelContext,
} from "./live-model-context";
export { EfficiencyDetails } from "./efficiency-details";
export { CodeModeActivityCard } from "./code-mode-card";
export { ChatArtifacts } from "./chat-artifacts";
export { groupWorkflowEvents } from "./code-mode";
export type { TurnTokens, UsageAccounting } from "./turn-tokens";
export { SizingMotionFixture } from "./sizing-motion-fixture";
export { ComposerEffortSelector } from "./composer-effort-selector";
export { PluginProvider } from "./composer-plugins";
export { PluginSettings } from "./plugin-settings";
export { MotionDisclosure } from "./motion-disclosure";
export {
  SettingsSection,
  SettingsStatus,
  UsageCard,
} from "./settings-presentation";
export {
  SettingsChoice,
  SettingsEmptyState,
  SettingsGroup,
  SettingsMore,
  SettingsRow,
} from "./settings-controls";
export {
  Check as CheckIcon,
  ArrowRight as ArrowRightIcon,
  ChevronRight as ChevronRightIcon,
  Settings as SettingsIcon,
  Square as SquareIcon,
  Cloud as CloudIcon,
  Folder as FolderIcon,
  Laptop as LaptopIcon,
  Smartphone as SmartphoneIcon,
  MoreHorizontal as MoreHorizontalIcon,
  MessageSquare as MessageSquareIcon,
  FileText as FileTextIcon,
  Copy as CopyIcon,
  Eye as EyeIcon,
  EyeOff as EyeOffIcon,
  RefreshCw as RefreshIcon,
  Trash2 as TrashIcon,
  UserRound as UserRoundIcon,
  X as CloseIcon,
} from "./icons";
export { useDialogDismiss } from "./use-dialog-dismiss";
export {
  browserConfirm,
  confirmAction,
  setConfirmActionHandler,
} from "./confirm-action";
export { askTextValue, type TextPromptOptions } from "./text-prompt";
export {
  askConfirmation,
  describeConfirmation,
  type ConfirmDialogOptions,
} from "./confirm-dialog";
export { installGyroTooltips } from "./gyro-tooltip";
export {
  validateWorkspaceEntryName,
  workspaceEntryName,
} from "./workspace-names";
export {
  focusedElement,
  isTextInput,
  surfaceOwnsFocus,
  userIsTypingElsewhere,
} from "./focus-intent";
export {
  externalLinkIntent,
  openExternalLink,
  openReplyLink,
  registerExternalLinkOpener,
  replyLinkHint,
  replyLinkMark,
} from "./external-links";
export type { ExternalLinkOpener, LinkClickIntent, ReplyLinkMark } from "./external-links";
export { ChatFileActionsContext, ChatFileScopeContext } from "./chat-file-card";
export { CliSessionList } from "./cli-session-list";
export { AppearanceContext, useAppearance } from "./appearance-context";
export { applyAppearancePreferences } from "./appearance-runtime";
export { interfaceScales } from "./appearance";
export {
  ProjectImportSettings,
  ProjectImportCallout,
  ImportedChatRecoveryNotice,
} from "./project-import-settings";
export type { ProjectImportSettingsProps } from "./project-import-settings";
export type {
  ProjectImportSourceKind,
  ProjectImportSource,
  SessionImportSource,
  ProjectImportCandidate,
  ProjectImportScan,
  ProjectImportResult,
  ProjectImportJob,
} from "./project-import-types";
export type { InterfaceSize, MotionSpeed } from "./types";
export type {
  Automation,
  AutomationRun,
  AutomationRunStatus,
  AutomationSchedule,
  AutomationStatus,
  AutomationTriageState,
  CommandProfile,
  CustomTaskDraft,
  AppDestination,
  LaunchView,
  BrowserHostBounds,
  BrowserPreview,
  BrowserPreviewCapture,
  BrowserPreviewCaptureStatus,
  BrowserFeedback,
  BrowserAnnotationCapture,
  BrowserAnnotationPageState,
  BrowserElementAnnotation,
  BrowserAnnotationResult,
  BrowserScreenshotAction,
  BrowserScreenshotHandler,
  BrowserPreviewDiagnostic,
  BrowserPreviewDevice,
  BrowserViewportMode,
  BrowserViewportState,
  BrowserPreviewStatus,
  CapabilityAccess,
  CapabilityActivity,
  CapabilityApprovalDecision,
  CapabilityApprovalEvent,
  CapabilityCallEvent,
  CapabilityClass,
  CapabilityId,
  CapabilityInvocationContext,
  CapabilityRequest,
  CapabilityResourceRef,
  CapabilityResult,
  CapabilityError,
  CapabilityRunMode,
  CapabilityStatus,
  ChatBrowserResource,
  ChatSidePanelId,
  ChatAttachment,
  ChatAttachmentKind,
  ChatArtifact,
  ChatArtifactBase,
  ChatArtifactDecisionOption,
  ChatArtifactKind,
  ChatArtifactStatus,
  ChatMode,
  CouncilActionRequest,
  CouncilAttachmentRef,
  CouncilConfig,
  CouncilSynthesizerChoice,
  CouncilContextSnapshot,
  CouncilDisagreement,
  CouncilDisagreementPosition,
  CouncilPreset,
  CouncilResponsePayload,
  CouncilRun,
  CouncilRunStatus,
  CouncilRunTotals,
  CouncilSeat,
  CouncilSeatStatus,
  CouncilSeatSummary,
  CouncilSynthesis,
  CouncilToolPolicy,
  CouncilUniqueInsight,
  ChatGridState,
  ChatPaneRef,
  ChatProjectLayout,
  CliLaunchPreset,
  CliLaunchPresetEntry,
  CliLaunchPresetFocus,
  DesktopNotificationPreferences,
  DiffApprovalState,
  DiffFile,
  DiffFileState,
  DiffLine,
  DiffLineKind,
  DiffReview,
  DiffSource,
  FileReviewDecision,
  FileReviewEntry,
  FileReviewSummary,
  FileReviewSummarySource,
  EditorBuffer,
  EditorBufferStatus,
  EditorGroup,
  EditorRevealTarget,
  EditorPane,
  EditorSelection,
  EditorTab,
  DebugSessionState,
  FileDecoration,
  IdeAiToolCall,
  ApprovalMode,
  GyroConfig,
  GyroAccountOidcConfig,
  GyroAccountSession,
  GyroAccountStatus,
  GitBranchCatalog,
  GitFolderHead,
  GitProjectBranchHeads,
  GitReviewAction,
  GitReviewActionId,
  GitReviewActionStatus,
  GithubAvailability,
  GithubPullRequest,
  GithubRunState,
  GithubState,
  GithubWorkflowJob,
  GithubWorkflowRun,
  GithubWorkflowRunDetail,
  GithubWorkflowStep,
  IdeAssistantAction,
  IdeAssistantReply,
  IdeAssistantRequest,
  IdeCommand,
  IdeContribution,
  IdeLayoutState,
  LanguageServerState,
  MenuBarApproval,
  MenuBarJob,
  MenuBarJobKind,
  MenuBarJobStatus,
  MenuBarOutcome,
  MenuBarSnapshot,
  MenuBarSnapshotState,
  IdeSessionEventPayloadKind,
  IdeState,
  DocumentSymbolsState,
  IdeViewId,
  ModelFocus,
  ModelFollowMode,
  ModelProviderConfig,
  CustomProviderDraft,
  CustomProviderId,
  HarnessRunStatus,
  Notification,
  NotificationKind,
  NotificationPermissionState,
  OnboardingState,
  OnboardingStepId,
  OutputChannel,
  ProblemDiagnostic,
  ProblemSeverity,
  ProviderAuthMode,
  ProviderAuthStatus,
  ProviderConnectionStatus,
  ProviderCapabilities,
  ProviderCapabilitySupport,
  ProviderExecutionKind,
  ProviderAuthOwner,
  ProviderChatStreamEvent,
  ProviderChatStreamPhase,
  ProviderHealthDetails,
  ProviderHandoff,
  ProviderHandoffStatus,
  ProviderId,
  ProviderModel,
  ProjectCapabilityGrant,
  ProjectCapabilityPolicy,
  ReasoningEffort,
  ProviderResumeCursor,
  ProviderRunDiagnostics,
  ProviderRuntimeStatus,
  ProviderSession,
  ProviderSessionStatus,
  ProviderStatus,
  SettingsSectionId,
  Session,
  SessionEvent,
  SessionGoal,
  SessionGoalStatus,
  SessionKind,
  SessionOrigin,
  SessionsLayoutId,
  SessionPlan,
  SessionPlanItem,
  SessionPlanItemStatus,
  SourceControlFile,
  SourceControlResourceState,
  SourceControlState,
  SurfaceId,
  SystemAccessScope,
  SystemAccessScopeId,
  SystemAccessStatus,
  Task,
  TaskDefinition,
  TaskStatus,
  TerminalKeepAlive,
  TerminalKeepAlivePhase,
  TerminalPane,
  TerminalOutputCursor,
  TerminalPaneLayout,
  TerminalPaneStatus,
  TerminalTemplate,
  ResolvedTheme,
  TestTreeItem,
  ThemeMode,
  UpdateState,
  UpdateStatus,
  ProviderUsageState,
  ProviderUsageWindow,
  SessionUsageTotals,
  UsageOrigin,
  UsageOriginTotals,
  UsageGuardConfig,
  UsageBudget,
  UsageSafetySnapshot,
  ProviderLedgerSummary,
  PauseState,
  PauseScope,
  PauseReason,
  BudgetState,
  BudgetLevel,
  WorkbenchDensity,
  WorkbenchMode,
  WorkbenchPaneTab,
  WorkbenchPreferences,
  WorkbenchState,
  WorkbenchTurn,
  WorkbenchTurnStatus,
  WorkspaceSearchQuery,
  WorkspaceSearchResult,
  WorkspaceKeybinding,
  WorkspaceScopedSettings,
  WorkspaceSettingScope,
  WorkspaceFile,
  WorkspaceFileContent,
  WorkspaceFileStat,
  WorkspaceLayoutId,
  GlobalSearchProject,
  GlobalSearchSelection,
  WorkspaceChangedEvent,
  WorkspaceContextSnapshot,
  WorkspacePreparationError,
  WorkspacePreparationPhase,
  WorkspacePreparationProgress,
  WorkspacePreparationSnapshot,
  WorkspacePreparationStatus,
  CliUpdateOffer,
  CliUpdateCheckReport,
  CliUpdateApplyResult,
  CliUpdatePhase,
  CliUpdateNoticeState,
} from "./types";
export { FILE_REVIEW_SCHEMA } from "./types";
export {
  askAboutFilePrompt,
  changeSummaryLine,
  diffHunks,
  diffPreviewLines,
  fileReviewDecisions,
  isKeptCurrent,
  latestFileReviewTurn,
  PLAIN_DIFF_BYTE_LIMIT,
  PLAIN_DIFF_LINE_LIMIT,
  shouldUsePlainDiff,
} from "./file-review";
export type {
  DiffHunk,
  DiffPreviewKind,
  DiffPreviewLine,
  FileReviewFile,
  FileReviewLine,
  FileReviewRecord,
  FileReviewTurn,
} from "./file-review";
export { PlainDiffView } from "./plain-diff-view";
export { GitComparisonReview } from "./git-comparison-review";
export type { ComparisonDiffResult } from "./git-comparison-review";
export {
  filesForReviewScope,
  reviewComparisonForScope,
  reviewScopeEmptyCopy,
  reviewScopeFromSourceControl,
  reviewScopeFromTotals,
  reviewScopeTitle,
} from "./review-scope";
export type {
  ReviewFile,
  ReviewScope,
  ReviewScopeListing,
} from "./review-scope";
export { default as gyroLogoMark } from "./assets/gyro-logo.svg";
export { AntigravityMark } from "./antigravity-mark";
export {
  createInitialWorkbenchState,
  createNotification,
  createTerminalPane,
  canSendChat,
  defaultCliLaunchPreset,
  defaultCommandProfiles,
  defaultProviderStatuses,
  isMissionSession,
  missionDefaultProfile,
  missionWorkerPanes,
  normalizeCliLaunchPreset,
  isTransientWorkspacePath,
  isUserSelectedWorkspacePath,
  parseProviderHealthOutput,
  sanitizeStoredIdeState,
  editorBufferRecoveryCapacity,
  persistableDirtyEditorBuffers,
  prepareEditorBufferBatch,
  EDITOR_RECOVERY_MAX_BUFFERS,
  EDITOR_RECOVERY_MAX_BUFFER_CHARS,
  EDITOR_RECOVERY_MAX_TOTAL_CHARS,
  workbenchReducer,
  applyLaunchView,
  CLI_LAUNCH_PRESET_MAX_PANES,
  CHAT_GRID_MAX_SLOTS,
  chatProjectKey,
  chatGridReducer,
  chatPaneIdentity,
  createChatProjectLayout,
  createInitialChatGridState,
  normalizedChatProjectKey,
  persistableChatGridState,
  sanitizeStoredChatGridState,
} from "./workbench-state";
export {
  activeChatCompanionTab,
  BROWSER_COMPANION_DEFAULT_WIDTH,
  BROWSER_COMPANION_MAX_WIDTH,
  BROWSER_COMPANION_MIN_WIDTH,
  CHAT_COMPANION_DEFAULT_WIDTH,
  CHAT_COMPANION_MAX_WIDTH,
  CHAT_COMPANION_MIN_WIDTH,
  CHAT_COMPANION_OVERLAY_BELOW,
  shouldOverlayChatCompanion,
  chatCompanionPane,
  chatCompanionReducer,
  chatCompanionTabIds,
  chatCompanionTabLabels,
  clampBrowserCompanionWidth,
  clampChatCompanionWidth,
  clampChatPanelWidth,
  activeChatCompanionPanel,
  chatEnvironmentPaneKey,
  createInitialChatCompanionState,
  defaultChatEnvironmentVisible,
  discardedSideChatSessionIds,
  isChatCompanionTabId,
  resolveChatRailPanel,
  shouldRevealChatEnvironment,
  staleSideChatSessionIds,
  withoutSideChatSessions,
} from "./chat-companion";
export type {
  ChatCompanionAction,
  ChatCompanionPaneState,
  ChatCompanionState,
  ChatCompanionTabId,
  ChatCompanionWidthMode,
} from "./chat-companion";
export {
  sourceControlTotals,
  sourceControlTotalsBadge,
  sourceControlTotalsLabel,
  sourceControlTotalsScope,
} from "./source-control-stats";
export type { SourceControlTotals } from "./source-control-stats";
export { isSplitChatLayout, resolveBrowserReveal } from "./browser-reveal";
export { resolveCanvasReveal } from "./canvas-reveal";
export type {
  CanvasRevealDecision,
  CanvasRevealReason,
  CanvasRevealRequest,
} from "./canvas-reveal";
export {
  CHAT_CANVAS_LINK_SCHEME,
  chatCanvasLinkId,
  chatCanvasLinkPattern,
} from "./chat-canvas-links";
export type {
  BrowserRevealDecision,
  BrowserRevealReason,
  BrowserRevealRequest,
} from "./browser-reveal";
export {
  buildTerminalFailureContext,
  extractTerminalFileReferences,
  stripTerminalControl,
  terminalOutputHasError,
} from "./terminal-failure";
export {
  TerminalAttachmentActionsContext,
  useTerminalAttachmentActions,
} from "./terminal-attachment-actions";
export type { TerminalAttachmentActions } from "./terminal-attachment-actions";
export type {
  TerminalFailureContext,
  TerminalFailureSource,
  TerminalFileReference,
} from "./terminal-failure";
export {
  environmentActions,
  environmentFocus,
  projectFolderBranches,
} from "./environment-actions";
export type {
  EnvironmentAction,
  EnvironmentActionId,
  EnvironmentActionIntent,
  EnvironmentFocus,
  EnvironmentFocusState,
  ProjectFolderBranch,
} from "./environment-actions";
export {
  CLEAN_MACHINE_PRIMARY_PROVIDERS,
  preferredCleanMachineConnectProvider,
  resolveCleanMachinePath,
} from "./clean-machine-path";
export type {
  CleanMachinePath,
  CleanMachinePathInput,
  CleanMachineStep,
  CleanMachineStepId,
  CleanMachineStepStatus,
} from "./clean-machine-path";
export {
  createModelCatalogClient,
  MODEL_CATALOG_POLL_MS,
  MODEL_CATALOG_REFRESH_MS,
} from "./remote-model-catalog";
export type {
  ModelCatalogAddition,
  ModelCatalogRefresh,
} from "./remote-model-catalog";
export {
  applyProviderCapabilityManifest,
  CUSTOM_PROVIDER_PREFIX,
  defaultModelLabel,
  getProviderCatalogEntry,
  getProviderModel,
  isCustomProviderId,
  isPickerHiddenModel,
  isProviderId,
  isProviderExecutable,
  isProviderRuntimeUsable,
  normalizedConfig,
  providerApiKeyEnvName,
  providerCatalog,
  providerSupportsApiKey,
  providerAuthStatusAfterHealth,
  providerConnectionStatusFromRuntime,
  providerCapabilities,
  providerDefaultModel,
  providerDefaultModelId,
  providerHealthAfterSignInRejection,
  providerNeedsSignInRepair,
  PROVIDER_SIGN_IN_REJECTED_SUMMARY,
  providerSupportsUsage,
  providerUsesPlanAllowance,
  providersForConfig,
  selectedModelLabel,
  selectedReasoningEffort,
} from "./provider-catalog";
export {
  supportsFastMode,
  fastModeModelKey,
  fastModeConfigFromAction,
  pickerModelId,
  pickerModelLabel,
} from "./provider-fast-mode";
export {
  councilPreflightLabel,
  COUNCIL_COMING_SOON,
  COUNCIL_COMING_SOON_LABEL,
  defaultCouncilConfig,
  activeCouncilPresets,
  defaultCouncilPreset,
  toggleCouncilActivePreset,
  DEFAULT_COUNCIL_PRESETS,
  normalizedCouncilConfig,
  readyCouncilProviders,
  resolveCouncilSeatRequests,
} from "./council";
export { ModelRolesSettings } from "./model-roles-settings";
export { RoleTargetPicker } from "./role-target-picker";
export type { CouncilSeatRequest, CouncilSeatResolution } from "./council";
export {
  DEFAULT_MAX_ADVISOR_CALLS_PER_TURN,
  MAX_ADVISOR_CALLS_PER_TURN,
  MAX_REVIEWER_ROLES,
  MIN_ADVISOR_CALLS_PER_TURN,
  configuredModelRoleCount,
  configuredRoleSummary,
  defaultModelRolesConfig,
  formatModelRoleTarget,
  formatReviewerTargets,
  isRoleTargetProviderReady,
  modelRoleTargetKey,
  normalizeModelRoleTarget,
  normalizedModelRolesConfig,
  roleTargetSupportsFastMode,
} from "./model-roles";
export {
  DAILY_PACE_NOTICE_PERCENT,
  dailyPaceNotice,
  estimateTurnCost,
  formatTokenCount,
  isOutsizedTurn,
  ledgerWindowSpecsForProvider,
  ledgerWindows,
  ledgerWindowsCaption,
  PLAN_USAGE_NOTICE_THRESHOLDS,
  planUsageNotices,
  summarizeSessionCost,
  summarizeUsageSafety,
  weeklyLimitTokens,
} from "./usage-ledger";
export type {
  LedgerWindowView,
  PlanUsageNotice,
  SessionCostSummary,
  TurnCostEstimate,
  UsageSafetyNotice,
} from "./usage-ledger";
export type {
  ChatGridAction,
  WorkbenchAction,
  EditorBufferBatchUpdate,
} from "./workbench-state";
export {
  promoteQueuedMessage,
  selectQueuedMessageDelivery,
  updateSendingSessions,
} from "./chat-message-queue";
export type {
  QueuedDeliverySelection,
  QueuedMessageDelivery,
} from "./chat-message-queue";
export {
  createGlobalSearchTarget,
  globalSearchMatch,
  globalSearchMatchScore,
  GlobalSearchRanker,
  normalizedGlobalSearchText,
} from "./global-search";
export type {
  GlobalSearchMatch,
  GlobalSearchRange,
  GlobalSearchTarget,
} from "./global-search";
export {
  workspaceCommandRegistry,
  workspaceCommandForKeybinding,
  isWorkspaceEditorCommand,
  workspacePanelContributions,
  workspaceViewContainers,
} from "./workspace-shell";
export type {
  WorkspaceCommandDefinition,
  WorkspacePanelContribution,
  WorkspaceShellIcon,
  WorkspaceViewContainerContribution,
} from "./workspace-shell";
export {
  replaceWorkspaceSearchMatches,
  workspaceSearchFlags,
  workspaceSearchGlobs,
  workspaceSearchGlobText,
  workspaceSearchMatcher,
  workspaceSearchRequestFlags,
} from "./workspace-search";
export type { WorkspaceSearchFlags } from "./workspace-search";
export {
  isWorkspaceTrusted,
  normalizedWorkspaceTrustPath,
  workspaceTrustDecision,
} from "./workspace-trust";
export {
  workspaceModeDetail,
  workspaceModeLabel,
  workspaceModePopoverLabel,
  workspaceModeShortLabel,
  workspaceModeTechnicalHint,
  workspaceModeToastDetail,
  workspaceModeToastTitle,
} from "./workspace-mode";
export {
  MAX_WORKSPACE_FOLDERS,
  artifactsTabPath,
  artifactsTabWorkspace,
  absoluteWorkspaceFilePath,
  mergeWorkspaceRootFiles,
  normalizedWorkspaceFolderPath,
  workspaceFolderPaths,
  workspaceFilesForRoot,
  formatExplorerAskListing,
  planWorkspaceMove,
  workspaceRelativeFilePath,
  workspaceRootForPath,
  parseGyroWorkspaceFile,
  serializeGyroWorkspaceFile,
  normalizedWorkspaceFolderList,
} from "./workspace-project";
export type { GyroWorkspaceFile } from "./workspace-project";
export {
  assessWorkspaceRoots,
  relocateWorkspaceFolderPreferences,
  validateWorkspaceRoots,
  workspaceRootIdentity,
  workspaceRootIssueIsTransient,
  workspaceRootIssueMessage,
  workspaceRootIssueSummary,
} from "./workspace-roots";
export type { WorkspaceRootIssuesModel } from "./workspace-root-issues";
export type {
  WorkspaceRootHealth,
  WorkspaceRootInspection,
  WorkspaceRootIssue,
  WorkspaceRootIssueCode,
  WorkspaceRootStatus,
  WorkspaceRootValidation,
} from "./workspace-roots";
export {
  defaultWorkspaceUserSettings,
  normalizedWorkspaceScopedSettings,
  resolvedWorkspaceSettings,
  workspacePathExcluded,
  workspacePathMatchesGlob,
} from "./workspace-settings";
export {
  defaultWorkspaceEditorSettings,
  normalizedWorkspaceEditorSettings,
  workspaceRulerList,
} from "./workspace-editor-settings";
export type { WorkspaceEditorSettings } from "./workspace-editor-settings";
export {
  documentSymbolKindGlyph,
  documentSymbolKindLabel,
  documentSymbolPathAt,
  documentSymbolsFromLsp,
  flattenDocumentSymbols,
} from "./document-symbols";
export type {
  DocumentSymbol,
  DocumentSymbolRange,
  FlatDocumentSymbol,
} from "./document-symbols";
export { editorCursor, setEditorCursor, useEditorCursor } from "./editor-cursor";
export type { EditorCursorPosition } from "./editor-cursor";
export { DocumentOutline, EditorBreadcrumbs } from "./document-symbol-views";
export type { RevealDocumentSymbol } from "./document-symbol-views";
export {
  cliUpdateActionLabel,
  cliUpdateDismissKey,
  cliUpdateNoticeMessage,
  formatUpdateSize,
  shouldShowSidebarUpdate,
  updatePrimaryActionLabel,
  updateProgressPercent,
  updateSidebarLabel,
  updateSizeLabel,
  updateVersionTag,
} from "./update-state";
export { ArtifactsPage } from "./artifacts/artifacts-page";
export type { ArtifactsPageProps } from "./artifacts/artifacts-page";
export { ProjectsPage } from "./projects/projects-page";
export type { ProjectsPageProps } from "./projects/projects-page";
export type { GyroProject, GyroProjectFile } from "./projects/model";
export {
  projectDraftKey,
  projectFolderForPath,
  projectForChat,
  projectForSession,
  projectForStartedSession,
  projectIdFromDraftKey,
  projectSessionRoots,
} from "./projects/model";
export type {
  ArtifactCanvasFormat,
  ArtifactDetailResponse,
  ArtifactListPage,
  ArtifactListParams,
  ArtifactRevision,
  ArtifactsRuntime,
  ArtifactUpdatedEvent,
  StoredArtifact,
  StoredArtifactSummary,
} from "./artifacts/types";
export {
  AppChrome,
  AutomationsSurface,
  BrowserPreviewSurface,
  ChatThread,
  ReadOnlyChatMessage,
  ChatGridSurface,
  ChatSurface,
  ChatEnvironmentPopover,
  NEW_CHAT_DRAFT_KEY,
  CliUpdateBanner,
  ChatUtilityBar,
  CliWorkspaceSurface,
  CommandPaletteOverlay,
  DiffReviewSurface,
  DiffPreview,
  FileTree,
  IdeStatusBar,
  IdeSurface,
  ModelStandardPromptOverlay,
  ChatCloseConfirmOverlay,
  SessionDeleteConfirmOverlay,
  ProjectRemoveConfirmOverlay,
  providerNeedsSignIn,
  SettingsSurface,
  SettingsPanel,
  TerminalTerminateConfirmOverlay,
  TerminalPanel,
  ToolsSurface,
  WorkspaceToolPanel,
  WorkspaceHeader,
} from "./surfaces";
export {
  chatQuestionDismissalVersion,
  formatChatAnswers,
  latestChatQuestions,
  revealChatQuestion,
  subscribeChatQuestionDismissals,
  parseChatAnswers,
  parseChatQuestions,
  questionsFromPayload,
} from "./chat-questions";
export type {
  ChatQuestion,
  ChatQuestionAnswer,
  ChatQuestionRequest,
} from "./chat-questions";
export { ChatQuestionPopup, InlineMarkdown } from "./chat-question-popup";
export { ProviderLogo } from "./workspace-sidebar";
export {
  ChatTaskSuggestions,
  ChatTaskSuggestionsContext,
  chatTaskSuggestionsFromEvent,
  type ChatTaskModelChoice,
  type ChatTaskOrigin,
  type ChatTaskStart,
  type ChatTaskStatus,
  type ChatTaskSuggestion,
  type ChatTaskSuggestionHandlers,
  type ChatTaskSuggestionsController,
} from "./chat-task-suggestions";
export { ChatQuestionAnswers, ImplementPlanDock, PlanCard } from "./plan-mode";
export {
  assetUrlToPath,
  droppedFileUrls,
  fileUrlToPath,
  sendableChatImage,
  setChatMediaUrlDownloader,
  setOpenDroppedWorkspaceHandler,
  workspaceDropFromTransfer,
} from "./chat-media-transfer";
export {
  browserDictation,
  dictationAccessError,
  dictationDraft,
  setDictationAccessRequest,
  setSharedDictation,
} from "./dictation";
export type { DictationController, DictationListener } from "./dictation";
export type {
  ChatRailDiffTools,
  ChatRailTerminalTools,
  ModelFocusPeekContent,
  SideChatMessage,
  SideChatState,
} from "./surfaces";

export {
  comparisonScopeLabel,
  ScmReviewToolbar,
} from "./source-control-review";

export {
  languages,
  getLanguage,
  resolveLanguage,
  searchLanguages,
  editorFilePolicy,
} from "./editor/languages/registry";
export type {
  LanguageDefinition,
  LanguageInput,
  SyntaxSource,
} from "./editor/languages/types";
export {
  createSyntaxTheme,
  tokenRoles,
  tokenRoleAliases,
  normalizeTokenRole,
} from "./editor/themes/syntax-theme";
export { workspaceEditorColors } from "./editor/themes/workspace-colors";
export type { TokenRole, GyroSyntaxTheme } from "./editor/themes/syntax-theme";

export {
  terminalLaunchProfiles,
  terminalDefaultProfiles,
} from "./terminal-profiles";

export { ChatRun } from "./chat-run-view";
export { ChatRetryContext } from "./chat-retry-context";
export { ProviderSignInContext } from "./provider-sign-in-context";
export type {
  ProviderSignIn,
  ProviderSignInPhase,
  ProviderSignInState,
} from "./provider-sign-in-context";
export { WorkspacePathUndoContext } from "./workspace-path-undo";
export type {
  WorkspacePathUndoOffer,
  WorkspacePathUndoValue,
} from "./workspace-path-undo";
export type { ChatRetryState } from "./chat-retry-context";
export type { RunModel } from "./chat-run";
export {
  decideKeepAlive,
  isKeepAliveCommand,
  keepAliveBackoffMs,
  keepAliveKind,
  keepAliveStatusLabel,
  keepAliveTitle,
  keepAliveWatchesFromPanes,
  KEEP_ALIVE_MAX_RESTARTS,
} from "./chat-keep-alive";
export type {
  KeepAliveDecision,
  KeepAliveKind,
  KeepAlivePhase,
  KeepAliveWatch,
} from "./chat-keep-alive";
export { ChatKeepAlive } from "./chat-keep-alive-view";
export { chatTaskFromSession } from "./chat-tasks.ts";

export {
  dispatchCanvasAgent,
  type CanvasAgentOp,
  type CanvasAgentReply,
  type CanvasPreviewBox,
} from "./canvas-agent.ts";
export { restoreCompanionPanes } from "./chat-companion.ts";
export {
  PullRequestForm,
  type PullRequestDraft,
} from "./pull-request-form.tsx";

export type { CalendarSchedule } from "./types.ts";

export { ComposerContextCandidates } from "./composer-context.ts";

export {
  isSubagentLive,
  subagentElapsedMs,
  subagentTokensLabel,
  sortedSubagents,
  pendingSubagentApprovals,
  currentSubagentApprovals,
  mergeSubagentSnapshot,
  openSubagentTab,
  closeSubagentTab,
  nativeSubagentParents,
} from "./subagents";
export type {
  SubagentSnapshot,
  SubagentSurfaceState,
  SubagentTabState,
} from "./subagents";
export {
  sessionApprovalCounts,
  sessionQuestionCounts,
  pendingSessionQuestions,
  pendingSessionApprovals,
} from "./session-approvals";

export {
  WorkspaceRenameDialog,
  WorkspaceEditBar,
  type RenamePreviewFile,
} from "./workspace-rename";

export { currentChatDrag } from "./chat-session-drag";
export { CheckWorkContext, CheckWorkActivityContext, CheckWorkStatus, type CheckWorkActivity } from "./check-work-context";

export {
  FirstRunTour,
  type FirstRunTourProps,
} from "./first-run-tour-overlay";
export {CodeReviewPanel} from "./code-reviews/panel";
export type {CodeReviewRuntime,CodeReviewRun,CodeReviewFinding,CodeReviewSnapshot,CodeReviewDetail,ReviewerSetup} from "./code-reviews/types";
export {WorkflowDestination} from "./workflows/destination";
export type {WorkflowRuntime,WorkflowDefinition,WorkflowBinding,WorkflowRun,WorkflowJob,WorkflowDraft,WorkflowProject,WorkflowLibrary,WorkflowSetup,WorkflowExtractionRequest} from "./workflows/types";

export type { ComposerReviewer } from "./composer-inline-draft";

export { parseCouncilSynthesizerAction } from "./council-composer";

export type { BrowserTraceRuntime } from "./browser-trace";

export * from "./primitives";
export { WorkbenchScene } from "./workbench-scenes";

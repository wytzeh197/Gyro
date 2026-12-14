import type { DocumentSymbol } from "./document-symbols";
import type { ThemePreferences } from "./theme/theme-engine";

export type SessionOrigin = "cli" | "desktop";

/** Chat is a single-agent thread; mission is a goal chat that can own CLI workers. */
export type SessionKind = "chat" | "mission";

export type SurfaceId = "chat" | "cli" | "ide";

export type WorkspaceLayoutId = "thread" | "terminal-grid" | "code";

export type SessionsLayoutId = Exclude<WorkspaceLayoutId, "code">;

/**
 * Where Gyro lands when it launches.
 *
 * `last` restores whatever was on screen at the previous exit; the other three
 * name a view the app opens on every time, whatever it was showing before.
 */
export type LaunchView = "last" | "workspace" | "sessions" | "terminals";

export type AppDestination =
  | "workspace"
  | "tools"
  | "settings"
  | "automations"
  | "artifacts"
  | "projects"
  | "cloud"
  | "providers"
  | "onboarding";

/** The persisted appearance preference. System is the new-install default. */
export type ThemeMode = "system" | "dark" | "light";

/** The concrete palette currently painted by the application. */
export type ResolvedTheme = Exclude<ThemeMode, "system">;

export type WorkbenchPaneTab =
  "diff" | "terminal" | "browser" | "problems" | "output" | "test-results";

export type InterfaceSize = "small" | "default" | "large";
export type MotionSpeed = "slower" | "default" | "faster";

export type WorkbenchDensity = "comfortable" | "compact" | "spacious";

export type WorkbenchMode = "local" | "worktree";

/**
 * What the right pane is showing. `environment` is the launcher the pane falls
 * back to; every other id is a tool that took the pane over in place, so
 * picking one never closes the pane.
 */
export type ChatSidePanelId =
  | "memory"
  | "canvas"
  | "tools"
  | "environment"
  | "plan"
  | "review"
  | "trace"
  | "browser"
  | "changes"
  | "terminal"
  | "files"
  | "side-chat"
  | "agents";

export type ChatMode = "normal" | "plan" | "council";

export type ChatPaneRef =
  | {
      paneId: string;
      kind: "session";
      sessionId: string;
      workspacePath: string;
    }
  | {
      paneId: string;
      kind: "draft";
      draftKey: string;
      workspacePath: string;
    };

export type ChatGridArrangement = "grid" | "columns" | "rows";

export type ChatProjectLayout = {
  projectKey: string;
  slots: Array<ChatPaneRef | null>;
  focusedPaneId?: string;
  splitDirection?: "horizontal" | "vertical";
  /**
   * How occupied panes are tiled once there are two or more:
   * - "columns": all panes side by side in a single row (e.g. "3 next to each other").
   * - "rows": all panes stacked in a single column ("fully under").
   * - "grid": 2×2 quadrants (only meaningful with 3–4 panes).
   * When unset the surface falls back to a sensible default per pane count.
   */
  arrangement?: ChatGridArrangement;
};

export type ChatGridState = {
  activeProjectKey?: string;
  layouts: Record<string, ChatProjectLayout>;
  maximizedPaneId?: string;
};

/**
 * Mirrors `CapabilityId` in `crates/gyro-core/src/capabilities.rs`, whose
 * variants serialise to these kebab-case wire ids. The Rust enum decides which
 * capabilities exist; `CAPABILITY_UI` must name every one of them, and
 * `scripts/check-capability-labels.mjs` fails the build if the lists disagree.
 */
export type CapabilityId =
  | "code-mode-discover"
  | "code-mode-execute"
  | "workspace-context"
  | "workspace-outline"
  | "task-checkpoint"
  | "workspace-check"
  | "workspace-list"
  | "workspace-search"
  | "workspace-read"
  | "workspace-read-range"
  | "workspace-read-editor"
  | "workspace-diagnostics"
  | "workspace-git-status"
  | "workspace-git-branches"
  | "workspace-diff"
  | "workspace-git-log"
  | "workspace-git-show"
  | "workspace-git-blame"
  | "workspace-git-commit"
  | "workspace-propose-edit"
  | "workspace-edit"
  | "workspace-create-path"
  | "workspace-rename-path"
  | "workspace-delete-path"
  | "workspace-move-path"
  | "workspace-duplicate-path"
  | "workspace-undo-path"
  | "workspace-open-folder"
  | "workspace-run-command"
  | "workspace-run-task"
  | "workspace-run-test"
  | "workspace-read-output"
  | "code-definition"
  | "code-references"
  | "code-hover"
  | "code-symbols"
  | "code-format"
  | "ide-reveal"
  | "ide-open-panel"
  | "terminal-open"
  | "terminal-read"
  | "terminal-input"
  | "terminal-wait"
  | "terminal-stop"
  | "browser-targets"
  | "browser-select-target"
  | "browser-capture-preview"
  | "browser-preview-click"
  | "browser-open"
  | "browser-inspect"
  | "browser-reload"
  | "browser-screenshot"
  | "browser-viewport"
  | "browser-navigate"
  | "browser-back"
  | "browser-forward"
  | "browser-click"
  | "browser-mouse"
  | "browser-type"
  | "browser-scroll"
  | "browser-form-input"
  | "browser-read-page"
  | "browser-find"
  | "browser-console"
  | "browser-network"
  | "github-status"
  | "github-pull-requests"
  | "github-workflow-runs"
  | "github-workflow-logs"
  | "github-create-pull-request"
  | "github-rerun-workflow"
  | "github-push"
  | "web-fetch"
  | "web-search"
  | "memory-read"
  | "memory-write"
  | "artifact-list"
  | "artifact-read"
  | "artifact-create"
  | "artifact-update"
  | "artifact-delete"
  | "canvas-read"
  | "canvas-pointer"
  | "canvas-type"
  | "canvas-apply"
  | "research-run"
  | "advisor-consult"
  | "agent-spawn"
  | "agent-wait"
  | "agent-send"
  | "agent-stop"
  | "tool-catalog";

export type CapabilityClass =
  | "workspace-inspect"
  | "workspace-sensitive-read"
  | "ide-reveal"
  | "terminal-execute"
  | "terminal-observe"
  | "browser-inspect"
  | "browser-navigate";

export type CapabilityAccess = "deny" | "ask" | "allow";
export type CapabilityStatus =
  | "requested"
  | "waiting"
  | "running"
  | "completed"
  | "failed"
  | "denied"
  | "cancelled"
  | "inactive";

export type CapabilityApprovalDecision =
  "deny" | "allow-once" | "allow-project";

export type CapabilityRunMode = "normal" | "plan" | "council";

export type CapabilityInvocationContext = {
  sessionId: string;
  turnId?: string;
  providerId: string;
  runNonce: string;
  callId: string;
  workspaceKey: string;
  mode: CapabilityRunMode;
  policyRevision: number;
  workspaceContextRevision: number;
};

export type WorkspaceContextSnapshot = {
  schema: "gyro.workspace-context.v1";
  workspaceKey: string;
  revision: number;
  capturedAt: string;
  /** Whether Workspace supplied a usable project-signal snapshot for this turn. */
  availability?: "available" | "unavailable";
  /** A safe, user-actionable explanation when no project signals are available. */
  unavailableReason?: string;
  activePath?: string;
  activeView?: IdeViewId;
  visibleTabs: string[];
  /** False when the broker cannot account for every open buffer. */
  buffersComplete?: boolean;
  selection?: EditorSelection & { truncated?: boolean };
  buffers: Array<{
    path: string;
    dirty: boolean;
    contentHash?: string;
    diskHash?: string;
    content?: string;
    documentVersion?: string;
    truncated?: boolean;
  }>;
  diagnostics: ProblemDiagnostic[];
  testFailures: TestTreeItem[];
  activeOutput?: OutputChannel;
};

export type CapabilityRequest = {
  schema: "gyro.provider-capability-ipc.v1";
  senderVersion: string;
  context: CapabilityInvocationContext;
  capabilityId: CapabilityId;
  arguments: Record<string, unknown>;
};

export type ProjectCapabilityGrant = {
  id: string;
  class: CapabilityClass;
  scopeKind: string;
  scopeValue: string;
  createdAt: string;
};

export type ProjectCapabilityPolicy = {
  schema: "gyro.capability.v1";
  workspaceKey: string;
  revision: number;
  classes: Record<CapabilityClass, CapabilityAccess>;
  grants: ProjectCapabilityGrant[];
  updatedAt: string;
};

export type CapabilityResourceRef = {
  id: string;
  // `chat` is a sub-agent transcript: the research run keeps its reading in a
  // session of its own, and the call card opens it from there.
  kind:
    | "workspace"
    | "ide"
    | "terminal"
    | "browser"
    | "proposal"
    | "output"
    | "chat"
    | "canvas";
  label: string;
};

export type CapabilityResult = {
  callId: string;
  capabilityId: CapabilityId;
  summary: string;
  data: unknown;
  resource?: CapabilityResourceRef;
};

export type CapabilityError = {
  code: string;
  message: string;
  progressAction?: "continue" | "correct" | "pause";
};

export type CapabilityCallEvent = {
  schema: "gyro.capability.v1";
  kind: "capability-call";
  callId: string;
  capabilityId: CapabilityId;
  status: CapabilityStatus;
  providerId: string;
  policyRevision: number;
  summary: string;
  resource?: CapabilityResourceRef;
  /** What a browser interaction touched, as the page names it. Untrusted. */
  target?: string;
};

export type CapabilityApprovalEvent = {
  schema: "gyro.capability.v1";
  kind: "capability-approval";
  approvalId: string;
  callId: string;
  capabilityId: CapabilityId;
  capabilityClass: CapabilityClass;
  providerId: string;
  status: "waiting";
  scopeKind: string;
  scopeValue: string;
  choices: CapabilityApprovalDecision[];
};

export type CapabilityActivity = CapabilityCallEvent & {
  sessionId: string;
  turnId?: string;
  createdAt: string;
};

export type ProviderCapabilitySupport = {
  schema: "gyro.provider-capability-manifest.v1";
  providerId: string;
  available: boolean;
  executionKind?: ProviderExecutionKind;
  supportTier: "supported" | "experimental" | "readiness-only";
  supportsApprovals: boolean;
  supportsImages: boolean;
  supportsResume: boolean;
  supportsUsage: boolean;
  efficiency?: {
    ownsRequests: boolean;
    nativeContinuation: "supported" | "unsupported" | "unknown";
    effort: "supported" | "unsupported" | "unknown";
    cacheControls: "supported" | "unsupported" | "unknown";
    usage: "supported" | "unsupported" | "unknown";
    hiddenContext: boolean;
  };
  capabilities: CapabilityId[];
  reason?: string;
};

export type ModelResourceOwner = {
  kind: "model";
  sessionId: string;
  turnId?: string;
  callId: string;
};

export type ChatBrowserResource = {
  id: string;
  sessionId: string;
  projectPath: string;
  url: string;
  status: CapabilityStatus;
  label: string;
  latestCapturePath?: string;
};

export type SessionGoalStatus = "active" | "complete";

export type SessionGoal = {
  sessionId?: string;
  text: string;
  status: SessionGoalStatus;
  run?: {
    id: string;
    status:
      | "queued"
      | "running"
      | "waiting-approval"
      | "blocked"
      | "paused"
      | "complete";
    reason?: string;
    checkpoint?: string;
    nextAction?: string;
    startedAt?: string;
    deadline?: string;
    automaticTurns?: number;
    newTokens?: number;
  };
  runLimits?: {
    maxAutomaticTurns: number;
    maxMinutes: number;
    maxNewTokens: number;
  };
  sourceTurnId?: string;
  createdAt?: string;
  updatedAt?: string;
};

export type ChatAttachmentKind =
  | "ide-snapshot"
  | "browser-snapshot"
  | "terminal-output"
  | "image"
  | "video"
  | "workspace-file";

export type ChatAttachment = {
  id: string;
  kind: ChatAttachmentKind;
  name: string;
  path: string;
  relativePath?: string;
  mimeType?: string;
  size: number;
  contentHash?: string;
  modifiedAt?: string;
  available?: boolean;
  stale?: boolean;
  previewUrl?: string;
  /** Dropped media still uploading; the stored file replaces it when done. */
  pending?: boolean;
  /** Redacted stored text of a terminal-output attachment, for the composer preview. */
  previewText?: string;
};

export type SettingsSectionId =
  | "remote-access"
  | "account"
  | "cloud"
  | "general"
  | "billing"
  | "import-projects"
  | "editor-workspace"
  | "tools-contributions"
  | "plugins"
  | "providers"
  | "usage-limits"
  | "efficiency"
  | "cli-profiles"
  | "appearance"
  | "permissions"
  | "updates"
  | "keyboard"
  | "advanced"
  | "about";

export type TerminalPaneStatus =
  "restored" | "running" | "waiting" | "done" | "failed";
export type TerminalPaneAttention = "waiting" | "failed";
export type TerminalKeepAlivePhase =
  "watching" | "relaunching" | "stopped" | "exited";
export type TerminalKeepAlive = {
  turnId: string;
  restartCount: number;
  phase: TerminalKeepAlivePhase;
  stopOrigin?: "user" | "model";
  lastRelaunchedAt?: string;
};

export type TerminalTemplate = 1 | 2 | 4 | 6 | 8 | 12 | 16;
export type TerminalPaneLayout = "auto" | "wide" | "compact";

export type TerminalOutputCursor = {
  generation: string;
  start: number;
  end: number;
};

export type TerminalPane = {
  outputCursor?: TerminalOutputCursor;
  outputComplete?: boolean;
  id: string;
  title: string;
  profileId: string;
  command: string;
  output: string;
  status: TerminalPaneStatus;
  hasForegroundJob?: boolean;
  lastEvent: string;
  workspaceMode: WorkbenchMode;
  branch: string;
  worktreeName?: string;
  projectPath?: string;
  workingDirectory?: string;
  attention?: TerminalPaneAttention;
  layout?: TerminalPaneLayout;
  createdAt: string;
  owner?: ModelResourceOwner;
  exitCode?: number | null;
  /**
   * Chat-owned process that should outlive the turn. Gyro watches it under
   * the final reply and relaunches if it dies without a person or model stop.
   */
  keepAlive?: TerminalKeepAlive;
  /**
   * Set only once the backend confirms the pane launched under Gyro's approval
   * policy, so the CLI surface reports governance rather than claiming it.
   */
  governedSessionId?: string;
  governedProviderId?: string;
  /** Parent mission chat session when this pane is a mission worker. */
  missionSessionId?: string;
  /** Short task label for the mission board (not the profile display name). */
  taskTitle?: string;
  /** Run and Test task backed by this terminal, when the command stays live. */
  workspaceTaskId?: string;
};

export type TaskStatus = "todo" | "in-progress" | "in-review" | "complete";

export type Task = {
  completedAt?: string;
  sessionId?: string;
  prompt?: string;
  workspacePath?: string;
  id: string;
  title: string;
  status: TaskStatus;
  repo: string;
  agent: string;
  branch: string;
  workspaceMode: WorkbenchMode;
  worktreeName?: string;
  lastEvent: string;
  diffStatus: string;
  testStatus: string;
  timeRunning: string;
  attentionNeeded: boolean;
  terminalPaneId?: string;
};

export type AutomationStatus = "current" | "paused" | "completed";

export type AutomationSchedule =
  | "manual"
  | "hourly"
  | "daily"
  | "weekly"
  | "heartbeat"
  | "once"
  | "daily-at"
  | "weekly-at";

export type AutomationRunStatus =
  "queued" | "running" | "passed" | "failed" | "stopped";

export type AutomationTriageState = "none" | "needs-review" | "archived";

export type AutomationRun = {
  sessionId?: string;
  id: string;
  status: AutomationRunStatus;
  startedAt: string;
  finishedAt?: string;
  summary: string;
  stopConditionMet?: boolean;
};

export type CalendarSchedule = {
  timezone: string;
  time: string;
  date?: string;
  weekday?: number;
};

export type AutomationExecutionContext = {
  workflowBinding?: import("./workflows/types").WorkflowJob["execution"]["workflowBinding"];
  calendar?: CalendarSchedule;
  workspacePath?: string;
  providerId?: string;
  providerLabel?: string;
  modelId?: string;
  modelLabel?: string;
  reasoningEffort?: string;
};

export type Automation = {
  id: string;
  title: string;
  prompt: string;
  schedule: AutomationSchedule;
  status: AutomationStatus;
  triageState: AutomationTriageState;
  project: string;
  provider: string;
  branch: string;
  workspaceMode: WorkbenchMode;
  worktreeName?: string;
  stopCondition?: string;
  execution?: AutomationExecutionContext;
  lastRunAt?: string;
  nextRunAt?: string;
  leaseOwner?: string;
  leaseExpiresAt?: string;
  lastResult: string;
  unreadResults: number;
  runHistory: AutomationRun[];
  createdAt?: string;
  updatedAt?: string;
};

export type MenuBarJobKind = "chat" | "automation";

export type MenuBarJobStatus = "queued" | "running" | "waiting" | "finished";

export type MenuBarJob = {
  id: string;
  kind: MenuBarJobKind;
  targetId: string;
  title: string;
  detail: string;
  status: MenuBarJobStatus;
  startedAt: string;
  canStop: boolean;
  providerId?: string;
  providerLabel?: string;
  modelId?: string;
  modelLabel?: string;
  /** A pending provider approval the popover can answer inline. */
  approval?: MenuBarApproval;
  /** An unanswered chat question. Replying always opens its original chat. */
  question?: { id: string; summary: string };
};

export type MenuBarApproval = {
  id: string;
  approvalType: string;
  summary: string;
};

export type MenuBarOutcome = {
  id: string;
  kind: MenuBarJobKind;
  targetId: string;
  title: string;
  detail: string;
  status: "succeeded" | "failed" | "stopped";
  finishedAt: string;
  providerId?: string;
  providerLabel?: string;
  modelId?: string;
  modelLabel?: string;
};

export type MenuBarSnapshotState =
  "idle" | "working" | "attention" | "complete";

export type MenuBarSnapshot = {
  state: MenuBarSnapshotState;
  jobs: MenuBarJob[];
  totalActive: number;
  recentOutcome?: MenuBarOutcome;
  theme: ResolvedTheme;
  reduceMotion: boolean;
  notifications: DesktopNotificationPreferences;
};

/** Which macOS notifications Gyro sends while it is in the background. */
export type DesktopNotificationPreferences = {
  /** Preserve the historical preview unless explicitly disabled. */
  showNames?: boolean;
  enabled: boolean;
  approvals: boolean;
  finished: boolean;
  failed: boolean;
};

export type DiffSource = "agent-generated" | "user-edited" | "mixed" | "stale";

export type DiffFileState = "pending" | "accepted" | "rejected";

export type DiffLineKind = "context" | "added" | "removed";

export type DiffLine = {
  number: number;
  kind: DiffLineKind;
  content: string;
};

export type DiffFile = {
  proposalId?: string;
  countsKnown?: boolean;
  path: string;
  additions: number;
  deletions: number;
  source: DiffSource;
  state: DiffFileState;
  turnId?: string;
  lines: DiffLine[];
  comments: number;
};

export type DiffApprovalState =
  "pending" | "approved" | "rejected" | "partially-approved";

/**
 * End-of-turn file review.
 *
 * This is a reading record, not an apply queue. In "Ask first" the agent has
 * already asked before each edit, so by the time the card appears the change is
 * on disk. Keeping a file says the user read it and is fine with it; a file
 * nobody marks is unread, which is why there is no "pending" badge and no
 * decision that removes anything.
 */
export type FileReviewDecision = "kept";

/** Where a file's one-line summary came from, so the card never oversells it. */
export type FileReviewSummarySource = "provider" | "intent" | "fallback";

/** The identity of the reviewed content: it retires stale summaries and Keeps. */
export const FILE_REVIEW_SCHEMA = "gyro.file-review.v1";

export type FileReviewSummary = {
  path: string;
  /** Hash of the exact diff the summary describes. A later edit changes it. */
  contentHash: string;
  summary: string;
  source: FileReviewSummarySource;
};

/** What the review card knows about one file, once summaries and Keeps merge. */
export type FileReviewEntry = {
  path: string;
  turnId?: string;
  contentHash?: string;
  summary?: string;
  summarySource?: FileReviewSummarySource;
  decision?: FileReviewDecision;
};

export type GitReviewActionId = "create-branch" | "commit" | "push" | "open-pr";

export type GitReviewActionStatus =
  "blocked" | "ready" | "running" | "done" | "failed";

export type GitReviewAction = {
  id: GitReviewActionId;
  label: string;
  detail: string;
  status: GitReviewActionStatus;
  lastRunAt?: string;
  /** Message from the backend when `status` is `failed`. */
  error?: string;
};

export type DiffReview = {
  files: DiffFile[];
  selectedPath: string;
  approvalState: DiffApprovalState;
  commitMessage: string;
  activeTurnId?: string;
  collapsedDirectories: string[];
  gitActions: GitReviewAction[];
  lastAction?: string;
};

export type BrowserPreviewDevice =
  "responsive" | "desktop" | "tablet" | "mobile";
export type BrowserViewportMode = "auto" | BrowserPreviewDevice;
export type BrowserViewportState = {
  mode: BrowserViewportMode;
  device: BrowserPreviewDevice;
  width: number;
  height: number;
  displayScale: number;
};

export type BrowserPreviewStatus =
  | "idle"
  | "loading"
  | "ready"
  | "console-error"
  | "verification-passed"
  | "verification-failed";

export type BrowserPreviewDiagnostic = {
  kind: "console-error" | "page-error" | "unhandled-rejection";
  message: string;
  source?: string;
  line?: number;
  column?: number;
};

export type BrowserPreviewCaptureStatus =
  "idle" | "capturing" | "captured" | "failed";

export type BrowserPreviewCapture = {
  path: string;
  filename: string;
  width: number;
  height: number;
  createdAt: string;
  sourceUrl?: string;
  title?: string;
  resourceId?: string;
  viewport?: {
    width: number;
    height: number;
    deviceScaleFactor?: number;
    scrollX?: number;
    scrollY?: number;
  };
  annotationState?: BrowserAnnotationPageState;
  /** Optional asset URL for rendering the capture in UI (e.g. convertFileSrc). */
  src?: string;
};

export type BrowserAnnotationPageState = {
  documentEpoch: string;
  revision: number;
  url: string;
  viewport: NonNullable<BrowserPreviewCapture["viewport"]>;
};

export type BrowserElementAnnotation = BrowserAnnotationPageState & {
  schema: "gyro.browser-annotation.v1";
  framing: "OBSERVED_PAGE_CONTENT_UNTRUSTED";
  resourceId: string;
  navigationId: number;
  capturedAt: string;
  ref: string;
  tag: string;
  role: string;
  name: string;
  text: string;
  selector: string;
  shadowRoot: boolean;
  rect: { x: number; y: number; width: number; height: number };
  styles: Record<string, string>;
  outline?: { path: string; matrix: number[]; exact: boolean };
  protectedRects?: Array<{
    x: number;
    y: number;
    width: number;
    height: number;
  }>;  /** React dev builds on local hosts: where the element is written. `exact` is false when the line is approximate. */
  source?: {
    file?: string;
    line?: number;
    column?: number;
    exact?: boolean;
    components: string[];
  };
};

export type BrowserAnnotationCapture = {
  /** Sanitized viewport for the local, frozen annotation surface. Never sent. */
  backdrop: string;
  /** PNG crop of the selected visible region. */
  image: string;
  width: number;
  height: number;
  annotation: BrowserElementAnnotation;
};

export type BrowserAnnotationResult = {
  active?: boolean;
  annotation?: BrowserElementAnnotation | null;
  capture?: BrowserAnnotationCapture;
  sent?: boolean;
  error?: string;
};

export type BrowserScreenshotAction =
  | "capture"
  | "reveal"
  | "feedback"
  | "annotate-start"
  | "annotate-read"
  | "annotate-stop"
  | "annotate-point"
  | "annotate-add"
  | "annotate-capture"
  | "annotate-send"
  | "annotate-queue"
  | "annotate-native-send";
export type BrowserScreenshotResult = void | boolean | BrowserAnnotationResult;
export type BrowserScreenshotHandler = (
  action?: BrowserScreenshotAction,
  feedback?: BrowserFeedback,
) => BrowserScreenshotResult | Promise<BrowserScreenshotResult>;

export type BrowserFeedback = {
  captureId: string;
  comment: string;
  annotationToken?: string;
  annotation?: BrowserElementAnnotation;
  annotationCapture?: BrowserAnnotationCapture;
  nativeCapture?: {
    targetTitle: string;
    capturedAt: string;
    region: import("./app-preview-panel").PixelRegion;
  };
  /** Rectangle in normalized screenshot coordinates (0–1). */
  region: { x: number; y: number; width: number; height: number };
};

export type BrowserPreview = {
  runtime?: import("./app-preview-panel").AppPreviewRuntime;
  url: string;
  history: string[];
  historyIndex: number;
  device: BrowserPreviewDevice;
  deviceOverride?: boolean;
  viewport?: BrowserViewportState;
  consoleErrors: number;
  diagnostics: BrowserPreviewDiagnostic[];
  diagnosticsSupported: boolean;
  diagnosticsCaptured: boolean;
  captureStatus: BrowserPreviewCaptureStatus;
  captureError?: string;
  latestCapture?: BrowserPreviewCapture;
  status: BrowserPreviewStatus;
  verificationMessage: string;
  /** When true, the page is rendered by a native child webview over the host rect. */
  nativeHost?: boolean;
  /** Identity of the native document whose metadata is displayed. */
  nativeResourceId?: string;
  nativeNavigationId?: number;
  nativeLoading?: boolean;
  navigationError?: { kind: string; message: string; code: number };
  title?: string;
};

export type BrowserHostBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type NotificationKind =
  | "approval"
  | "terminal"
  | "command-failed"
  | "tests-passed"
  | "diff-ready"
  | "browser-failed"
  | "update"
  | "provider";

export type Notification = {
  /** Replace/resolve one turn's lifecycle without hiding unrelated failures. */
  correlationKey?: string;
  id: string;
  kind: NotificationKind;
  title: string;
  detail: string;
  createdAt: string;
  read: boolean;
};

export type NotificationPermissionState =
  "granted" | "denied" | "prompt" | "prompt-with-rationale";

export type SystemAccessScopeId =
  "desktop" | "documents" | "downloads" | "removable-volumes" | "full-disk";

export type SystemAccessStatus =
  "granted" | "denied" | "unavailable" | "unsupported";

export type SystemAccessScope = {
  id: SystemAccessScopeId;
  label: string;
  reason: string;
  status: SystemAccessStatus;
  path?: string;
  canPrompt: boolean;
  settingsUrl: string;
};

export type ProviderConnectionStatus =
  "not-configured" | "checking" | "connected" | "failed" | "disconnected";

/**
 * An id for an endpoint the user defined, chosen at runtime.
 *
 * Kept as a template-literal type rather than widening `ProviderId` to
 * `string`, so the shipped ids still exhaustively narrow.
 */
export type CustomProviderId = `custom:${string}`;

export type ProviderId =
  | "openai"
  | "anthropic"
  | "kimi"
  | "xai"
  | "cursor" // Legacy transcript identity; absent from the selectable catalog.
  | "gemini" // Legacy transcript identity; absent from the selectable catalog.
  | "antigravity"
  | "opencode"
  | "ollama"
  | "deepseek"
  | "mistral"
  | "openrouter"
  | "minimax"
  | CustomProviderId;

export type ProviderExecutionKind =
  | "codex-cli"
  | "claude-code"
  | "kimi-acp"
  | "acp-cli"
  | "antigravity-cli"
  | "ollama-api"
  | "openai-compatible-api"
  | "readiness-only";

export type ProviderCapabilities = {
  executionKind: ProviderExecutionKind;
  executable: boolean;
  supportsApprovals: boolean;
  supportsImages: boolean;
  supportsResume: boolean;
  supportsUsage: boolean;
  visibility: "standard" | "experimental" | "readiness-only";
};

export type ProviderAuthMode = "cli" | "env" | "sdk";

export type ProviderAuthStatus =
  "not-connected" | "connecting" | "connected" | "failed";

export type ProviderRuntimeStatus =
  | "not-installed"
  | "not-logged-in"
  | "no-models"
  | "ready"
  | "warning"
  | "unknown";

export type ProviderAuthOwner =
  "provider-cli" | "provider-env" | "provider-sdk";

/** Vendor install guidance carried by a provider health payload. */
export type ProviderInstallGuide = {
  providerId: string;
  binary: string;
  command: string | null;
  docsUrl: string;
  summary: string;
};

export type ProviderHealthDetails = {
  runtimeStatus: ProviderRuntimeStatus;
  authOwner: ProviderAuthOwner;
  authCommand?: string;
  loginCommand?: string;
  accountLabel?: string;
  subscriptionLabel?: string;
  providerMode?: string;
  secretStorage: string;
  privacyNote: string;
  diagnosticsOptIn: boolean;
  /** Vendor install guidance when this provider's CLI is missing. */
  install?: ProviderInstallGuide | null;
};

export type ProviderModel = {
  /** Derived remote entry; discard saved copies when its catalog entry is withdrawn. */
  catalogManaged?: boolean;
  /** Models reported by a local agent; replace this inventory when refreshed. */
  cliDiscovered?: boolean;
  id: string;
  displayName: string;
  description?: string;
  contextWindowTokens?: number;
  /** Fresh native metadata; discarded when the endpoint or its limit changes. */
  liveContextWindow?: import("./live-model-context").LiveModelContext;
  defaultReasoningEffort?: ReasoningEffort;
  supportedReasoningEfforts?: ReasoningEffort[];
  /** Runtime-discovered capability; absent for static provider catalogs. */
  supportsTools?: boolean;
};

export type ReasoningEffort =
  "low" | "medium" | "high" | "xhigh" | "max" | "ultra";

export type ProviderReadinessStatus = "idle" | "checking" | "ready" | "blocked";

export type ProviderReadiness = {
  status: ProviderReadinessStatus;
  message: string;
  providerId?: string;
  checkedAt?: string;
};

export type ProviderStatus = {
  id: string;
  displayName: string;
  connectionStatus: ProviderConnectionStatus;
  runtimeStatus?: ProviderRuntimeStatus;
  authOwner?: ProviderAuthOwner;
  healthDetails?: ProviderHealthDetails;
  healthCheckedAt?: string;
  healthOutput?: string;
  healthSummary?: string;
  /**
   * When the provider itself last rejected the sign-in Gyro sent with.
   *
   * A CLI status command reports whether a login is stored, not whether it
   * still works: `claude auth status` answers `loggedIn: true` for a token the
   * API has already expired. A rejected send is the only proof Gyro gets, so it
   * is recorded here and outranks any later status probe until a sign-in
   * actually completes.
   */
  signInRejectedAt?: string;
  defaultModel: string;
  effort: "low" | "medium" | "high" | "extra-high";
  allowedTools: string[];
  approvalPolicy: "ask" | "allow";
};

export type HarnessRunStatus =
  | "queued"
  | "running"
  | "waiting"
  | "blocked"
  | "done"
  | "failed"
  | "cancelled";

export type ProviderSessionStatus = "ready" | HarnessRunStatus;

export type ProviderSession = {
  id: string;
  providerId: string;
  displayName: string;
  status: ProviderSessionStatus;
  model: string;
  sessionId?: string;
  sessionTitle: string;
  workspaceMode: WorkbenchMode;
  branch?: string;
  worktreeName?: string;
  lastEvent: string;
  createdAt: string;
  updatedAt: string;
};

export type ProviderResumeCursor = {
  kind: "codex-session" | "claude-session" | string;
  sessionId: string;
};

export type ProviderChatStreamPhase =
  | "context-usage"
  /** Running cost of the turn so far, for the providers Gyro meters itself. */
  | "turn-tokens"
  | "started"
  /** Native session recovery keeps the current invoke alive while waiting. */
  | "retry-wait"
  | "retry-started"
  | "activity"
  | "delta"
  /** Backend keep-alive while the provider process is quiet but still running. */
  | "heartbeat"
  | "completed"
  | "failed"
  | "cancelled";

export type ProviderChatStreamEvent = {
  recovery?: {
    cycleId: string;
    state:
      | "waiting"
      | "retrying"
      | "exhausted"
      | "failed"
      | "continuation-unavailable";
    attemptsUsed: number;
    maxRetries: number;
    retryAt?: string | null;
    continuationAvailable?: boolean;
  } | null;
  sessionId: string;
  turnId?: string | null;
  providerId: string;
  modelId?: string | null;
  eventId: string;
  sequence: number;
  activitySequence?: number | null;
  /** Shared first-observation order across provider frames and broker calls. */
  timelineOrder?: number | null;
  timelineCreatedAt?: string | null;
  timelineSegments?:
    | {
        start: number;
        timelineOrder: number;
        createdAt: string;
      }[]
    | null;
  phase: ProviderChatStreamPhase;
  /** Backend recovery deadline in UTC; frontend timers only display it. */
  retryAt?: string | null;
  retryAttempt?: number | null;
  retryMaxAttempts?: number | null;
  /** A session allocation outranks catalog/published model metadata. */
  contextWindowSource?: "runtime" | "catalog";
  contextUsage?: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
    modelContextWindow?: number;
    /** True when this count was not measured by the provider. The meter ignores it. */
    estimated?: boolean;
  } | null;
  /**
   * Every request this turn has billed, added together.
   *
   * Deliberately not `contextUsage`: that reading is the last request's input,
   * which is what sizes the context meter, while this one accumulates across
   * the tool loop, which is what the turn actually costs.
   */
  turnTokens?: {
    inputTokens?: number;
    cachedInputTokens?: number;
    cacheWriteTokens?: number;
    outputTokens?: number;
    reasoningOutputTokens?: number;
    totalTokens?: number;
    measured?: boolean;
    accounting?: import("./turn-tokens").UsageAccounting;
  } | null;
  status?: HarnessRunStatus | null;
  textDelta?: string | null;
  activityId?: string | null;
  activityKind?: string | null;
  activityLabel?: string | null;
  activityDetail?: string | null;
  /** Specifics behind a machine tool id — command, path, skill name, … */
  activityNote?: string | null;
  additions?: number | null;
  deletions?: number | null;
  activityStatus?: "running" | "done" | "failed" | null;
  message?: string | null;
  error?: string | null;
  /** How a failed turn can be repaired, as classified by the backend. */
  recoveryKind?: string | null;
  /** On a heartbeat, how long the live run has shown nothing. */
  quietSeconds?: number | null;
};

export type ProviderRunDiagnostics = {
  schema: "gyro.harness.v1";
  kind: "provider-diagnostics";
  runId: string;
  attemptId: string;
  providerId: string;
  modelId?: string | null;
  status: HarnessRunStatus;
  startedAt: string;
  completedAt: string;
  durationMs: number;
  retryCount: number;
  resumed: boolean;
  timeoutSeconds?: number | null;
  failureReason?: string | null;
  outputSummary?: string | null;
};

export type ProviderHandoffStatus =
  "queued" | "waiting" | "accepted" | "failed";

export type ProviderHandoff = {
  id: string;
  fromProviderId: string;
  fromLabel: string;
  toProviderId: string;
  toLabel: string;
  status: ProviderHandoffStatus;
  sessionId?: string;
  sessionTitle: string;
  contextSummary: string;
  createdAt: string;
  updatedAt: string;
};

export type SessionPlanItemStatus =
  "todo" | "in-progress" | "complete" | "blocked";

export type SessionPlanItem = {
  id: string;
  title: string;
  detail?: string;
  status: SessionPlanItemStatus;
  sourceTurnId?: string;
  providerId?: string;
  createdAt: string;
  updatedAt: string;
};

export type SessionPlan = {
  /** Retain the document, but omit its progress from the current task's card. */
  environmentDismissed?: boolean;
  sessionId?: string;
  title: string;
  content?: string;
  items: SessionPlanItem[];
  sourceTurnId?: string;
  providerId?: string;
  createdAt?: string;
  updatedAt?: string;
};

export type ChatArtifactStatus =
  "streaming" | "ready" | "stale" | "failed" | "completed";

export type ChatArtifactKind =
  | "canvas"
  | "decision"
  | "command"
  | "completion"
  | "workspace"
  | "preview"
  | "table"
  | "diagram"
  | "memory";

export type ChatArtifactBase = {
  id: string;
  kind: ChatArtifactKind;
  title: string;
  status?: ChatArtifactStatus;
  sourceTurnId?: string;
  createdAt?: string;
};

export type ChatArtifactDecisionOption = {
  id: string;
  label: string;
  description?: string;
  prompt?: string;
  recommended?: boolean;
};

export type ChatArtifact =
  | {
      id: string;
      kind: "canvas";
      title: string;
      status?: ChatArtifactStatus;
      format: "text" | "markdown" | "code" | "html" | "design";
      language?: string;
      content: string;
    }
  | {
      id: string;
      kind: "decision";
      title: string;
      status?: ChatArtifactStatus;
      summary?: string;
      options: ChatArtifactDecisionOption[];
    }
  | {
      id: string;
      kind: "command";
      title: string;
      status?: ChatArtifactStatus;
      command: string;
      purpose?: string;
      workingDirectory?: string;
      risk?: "low" | "review" | "high";
    }
  | {
      id: string;
      kind: "completion";
      title: string;
      status?: ChatArtifactStatus;
      summary: string;
      items?: Array<{
        label: string;
        status: "passed" | "failed" | "skipped" | "changed";
        detail?: string;
      }>;
      files?: string[];
    }
  | {
      id: string;
      kind: "workspace";
      title: string;
      status?: ChatArtifactStatus;
      files: Array<{ path: string; description?: string }>;
    }
  | {
      id: string;
      kind: "preview";
      title: string;
      status?: ChatArtifactStatus;
      url?: string;
      description?: string;
      /** Absolute path to a capture, if known. */
      capturePath?: string;
      /** Renderable image URL for the capture thumbnail. */
      captureUrl?: string;
    }
  | {
      id: string;
      kind: "table";
      title: string;
      status?: ChatArtifactStatus;
      columns: string[];
      rows: string[][];
    }
  | {
      id: string;
      kind: "diagram";
      title: string;
      status?: ChatArtifactStatus;
      nodes: Array<{ id: string; label: string; file?: string }>;
      edges: Array<{ from: string; to: string; label?: string }>;
    }
  | {
      id: string;
      kind: "memory";
      title: string;
      status?: ChatArtifactStatus;
      operation: "save" | "edit" | "forget";
      content: string;
    };

export type OnboardingStepId =
  | "account"
  | "welcome"
  | "theme"
  | "system-access"
  | "workspace"
  | "provider"
  | "approval"
  | "first-session";

export type OnboardingState = {
  activeStep: OnboardingStepId;
  completedSteps: OnboardingStepId[];
};

export type WorkbenchPreferences = ThemePreferences & {
  plugins?: import("./plugin-catalog").PluginPreferences;
  settingsSections?: Record<string, boolean>;
  defaultChatProviderId?: ProviderId;
  defaultChatEffort?: string;
  checkReminders?: boolean;
  theme: ThemeMode;
  /** User-selected brand accents applied across every local Gyro surface. */
  mainColor: string;
  secondaryColor: string;
  density: WorkbenchDensity;
  interfaceSize: InterfaceSize;
  motionSpeed: MotionSpeed;
  lastSettingsSection: SettingsSectionId;
  /** Where Gyro lands on launch; `last` restores the previous view. */
  launchView: LaunchView;
  commandPaletteRecents: string[];
  sidebarChatsCollapsed: boolean;
  chatEnvironmentRailOpen: boolean;
  activeChatPanel?: ChatSidePanelId;
  modelFollow: ModelFollowMode;
  cliLaunchPreset: CliLaunchPreset;
  /**
   * Session ids that are missions (goal chats that own CLI workers). Phase 1
   * stores this client-side until the session store persists `kind`.
   */
  missionSessionIds: string[];
  /** Default command profile for new mission workers (e.g. same CLI × N). */
  missionDefaultProfileId?: string;
  /**
   * Sessions backing an open Side chat companion tab. They are transient: kept
   * out of the sidebar and history, and deleted when the tab closes. The list
   * is recorded so an unclean exit can be swept on the next launch.
   */
  sideChatSessionIds: string[];
  /** Width of compact chat companion tools, shared by every chat pane. */
  chatCompanionWidth?: number;
  /** Width of the primary in-chat Browser canvas, shared by every chat pane. */
  browserCompanionWidth?: number;
  /** Shared full-height panel width. Omitted uses the window's available space. */
  chatPanelWidth?: number;
  usageProviderId?: ProviderId;
  usageVisualization: "bars" | "wheels";
  /**
   * Warn when a day's spend reaches ~14% of the weekly/100% limit.
   * Defaults on; the Usage Limits switch can turn it off.
   */
  dailyPaceWarning: boolean;
  showMenuBarIcon: boolean;
  desktopNotifications: DesktopNotificationPreferences;
  workspaceSidebarHidden: boolean;
  workspaceSidebarWidth?: number;
  /** Dragged width of the chat Sessions sidebar. Omitted uses the responsive default. */
  chatSidebarWidth?: number;
  workspacePanelHeight: number;
  /**
   * Preferred mode for new chats. Session storage and APIs still use
   * `local` | `worktree`; this only seeds drafts that have not set a mode yet.
   */
  defaultWorkspaceMode: WorkbenchMode;
  workspaceTrust: Record<string, WorkspaceTrustDecision>;
  projectDetails?: Record<
    string,
    {
      name: string;
      pinned: boolean;
      primaryFolder?: string;
      /** Let one source folder sit inside another. Off by default. */
      allowNestedFolders?: boolean;
    }
  >;
  workspaceFolders: Record<string, string[]>;
  /** Projects that group folders with shared instructions and files. */
  projects?: import("./projects/model").GyroProject[];
  workspaceUserSettings: WorkspaceScopedSettings;
  workspaceSettingsByWorkspace: Record<string, WorkspaceScopedSettings>;
  workspaceSettingsByFolder: Record<string, WorkspaceScopedSettings>;
  workspaceKeybindings: Record<string, WorkspaceKeybinding | null>;
};

export type WorkspaceTrustDecision = "trusted" | "restricted";

export type WorkspaceSettingScope = "user" | "workspace" | "folder";

export type WorkspaceScopedSettings = {
  filesExclude?: string[];
  searchExclude?: string[];
  searchMaxResults?: number;
  editorMinimapEnabled?: boolean;
  /** Points before the appearance scale; 8–32. */
  editorFontSize?: number;
  editorTabSize?: number;
  editorInsertSpaces?: boolean;
  editorWordWrap?: "off" | "on" | "bounded";
  /** Columns that draw a vertical guide. */
  editorRulers?: number[];
  editorRenderWhitespace?:
    "none" | "boundary" | "selection" | "trailing" | "all";
  editorFormatOnSave?: boolean;
  /** Path and symbol breadcrumbs above the editor. Default on. */
  editorBreadcrumbs?: boolean;
  filesAutoSave?: "off" | "afterDelay" | "onFocusChange";
  /** Milliseconds after the last edit when auto-save is afterDelay. */
  filesAutoSaveDelay?: number;
};

export type WorkspaceKeybinding = {
  key: string;
  primary?: boolean;
  control?: boolean;
  shift?: boolean;
  alt?: boolean;
};

export type ProviderUsageWindow = {
  id: string;
  label: string;
  /**
   * How much of the window is spent, when the provider measures it.
   *
   * Codex reports a percentage. Claude Code names the window and its reset but
   * never how full it is, so an unmeasured window leaves this absent rather
   * than claiming a level it was never told.
   */
  usedPercent?: number;
  status?: "ok" | "warning" | "exhausted";
  resetsAt?: string;
};

export type ProviderUsageState = {
  providerId: ProviderId;
  status: "idle" | "loading" | "available" | "unavailable" | "error";
  windows: ProviderUsageWindow[];
  fetchedAt?: string;
  stale?: boolean;
  error?: string;
};

/**
 * What one action spent, as Gyro's own usage ledger recorded it.
 *
 * The ledger counts provider calls rather than user turns, because one turn can
 * be several calls: a Council turn is its seats plus a synthesis.
 */
export type UsageOrigin =
  | "chat"
  | "automation"
  | "council-seat"
  | "council-synthesis"
  | "council-resynthesis"
  | "session-title"
  | "code-review"
  | "workflow-extraction"
  | "sub-agent"
  | "advisor"
  | "optimization"
  | "agent-session";

export type UsageOriginTotals = {
  origin: UsageOrigin;
  label: string;
  calls: number;
  totalTokens: number;
};

/**
 * Money Gyro measured for a set of calls.
 *
 * `pricedCalls` counts calls costed from a stored price snapshot; `unpricedCalls`
 * counts metered calls it could not cost. Both zero means the provider bills
 * through a plan, not per token.
 */
export type SpendTotals = {
  /** ISO code of the snapshots that priced the calls. */
  currency?: string;
  /** Micro-units of `currency`. */
  micros: number;
  pricedCalls?: number;
  unpricedCalls?: number;
  /** Priced calls the provider billed rather than Gyro estimated. */
  billedCalls?: number;
};

export type SessionUsageTotals = {
  calls: number;
  /** Calls whose tokens the provider reported. */
  measuredCalls: number;
  /** Calls Gyro estimated because the provider reports no counts. */
  estimatedCalls: number;
  partialCalls?: number;
  unavailableCalls?: number;
  inputTokens: number;
  /** The share of `inputTokens` that was context re-read rather than sent fresh. */
  cachedInputTokens: number;
  outputTokens: number;
  totalTokens: number;
  /** Trustworthy provider consumption only; present zero is an observed zero. */
  reportedTotalTokens?: number;
  /** Money measured for these calls; absent when nothing could be priced. */
  spend?: SpendTotals;
  byOrigin: UsageOriginTotals[];
  firstCallAt?: string;
  lastCallAt?: string;
};

export type CliLaunchPresetFocus = "first" | "last";

export type CliLaunchPresetEntry = {
  profileId: string;
  count: number;
};

export type CliLaunchPreset = {
  label?: string;
  entries: CliLaunchPresetEntry[];
  focus: CliLaunchPresetFocus;
};

export type WorkbenchTurnStatus =
  "queued" | "running" | "waiting" | "done" | "failed";

export type WorkbenchTurn = {
  id: string;
  sessionId: string;
  sessionTitle: string;
  status: WorkbenchTurnStatus;
  startedAt: string;
  updatedAt: string;
  lastEvent: string;
  changedFiles: number;
  approvalsPending: number;
  reconciledAt?: string;
};

export type SourceControlComparison = "working-tree" | "index" | "branch";

export type SourceControlDiff = {
  workspacePath: string;
  path: string;
  originalPath?: string;
  staged: boolean;
  comparison?: SourceControlComparison;
};

export type EditorTab = {
  sourceControlDiff?: SourceControlDiff;
  path: string;
  title: string;
  dirty: boolean;
  pinned?: boolean;
  preview?: boolean;
  groupId?: string;
};

export type EditorPane = {
  id: string;
  path?: string;
};

export type EditorGroup = {
  id: string;
  title: string;
  activePath?: string;
  tabs: EditorTab[];
  panes: EditorPane[];
};

export type EditorBufferStatus =
  | "idle"
  | "loading"
  | "ready"
  | "dirty"
  | "saving"
  | "saved"
  | "conflict"
  | "error";

export type EditorBuffer = {
  path: string;
  content: string;
  savedContent: string;
  contentHash?: string;
  sizeBytes: number;
  truncated: boolean;
  status: EditorBufferStatus;
  error?: string;
  updatedAt: string;
};

export type EditorSelection = {
  path: string;
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
  text: string;
};

export type EditorRevealTarget = {
  path: string;
  lineNumber: number;
  column: number;
  nonce: number;
};

export type IdeAssistantAction =
  | "explain-selection"
  | "fix-selection"
  | "refactor-file"
  | "generate-tests"
  | "ask-about-file"
  | "apply-proposed-edit";

export type IdeAssistantRequest = {
  id: string;
  action: IdeAssistantAction;
  instruction: string;
  path?: string;
  selection?: EditorSelection;
  visibleTabs: string[];
  providerId?: string;
  model?: string;
  createdAt: string;
  /** Chat turn this request started, used to show its reply in the Workspace. */
  turnId?: string;
  sessionId?: string;
};

/** The reply to a Workspace-initiated assistant request, as it streams in. */
export type IdeAssistantReply = {
  turnId: string;
  text: string;
  status: WorkbenchTurnStatus;
};

export type IdeViewId =
  "explorer" | "search" | "source-control" | "run-test" | "ai" | "settings";

export type IdeLayoutState = {
  groups: EditorGroup[];
  activeGroupId: string;
  splitDirection: "right" | "down";
  minimapEnabled: boolean;
  restoreOnLaunch: boolean;
};

export type WorkspaceSearchQuery = {
  query: string;
  globs?: string[];
  maxResults?: number;
  /** Off by default: the Search view matches case-insensitively. */
  matchCase?: boolean;
  wholeWord?: boolean;
  /** Treat `query` as a regular expression instead of literal text. */
  useRegex?: boolean;
};

export type WorkspaceSearchResult = {
  path: string;
  lineNumber: number;
  line: string;
  ranges?: Array<{ startColumn: number; endColumn: number }>;
};

export type FileDecoration = {
  path: string;
  badge?: string;
  color?: "modified" | "added" | "deleted" | "warning" | "error";
  tooltip?: string;
};

export type ProblemSeverity = "error" | "warning" | "info" | "hint";

export type ProblemDiagnostic = {
  id: string;
  path: string;
  message: string;
  severity: ProblemSeverity;
  source?: string;
  startLineNumber: number;
  startColumn: number;
  endLineNumber?: number;
  endColumn?: number;
};

export type SourceControlResourceState =
  | "modified"
  | "added"
  | "deleted"
  | "renamed"
  | "untracked"
  | "conflicted"
  | "staged";

export type SourceControlFile = {
  path: string;
  originalPath?: string;
  state: SourceControlResourceState;
  staged: boolean;
  additions: number;
  deletions: number;
};

export type GitReadState =
  "ready" | "not-repository" | "unavailable" | "timed-out" | "failed";

export type SourceControlState = {
  /** Omitted only by legacy snapshots and fixtures. Independent of GitHub. */
  readState?: GitReadState;
  stale?: boolean;
  /** Requested workspace: file paths in this snapshot are relative to it. */
  workspacePath?: string | null;
  history?: Array<{
    hash: string;
    shortHash: string;
    subject: string;
    author: string;
    relativeDate: string;
    refs: string;
    /** Parent hashes, newest first. Two or more marks a merge. */
    parents?: string[];
  }>;
  historyError?: string;
  provider: "git";
  available: boolean;
  branch?: string;
  upstream?: string;
  /** The upstream is configured but the remote branch no longer exists. */
  upstreamGone?: boolean;
  ahead: number;
  behind: number;
  /** HEAD points at a commit rather than a branch. */
  detached?: boolean;
  /** A git operation left in progress in this worktree. */
  operation?: "rebase" | "merge" | "cherry-pick" | "revert" | "bisect" | null;
  stashCount?: number;
  repoRoot?: string;
  additions: number;
  deletions: number;
  statsPartial: boolean;
  /** False until line counts and history have been attempted. */
  detailsLoaded?: boolean;
  comparedToMain?: {
    additions: number;
    deletions: number;
    partial: boolean;
    files?: SourceControlFile[];
  } | null;
  files: SourceControlFile[];
  lastCheckedAt?: string;
  error?: string;
};

/**
 * Normalized state for a workflow run, job, step, or PR check rollup. Mirrors
 * `GithubRunState` in crates/gyro-core/src/github.rs.
 */
export type GithubRunState =
  | "queued"
  | "in-progress"
  | "success"
  | "failure"
  | "cancelled"
  | "skipped"
  | "neutral"
  | "timed-out"
  | "action-required"
  | "stale"
  | "unknown";

export type GithubAvailability = {
  schema: string;
  /** gh installed, authenticated, and the workspace is a GitHub repository. */
  available: boolean;
  cliInstalled: boolean;
  authenticated: boolean;
  account?: string;
  host?: string;
  repository?: string;
  defaultBranch?: string;
  error?: string;
  hint?: string;
};

export type GithubWorkflowStep = {
  name: string;
  number: number;
  state: GithubRunState;
  conclusion?: string;
};

export type GithubWorkflowJob = {
  id: number;
  name: string;
  state: GithubRunState;
  status: string;
  conclusion?: string;
  startedAt?: string;
  completedAt?: string;
  url: string;
  steps: GithubWorkflowStep[];
};

export type GithubWorkflowRun = {
  id: number;
  number: number;
  title: string;
  workflowName: string;
  state: GithubRunState;
  status: string;
  conclusion?: string;
  branch: string;
  sha: string;
  event: string;
  url: string;
  createdAt?: string;
  updatedAt?: string;
};

export type GithubWorkflowRunDetail = {
  run: GithubWorkflowRun;
  jobs: GithubWorkflowJob[];
};

export type GithubPullRequest = {
  number: number;
  title: string;
  state: string;
  author?: string;
  headRef: string;
  baseRef: string;
  url: string;
  isDraft: boolean;
  checks?: GithubRunState;
  createdAt?: string;
  updatedAt?: string;
};

/** Workspace-scoped GitHub state held in the IDE slice. */
export type GithubState = {
  availability?: GithubAvailability;
  runs: GithubWorkflowRun[];
  selectedRunId?: number;
  runDetail?: GithubWorkflowRunDetail;
  runLogs?: string;
  pullRequests: GithubPullRequest[];
  loading: boolean;
  lastCheckedAt?: string;
  error?: string;
};

export type GitBranchCatalog = {
  readState?: GitReadState;
  available: boolean;
  repoRoot?: string | null;
  current?: string;
  branches: string[];
  /** Unix seconds of each local branch tip's commit, not checkout activity. */
  lastCommitAt?: Record<string, number>;
  /** Local and last-fetched remote tips, ordered by their commit timestamp. */
  tips?: Array<{
    name: string;
    reference: string;
    commit: string;
    symbolicTarget?: string;
    committedAt?: number | null;
    remote: boolean;
    current: boolean;
    worktreePath?: string | null;
  }>;
  latestCommitAt?: number | null;
  checkedAt?: string;
  worktrees?: Array<{
    branch: string;
    path: string;
  }>;
  error?: string;
};

/** Checked-out branch of one project folder, without the full branch list. */
export type GitFolderHead = {
  path: string;
  available: boolean;
  current?: string | null;
  worktrees?: Array<{ branch: string; path: string }>;
  readState?: GitReadState;
  error?: string | null;
};

/**
 * Backend read of a project's folders. `chipBranch` is the open folder's
 * checked-out branch. `otherBranchCount` is how many other branches the
 * remaining folders are checked out on.
 */
export type GitProjectBranchHeads = {
  folders: GitFolderHead[];
  chipBranch?: string | null;
  otherBranchCount: number;
};

export type TaskDefinition = {
  id: string;
  label: string;
  command: string;
  args: string[];
  group: "build" | "test" | "dev" | "check" | "custom";
  cwd?: string;
  status: "idle" | "running" | "done" | "failed" | "cancelled";
  lastRunAt?: string;
  /** How long the last finished run took, in milliseconds. */
  durationMs?: number;
  outputChannelId?: string;
  /** "suggested" comes from project manifests, "custom" from saved commands. */
  source?: "suggested" | "custom";
  /** Manifest family that produced the command. */
  toolchain?:
    "node" | "cargo" | "make" | "just" | "python" | "go" | "deno" | "custom";
  /** Repo-relative directory of a workspace member. Absent on root commands. */
  packagePath?: string;
  /** "primary" is a front door. "variant" is a sibling such as test:unit. */
  role?: "primary" | "variant";
};

/** A finished Run and Test command, remembered for one workspace. */
export type TaskRunRecord = {
  status: "done" | "failed" | "cancelled";
  lastRunAt: string;
  commandLine: string;
  durationMs?: number;
};

/** Finished command results, keyed by workspace path then task id. */
export type TaskRunRecords = Record<string, Record<string, TaskRunRecord>>;

/** A command the person typed into Run and Test to keep for this workspace. */
export type CustomTaskDraft = {
  commandLine: string;
  label?: string;
  group?: TaskDefinition["group"];
  cwd?: string;
};

export type TestTreeItem = {
  id: string;
  label: string;
  path?: string;
  status: "unknown" | "queued" | "running" | "passed" | "failed" | "skipped";
  children?: TestTreeItem[];
};

export type DebugSessionState = {
  id: string;
  name: string;
  adapter: string;
  status:
    "configured" | "starting" | "running" | "paused" | "stopped" | "failed";
  message?: string;
  capabilities?: string[];
  lastEvent?: string;
};

export type LanguageServerState = {
  id: string;
  serverId?: string;
  languageId: string;
  command: string;
  status:
    "starting" | "ready" | "not-installed" | "warning" | "error" | "stopped";
  message?: string;
  activePath?: string;
};

export type OutputChannel = {
  id: string;
  label: string;
  kind: "terminal" | "task" | "test" | "debug" | "lsp" | "ai" | "system";
  lines: string[];
  updatedAt?: string;
};

export type IdeCommand = {
  id: string;
  label: string;
  category: "file" | "edit" | "view" | "source-control" | "run" | "ai";
  viewId?: IdeViewId;
};

export type IdeContribution = {
  id: string;
  label: string;
  version: string;
  publisher: string;
  source: "core" | "local";
  enabled: boolean;
  permissions: Array<"commands" | "views" | "tasks" | "debug" | "languages">;
  manifestName?: string;
  views: IdeViewId[];
  commands: IdeCommand[];
};

export type IdeAiToolCall = {
  id: string;
  name: string;
  status: "queued" | "running" | "done" | "failed" | "blocked";
  summary: string;
  createdAt: string;
  finishedAt?: string;
};

/**
 * Where the model is currently working. Purely descriptive: recording a focus
 * never moves the user's viewport, so the chat thread stays put while the
 * ambient surfaces show what the model is touching.
 */
export type ModelFocus = {
  sessionId: string;
  kind: "ide" | "terminal" | "browser" | "output" | "proposal";
  label: string;
  detail?: string;
  path?: string;
  line?: number;
  column?: number;
  paneTab?: WorkbenchPaneTab;
  /** Terminal pane backing a "terminal" focus, so a peek can tail it. */
  paneId?: string;
  /** Capability resource id, used to find the matching output channel. */
  resourceId?: string;
  callId: string;
  updatedAt: string;
};

/**
 * How the app reacts when the model reveals where it is working.
 * - "off": ambient badges only.
 * - "peek": badges plus an inline strip that opens a transient peek.
 * - "follow": the legacy behaviour, where the app navigates along with it.
 */
export type ModelFollowMode = "off" | "peek" | "follow";

export type IdeSessionEventPayloadKind =
  | "editor-file-opened"
  | "editor-selection-changed"
  | "ai-editor-requested"
  | "ai-edit-proposed"
  | "file-write-approved"
  | "file-write-rejected";

export type DocumentSymbolsState = {
  path: string;
  status: "loading" | "ready" | "unavailable";
  symbols: DocumentSymbol[];
};

export type IdeState = {
  tabs: EditorTab[];
  activePath?: string;
  buffers: Record<string, EditorBuffer>;
  selection?: EditorSelection;
  lastAssistantRequest?: IdeAssistantRequest;
  activeView: IdeViewId;
  layout: IdeLayoutState;
  searchQuery: WorkspaceSearchQuery;
  searchResults: WorkspaceSearchResult[];
  fileDecorations: FileDecoration[];
  diagnostics: ProblemDiagnostic[];
  /** Symbols for the active editor, from `textDocument/documentSymbol`. */
  documentSymbols?: DocumentSymbolsState;
  sourceControl: SourceControlState;
  taskDefinitions: TaskDefinition[];
  /** Finished command results, keyed by workspace path then task id. */
  taskRunRecords: TaskRunRecords;
  testTree: TestTreeItem[];
  debugSessions: DebugSessionState[];
  languageServers: LanguageServerState[];
  outputChannels: OutputChannel[];
  activeOutputChannelId?: string;
  contributions: IdeContribution[];
  aiToolCalls: IdeAiToolCall[];
  github: GithubState;
};

export type WorkbenchState = {
  activeDestination: AppDestination;
  activeWorkspaceLayout: WorkspaceLayoutId;
  lastSessionsLayout: SessionsLayoutId;
  activePaneTab: WorkbenchPaneTab;
  isToolPanelOpen: boolean;
  workspaceMode: WorkbenchMode;
  selectedTerminalPaneId: string;
  terminalTemplate: TerminalTemplate;
  terminalPanes: TerminalPane[];
  tasks: Task[];
  selectedTaskId?: string;
  automations: Automation[];
  selectedAutomationId?: string;
  diffReview: DiffReview;
  browserPreview: BrowserPreview;
  /** Native browsers and their transient UI state belong to individual chats. */
  browserPreviewsBySession?: Record<string, BrowserPreview>;
  notifications: Notification[];
  providerStatuses: ProviderStatus[];
  providerSessions: ProviderSession[];
  providerHandoffs: ProviderHandoff[];
  selectedProviderSessionId?: string;
  providerReadiness: ProviderReadiness;
  activeTurn?: WorkbenchTurn;
  modelFocus?: ModelFocus;
  modelFocusHistory: ModelFocus[];
  ide: IdeState;
  onboarding: OnboardingState;
  preferences: WorkbenchPreferences;
};

export type Session = {
  id: string;
  title: string;
  workspacePath: string;
  workspaceIdentity?: {
    schema: "gyro.workspace.v2";
    revision: number;
    roots: Array<{ id: string; path: string }>;
    activeRootId: string;
    worktreeRootId?: string;
  };
  origin: SessionOrigin;
  importSource?: import("./project-import-types").SessionImportSource;
  /**
   * The chat whose turn started this session, when the user did not start it:
   * a research sub-agent keeps its transcript in a session of its own, but
   * that session is not listed as a chat of its own.
   */
  parentSessionId?: string;
  workspaceMode?: WorkbenchMode;
  branch?: string;
  worktreeName?: string;
  providerId?: ProviderId;
  providerLabel?: string;
  modelId?: string;
  modelLabel?: string;
  reasoningEffort?: ReasoningEffort;
  summary?: string;
  summaryUpdatedAt?: string;
  createdAt: string;
  updatedAt: string;
  eventsPath: string;
  /**
   * Optional until the session store persists kind. Missions are also tracked in
   * `WorkbenchPreferences.missionSessionIds` for Phase 1.
   */
  kind?: SessionKind;
};

export type SessionEvent = {
  id: string;
  sessionId: string;
  createdAt: string;
  turnId?: string;
  kind:
    | "session-created"
    | "user-message"
    | "assistant-message"
    | "command-requested"
    | "command-output"
    | "file-edit-proposed"
    | "approval-requested"
    | "plan-updated"
    | "goal-updated"
    | "task-checkpoint"
    | "chat-mode-changed"
    | "council-run-started"
    | "council-seat-started"
    | "council-seat-completed"
    | "council-seat-failed"
    | "council-synthesis-started"
    | "council-synthesis-completed"
    | "council-run-completed"
    | "council-run-cancelled"
    | "system-event";
  message: string;
  payload: unknown;
};

export type CouncilToolPolicy = "none";

export type CouncilRunStatus =
  | "queued"
  | "running"
  | "synthesizing"
  | "done"
  | "partial"
  | "failed"
  | "cancelled";

export type CouncilSeatStatus =
  "queued" | "running" | "done" | "failed" | "cancelled";

export type CouncilPreset = {
  id: string;
  name: string;
  description?: string;
  seatProviderIds: string[];
  seatModelIds?: Record<string, string | null>;
  seats?: ModelRoleTarget[];
  synthesizerProviderId: string;
  synthesizerModelId?: string | null;
  synthesizerReasoningEffort?: ReasoningEffort | null;
  synthesizerFastMode?: boolean | null;
  toolPolicy: CouncilToolPolicy;
  builtIn?: boolean;
};

export type CouncilSynthesizerChoice = {
  providerId: string;
  modelId?: string | null;
  reasoningEffort?: ReasoningEffort | null;
  fastMode?: boolean | null;
};

export type ModelRoleTarget = {
  providerId: string;
  modelId?: string | null;
  reasoningEffort?: ReasoningEffort | null;
  fastMode?: boolean | null;
};

export type ModelRolesConfig = {
  orchestrator?: ModelRoleTarget | null;
  advisor?: ModelRoleTarget | null;
  advisorAutoConsult?: boolean;
  maxAdvisorCallsPerTurn?: number;
  workers?: ModelRoleTarget | null;
  reviewers?: ModelRoleTarget[];
};

export type CouncilConfig = {
  defaultPresetId: string;
  /** Presets loaded for council chats; their seats are merged in order. */
  activePresetIds?: string[];
  /** Model that writes the final answer for this chat; overrides the lead preset. */
  synthesizer?: CouncilSynthesizerChoice | null;
  presets: CouncilPreset[];
  maxSeats: number;
  seatTimeoutSeconds: number;
  synthesizerTimeoutSeconds: number;
  synthesizeOnPartial: boolean;
  enabled: boolean;
};

/**
 * Ceilings that stop spending nobody chose.
 *
 * Preflight covers the deliberate expensive send; these cover retry loops,
 * runaway turns, and schedules running while nobody is watching.
 */
export type UsageGuardConfig = {
  enabled: boolean;
  /** The current hold on provider runs, with its reason and expiry. */
  pause: PauseState;
  /** Per-provider spend caps measured against the ledger. */
  budgets: UsageBudget[];
  windowMinutes: number;
  maxCallsPerWindow: number;
  /** Lower than the overall ceiling: unattended spend is caught earlier. */
  maxUnattendedCallsPerWindow: number;
  /** Tokens one call may bill before it is stopped. Zero disables it. */
  maxTokensPerCall: number;
  /**
   * Tool rounds one turn may run before it stops to summarise. Zero disables
   * it, so a turn keeps working until the model stops or the user does.
   *
   * The spend guards around it still bound the turn: this only decides when
   * the tool loop ends.
   */
  maxToolRounds: number;
  /**
   * Share of the model's context window at which a tool loop compacts what it
   * is carrying. Zero switches it off.
   *
   * Measured from the previous request, so it only fires for a model whose
   * window Gyro knows, and it is local: the oldest tool exchanges are replaced
   * by one note, with no extra provider call. Vendor CLIs manage their own
   * context, so this governs the API and local-model runners.
   */
  autoCompactPercent: number;
  maxResynthesesPerWindow: number;
};

/** Why Gyro is holding provider runs. A pause carries its provenance. */
export type PauseReason =
  { kind: "manual" } | { kind: "budgetExhausted"; providerId: string };

/** What a pause covers. Automations can be stopped without stopping chat. */
export type PauseScope = "all" | "automations";

export type PauseState = {
  active: boolean;
  scope: PauseScope;
  reason?: PauseReason;
  since?: string;
  /** When the pause lifts by itself. Absent for a manual pause. */
  autoResumeAt?: string;
};

export type UsageBudget = {
  providerId: string;
  windowHours: number;
  /** Tokens allowed in the window. Zero means the budget is off. */
  maxTokens: number;
  notifyPercent: number;
  throttlePercent: number;
};

export type BudgetLevel = "ok" | "notify" | "throttle" | "exhausted";

export type BudgetState = {
  providerId: string;
  usedTokens: number;
  maxTokens: number;
  percent: number;
  level: BudgetLevel;
  windowHours: number;
  windowResetsAt: string;
  /** Whether any spend counted here was estimated rather than reported. */
  hasEstimates: boolean;
};

/**
 * What one provider has spent, measured by Gyro rather than reported by it.
 *
 * Windows match the plan meters providers actually use: a rolling 5-hour
 * session window and a weekly window — not an arbitrary calendar day.
 * Available for every provider, including those with no quota API.
 */
export type ProviderLedgerSummary = {
  providerId: string;
  /** Rolling 5 hours (same window as Claude/Codex session limits). */
  fiveHour: SessionUsageTotals;
  /** Rolling 24 hours — daily pace against the weekly/100% limit. */
  day?: SessionUsageTotals;
  /** Rolling 7 days (same window as weekly plan limits). */
  week: SessionUsageTotals;
  /** Rolling 30 days — the window a monthly API bill is read in. */
  month?: SessionUsageTotals;
  /** Metered providers bill per token; subscription providers never show money. */
  metered?: boolean;
  /** Present only when a budget is configured for this provider. */
  budget?: BudgetState;
  /** Denominator for the percentages when no budget is configured (tokens / day). */
  dailyReferenceTokens: number;
};

/** The current hold and every configured budget, as the UI reads them. */
export type UsageSafetySnapshot = {
  pause: PauseState;
  budgets: BudgetState[];
};

export type CouncilAttachmentRef = {
  id: string;
  name?: string;
  path?: string;
  kind?: string;
};

export type CouncilContextSnapshot = {
  id: string;
  prompt: string;
  projectKey?: string;
  workspacePath?: string;
  attachments: CouncilAttachmentRef[];
  gitSummary?: string | null;
  createdAt: string;
};

export type CouncilSeat = {
  id: string;
  councilRunId: string;
  runId: string;
  providerId: string;
  providerLabel: string;
  modelId?: string | null;
  modelLabel?: string | null;
  status: CouncilSeatStatus;
  startedAt?: string;
  completedAt?: string;
  durationMs?: number;
  rawOutput?: string;
  artifactPath?: string;
  error?: string | null;
  diagnostics?: ProviderRunDiagnostics | null;
};

export type CouncilDisagreementPosition = {
  seatId: string;
  seatLabel?: string;
  summary: string;
};

export type CouncilDisagreement = {
  topic: string;
  positions: CouncilDisagreementPosition[];
  recommendation?: string;
};

export type CouncilUniqueInsight = {
  seatId: string;
  seatLabel?: string;
  insight: string;
};

export type CouncilSynthesis = {
  synthesizerProviderId: string;
  synthesizerModelId?: string | null;
  synthesizerRunId?: string;
  unifiedMarkdown: string;
  recommendation: string;
  agreement: string[];
  disagreements: CouncilDisagreement[];
  uniqueInsights: CouncilUniqueInsight[];
  risksAndTests: string[];
  adoptionSteps: string[];
  parseWarnings?: string[];
  startedAt?: string;
  completedAt?: string;
  durationMs?: number;
  userEditedMarkdown?: string | null;
  artifactPath?: string;
};

export type CouncilRunTotals = {
  wallDurationMs?: number;
  seatsSucceeded: number;
  seatsFailed: number;
  estimatedCostUsd?: number | null;
};

export type CouncilRun = {
  schema: "gyro.council.v1";
  id: string;
  sessionId: string;
  status: CouncilRunStatus;
  presetId?: string | null;
  snapshot: CouncilContextSnapshot;
  seats: CouncilSeat[];
  synthesis?: CouncilSynthesis | null;
  toolPolicy: CouncilToolPolicy;
  synthesizerProviderId?: string | null;
  synthesizerModelId?: string | null;
  createdAt: string;
  updatedAt: string;
  cancelledAt?: string | null;
  totals?: CouncilRunTotals;
};

/** Compact seat summary embedded in assistant `council-response` payloads. */
export type CouncilSeatSummary = {
  id: string;
  providerId: string;
  providerLabel: string;
  modelId?: string | null;
  status: CouncilSeatStatus | string;
  durationMs?: number;
  error?: string | null;
  artifactPath?: string | null;
  outputPreview?: string | null;
};

export type CouncilResponsePayload = {
  kind: "council-response";
  councilRunId: string;
  status: CouncilRunStatus | string;
  presetId?: string | null;
  seats: CouncilSeatSummary[];
  synthesis?: CouncilSynthesis | null;
  totals?: CouncilRunTotals | null;
  manifestPath?: string | null;
  retry?: boolean;
};

export type CouncilActionRequest =
  | {
      type: "continue-as-run";
      markdown: string;
      councilRunId: string;
    }
  | {
      type: "promote-seat";
      councilRunId: string;
      seat: CouncilSeatSummary;
      fullText?: string;
    }
  | {
      type: "resynthesize";
      councilRunId: string;
      sessionId: string;
    }
  | {
      type: "load-seat";
      councilRunId: string;
      sessionId: string;
      seatId: string;
    };

export type CommandProfile = {
  id: string;
  displayName: string;
  command: string;
  args: string[];
  workingDirectory?: string | null;
  providerId?: string | null;
  defaultModel?: string | null;
  readiness?: "ready" | "waiting" | "blocked";
  launchUnavailableReason?: string;
};

export type ModelProviderConfig = {
  id: ProviderId;
  displayName: string;
  baseUrl?: string | null;
  apiKeyRef: string;
  enabled: boolean;
  authMode: ProviderAuthMode;
  authStatus: ProviderAuthStatus;
  models: ProviderModel[];
  /**
   * Model new sessions on this provider start with. Persisted, so it survives
   * restarts; `selectedModelId` tracks the live session instead and is rewritten
   * every time the active session changes.
   */
  defaultModelId?: string;
  selectedModelId?: string;
  selectedReasoningEffort?: ReasoningEffort;
  capabilities?: ProviderCapabilities;
  /**
   * Model ids for a provider the shipped catalog does not describe.
   *
   * The renderer derives `models` from the catalog on every load, so that array
   * never reaches disk. A custom provider has no catalog entry to derive from,
   * which is why its ids persist separately as `modelIds`.
   */
  modelIds?: string[];
  /**
   * Which execution path this provider uses, when its id cannot say.
   *
   * `"openai-compatible"` routes a provider through the direct HTTPS runner.
   */
  kind?: string;
};

/**
 * What the Settings "Add custom provider" form collects.
 *
 * The id is not part of this: it is derived from the display name so the user
 * never has to think about the `custom:` prefix.
 */
export type CustomProviderDraft = {
  displayName: string;
  baseUrl: string;
  /** Kept in the private store on this Mac; it is never written into the config file. */
  apiKey?: string;
  modelIds: string[];
};

export type GyroAccountStatus =
  "checking" | "signed-out" | "signing-in" | "signed-in" | "failed";

export type GyroAccountSession = {
  signedIn: boolean;
  userId?: string | null;
  email?: string | null;
  name?: string | null;
  avatarUrl?: string | null;
  issuer?: string | null;
  expiresAt?: string | null;
};

export type GyroAccountOidcConfig = {
  issuerUrl: string;
  clientId: string;
  redirectLoopbackBase: string;
  scopes: string[];
};

export type PriceSnapshot = {
  id: string;
  provider: string;
  model: string;
  effectiveDate: string;
  currency: string;
  inputMicrosPerMillion: number;
  cachedMicrosPerMillion: number | null;
  cacheWriteMicrosPerMillion: number | null;
  outputMicrosPerMillion: number;
};
export type EfficiencyRoute = {
  phase: string;
  provider: string;
  model: string;
};
export type EfficiencyConfig = {
  enabled: boolean;
  experimental: boolean;
  profile: "routine" | "standard" | "deep";
  parallelAgents: boolean;
  prices: PriceSnapshot[];
  routing?: {
    enabled: boolean;
    routes: EfficiencyRoute[];
    escalation: EfficiencyRoute | null;
  };
  structuredEvidence?: boolean;
  cacheAssembly?: boolean;
  taskState?: boolean;
  repositoryRetrieval?: boolean;
  progressDetection?: boolean;
  compactToolCatalog?: boolean;
  recoverableEvidence?: boolean;
  tightEvidence?: boolean;
  batchReads?: boolean;
  compactCliCatalog?: boolean;
  retainToolCatalog?: boolean;
  stableApiPrefix?: boolean;
  toolRecoveryFeedback?: boolean;
  checkpointRecovery?: boolean;
  harnessRoutes?: Record<
    string,
    {
      stableApiPrefix?: boolean;
      toolRecoveryFeedback?: boolean;
      checkpointRecovery?: boolean;
    }
  >;
};

export type ApprovalMode = "gated" | "auto" | "direct";

export type GyroConfig = {
  /** Ephemeral remote view: the connected host owns the available model list. */
  hostModelCatalog?: boolean;
  automaticUpdateChecks?: boolean;
  automaticUpdates?: boolean;
  telemetryEnabled: boolean;
  requireCommandApproval: boolean;
  requireFileEditApproval: boolean;
  fullAccess?: boolean;
  changeSummariesEnabled?: boolean;
  accountOidc?: GyroAccountOidcConfig;
  accountSession?: GyroAccountSession;
  selectedProviderId?: ProviderId;
  /** Explicit per-model opt-in; absent choices use standard speed. */
  fastModeModels?: Record<string, boolean>;
  savingMode?: boolean;
  /** Shipped providers the user removed from the picker and settings. */
  removedProviderIds?: string[];
  efficiency?: EfficiencyConfig;
  modelProviders: ModelProviderConfig[];
  commandProfiles: CommandProfile[];
  council?: CouncilConfig;
  modelRoles?: ModelRolesConfig;
  usageGuard?: UsageGuardConfig;
};

export type UpdateStatus =
  | "idle"
  | "checking"
  | "current"
  | "available"
  | "downloading"
  | "ready"
  | "installing"
  | "failed"
  | "development";

export type UpdateState = {
  status: UpdateStatus;
  currentVersion: string;
  nextVersion?: string;
  releaseNotes?: string;
  releaseDate?: string;
  downloadedBytes?: number;
  totalBytes?: number;
  progressPercent?: number;
  lastCheckedAt?: string;
  error?: string;
  retryable?: boolean;
  silentFailure?: boolean;
  installedUpdateNotice?: { version: string; releaseNotes: string };
  dismissInstalledUpdateNotice?: () => void;
};

/** One provider CLI that Gyro can update (Claude, Codex, Grok, …). */
export type CliUpdateOffer = {
  providerId: string;
  displayName: string;
  program: string;
  currentVersion?: string;
  latestVersion?: string;
  updateAvailable: boolean;
  checkSource: string;
  updateCommand: string[];
};

export type CliUpdateCheckReport = {
  checkedAt: string;
  offers: CliUpdateOffer[];
};

export type CliUpdateApplyResult = {
  providerId: string;
  displayName: string;
  ok: boolean;
  message: string;
};

export type CliUpdatePhase = "idle" | "checking" | "updating" | "failed";

export type CliUpdateNoticeState = {
  offers: CliUpdateOffer[];
  phase: CliUpdatePhase;
  error?: string;
  checkedAt?: string;
};

export type WorkspaceFile = {
  path: string;
  kind: "file" | "directory";
  depth?: number;
  workspacePath?: string;
  relativePath?: string;
  isWorkspaceRoot?: boolean;
};

export type GlobalSearchProject = {
  path: string;
  label: string;
  detail?: string;
  sessionCount?: number;
  current?: boolean;
};

export type GlobalSearchSelection =
  | { kind: "action"; id: string }
  | { kind: "file"; path: string }
  | { kind: "project"; path: string }
  | { kind: "session"; sessionId: string }
  | { kind: "symbol"; index: number };

export type WorkspacePreparationPhase =
  "catalog" | "watcher" | "git" | "tasks" | "tests";

export type WorkspacePreparationStatus =
  "idle" | "preparing" | "ready" | "degraded" | "failed";

export type WorkspacePreparationError = {
  gitCheck?: "status" | "branches";
  phase: WorkspacePreparationPhase;
  message: string;
};

export type WorkspacePreparationProgress = {
  gitState?: GitReadState;
  gitRetrying?: boolean;
  runId: string;
  workspacePath: string;
  phase?: WorkspacePreparationPhase;
  status: WorkspacePreparationStatus;
  completedSteps: number;
  totalSteps: number;
  message: string;
  errors: WorkspacePreparationError[];
};

export type WorkspacePreparationSnapshot = WorkspacePreparationProgress & {
  files: WorkspaceFile[];
  sourceControl?: SourceControlState;
  branches?: GitBranchCatalog;
  tasks: TaskDefinition[];
  tests: TestTreeItem[];
  watcherMode: "event" | "polling";
  generation: number;
};

export type WorkspaceChangedEvent = {
  workspacePath: string;
  generation: number;
  files?: WorkspaceFile[];
  changedPaths?: string[] | null;
  branchesChanged?: boolean;
  directoryEntriesChanged?: boolean;
};

export type WorkspaceFileContent = {
  path: string;
  content: string;
  truncated: boolean;
  sizeBytes: number;
  contentHash?: string;
};

export type WorkspaceFileStat = {
  path: string;
  kind: "file" | "directory" | "missing";
  sizeBytes: number;
  contentHash?: string;
};

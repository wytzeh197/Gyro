import type { TurnReview } from "./code-reviews/turn-progress";
import { reviewIsActive } from "./code-reviews/types";
import {
  memo,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  Book,
  Send,
  Check,
  ChevronRight,
  Eye,
  FileCode2,
  Globe2,
  HelpCircle,
  Image as ImageIcon,
  ListChecks,
  type LucideIcon,
  Lightbulb,
  LoaderCircle,
  Minimize2,
  Pause,
  Pencil,
  RotateCw,
  Search,
  ShieldQuestion,
  SquareTerminal,
  Wrench,
} from "./icons";

import {
  displayCommand,
  failureDetail,
  formatRunDuration,
  groupRunSteps,
  isCancelledRunPhase,
  isRunPhaseLive,
  partitionSegmentCalls,
  runCallText,
  runHeaderLabel,
  runRetryText,
  runRowText,
  runWorkGroupText,
  segmentLineStats,
  segmentRunSteps,
  segmentWorkSteps,
  summarizeSegment,
} from "./chat-run";
import type {
  RunModel,
  RunPhase,
  RunSegment,
  RunStep,
  WorkGroup,
  WorkItem,
} from "./chat-run";
import type { SessionEvent } from "./types";
import { pendingSubagentApprovals } from "./subagents";
import { ChatRetryContext } from "./chat-retry-context";
import {
  fileMatchesPathUndo,
  WorkspacePathUndoContext,
} from "./workspace-path-undo";
import { MotionDisclosure } from "./motion-disclosure";
import { ChatFileCard } from "./chat-file-card";

/**
 * The run rail: a timestamp-free working summary.
 *
 * Every parser and grouping rule lives in `chat-run.ts`, so nothing here reads
 * an event payload. The compact group tells the story; its detail preserves the
 * exact steps for someone who needs to inspect them.
 */

/**
 * One icon per kind, with no fallback. `satisfies` makes a new `WorkItem` kind a
 * compile error here rather than something that silently picks up whichever
 * default the nearest branch happened to use.
 */
const WORK_ICON = {
  command: SquareTerminal,
  file: Pencil,
  memory: Book,
  read: Eye,
  search: Search,
  context: Minimize2,
  browser: Globe2,
  tool: Wrench,
} as const satisfies Record<WorkItem["kind"], LucideIcon>;

const WORK_GROUP_ICON = {
  review: Search,
  change: Pencil,
  verify: ListChecks,
  command: SquareTerminal,
  browser: Globe2,
} as const satisfies Record<WorkGroup["groupKind"], LucideIcon>;

/** A read of an image is still a read, but the eye undersells what happened. */
function workIcon(item: WorkItem): LucideIcon {
  if (item.kind === "read" && item.media === "image") {
    return ImageIcon;
  }
  return WORK_ICON[item.kind];
}

export type ChatRunProps = {
  review?: TurnReview;
  reviewerName?: string;
  model: RunModel;
  /** @deprecated Live agent lists no longer render inside a run. */
  agentRows?: ReactNode;
  /** Child approval requests stay actionable without a live agent list. */
  agentApprovals?: SessionEvent[];
  /** Optional host state when work is preparing or waiting for a person. */
  statusLabel?: string;
  suppressThinkingIndicator?: boolean;
  /** Turn-wide line delta for a provider's generic “files” activity. */
  aggregateFileStats?: { additions: number; deletions: number };
  onOpenChanges?: () => void;
  onRetry?: () => void;
  recoveryAction?: "Resume" | "Retry";
  recoveryUnavailable?: boolean;
  /** Failed status identity used to read the host's automatic retry deadline. */
  recoveryEventId?: string;
  /** Native continuation waits keep this turn's invoke and child tasks alive. */
  nativeRetry?: { retryAt?: number; attempt?: number; maxAttempts?: number; recoveryKind?: string };
  onCancelNativeRetry?: () => void;
  onReconnect?: () => void;
  reconnectLabel?: string;
  /** Trailing header content, such as a Continue button on a settled turn. */
  headerActions?: ReactNode;
  /**
   * How to draw an approval beat. An approval needs its own decision buttons and
   * the handlers that back them, which belong to the chat surface rather than
   * here; without this the row degrades to the request text alone.
   */
  renderAsk?: (event: SessionEvent) => ReactNode;
  /** How to draw narration, so inline code and links survive the rail. */
  renderSay?: (text: string) => ReactNode;
  /**
   * Set when the turn ended because its tool-round budget ran out, with the
   * backend's explanation. The reply above is the checkpoint the model wrote,
   * so this is a notice rather than a failure: it says why the tool loop
   * stopped and offers the way on.
   */
  toolBudgetNotice?: string;
  /**
   * The notice's heading. Defaults to the tool-round budget; an answer kept
   * after the provider exited early uses the same notice with its own title.
   */
  toolBudgetNoticeTitle?: string;
  /**
   * What the notice's button does. Continuing is a new send rather than a
   * retry: the checkpoint already answered this turn.
   */
  onContinueAfterToolBudget?: () => void;
  /**
   * `segments` (default) reads as narration with each stretch of work under it,
   * folded to a one-line summary once the agent moves on. `groups` is the older
   * phase view ("Reviewed workspace") for surfaces that want the coarser story.
   */
  layout?: "segments" | "groups";
};

type WorkStep = Extract<RunStep, { kind: "work" }>;
type FileStats = { additions: number; deletions: number };

export function ChatRun({
  review,
  reviewerName = "the reviewer",
  model,
  agentApprovals = [],
  statusLabel,
  suppressThinkingIndicator = false,
  aggregateFileStats,
  onOpenChanges,
  onRetry,
  recoveryAction,
  recoveryUnavailable,
  recoveryEventId,
  nativeRetry,
  onCancelNativeRetry,
  onReconnect,
  reconnectLabel,
  headerActions,
  renderAsk,
  renderSay,
  toolBudgetNotice,
  toolBudgetNoticeTitle,
  onContinueAfterToolBudget,
  layout = "segments",
}: ChatRunProps) {
  const timelineId = useId();
  // Stable stand-ins for the host's callbacks, so finished segments can skip
  // re-rendering while the live tail streams, yet still call the latest handler.
  const latest = useRef({ onOpenChanges, renderAsk, renderSay });
  latest.current = { onOpenChanges, renderAsk, renderSay };
  const openChanges = useCallback(() => latest.current.onOpenChanges?.(), []);
  const say = useCallback(
    (text: string) => latest.current.renderSay?.(text) ?? text,
    [],
  );
  const ask = useCallback(
    (event: SessionEvent) => latest.current.renderAsk?.(event),
    [],
  );
  const retryState = useContext(ChatRetryContext);
  const isProblem =
    model.phase.name === "failed" || model.phase.name === "interrupted";
  const nativeWait = model.phase.name === "retrying" ? nativeRetry : undefined;
  const capacityWait = nativeWait?.recoveryKind === "model-capacity";
  const retryAt =
    nativeWait?.retryAt ??
    (isProblem && onRetry && recoveryEventId
      ? retryState.pending[recoveryEventId]?.retryAt
      : undefined);
  const cancelAutoRetry = nativeWait
    ? onCancelNativeRetry
    : recoveryEventId
      ? () => retryState.cancel(recoveryEventId)
      : undefined;
  const retryNow = onRetry
    ? () => {
        cancelAutoRetry?.();
        onRetry();
      }
    : undefined;
  const reviewLive = Boolean(review && (!review.status || reviewIsActive(review.status)));
  const isLive = isRunPhaseLive(model.phase) || reviewLive;
  const needsApproval =
    agentApprovals.length > 0 ||
    pendingSubagentApprovals(
      model.steps.flatMap((step) => (step.kind === "ask" ? [step.event] : [])),
    ).length > 0;
  // A finished turn leads with its final response. Work remains available
  // behind the header; live work and failures stay open for visibility.
  const isDone = model.phase.name === "done" && !reviewLive;
  const [isCollapsed, setIsCollapsed] = useState(isDone && !needsApproval);
  useEffect(() => {
    setIsCollapsed(isDone && !needsApproval);
  }, [isLive, isDone, needsApproval]);
  const canCollapse = !isLive && !needsApproval && (model.steps.length > 0 || Boolean(review));
  const showSteps = isLive || needsApproval || !isCollapsed;
  const isSegments = layout === "segments";
  // Reasoning headlines only ever speak at the live tail, so the phase view
  // never sees them.
  const displaySteps = groupRunSteps(
    model.steps.filter((step) => step.kind !== "status"),
  );
  const segments = segmentRunSteps(model.steps);
  const lastStep = model.steps.at(-1);
  const tailStatus = lastStep?.kind === "status" ? lastStep.text : undefined;
  // The phase view names the currently live phase in the header. The segment
  // view does not need to: the live call is already on screen under it, and
  // the header stays the steady "Working for 21s".
  const activeGroup = displaySteps.findLast(
    (step): step is WorkGroup =>
      step.kind === "work-group" && step.status === "running",
  );
  const activeContextStep = displaySteps.findLast(
    (step): step is Extract<RunStep, { kind: "work" }> =>
      step.kind === "work" &&
      step.item.kind === "context" &&
      step.item.status === "running",
  );
  const activeLabel = isSegments
    ? undefined
    : activeContextStep
      ? runRowText(activeContextStep).label
      : activeGroup
        ? runWorkGroupText(activeGroup).label
        : undefined;
  // Keep a thinking beat while the model is quiet between tools, not only at
  // the empty start of a run — otherwise the rail freezes on the last Done row.
  const hasRunningWork = model.steps.some(
    (step) => step.kind === "work" && step.item.status === "running",
  );
  const showThinkingPulse =
    !nativeWait &&
    !needsApproval &&
    !suppressThinkingIndicator && !reviewLive &&
    isLive &&
    (model.phase.name === "thinking" ||
      (model.phase.name === "working" && !hasRunningWork));
  const showFinalizingPulse = model.phase.name === "finalizing" && !needsApproval;
  // The retry beat replaces the other live beats rather than joining them: two
  // things breathing at the tail of the rail reads as two runs.
  const retryPhase =
    model.phase.name === "retrying" && !nativeWait ? model.phase : undefined;
  const showRail = Boolean(review) ||
    model.steps.length > 0 ||
    showThinkingPulse ||
    showFinalizingPulse ||
    capacityWait ||
    retryPhase !== undefined;

  const shellClass = [
    "gyro-run",
    isSegments ? "is-segments is-minimal" : "is-groups",
    isLive
      ? model.phase.name === "retrying"
        ? "is-retrying"
        : "is-live"
      : (model.phase.name === "failed" || model.phase.name === "interrupted") &&
          !isCancelledRunPhase(model.phase)
        ? "is-problem"
        : "is-settled",
    isCancelledRunPhase(model.phase) ? "is-cancelled" : "",
    isProblem || (nativeWait && !capacityWait) ? "is-recovery" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      className={shellClass}
      data-run-state={
        nativeWait ? "retrying" : needsApproval ? "approval" : reviewLive ? "working" : model.phase.name
      }
    >
      <RunHeader
        statusLabel={
          capacityWait
            ? "Waiting to resume"
            : retryAt !== undefined
              ? "Waiting to retry"
              : needsApproval
                ? "Needs approval"
                : review && !review.status ? "Loading second opinion" : reviewLive ? "Working" : review ? "Worked" : statusLabel
        }
        canCollapse={canCollapse}
        headerActions={headerActions}
        isCollapsed={isCollapsed}
        timelineId={showSteps && showRail ? timelineId : undefined}
        model={model}
        activeLabel={activeLabel}
        onToggle={() => setIsCollapsed((current) => !current)}
      />
      <MotionDisclosure open={showSteps && showRail}>
        <ol aria-label="Work timeline" className="gyro-run-rail" id={timelineId}>
          {isSegments
            ? segments.map((segment) => (
                <RunSegmentItem
                  aggregateFileStats={aggregateFileStats}
                  key={segment.id}
                  onOpenChanges={onOpenChanges ? openChanges : undefined}
                  renderAsk={renderAsk ? ask : undefined}
                  renderSay={renderSay ? say : undefined}
                  segment={segment}
                />
              ))
            : null}
          {!isSegments
            ? displaySteps.map((step) => {
                if (step.kind === "work-group") {
                  return (
                    <li
                      className="gyro-run-row-item gyro-run-group-item"
                      key={step.id}
                    >
                      <RunWorkGroup
                        aggregateFileStats={aggregateFileStats}
                        group={step}
                        onOpenChanges={onOpenChanges}
                      />
                    </li>
                  );
                }
                return (
                  <li
                    className={
                      step.kind === "ask" && renderAsk
                        ? "gyro-run-row-item gyro-run-approval-item"
                        : "gyro-run-row-item"
                    }
                    key={step.id}
                  >
                    {step.kind === "ask" && renderAsk ? (
                      renderAsk(step.event)
                    ) : (
                      <RunRow
                        aggregateFileStats={aggregateFileStats}
                        onOpenChanges={onOpenChanges}
                        renderSay={renderSay}
                        step={step}
                      />
                    )}
                  </li>
                );
              })
            : null}
          {showFinalizingPulse ? (
            <li className="gyro-run-row-item">
              <RunPulse label="Finalizing" />
            </li>
          ) : null}
          {showThinkingPulse ? (
            <li className="gyro-run-row-item">
              {/* A reasoning headline, when the provider sent one, is the more
                  honest version of "Thinking": it says what about. */}
              <RunPulse
                label="Thinking"
                quietForSeconds={model.quietForSeconds}
                thought={tailStatus}
              />
            </li>
          ) : null}
          {retryPhase ? (
            <li className="gyro-run-row-item">
              <RunRetry phase={retryPhase} />
            </li>
          ) : null}
          {capacityWait ? (
            <li className="gyro-run-row-item">
              <RunCapacityWait
                retryAt={nativeWait.retryAt}
                onStop={onCancelNativeRetry}
              />
            </li>
          ) : null}
          {review && <ReviewActivity review={review} reviewerName={reviewerName} />}
        </ol>
      </MotionDisclosure>
      {agentApprovals.length > 0 && renderAsk ? (
        <div className="gyro-run-agent-approvals">
          {agentApprovals.map((event) => (
            <div key={event.id}>{renderAsk(event)}</div>
          ))}
        </div>
      ) : null}
      {nativeWait && !capacityWait ? (
        <RunProblem
          onCancelAutoRetry={onCancelNativeRetry}
          retryAt={nativeWait.retryAt}
          continuation={nativeWait}
          phase={{
            name: "failed",
            message: nativeWait.recoveryKind === "rate-limit" ? "Provider rate limit reached" : "Waiting for the provider",
            recoveryKind: nativeWait.recoveryKind ?? "model-capacity",
          }}
        />
      ) : model.phase.name === "failed" ||
        model.phase.name === "interrupted" ? (
        <RunProblem
          onReconnect={onReconnect}
          onRetry={retryNow}
          recoveryAction={recoveryAction}
          recoveryUnavailable={recoveryUnavailable}
          onCancelAutoRetry={cancelAutoRetry}
          retryAt={retryAt}
          phase={model.phase}
          reconnectLabel={reconnectLabel}
        />
      ) : null}
      {toolBudgetNotice && model.phase.name === "done" ? (
        <RunBudgetNotice
          notice={toolBudgetNotice}
          onContinue={onContinueAfterToolBudget}
          title={toolBudgetNoticeTitle}
        />
      ) : null}
    </div>
  );
}

type RunSegmentItemProps = {
  aggregateFileStats?: FileStats;
  onOpenChanges?: () => void;
  renderAsk?: (event: SessionEvent) => ReactNode;
  renderSay?: (text: string) => ReactNode;
  segment: RunSegment;
};

/**
 * One say, ask or work stretch. Memoized: a run streams many updates a second,
 * and only its tail changes, so settled stretches above it skip the render.
 */
const RunSegmentItem = memo(function RunSegmentItem({
  aggregateFileStats,
  onOpenChanges,
  renderAsk,
  renderSay,
  segment,
}: RunSegmentItemProps) {
  if (segment.kind === "say") {
    return (
      <li className="gyro-run-row-item gyro-run-say-item">
        <RunRow renderSay={renderSay} step={segment.step} />
      </li>
    );
  }
  if (segment.kind === "ask") {
    return (
      <li
        className={
          renderAsk
            ? "gyro-run-row-item gyro-run-approval-item"
            : "gyro-run-row-item"
        }
      >
        {renderAsk ? renderAsk(segment.step.event) : <RunRow step={segment.step} />}
      </li>
    );
  }
  const calls = segmentWorkSteps(segment.steps);
  if (calls.length === 0) {
    return null;
  }
  const { summarized, visible } = partitionSegmentCalls(calls);
  // With nothing finished to summarize, the failures speak for
  // themselves: "Tool calls · 1 failed" would only hide them.
  const onlyFailures =
    summarized.length > 0 &&
    summarized.every((call) => call.item.status === "failed");
  return (
    <li className="gyro-run-row-item gyro-run-segment-item">
      {onlyFailures ? (
        <RunCalls
          aggregateFileStats={aggregateFileStats}
          calls={summarized}
          onOpenChanges={onOpenChanges}
        />
      ) : summarized.length > 0 ? (
        <RunSegmentSummary
          aggregateFileStats={aggregateFileStats}
          calls={summarized}
          onOpenChanges={onOpenChanges}
        />
      ) : null}
      {visible.length > 0 ? (
        <RunCalls
          aggregateFileStats={aggregateFileStats}
          calls={visible}
          onOpenChanges={onOpenChanges}
        />
      ) : null}
    </li>
  );
}, sameSegmentProps);

/**
 * The run model is rebuilt from events on every update, so step objects are new
 * each time; compare what they say instead. Approvals always re-render: their
 * buttons draw state the host keeps outside the event.
 */
function sameSegmentProps(a: RunSegmentItemProps, b: RunSegmentItemProps) {
  if (
    a.onOpenChanges !== b.onOpenChanges ||
    a.renderAsk !== b.renderAsk ||
    a.renderSay !== b.renderSay ||
    a.aggregateFileStats?.additions !== b.aggregateFileStats?.additions ||
    a.aggregateFileStats?.deletions !== b.aggregateFileStats?.deletions
  ) {
    return false;
  }
  const [x, y] = [a.segment, b.segment];
  if (x.kind === "say" && y.kind === "say") return x.step.text === y.step.text;
  if (x.kind !== "work" || y.kind !== "work") return false;
  return (
    x.steps.length === y.steps.length &&
    x.steps.every((step, index) => sameRecord(step, y.steps[index]))
  );
}

/** Field-by-field equality, two levels into nested records such as a step's item. */
function sameRecord(a: unknown, b: unknown, depth = 0): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || depth > 2) {
    return false;
  }
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) =>
      sameRecord(
        (a as Record<string, unknown>)[key],
        (b as Record<string, unknown>)[key],
        depth + 1,
      ),
    )
  );
}

function ReviewActivity({ review, reviewerName }: { review: TurnReview; reviewerName: string }) {
  const files = review.fileCount ? `${review.fileCount} changed ${review.fileCount === 1 ? "file" : "files"}` : "the changes";
  const active = review.status === "running" ? `${reviewerName} is reviewing ${files}`
    : review.status === "capturing" ? "Preparing the changes for review" : undefined;
  return <>
    <li className="gyro-run-row-item">
      <div className="gyro-run-row is-done">
        <span aria-hidden="true" className="gyro-run-row-icon"><Send size={15} /></span>
        <span className="gyro-run-row-label">Sent review request to {reviewerName}</span>
      </div>
    </li>
    {active && <li className="gyro-run-row-item">
      <div className="gyro-run-row is-running gyro-reviewer-working" role="status">
        <span aria-hidden="true" className="gyro-run-row-icon"><LoaderCircle size={15} /></span>
        <span className="gyro-run-row-label">{active}</span>
      </div>
    </li>}
    {!active && review.started && <li className="gyro-run-row-item">
      <div className="gyro-run-row is-done">
        <span aria-hidden="true" className="gyro-run-row-icon"><Check size={15} /></span>
        <span className="gyro-run-row-label">{review.status === "completed" ? `${reviewerName} reviewed ${files}` : `${reviewerName} started reviewing the changes`}</span>
      </div>
    </li>}
  </>;
}

function RunWorkGroup({
  aggregateFileStats,
  group,
  onOpenChanges,
}: {
  aggregateFileStats?: { additions: number; deletions: number };
  group: WorkGroup;
  onOpenChanges?: () => void;
}) {
  const [isExpanded, setIsExpanded] = useState(false);
  const text = runWorkGroupText(group);
  const reads = group.steps.flatMap((step) =>
    step.item.kind === "read" && step.item.path ? [step.item] : [],
  );
  const activeRead =
    reads.find((item) => item.status === "running") ?? reads.at(-1);
  const readPaths = [...new Set(reads.map((item) => item.path))];
  const Icon = WORK_GROUP_ICON[group.groupKind];
  const className = [
    "gyro-run-group",
    `is-${group.groupKind}`,
    group.status === "running" ? "is-running" : "",
    group.status === "failed" ? "is-failed" : "",
    isExpanded ? "is-expanded" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const detailLabel = isExpanded ? "Hide details" : "Show details";

  return (
    <div className={className}>
      <button
        aria-expanded={isExpanded}
        aria-label={`${text.label}, ${text.description}. ${detailLabel}`}
        className="gyro-run-group-toggle"
        onClick={() => setIsExpanded((current) => !current)}
        title={detailLabel}
        type="button"
      >
        <span aria-hidden="true" className="gyro-run-row-icon">
          <Icon size={15} />
        </span>
        <span className="gyro-run-group-text">
          <span className="gyro-run-row-label">{text.label}</span>
          <span className="gyro-run-row-detail">{text.description}</span>
          {activeRead ? (
            <span
              className="gyro-run-read-context"
              title={readPaths.join("\n")}
            >
              <FileCode2 aria-hidden="true" size={13} />
              <span>{activeRead.path}</span>
              {readPaths.length > 1 ? (
                <small>+{readPaths.length - 1} more</small>
              ) : null}
            </span>
          ) : null}
        </span>
        <span aria-hidden="true" className="gyro-run-group-disclosure">
          <ChevronRight size={13} />
        </span>
      </button>
      <MotionDisclosure open={isExpanded}>
        <ol aria-label="Technical details" className="gyro-run-group-details">
          {group.steps.map((step) => (
            <li key={step.id}>
              <RunRow
                aggregateFileStats={aggregateFileStats}
                onOpenChanges={onOpenChanges}
                step={step}
              />
            </li>
          ))}
        </ol>
      </MotionDisclosure>
    </div>
  );
}

/**
 * A one-line summary of settled tool calls that opens onto their details.
 */
function RunSegmentSummary({
  aggregateFileStats,
  calls,
  onOpenChanges,
}: {
  aggregateFileStats?: FileStats;
  calls: WorkStep[];
  onOpenChanges?: () => void;
}) {
  const [isExpanded, setIsExpanded] = useState(false);
  const detailsId = useId();
  const { lead, failed } = summarizeSegment(calls);
  const completedCalls = calls.filter((step) => step.item.status === "done");
  const lineStats = segmentLineStats(completedCalls);
  const image = completedCalls.map((step) => runImagePath(step.item)).filter(Boolean).pop();
  const className = [
    "gyro-run-segment",
    isExpanded ? "is-expanded" : "",
    failed > 0 ? "is-failed" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const toggle = (
      <button
        aria-controls={isExpanded ? detailsId : undefined}
        aria-expanded={isExpanded}
        className="gyro-run-segment-toggle"
        onClick={() => setIsExpanded((current) => !current)}
        type="button"
      >
        <ChevronRight
          aria-hidden="true"
          className="gyro-run-segment-chevron"
          size={13}
        />
        <span className="gyro-run-segment-label">{lead}</span>
        {lineStats ? (
          <span className="gyro-run-row-stat">
            {lineStats.additions > 0 ? (
              <em className="is-added">+{lineStats.additions}</em>
            ) : null}
            {lineStats.deletions > 0 ? (
              <em className="is-removed">-{lineStats.deletions}</em>
            ) : null}
          </span>
        ) : null}
        {failed > 0 ? (
          <span className="gyro-run-segment-failed">{failed} failed</span>
        ) : null}
      </button>
  );
  return (
    <div className={className}>
      {/* The tile is its own button, so it sits beside the toggle, never inside it. */}
      {image && !isExpanded ? (
        <div className="gyro-run-segment-head">
          {toggle}
          <RunImageTile path={image} />
        </div>
      ) : (
        toggle
      )}
      <MotionDisclosure open={isExpanded}>
        <div id={detailsId}>
          <RunCalls
            aggregateFileStats={aggregateFileStats}
            calls={calls}
            onOpenChanges={onOpenChanges}
          />
        </div>
      </MotionDisclosure>
    </div>
  );
}

/** The tool call details behind a summary, or the calls still on the work rail. */
function RunCalls({
  aggregateFileStats,
  calls,
  onOpenChanges,
}: {
  aggregateFileStats?: FileStats;
  calls: WorkStep[];
  onOpenChanges?: () => void;
}) {
  const now = useNow(calls.some((step) => step.item.status === "running"));
  return (
    <ol aria-label="Tool calls" className="gyro-run-calls">
      {calls.map((step) => (
        <li key={step.id}>
          <RunCallRow
            aggregateFileStats={aggregateFileStats}
            now={now}
            onOpenChanges={onOpenChanges}
            step={step}
          />
        </li>
      ))}
    </ol>
  );
}

/** One call, as one muted line: icon, "Ran git status", then its state. */
function RunCallRow({
  aggregateFileStats,
  now,
  onOpenChanges,
  step,
}: {
  aggregateFileStats?: FileStats;
  now: number;
  onOpenChanges?: () => void;
  step: WorkStep;
}) {
  const item = step.item;
  const text =
    item.kind === "command" && item.status === "running"
      ? runRowText(step)
      : runCallText(step);
  const fullCommand =
    item.kind === "command" ? displayCommand(item.command) : undefined;
  const isProseCommandTarget =
    item.kind === "command" &&
    item.status === "running" &&
    Boolean(item.intent);
  const Icon = item.status === "running" ? LoaderCircle : workIcon(item);
  const repeat = step.repeat ?? 1;
  const file = item.kind === "file" ? item : undefined;
  const lineStats = fileLineStats(file, aggregateFileStats);
  const startedAt = Date.parse(step.at);
  const elapsed =
    item.status === "running" && Number.isFinite(startedAt)
      ? formatRunDuration(Math.max(0, Math.round((now - startedAt) / 1_000)))
      : undefined;
  const className = [
    "gyro-run-call",
    `is-${item.kind}`,
    item.status === "running" ? "is-running" : "",
    item.status === "failed" ? "is-failed" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const exitCode = item.kind === "command" && item.status === "failed"
    ? /^Exit code: (-?\d+)\b/.exec(item.error ?? "")?.[1]
    : undefined;
  const body = (
    <>
      <span aria-hidden="true" className="gyro-run-row-icon">
        <Icon size={14} />
      </span>
      <span className="gyro-run-call-text">
        <span className="gyro-run-call-verb">{text.label}</span>
        {text.description ? (
          <span
            className={
              isProseCommandTarget
                ? "gyro-run-call-target is-prose"
                : "gyro-run-call-target"
            }
          >
            {text.description}
          </span>
        ) : null}
      </span>
      {repeat > 1 ? (
        <span className="gyro-run-row-repeat">×{repeat}</span>
      ) : null}
      {lineStats ? (
        <span className="gyro-run-row-stat">
          {lineStats.additions > 0 ? (
            <em className="is-added">+{lineStats.additions}</em>
          ) : null}
          {lineStats.deletions > 0 ? (
            <em className="is-removed">-{lineStats.deletions}</em>
          ) : null}
        </span>
      ) : null}
      {elapsed ? <span className="gyro-run-call-meta">{elapsed}</span> : null}
      {runImagePath(item) ? <RunImageTile path={runImagePath(item)!} /> : null}
      {item.status === "failed" ? (
        <span className="gyro-run-call-meta is-failed">
          {exitCode ? `Failed · exit ${exitCode}` : "Failed"}
        </span>
      ) : null}
    </>
  );

  if (item?.status === "failed" && "error" in item && item.error) {
    return <details className="gyro-import-tool-details">
      <summary className={`${className} gyro-import-tool-summary`} title={fullCommand ?? text.description}>{body}<ChevronRight aria-hidden="true" className="gyro-import-tool-chevron" size={12} /></summary>
      <div className="gyro-import-tool-content">
        {item.kind === "search" && item.path ? <span>{item.path}</span> : null}
        {item.kind === "command" &&
        fullCommand &&
        (item.grouped || fullCommand !== text.description) ? (
          <pre aria-label={item.grouped ? "Shell command group" : "Command"}>
            {fullCommand}
          </pre>
        ) : null}
        <pre aria-label="Tool failure details" tabIndex={0}>{item.error}</pre>
      </div>
    </details>;
  }

  if (item.kind === "tool" && item.historicalDetail !== undefined) {
    return (
      <HistoricalToolDetails
        className={className}
        detail={item.historicalDetail}
      >
        {body}
      </HistoricalToolDetails>
    );
  }
  const row =
    file && onOpenChanges ? (
      <button
        className={`${className} is-actionable`}
        onClick={onOpenChanges}
        title={file.path}
        type="button"
      >
        {body}
        <ChevronRight
          aria-hidden="true"
          className="gyro-run-call-chevron"
          size={12}
        />
      </button>
    ) : (
      <div className={className} title={fullCommand ?? text.description}>
        {body}
      </div>
    );
  if (!file?.lifecycle || file.status !== "done") return row;
  return (
    <div className="gyro-run-call-line">
      {row}
      <PathUndoButton file={file} />
    </div>
  );
}

/** A finished look at an image, such as a screenshot: only then is there a file to show. */
function runImagePath(item: WorkItem) {
  return item.kind === "read" && item.media === "image" && item.status === "done"
    ? item.path
    : undefined;
}

/** A small preview of an image the agent looked at; it opens the shared preview dialog. */
function RunImageTile({ path }: { path: string }) {
  return (
    <span className="gyro-run-image">
      <ChatFileCard
        file={{ target: path, name: path.split("/").pop() || "image", kind: "image", local: true }}
        variant="tile"
      />
    </span>
  );
}

/** A clock for "Ns elapsed", ticking only while something is running. */
function useNow(isTicking: boolean, deadline?: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!isTicking) {
      return;
    }
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [isTicking, deadline]);
  return now;
}

function RunHeader({
  activeLabel,
  statusLabel,
  canCollapse,
  headerActions,
  isCollapsed,
  timelineId,
  model,
  onToggle,
}: {
  activeLabel?: string;
  statusLabel?: string;
  canCollapse: boolean;
  headerActions?: ReactNode;
  isCollapsed: boolean;
  timelineId?: string;
  model: RunModel;
  onToggle: () => void;
}) {
  const elapsed = useElapsedSeconds(model);
  const label = runHeaderLabel(
    model.phase,
    elapsed === undefined ? undefined : formatRunDuration(elapsed),
  );
  const headerLabel =
    statusLabel ??
    (activeLabel && elapsed !== undefined
      ? `${activeLabel} · ${formatRunDuration(elapsed)}`
      : (activeLabel ?? label));
  return (
    <div className="gyro-run-header">
      {canCollapse ? (
        <button
          aria-controls={timelineId}
          aria-expanded={!isCollapsed}
          className="gyro-run-header-toggle"
          onClick={onToggle}
          type="button"
        >
          <span>{headerLabel}</span>
          <ChevronRight aria-hidden="true" size={13} />
        </button>
      ) : (
        <span>{headerLabel}</span>
      )}
      {headerActions ? (
        <span className="gyro-run-header-actions">{headerActions}</span>
      ) : null}
    </div>
  );
}

function RunRow({
  aggregateFileStats,
  onOpenChanges,
  renderSay,
  step,
}: {
  aggregateFileStats?: FileStats;
  onOpenChanges?: () => void;
  renderSay?: (text: string) => ReactNode;
  step: RunStep;
}) {
  const text = runRowText(step);
  const item = step.kind === "work" ? step.item : undefined;
  const fullCommand =
    item?.kind === "command" ? displayCommand(item.command) : undefined;
  const Icon = item
    ? workIcon(item)
    : step.kind === "ask"
      ? ShieldQuestion
      : Lightbulb;
  const status = item?.status ?? "done";
  const file = item?.kind === "file" ? item : undefined;
  const repeat = step.kind === "work" ? (step.repeat ?? 1) : 1;
  const lineStats = fileLineStats(file, aggregateFileStats);
  const className = [
    "gyro-run-row",
    `is-${step.kind}`,
    item ? `is-${item.kind}` : "",
    status === "running" ? "is-running" : "",
    status === "failed" ? "is-failed" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const body = (
    <>
      <span aria-hidden="true" className="gyro-run-row-icon">
        <Icon size={15} />
      </span>
      <span className="gyro-run-row-text">
        <span className="gyro-run-row-label">
          {step.kind === "say" && renderSay ? renderSay(step.text) : text.label}
        </span>
        {text.description ? (
          <span className="gyro-run-row-detail">{text.description}</span>
        ) : null}
        {/* How many times the same beat folded in. Only ever drawn above one,
            so a row that happened once stays exactly as it was. */}
        {repeat > 1 ? (
          <span className="gyro-run-row-repeat">×{repeat}</span>
        ) : null}
        {/* A side with no lines is left off entirely: the reference shows a bare
            `+73`, and a trailing `-0` is noise on every new file. */}
        {lineStats ? (
          <span className="gyro-run-row-stat">
            {lineStats.additions > 0 ? (
              <em className="is-added">+{lineStats.additions}</em>
            ) : null}
            {lineStats.deletions > 0 ? (
              <em className="is-removed">-{lineStats.deletions}</em>
            ) : null}
          </span>
        ) : null}
      </span>
    </>
  );

  if (item?.status === "failed" && "error" in item && item.error) {
    return <details className="gyro-import-tool-details">
      <summary className={`${className} gyro-import-tool-summary`} title={fullCommand ?? text.description}>{body}<ChevronRight aria-hidden="true" className="gyro-import-tool-chevron" size={12} /></summary>
      <div className="gyro-import-tool-content">
        {item.kind === "search" && item.path ? <span>{item.path}</span> : null}
        {item.kind === "command" &&
        fullCommand &&
        (item.grouped || fullCommand !== text.description) ? (
          <pre aria-label={item.grouped ? "Shell command group" : "Command"}>
            {fullCommand}
          </pre>
        ) : null}
        <pre aria-label="Tool failure details" tabIndex={0}>{item.error}</pre>
      </div>
    </details>;
  }

  if (item?.kind === "tool" && item.historicalDetail !== undefined) {
    return (
      <HistoricalToolDetails
        className={className}
        detail={item.historicalDetail}
      >
        {body}
      </HistoricalToolDetails>
    );
  }
  // A file row is the way into Source Control. Keeping the affordance on the row
  // is what lets the rail stay card-free.
  if (file && onOpenChanges) {
    const row = (
      <button
        className={`${className} is-actionable`}
        onClick={onOpenChanges}
        title={file.path}
        type="button"
      >
        {body}
      </button>
    );
    if (!file.lifecycle || file.status !== "done") return row;
    return (
      <div className="gyro-run-call-line">
        {row}
        <PathUndoButton file={file} />
      </div>
    );
  }
  // Only attach a native tooltip when it adds detail the row does not already
  // show (truncated path, full command). Duplicating the label on hover is noise.
  const detailTitle = fullCommand ?? text.description;
  const title =
    detailTitle && detailTitle !== text.label ? detailTitle : undefined;
  const row = (
    <div className={className} title={title}>
      {body}
    </div>
  );
  if (!file?.lifecycle || file.status !== "done") return row;
  return (
    <div className="gyro-run-call-line">
      {row}
      <PathUndoButton file={file} />
    </div>
  );
}

/** Native disclosure preserves keyboard access without giving old tools actions. */
function HistoricalToolDetails({
  children,
  className,
  detail,
}: {
  children: ReactNode;
  className: string;
  detail: string;
}) {
  return (
    <details className="gyro-import-tool-details">
      <summary className={`${className} gyro-import-tool-summary`}>
        {children}
        <ChevronRight
          aria-hidden="true"
          className="gyro-import-tool-chevron"
          size={12}
        />
      </summary>
      <div className="gyro-import-tool-content">
        <span>Imported tool history</span>
        <pre aria-label="Imported tool arguments and result" tabIndex={0}>
          {detail || "No arguments or result were recorded in this history."}
        </pre>
      </div>
    </details>
  );
}

/** Undo for a path card, shown only while that action is still the journal top. */
function PathUndoButton({
  file,
}: {
  file: Extract<WorkItem, { kind: "file" }>;
}) {
  const undo = useContext(WorkspacePathUndoContext);
  if (!undo.offer || !fileMatchesPathUndo(file, undo.offer, undo.roots)) return null;
  return (
    <button
      aria-label={undo.offer.label}
      title={undo.offer.label}
      className="gyro-run-path-undo"
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        undo.undo();
      }}
      type="button"
    >
      Undo
    </button>
  );
}

function fileLineStats(
  file: Extract<WorkItem, { kind: "file" }> | undefined,
  aggregate: { additions: number; deletions: number } | undefined,
) {
  if (!file) return undefined;
  const additions = file.additions ?? 0;
  const deletions = file.deletions ?? 0;
  if (additions > 0 || deletions > 0) {
    return { additions, deletions };
  }
  // Some provider streams report a batch as “Edited files” instead of naming
  // each path. The source-control delta still gives that row a useful result.
  if (file.path.trim().toLowerCase() !== "files") return undefined;
  if (!aggregate || (aggregate.additions === 0 && aggregate.deletions === 0)) {
    return undefined;
  }
  return aggregate;
}

/**
 * The "reaching for the provider again" beat.
 *
 * Built from the same two spans and the same grid as a work row, so it lands at
 * exactly the size of a "Ran command" line and the spine runs through it
 * unbroken. Only the motion tells it apart: the icon sweeps once per cycle and
 * then holds, which reads as an attempt followed by a wait rather than the
 * even breathing of work that is going fine. It stays in the muted palette on
 * purpose — the danger colour belongs to the failure block, for when retrying
 * has stopped being the answer.
 */
function RunRetry({
  phase,
}: {
  phase: Extract<RunPhase, { name: "retrying" }>;
}) {
  const text = runRetryText(phase);
  return (
    <div className="gyro-run-row gyro-run-retry" role="status">
      <span aria-hidden="true" className="gyro-run-row-icon">
        <RotateCw size={15} />
      </span>
      <span className="gyro-run-row-text">
        <span className="gyro-run-row-label">{text.label}</span>
        {text.description ? (
          <span className="gyro-run-row-detail">{text.description}</span>
        ) : null}
      </span>
    </div>
  );
}

function RunCapacityWait({
  retryAt,
  onStop,
}: {
  retryAt?: number;
  onStop?: () => void;
}) {
  const now = useNow(retryAt !== undefined, retryAt);
  const seconds =
    retryAt === undefined ? undefined : Math.ceil((retryAt - now) / 1_000);
  const detail =
    seconds === undefined
      ? "Will retry automatically"
      : seconds > 0
        ? `Retrying in ${formatRunDuration(seconds)}`
        : "Retrying…";
  return (
    <div className="gyro-run-row gyro-run-capacity">
      <span aria-hidden="true" className="gyro-run-row-icon">
        <RotateCw size={15} />
      </span>
      <span className="gyro-run-row-text">
        <span className="gyro-run-capacity-label">
          <span className="gyro-run-row-label" role="status">
            Model is at capacity
            <span className="gyro-sr-only">. Will retry automatically.</span>
          </span>
          <span
            aria-label="About model capacity"
            className="gyro-run-capacity-help"
            role="img"
            tabIndex={0}
            title="This model is temporarily too busy to accept more requests. Gyro will retry automatically."
          >
            <HelpCircle aria-hidden="true" size={13} />
          </span>
        </span>
        <span aria-hidden="true" className="gyro-run-row-detail">{detail}</span>
      </span>
      {onStop ? (
        <button type="button" onClick={onStop}>Stop</button>
      ) : null}
    </div>
  );
}

/**
 * The "still going" beat: sits on the rail spine so an empty run still has shape.
 *
 * `thought` is what the model is thinking right now. It rides beside the label
 * on the same line — never wrapped — so the row reads as an in-progress
 * sentence instead of a paragraph landing on the rail.
 */
function RunPulse({
  label,
  quietForSeconds,
  thought,
}: {
  label: string;
  quietForSeconds?: number;
  thought?: string;
}) {
  // A quiet run stops breathing and says how long it has been, in whole minutes
  // so the note does not jump with each heartbeat. The last thought gives way to
  // that, since by then it describes the past.
  const note = quietForSeconds
    ? `No updates for ${formatRunDuration(Math.floor(quietForSeconds / 60) * 60)}`
    : thought;
  return (
    <div
      className={quietForSeconds ? "gyro-run-pulse is-quiet" : "gyro-run-pulse"}
      role="status"
    >
      <span aria-hidden="true" className="gyro-run-row-icon">
        <Lightbulb size={15} />
      </span>
      <span className="gyro-run-pulse-line">
        <span className="gyro-run-pulse-label">{label}</span>
        {note ? <span className="gyro-run-pulse-thought">{note}</span> : null}
      </span>
    </div>
  );
}

/**
 * Why a finished turn stopped asking for tools.
 *
 * Deliberately shaped like {@link RunProblem} and deliberately not part of it:
 * the turn succeeded and its checkpoint is saved above, so this carries no
 * danger tone and its button continues rather than resends. Without it the only
 * sign that a budget ended the tool loop is the model's own prose.
 */
function RunBudgetNotice({
  notice,
  onContinue,
  title = "Tool-round budget reached",
}: {
  notice: string;
  onContinue?: () => void;
  title?: string;
}) {
  return (
    <div className="gyro-run-budget" role="status">
      <span aria-hidden="true" className="gyro-run-budget-icon">
        <Pause size={14} />
      </span>
      <span className="gyro-run-budget-text">
        <strong>{title}</strong>
        <span>{notice}</span>
      </span>
      {onContinue ? (
        <span className="gyro-run-budget-actions">
          <button onClick={onContinue} type="button">
            Continue
          </button>
        </span>
      ) : null}
    </div>
  );
}

function RunProblem({
  onCancelAutoRetry,
  onReconnect,
  onRetry,
  recoveryAction = "Retry",
  recoveryUnavailable = false,
  phase,
  reconnectLabel,
  retryAt,
  continuation,
}: {
  onCancelAutoRetry?: () => void;
  onReconnect?: () => void;
  onRetry?: () => void;
  recoveryAction?: "Resume" | "Retry";
  recoveryUnavailable?: boolean;
  phase: Extract<RunPhase, { name: "failed" | "interrupted" }>;
  reconnectLabel?: string;
  retryAt?: number;
  continuation?: { attempt?: number; maxAttempts?: number };
}) {
  const retryNotBefore =
    phase.name === "failed" ? phase.retryNotBefore : undefined;
  const now = useNow(
    retryAt !== undefined || retryNotBefore !== undefined,
    retryAt ?? retryNotBefore,
  );
  const isInterrupted = phase.name === "interrupted";
  const isCancelled =
    phase.name === "failed" && phase.recoveryKind === "cancelled";
  if (isCancelled) return null; // The neutral Stopped header is sufficient.
  const isScheduled = retryAt !== undefined;
  const cooldownSeconds =
    retryNotBefore === undefined
      ? 0
      : Math.max(0, Math.ceil((retryNotBefore - now) / 1_000));
  const continuationUnavailable =
    phase.name === "failed" &&
    phase.recoveryKind === "continuation-unavailable";
  const exhausted =
    phase.name === "failed" && phase.recoveryKind === "retry-exhausted";
  const isCapacityExhausted =
    !isInterrupted && phase.recoveryKind === "model-capacity-exhausted";
  // Capacity is also the backend's output/tool-budget category. It is not the
  // temporary model-capacity failure shown in the user's recovery notice.
  const isPermanent =
    !isInterrupted &&
    /^(?:authentication|login-expired|plan-exhausted|quota-exceeded|provider-config|cli-contract|capacity|spend-ceiling|no-progress|tool-budget|partial-answer|cancelled|model-unavailable|permission|unsupported|invalid-request|model-capacity-exhausted|retry-exhausted|continuation-unavailable)$/.test(
      phase.recoveryKind ?? "",
    );
  const isInactivityLimit =
    !isInterrupted &&
    /inactiv|idle timeout|(?:acp|cli|agent).*?(?:timed? out|timeout|no activity)/i.test(
      phase.message,
    );
  const canBeTransient = !isInterrupted && !isPermanent && !isInactivityLimit;
  const isBusy =
    canBeTransient &&
    (phase.recoveryKind === "model-capacity" ||
      /model\s+(?:is\s+)?at\s+capacity|overload|temporarily busy|server.*busy/i.test(
        phase.message,
      ));
  const isRateLimit =
    canBeTransient && /rate.limit|too many requests/i.test(phase.message);
  const isConnection =
    canBeTransient &&
    (/^(?:network|offline|timeout)$/.test(phase.recoveryKind ?? "") ||
      /network|connection (?:lost|closed|reset|interrupted)|(?:request|connection|provider) timed out|failed to fetch|fetch failed|econnreset|etimedout/i.test(
        phase.message,
      ));
  const isTransient = isScheduled || isBusy || isRateLimit || isConnection;
  const attemptLabel =
    continuation?.attempt === undefined || continuation.attempt < 1
      ? ""
      : continuation.maxAttempts === undefined
        ? ` Retry ${continuation.attempt}.`
        : ` Retry ${continuation.attempt} of ${continuation.maxAttempts}.`;
  const technicalDetail =
    phase.name === "failed"
      ? failureDetail(phase.message, phase.recoveryMessage)
      : undefined;
  const detail = continuation
    ? `Waiting for the provider before continuing.${attemptLabel}`
    : isInterrupted
      ? phase.detail ?? (onRetry
        ? "Gyro restarted or lost the provider before this turn finished. Retry continues the same message."
        : "This run ended before it could finish.")
      : isBusy
        ? "The conversation context is preserved."
        : isRateLimit
          ? cooldownSeconds > 0
            ? `Retry is available in ${cooldownSeconds}s.`
            : "The provider cooldown must end before this turn can continue."
          : (phase.recoveryMessage ??
            "Open technical details for the provider error.");
  const title =
    phase.name === "failed" && phase.recoveryKind === "cancelled"
      ? "Stopped"
      : phase.name === "failed" && phase.recoveryKind === "quota-exceeded"
      ? "Provider quota reached"
      : continuationUnavailable
        ? "Saved conversation unavailable"
        : exhausted
          ? "Automatic retries exhausted"
          : isCapacityExhausted
            ? "Model is still busy"
            : isInterrupted
              ? onRetry ? "Previous send was interrupted" : "Run interrupted"
              : isBusy
                ? "Model is temporarily busy"
                : isRateLimit
                  ? "Provider rate limit reached"
                  : isConnection
                    ? "Could not reach the provider"
                    : "Could not complete this turn";
  const secondsLeft =
    retryAt === undefined ? 0 : Math.max(0, Math.ceil((retryAt - now) / 1_000));
  return (
    <div
      className={[
        "gyro-run-problem",
        "gyro-run-recovery",
        isInterrupted ? "is-interrupted" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      role={isTransient ? "status" : "alert"}
      aria-live={isTransient ? "polite" : undefined}
    >
      <span className="gyro-run-problem-text">
        <strong>{title}</strong>
        {detail ? <span>{detail}</span> : null}
        {recoveryUnavailable ? <span>Review the changes before starting a new turn.</span> : null}
        {!continuation && technicalDetail ? (
          <details className="gyro-run-error-details">
            <summary>Technical details</summary>
            <pre tabIndex={0}>{technicalDetail}</pre>
          </details>
        ) : null}
      </span>
      <span className="gyro-run-problem-actions">
        {isScheduled ? (
          <>
            <span
              aria-hidden="true"
              aria-live="off"
              className="gyro-run-retry-countdown"
            >
              {secondsLeft > 0 ? `Retrying in ${secondsLeft}s` : "Retrying…"}
            </span>
            <span className="gyro-sr-only">
              An automatic retry is scheduled.
            </span>
          </>
        ) : null}
        {onRetry &&
        !continuationUnavailable &&
        (!isScheduled || !continuation) ? (
          <button
            disabled={cooldownSeconds > 0}
            onClick={onRetry}
            type="button"
          >
            {isScheduled ? "Retry now" : recoveryAction}
          </button>
        ) : null}
        {isScheduled && onCancelAutoRetry ? (
          <button
            className="is-subtle"
            onClick={onCancelAutoRetry}
            type="button"
          >
            Cancel
          </button>
        ) : null}
        {onReconnect ? (
          <button onClick={onReconnect} type="button">
            {reconnectLabel ?? "Reconnect"}
          </button>
        ) : null}
      </span>
    </div>
  );
}

/**
 * Seconds to show in the header, or undefined when no honest number exists.
 *
 * The interval only runs while the phase is live, so a settled transcript full
 * of finished runs schedules no timers at all.
 */
function useElapsedSeconds(model: RunModel) {
  const isLive = isRunPhaseLive(model.phase);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!isLive) {
      return;
    }
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [isLive]);

  if (model.phase.name === "done") {
    return model.phase.durationMs === undefined
      ? undefined
      : Math.max(0, Math.round(model.phase.durationMs / 1_000));
  }
  if (!isLive) {
    return undefined;
  }
  const start = Date.parse(model.startedAt);
  return Number.isFinite(start)
    ? Math.max(0, Math.round((now - start) / 1_000))
    : 0;
}

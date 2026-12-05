import { useId, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import type {
  ComposerContextUsage,
  ComposerLimitWindow,
} from "./context-usage.ts";
import {
  composerLimitPoolSeverity,
  computeContextTooltipHorizontalClamp,
  formatCompactLimitReset,
  formatLimitWindowHeading,
  groupComposerLimitWindows,
  isFullWidthLimitTile,
  summarizeSecondaryLimitPool,
} from "./composer-usage-layout.ts";
import { spendLine } from "./usage-ledger.ts";
import type { SpendTotals } from "./types";
import {
  clippingBounds,
  popoverViewportRect,
} from "./composer-popover-bounds.ts";

/**
 * One adaptive plan limit tile inside the composer usage popover.
 *
 * A window whose level the provider never measures renders an unfilled hatched
 * track rather than a guess, so the bar reads as "Gyro was not told" instead of
 * "you have used none of it".
 */
export function ComposerLimitRow({
  window,
  spanLabel,
  isFullWidth = false,
}: {
  window: ComposerLimitWindow;
  spanLabel?: string;
  isFullWidth?: boolean;
}) {
  const measured = window.remainingPercent !== undefined;
  const heading = formatLimitWindowHeading(
    spanLabel ?? window.label,
    isFullWidth,
  );
  const resetText = formatCompactLimitReset(window.resetsLabel, isFullWidth);
  const valueText = measured
    ? isFullWidth
      ? `${window.remainingPercentLabel} left`
      : window.remainingPercentLabel
    : window.status === "exhausted"
      ? window.percentLabel
      : "Not reported";

  return (
    <div
      className={`gyro-composer-limit-row is-${window.severity}${
        isFullWidth ? " is-full" : ""
      }`}
    >
      <div className="gyro-composer-limit-heading">
        <strong title={window.label}>{heading}</strong>
        <b className={measured ? undefined : "is-unmeasured"}>{valueText}</b>
      </div>
      <div
        aria-label={`${window.label}: ${
          measured
            ? `${window.remainingPercentLabel} left`
            : "level not reported"
        }`}
        aria-valuemax={100}
        aria-valuemin={0}
        {...(measured ? { "aria-valuenow": window.remainingPercent } : {})}
        className={`gyro-composer-limit-bar${measured ? "" : " is-unmeasured"}`}
        role="progressbar"
      >
        {measured ? (
          <span style={{ width: `${window.remainingPercent}%` }} />
        ) : null}
      </div>
      {resetText ? (
        <div className="gyro-composer-limit-foot">
          <em className="gyro-composer-limit-reset" title={window.resetsLabel}>
            {resetText}
          </em>
          {isFullWidth && window.severity === "critical" ? (
            <span className="gyro-composer-limit-state">
              {window.status === "exhausted" ? "Limit reached" : "Running low"}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export type ComposerUsageTooltipProps = {
  id: string;
  contextUsage: ComposerContextUsage;
  contextSource: "reported" | "estimated" | "empty";
  contextSeverity: "normal" | "warning" | "critical";
  providerMeasured: boolean;
  canCompactContext?: boolean;
  onCompactContext?: () => void;
  usageProviderId?: string;
  limitWindows: ComposerLimitWindow[];
  quotaNotice?: string;
  paceDetail?: string;
  staleLabel?: string;
  staleTitle?: string;
  usageLoading?: boolean;
  /** This chat's measured money, when the provider bills per token. */
  spend?: SpendTotals;
  /** The same provider's rolling 30 days, the window a bill is read in. */
  monthSpend?: SpendTotals;
};

export function ComposerUsageTooltip({
  id,
  contextUsage,
  contextSource,
  contextSeverity,
  providerMeasured,
  canCompactContext = false,
  onCompactContext,
  usageProviderId,
  limitWindows,
  quotaNotice,
  paceDetail,
  staleLabel,
  staleTitle,
  usageLoading = false,
  spend,
  monthSpend,
}: ComposerUsageTooltipProps) {
  const [expandedPools, setExpandedPools] = useState<Record<string, boolean>>(
    {},
  );
  const drawerBaseId = useId();
  const tooltipRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const tooltip = tooltipRef.current;
    const meter = tooltip?.parentElement;
    if (!tooltip || !meter) return;
    const position = () => {
      tooltip.style.maxWidth = "";
      const anchor = popoverViewportRect(meter);
      const zoom = anchor.zoom || 1;
      const tooltipWidth = tooltip.offsetWidth * zoom;
      if (tooltipWidth <= 0) return;
      const bounds = clippingBounds(tooltip, popoverViewportRect);
      const chatSurface = tooltip.closest<HTMLElement>(".gyro-chat-surface");
      if (chatSurface) {
        const surfaceRect = popoverViewportRect(chatSurface);
        if (surfaceRect.width > 0) {
          bounds.left = Math.max(bounds.left, surfaceRect.left);
          bounds.right = Math.min(bounds.right, surfaceRect.right);
        }
      }
      const pad = 12 * zoom;
      const { shift, maxWidth } = computeContextTooltipHorizontalClamp({
        anchorCenter: (anchor.left + anchor.right) / 2,
        tooltipWidth,
        boundsLeft: bounds.left,
        boundsRight: bounds.right,
        pad,
      });
      if (maxWidth > 0 && maxWidth < tooltipWidth) {
        tooltip.style.maxWidth = `${maxWidth / zoom}px`;
      }
      tooltip.style.setProperty(
        "--gyro-context-tooltip-shift",
        shift === 0 ? "0px" : `${shift / zoom}px`,
      );
    };
    position();
    meter.addEventListener("pointerenter", position);
    meter.addEventListener("focusin", position);
    window.addEventListener("resize", position);
    return () => {
      meter.removeEventListener("pointerenter", position);
      meter.removeEventListener("focusin", position);
      window.removeEventListener("resize", position);
    };
  }, []);

  const grouped = groupComposerLimitWindows(
    limitWindows,
    contextUsage.modelLabel,
    contextUsage.modelId,
  );
  // Money sits in the same panel as the plan meters: it is the other way a
  // provider account runs out. A plan-billed provider reports no money at all,
  // so both are undefined and nothing below renders.
  const chatSpend = spendLine(spend);
  const month = spendLine(monthSpend);
  const spendDetails = [month?.detail, chatSpend?.detail].filter(
    (detail): detail is string => Boolean(detail),
  );
  const hasSpend = Boolean(chatSpend || month);
  const hasPlanWindows = Boolean(grouped.activePool?.windows.length);
  const hasMeasuredContext =
    contextSource !== "empty" && contextUsage.contextWindowTokens > 0;
  const contextPercent = hasMeasuredContext
    ? Math.max(0, Math.min(100, contextUsage.percent))
    : 0;

  const togglePool = (poolId: string) => {
    setExpandedPools((current) => ({
      ...current,
      [poolId]: !current[poolId],
    }));
  };

  return (
    <div
      className="gyro-composer-context-tooltip"
      id={id}
      ref={tooltipRef}
      role="tooltip"
    >
      <section className={`gyro-composer-context-section is-${contextSeverity}`}>
        <div className="gyro-composer-context-hero">
          <div className="gyro-composer-context-ring" aria-hidden="true">
            <svg height="40" viewBox="0 0 40 40" width="40">
              <circle
                className="gyro-composer-context-ring-track"
                cx="20"
                cy="20"
                r="16.5"
              />
              {hasMeasuredContext ? (
                <circle
                  className="gyro-composer-context-ring-progress"
                  cx="20"
                  cy="20"
                  pathLength="100"
                  r="16.5"
                  strokeDasharray={`${contextPercent} 100`}
                  strokeLinecap={contextPercent > 0 ? "round" : "butt"}
                  transform="rotate(-90 20 20)"
                />
              ) : null}
            </svg>
            <span className="gyro-composer-context-ring-value">
              {hasMeasuredContext ? contextUsage.percentLabel : "—"}
            </span>
          </div>
          <div className="gyro-composer-context-meta">
            <header>
              <div className="gyro-composer-context-heading">
                <strong>Context</strong>
                <span
                  className="gyro-composer-context-model"
                  title={contextUsage.modelLabel}
                >
                  {contextUsage.modelLabel}
                </span>
              </div>
              {canCompactContext && onCompactContext ? (
                <button
                  className={`gyro-composer-context-compact${
                    contextSeverity !== "normal" ? ` is-${contextSeverity}` : ""
                  }`}
                  onClick={(event) => {
                    event.stopPropagation();
                    onCompactContext();
                  }}
                  title="Summarize earlier turns to free context room"
                  type="button"
                >
                  Compact
                </button>
              ) : null}
            </header>
            <div
              className="gyro-composer-context-value"
              title={
                contextSource === "empty"
                  ? "Waiting for provider measurement"
                  : contextUsage.detail
              }
            >
              <strong>
                {contextSource === "empty"
                  ? "—"
                  : `${contextSource === "estimated" && !providerMeasured ? "~" : ""}${contextUsage.usedLabel}`}
              </strong>
              {contextUsage.contextWindowTokens > 0 ? (
                <span>of {contextUsage.windowLabel}</span>
              ) : null}
            </div>
            <p className="gyro-composer-context-caption">
              {contextSource === "empty"
                ? "Waiting for provider measurement"
                : contextUsage.contextWindowTokens <= 0
                  ? "Window unknown"
                  : contextSource === "estimated" && !providerMeasured
                    ? "Estimated from this thread"
                    : "Reported by the provider"}
            </p>
          </div>
        </div>
        <div
          aria-label="Context window used"
          aria-valuemax={100}
          aria-valuemin={0}
          aria-valuenow={hasMeasuredContext ? contextUsage.percent : undefined}
          aria-valuetext={
            contextSource === "empty"
              ? "Context usage not reported"
              : contextUsage.contextWindowTokens > 0
                ? undefined
                : "Context window unknown"
          }
          className="gyro-composer-context-bar"
          role="progressbar"
        >
          <span style={{ width: `${contextPercent}%` }} />
        </div>
      </section>

      {usageProviderId ? (
        <section
          aria-label="Plan usage limits"
          className="gyro-composer-limit-summary"
        >
          <header className="gyro-composer-limit-title">
            <span className="gyro-composer-limit-pool-label">
              {grouped.hasMultiplePools ? (
                <span
                  aria-hidden="true"
                  className="gyro-composer-limit-active-dot"
                />
              ) : null}
              <span>
                {grouped.activePool?.name
                  ? `${grouped.activePool.name} plan`
                  : "Plan usage"}
              </span>
            </span>
            {grouped.activePool ? (
              <span className="gyro-composer-limit-sublabel">
                {grouped.activePool.windows.length === 1
                  ? "Remaining"
                  : "Left"}
              </span>
            ) : null}
          </header>

          {quotaNotice ? <small role="status">{quotaNotice}</small> : null}
          {paceDetail ? (
            <small className="gyro-composer-usage-pace">{paceDetail}</small>
          ) : null}
          {staleLabel ? <small title={staleTitle}>{staleLabel}</small> : null}

          {hasPlanWindows ? (
            <div className="gyro-composer-limit-grid">
              {grouped.activePool?.windows.map((entry, index, list) => (
                <ComposerLimitRow
                  isFullWidth={isFullWidthLimitTile(index, list.length)}
                  key={entry.window.id}
                  spanLabel={entry.spanLabel}
                  window={entry.window}
                />
              ))}
            </div>
          ) : hasSpend ? null : (
            <small>
              {usageLoading
                ? "Reading your plan…"
                : "Your provider has not reported plan limits."}
            </small>
          )}
        </section>
      ) : null}

      {hasSpend ? (
        <section
          aria-label="Measured spend"
          className="gyro-composer-limit-summary gyro-composer-spend"
        >
          <header className="gyro-composer-limit-title">
            <span className="gyro-composer-limit-pool-label">
              <span aria-hidden="true" className="gyro-composer-spend-mark">
                $
              </span>
              <span>Spend</span>
            </span>
            <span className="gyro-composer-limit-sublabel">Estimated</span>
          </header>
          {month ? (
            <div className="gyro-composer-spend-row">
              <span>Last 30 days</span>
              <strong title={month.detail}>{month.amount}</strong>
            </div>
          ) : null}
          {chatSpend ? (
            <div className="gyro-composer-spend-row">
              <span>This chat</span>
              <strong title={chatSpend.detail}>{chatSpend.amount}</strong>
            </div>
          ) : null}
          {spendDetails.length > 0 ? (
            <small>{[...new Set(spendDetails)].join(" · ")}</small>
          ) : null}
        </section>
      ) : null}

      {grouped.secondaryPools.length > 0 ? (
        <div className="gyro-composer-limit-secondary">
          {grouped.secondaryPools.map((pool) => {
            const isOpen = Boolean(expandedPools[pool.id]);
            const severity = composerLimitPoolSeverity(pool);
            const drawerId = `${drawerBaseId}-${pool.id}`;
            return (
              <div
                className={`gyro-composer-limit-pool-group${
                  isOpen ? " is-open" : ""
                }`}
                key={pool.id}
              >
                <button
                  aria-controls={drawerId}
                  aria-expanded={isOpen}
                  className="gyro-composer-limit-toggle"
                  onClick={(event) => {
                    event.stopPropagation();
                    togglePool(pool.id);
                  }}
                  type="button"
                >
                  <span className="gyro-composer-limit-toggle-name">
                    {pool.name}
                  </span>
                  <span className="gyro-composer-limit-toggle-summary">
                    <b className={`is-${severity}`}>
                      {summarizeSecondaryLimitPool(pool)}
                    </b>
                    <ChevronDown aria-hidden="true" size={12} />
                  </span>
                </button>
                {isOpen ? (
                  <div className="gyro-composer-limit-drawer" id={drawerId}>
                    <div className="gyro-composer-limit-grid">
                      {pool.windows.map((entry, index, list) => (
                        <ComposerLimitRow
                          isFullWidth={isFullWidthLimitTile(index, list.length)}
                          key={entry.window.id}
                          spanLabel={entry.spanLabel}
                          window={entry.window}
                        />
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

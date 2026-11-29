import type { ComposerLimitWindow } from "./context-usage.ts";

export type ComposerLimitPool = {
  id: string;
  name?: string;
  windows: Array<{
    window: ComposerLimitWindow;
    spanLabel: string;
  }>;
};

export type GroupedComposerLimits = {
  activePool?: ComposerLimitPool;
  secondaryPools: ComposerLimitPool[];
  hasMultiplePools: boolean;
};

type ParsedWindowLabel = {
  spanLabel: string;
  poolName?: string;
};

const MODEL_POOL_HINTS: Array<{ pool: string; tokens: string[] }> = [
  { pool: "gemini", tokens: ["gemini"] },
  {
    pool: "claude",
    tokens: ["claude", "sonnet", "opus", "haiku", "anthropic"],
  },
  { pool: "gpt", tokens: ["gpt", "codex", "openai", "o1", "o3", "o4"] },
];

function parseWindowLabel(label: string): ParsedWindowLabel {
  const parts = label
    .split(" · ")
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length < 2) {
    return { spanLabel: label.trim() };
  }
  const poolName = parts.slice(1).join(" · ");
  return {
    spanLabel: parts[0] ?? label.trim(),
    poolName,
  };
}

function poolMatchesModel(poolName: string, modelHint: string): boolean {
  if (!modelHint) return false;
  const lowerPool = poolName.toLowerCase();
  for (const hint of MODEL_POOL_HINTS) {
    if (
      lowerPool.includes(hint.pool) &&
      hint.tokens.some((token) => modelHint.includes(token))
    ) {
      return true;
    }
  }
  const words = lowerPool
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length >= 3);
  return words.some((word) => modelHint.includes(word));
}

/**
 * Group plan limit windows by model pool when a provider reports separate
 * quotas per model family (for example Antigravity's Gemini and Claude & GPT
 * pools). Single-pool providers stay ungrouped under the main "Plan usage"
 * heading.
 */
export function groupComposerLimitWindows(
  limitWindows: ComposerLimitWindow[],
  modelLabel?: string,
  modelId?: string,
): GroupedComposerLimits {
  if (limitWindows.length === 0) {
    return {
      activePool: undefined,
      secondaryPools: [],
      hasMultiplePools: false,
    };
  }

  const parsed = limitWindows.map((window) => ({
    window,
    ...parseWindowLabel(window.label),
  }));
  const distinctPools = new Set(
    parsed
      .map((entry) => entry.poolName)
      .filter((name): name is string => Boolean(name)),
  );

  // Only split into active + collapsible secondary pools when the provider
  // actually reports two or more distinct model pools.
  if (distinctPools.size < 2) {
    return {
      activePool: {
        id: "plan",
        name: undefined,
        windows: parsed.map(({ window }) => ({
          window,
          spanLabel: window.label,
        })),
      },
      secondaryPools: [],
      hasMultiplePools: false,
    };
  }

  const byPool = new Map<string, ComposerLimitPool>();
  for (const entry of parsed) {
    const key = entry.poolName ?? "Other";
    const existing = byPool.get(key);
    if (existing) {
      existing.windows.push({
        window: entry.window,
        spanLabel: entry.spanLabel,
      });
    } else {
      byPool.set(key, {
        id: key.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
        name: key,
        windows: [{ window: entry.window, spanLabel: entry.spanLabel }],
      });
    }
  }

  const pools = [...byPool.values()];
  const modelHint = `${modelLabel ?? ""} ${modelId ?? ""}`.trim().toLowerCase();
  const activeIndex = Math.max(
    0,
    pools.findIndex(
      (pool) => pool.name && poolMatchesModel(pool.name, modelHint),
    ),
  );
  const activePool = pools[activeIndex];
  const secondaryPools = pools.filter((_, index) => index !== activeIndex);

  return {
    activePool,
    secondaryPools,
    hasMultiplePools: secondaryPools.length > 0,
  };
}

export function isFullWidthLimitTile(index: number, total: number): boolean {
  return total === 1 || (total % 2 === 1 && index === total - 1);
}

export function formatLimitWindowHeading(
  spanLabel: string,
  isFullWidth: boolean,
): string {
  const trimmed = spanLabel.trim();
  if (!isFullWidth) {
    return trimmed.replace(/\s+(?:limit|window)$/i, "");
  }
  if (/^(?:5-hour|daily|monthly)$/i.test(trimmed)) {
    return `${trimmed} window`;
  }
  if (/^weekly$/i.test(trimmed)) {
    return `${trimmed} limit`;
  }
  return trimmed;
}

export function formatCompactLimitReset(
  resetsLabel: string | undefined,
  isFullWidth: boolean,
): string | undefined {
  if (!resetsLabel) return undefined;
  if (isFullWidth) return resetsLabel;
  return resetsLabel
    .replace(/^Resets in\s+/i, "Resets ")
    .replace(/\b(\d+)\s*hr\b/gi, "$1h")
    .replace(/\b(\d+)\s*min\b/gi, "$1m")
    .replace(/^Resets\s+(?=[A-Z][a-z]{2}\b)/, "");
}

export function composerLimitPoolSeverity(
  pool: ComposerLimitPool,
): "normal" | "warning" | "critical" {
  if (pool.windows.some(({ window }) => window.severity === "critical")) {
    return "critical";
  }
  if (pool.windows.some(({ window }) => window.severity === "warning")) {
    return "warning";
  }
  return "normal";
}

export function summarizeSecondaryLimitPool(pool: ComposerLimitPool): string {
  if (pool.windows.length === 1) {
    const only = pool.windows[0]!;
    const heading = formatLimitWindowHeading(only.spanLabel, false);
    const value =
      only.window.remainingPercent !== undefined
        ? only.window.remainingPercentLabel
        : only.window.status === "exhausted"
          ? "0%"
          : "—";
    return `${heading} · ${value}`;
  }
  return pool.windows
    .map(({ window }) =>
      window.remainingPercent !== undefined
        ? window.remainingPercentLabel
        : window.status === "exhausted"
          ? "0%"
          : "—",
    )
    .join(" · ");
}

/**
 * Compute horizontal clamping for the composer context usage tooltip when it
 * is centered above the context ring. Returns the pixel shift to keep the
 * popover inside its clipping container without detaching it from the ring on
 * wider panes.
 */
export function computeContextTooltipHorizontalClamp(params: {
  anchorCenter: number;
  tooltipWidth: number;
  boundsLeft: number;
  boundsRight: number;
  pad?: number;
}): { shift: number; maxWidth: number } {
  const pad = params.pad ?? 12;
  const maxWidth = Math.max(
    0,
    params.boundsRight - params.boundsLeft - pad * 2,
  );
  if (maxWidth <= 0 || params.tooltipWidth <= 0) {
    return { shift: 0, maxWidth };
  }
  const effectiveWidth = Math.min(params.tooltipWidth, maxWidth);
  const naturalLeft = params.anchorCenter - effectiveWidth / 2;
  const minLeft = params.boundsLeft + pad;
  const maxLeft = params.boundsRight - pad - effectiveWidth;
  const clampedLeft = Math.min(Math.max(naturalLeft, minLeft), maxLeft);
  return {
    shift: clampedLeft - naturalLeft,
    maxWidth,
  };
}

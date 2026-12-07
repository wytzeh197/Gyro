import assert from "node:assert/strict";

import {
  DAILY_PACE_NOTICE_PERCENT,
  dailyPaceNotice,
  estimateTurnCost,
  ledgerWindows,
  formatTokenCount,
  isOutsizedTurn,
  planUsageNotices,
  summarizeSessionCost,
  summarizeUsageSafety,
  weeklyLimitTokens,
} from "../packages/ui/src/usage-ledger.ts";
import {
  providerCatalog,
  providerUsesPlanAllowance,
} from "../packages/ui/src/provider-catalog.ts";

// Plan pacing is for subscription sign-ins, never API keys or local models.
for (const [id, expected] of [
  ["openai", true],
  ["anthropic", true],
  ["deepseek", false],
  ["mistral", false],
  ["openrouter", false],
  ["minimax", false],
  ["ollama", false],
]) {
  const provider = providerCatalog.find((entry) => entry.id === id);
  assert.ok(provider, id);
  assert.equal(providerUsesPlanAllowance(provider), expected, id);
}
assert.equal(providerUsesPlanAllowance({ authMode: "env" }), false);
assert.equal(providerUsesPlanAllowance(undefined), false);

assert.deepEqual(
  planUsageNotices("openai", [
    {
      id: "five-hour",
      label: "5-hour window",
      usedPercent: 82,
      resetsAt: "2026-08-29T00:00:00.000Z",
    },
    { id: "week", label: "Weekly window", usedPercent: 49 },
  ]),
  [
    {
      providerId: "openai",
      windowId: "five-hour",
      windowLabel: "5-hour window",
      percent: 82,
      threshold: 80,
      cycleId: "2026-08-29T00:00:00.000Z",
    },
  ],
);

assert.deepEqual(
  planUsageNotices("anthropic", [
    { id: "five-hour", label: "5-hour limit", usedPercent: 57 },
  ]),
  [],
);

{
  const cycleIds = [
    "2026-08-04T13:30:00.259542+00:00",
    "2026-08-04T13:29:59.918311+00:00",
  ].map(
    (resetsAt) =>
      planUsageNotices("anthropic", [
        { id: "five-hour", label: "5-hour limit", usedPercent: 84, resetsAt },
      ])[0].cycleId,
  );
  assert.equal(cycleIds[0], "2026-08-04T13:30:00.000Z");
  assert.equal(cycleIds[1], cycleIds[0]);
}

assert.equal(DAILY_PACE_NOTICE_PERCENT, 14);

assert.equal(
  dailyPaceNotice("openai", {
    enabled: false,
    windows: [{ id: "weekly", label: "Weekly limit", usedPercent: 20 }],
  }),
  undefined,
);
assert.equal(
  dailyPaceNotice("openai", {
    enabled: true,
    paused: true,
    windows: [{ id: "weekly", label: "Weekly limit", usedPercent: 20 }],
  }),
  undefined,
);
assert.equal(
  dailyPaceNotice("openai", {
    enabled: true,
    windows: [
      { id: "five-hour", label: "5-hour window", usedPercent: 40 },
      { id: "weekly", label: "Weekly limit", usedPercent: 13 },
    ],
  }),
  undefined,
);
assert.deepEqual(
  dailyPaceNotice("openai", {
    enabled: true,
    windows: [
      { id: "five-hour", label: "5-hour window", usedPercent: 40 },
      {
        id: "weekly",
        label: "Weekly limit",
        usedPercent: 14.4,
        resetsAt: "2026-09-18T00:00:00.000Z",
      },
    ],
    now: new Date("2026-09-11T00:00:00.000Z"),
  }),
  {
    providerId: "openai",
    windowId: "weekly",
    windowLabel: "Weekly limit",
    percent: 14,
    threshold: 14,
    cycleId: "day:2026-09-11",
  },
);

// Weekly usage on an even pace is not a warning, however far into the week.
const midWeek = {
  now: new Date("2026-09-14T12:00:00.000Z"),
  resetsAt: "2026-09-18T00:00:00.000Z",
};
assert.equal(
  dailyPaceNotice("openai", {
    enabled: true,
    windows: [
      {
        id: "weekly",
        label: "Weekly limit",
        usedPercent: 60,
        resetsAt: midWeek.resetsAt,
      },
    ],
    now: midWeek.now,
  }),
  undefined,
);
assert.equal(
  dailyPaceNotice("openai", {
    enabled: true,
    windows: [
      {
        id: "weekly",
        label: "Weekly limit",
        usedPercent: 65,
        resetsAt: midWeek.resetsAt,
      },
    ],
    now: midWeek.now,
  })?.percent,
  65,
);

// A measured weekly window outranks an inflated local reference estimate:
// 12% used with five hours left must not read as "Today is 100%".
assert.equal(
  dailyPaceNotice("anthropic", {
    enabled: true,
    ledger: {
      providerId: "anthropic",
      dailyReferenceTokens: 2_000_000,
      fiveHour: totals(),
      day: totals({ totalTokens: 20_000_000 }),
      week: totals({ totalTokens: 20_000_000 }),
    },
    windows: [
      { id: "five-hour", label: "5-hour limit", usedPercent: 0 },
      {
        id: "weekly",
        label: "Weekly limit",
        usedPercent: 12,
        resetsAt: "2026-09-13T17:00:00.000Z",
      },
    ],
    now: new Date("2026-09-13T11:46:00.000Z"),
  }),
  undefined,
);

const heavyDayLedger = {
  providerId: "anthropic",
  dailyReferenceTokens: 2_000_000,
  fiveHour: totals({ totalTokens: 100_000 }),
  day: totals({ totalTokens: 2_100_000 }),
  week: totals({ totalTokens: 3_000_000 }),
};
// The display reference is not an allowance: no limit and no budget, no warning.
assert.equal(
  dailyPaceNotice("anthropic", {
    enabled: true,
    ledger: heavyDayLedger,
    now: new Date("2026-09-11T15:00:00.000Z"),
  }),
  undefined,
);
const pacedDay = dailyPaceNotice("anthropic", {
  enabled: true,
  ledger: {
    ...heavyDayLedger,
    budget: {
      providerId: "anthropic",
      usedTokens: 2_100_000,
      maxTokens: 14_000_000,
      percent: 15,
      level: "ok",
      windowHours: 168,
      windowResetsAt: "2026-09-18T00:00:00.000Z",
      hasEstimates: false,
    },
  },
  now: new Date("2026-09-11T15:00:00.000Z"),
});
assert.equal(pacedDay?.windowId, "day");
assert.equal(pacedDay?.percent, 15);
assert.equal(pacedDay?.threshold, 14);
assert.equal(pacedDay?.cycleId, "day:2026-09-11");

// A measured day under pace must not fall through to cumulative weekly %.
assert.equal(
  dailyPaceNotice("openai", {
    enabled: true,
    ledger: {
      providerId: "openai",
      dailyReferenceTokens: 2_000_000,
      fiveHour: totals(),
      day: totals({ totalTokens: 100_000 }),
      week: totals({ totalTokens: 4_000_000 }),
    },
    windows: [{ id: "weekly", label: "Weekly limit", usedPercent: 40 }],
  }),
  undefined,
);

assert.equal(
  weeklyLimitTokens({
    providerId: "xai",
    dailyReferenceTokens: 2_000_000,
    fiveHour: totals(),
    week: totals(),
  }),
  14_000_000,
);

function totals(overrides = {}) {
  return {
    calls: 0,
    measuredCalls: 0,
    estimatedCalls: 0,
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    byOrigin: [],
    ...overrides,
  };
}

// Units match the composer context meter so the two never disagree.
assert.equal(formatTokenCount(0), "0");
assert.equal(formatTokenCount(940), "940");
assert.equal(formatTokenCount(1_200), "1.2K");
assert.equal(formatTokenCount(12_400), "12.4K");
assert.equal(formatTokenCount(1_240_000), "1.24M");
assert.equal(formatTokenCount(12_400_000), "12.4M");
assert.equal(formatTokenCount(13_980_000), "13.98M");
assert.equal(formatTokenCount(NaN), "—");
assert.equal(formatTokenCount(-1), "—");
assert.equal(formatTokenCount(Number.MAX_SAFE_INTEGER + 1), "—");

// A chat that has spent nothing says so rather than rendering a zero.
const empty = summarizeSessionCost(undefined);
assert.equal(empty.isEmpty, true);
assert.equal(summarizeSessionCost(totals()).isEmpty, true);
for (const invalid of [-1, NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
  const summary = summarizeSessionCost(
    totals({ calls: 1, measuredCalls: 1, totalTokens: invalid }),
  );
  assert.equal(summary.label, "Usage unavailable · 1 call");
  assert.doesNotMatch(summary.title, /NaN|Infinity|0 tokens/);
}

// An ordinary chat needs no breakdown: the call count already says it.
const plainChat = summarizeSessionCost(
  totals({
    calls: 6,
    measuredCalls: 6,
    totalTokens: 240_000,
    byOrigin: [
      { origin: "chat", label: "Chat", calls: 6, totalTokens: 240_000 },
    ],
  }),
);
assert.equal(plainChat.label, "240K tokens · 6 calls");
assert.equal(plainChat.breakdown, undefined);
assert.equal(plainChat.estimateNote, undefined);

// A council turn is where the multiplier becomes visible: one keypress, five calls.
const council = summarizeSessionCost(
  totals({
    calls: 7,
    measuredCalls: 7,
    totalTokens: 1_240_000,
    byOrigin: [
      {
        origin: "council-seat",
        label: "Council seats",
        calls: 4,
        totalTokens: 900_000,
      },
      {
        origin: "council-synthesis",
        label: "Council synthesis",
        calls: 1,
        totalTokens: 240_000,
      },
      { origin: "chat", label: "Chat", calls: 2, totalTokens: 100_000 },
    ],
  }),
);
assert.equal(council.label, "1.24M tokens · 7 calls");
assert.equal(
  council.breakdown,
  "council seats 4 · council synthesis 1 · chat 2",
);
assert.match(council.title, /1,240,000 tokens across 7 provider calls/);

// Chat totals show real provider observations; aggregates containing estimates
// retain their data while withholding an invented or unverified chat count.
const mixed = summarizeSessionCost(
  totals({
    calls: 5,
    measuredCalls: 3,
    estimatedCalls: 2,
    totalTokens: 80_000,
    byOrigin: [
      { origin: "chat", label: "Chat", calls: 5, totalTokens: 80_000 },
    ],
  }),
);
assert.equal(mixed.estimateNote, "2 estimated");
assert.match(mixed.title, /estimated or unverified counts/);
assert.equal(mixed.label, "Usage unavailable · 5 calls");
assert.doesNotMatch(mixed.title, /80,000 tokens|80K tokens/);

const allEstimated = summarizeSessionCost(
  totals({
    calls: 2,
    estimatedCalls: 2,
    totalTokens: 40_000,
    byOrigin: [
      { origin: "chat", label: "Chat", calls: 2, totalTokens: 40_000 },
    ],
  }),
);
assert.equal(allEstimated.estimateNote, "estimated");
assert.match(allEstimated.title, /the total is estimated/);
assert.equal(allEstimated.label, "Usage unavailable · 2 calls");
assert.match(allEstimated.title, /subtotal cannot be isolated/);
const estimatedWithCache = summarizeSessionCost(
  totals({
    calls: 2,
    measuredCalls: 1,
    estimatedCalls: 1,
    inputTokens: 10_000,
    cachedInputTokens: 9_000,
    totalTokens: 10_000,
  }),
);
assert.equal(estimatedWithCache.cachedNote, undefined);
assert.doesNotMatch(estimatedWithCache.title, /9,000|10,000 tokens/);
const mixedProviderSubtotal = summarizeSessionCost(
  totals({
    calls: 2,
    measuredCalls: 1,
    estimatedCalls: 1,
    inputTokens: 9_100,
    cachedInputTokens: 9_000,
    totalTokens: 9_100,
    reportedTotalTokens: 100,
  }),
);
assert.equal(mixedProviderSubtotal.label, "≥100 tokens · 2 calls");
assert.equal(mixedProviderSubtotal.cachedNote, undefined);
assert.equal(mixedProviderSubtotal.estimateNote, "incomplete coverage");
assert.match(
  mixedProviderSubtotal.title,
  /at least 100 provider-reported tokens/,
);
assert.match(mixedProviderSubtotal.title, /estimates are excluded/);
assert.doesNotMatch(
  mixedProviderSubtotal.title,
  /9,100 tokens|9,000 cached|total is estimated/,
);
const reportedZeroSubtotal = summarizeSessionCost(
  totals({
    calls: 2,
    measuredCalls: 1,
    estimatedCalls: 1,
    totalTokens: 9_000,
    reportedTotalTokens: 0,
  }),
);
assert.equal(
  reportedZeroSubtotal.label,
  "≥0 tokens · 2 calls",
  "Present zero is a real observed subtotal rather than absent usage",
);
assert.match(reportedZeroSubtotal.title, /at least 0 provider-reported tokens/);
assert.doesNotMatch(reportedZeroSubtotal.title, /9,000 tokens/);
assert.equal(
  summarizeSessionCost(
    totals({
      calls: 1,
      estimatedCalls: 1,
      totalTokens: 9_000,
    }),
  ).label,
  "Usage unavailable · 1 call",
);
assert.equal(
  summarizeSessionCost(
    totals({
      calls: 2,
      measuredCalls: 1,
      unavailableCalls: 1,
      totalTokens: 9_100,
      reportedTotalTokens: 100,
    }),
  ).label,
  "≥100 tokens · 2 calls",
);
assert.equal(
  summarizeSessionCost(
    totals({
      calls: 1,
      measuredCalls: 1,
      totalTokens: 100,
      reportedTotalTokens: 100,
    }),
  ).label,
  "100 tokens · 1 call",
  "Complete provider totals retain exact formatting",
);
for (const invalidSubtotal of [
  -1,
  NaN,
  Infinity,
  1.5,
  Number.MAX_SAFE_INTEGER + 1,
]) {
  assert.equal(
    summarizeSessionCost(
      totals({
        calls: 2,
        measuredCalls: 1,
        estimatedCalls: 1,
        totalTokens: 9_100,
        reportedTotalTokens: invalidSubtotal,
      }),
    ).label,
    "Usage unavailable · 2 calls",
  );
}
for (const unclassified of [
  { calls: 1, totalTokens: 0 },
  { calls: 1, totalTokens: 100 },
  { calls: 2, measuredCalls: 1, totalTokens: 100 },
]) {
  const summary = summarizeSessionCost(totals(unclassified));
  assert.match(summary.label, /^Usage unavailable/);
  assert.doesNotMatch(summary.title, /0 tokens|100 tokens/);
}
assert.equal(
  summarizeSessionCost(totals({ calls: 1, measuredCalls: 1, totalTokens: 0 }))
    .label,
  "0 tokens · 1 call",
  "An explicitly measured zero remains different from unclassified zero",
);
const partialUsage = summarizeSessionCost(
  totals({ calls: 2, measuredCalls: 1, partialCalls: 1, totalTokens: 120 }),
);
assert.equal(partialUsage.label, "≥120 tokens · 2 calls");
assert.match(partialUsage.title, /partial usage/);
const unavailableUsage = summarizeSessionCost(
  totals({ calls: 1, unavailableCalls: 1 }),
);
assert.equal(unavailableUsage.label, "Usage unavailable · 1 call");
assert.doesNotMatch(unavailableUsage.title, /0 tokens/);
const mixedUnavailableUsage = summarizeSessionCost(
  totals({ calls: 2, measuredCalls: 1, unavailableCalls: 1, totalTokens: 100 }),
);
assert.equal(mixedUnavailableUsage.label, "≥100 tokens · 2 calls");

// An automation quietly outspending the chat has to be visible in the split.
const automated = summarizeSessionCost(
  totals({
    calls: 4,
    measuredCalls: 4,
    totalTokens: 500_000,
    byOrigin: [
      {
        origin: "automation",
        label: "Automations",
        calls: 3,
        totalTokens: 450_000,
      },
      { origin: "chat", label: "Chat", calls: 1, totalTokens: 50_000 },
    ],
  }),
);
assert.equal(automated.breakdown, "automations 3 · chat 1");

// A tool-using turn bills the same conversation once per call. The total keeps
// counting it — budgets are measured against that figure — but the line says
// how much of it was context being re-read.
const toolHeavy = summarizeSessionCost(
  totals({
    calls: 9,
    measuredCalls: 9,
    inputTokens: 567_771,
    cachedInputTokens: 565_389,
    totalTokens: 600_000,
    byOrigin: [
      { origin: "chat", label: "Chat", calls: 9, totalTokens: 600_000 },
    ],
  }),
);
assert.equal(toolHeavy.label, "600K tokens · 9 calls");
assert.equal(toolHeavy.cachedNote, "565K cached input");
assert.match(
  toolHeavy.title,
  /565,389 cached input tokens, already part of the total/,
);

// Below the threshold the split is noise, and an unmeasured provider reports no
// cache reading at all, so neither claims one.
assert.equal(
  summarizeSessionCost(
    totals({
      calls: 4,
      measuredCalls: 4,
      cachedInputTokens: 20_000,
      totalTokens: 200_000,
      byOrigin: [
        { origin: "chat", label: "Chat", calls: 4, totalTokens: 200_000 },
      ],
    }),
  ).cachedNote,
  undefined,
);
assert.equal(allEstimated.cachedNote, undefined);

// Outsized-turn detection needs a baseline before it will call anything unusual.
const baseline = totals({ calls: 6, totalTokens: 600_000 });
assert.equal(isOutsizedTurn(400_000, baseline), true);
assert.equal(isOutsizedTurn(120_000, baseline), false);
assert.equal(
  isOutsizedTurn(400_000, totals({ calls: 2, totalTokens: 10 })),
  false,
);
assert.equal(isOutsizedTurn(0, baseline), false);

// An ordinary turn is one call and never interrupts.
const normalTurn = estimateTurnCost({
  chatMode: "normal",
  contextTokens: 40_000,
});
assert.equal(normalTurn.calls, 1);
assert.equal(normalTurn.multiplier, 1);
assert.equal(normalTurn.needsConfirm, false);
assert.equal(normalTurn.label, "1 call · ~40K tokens");

// A Council send is its seats plus the synthesis: the multiplier is the part
// that goes unnoticed at the moment Enter is pressed.
const councilTurn = estimateTurnCost({
  chatMode: "council",
  contextTokens: 60_000,
  seatCount: 4,
});
assert.equal(councilTurn.calls, 5);
assert.equal(councilTurn.multiplier, 5);
assert.equal(councilTurn.tokens, 60_000 * 4 + 24_000);
assert.match(councilTurn.label, /5 calls · ~264K tokens · 5× a normal turn/);

// Plan mode is still a single call, however large its context.
assert.equal(
  estimateTurnCost({ chatMode: "plan", contextTokens: 90_000 }).calls,
  1,
);

// A big fan-out has to be agreed to rather than merely displayed.
const bigCouncil = estimateTurnCost({
  chatMode: "council",
  contextTokens: 120_000,
  seatCount: 4,
});
assert.equal(bigCouncil.needsConfirm, true);
assert.match(bigCouncil.confirmReason, /5 provider calls/);

// Fan-out at max effort is the most expensive thing the app can do.
const maxEffortCouncil = estimateTurnCost({
  chatMode: "council",
  contextTokens: 20_000,
  reasoningEffort: "max",
  seatCount: 3,
});
assert.equal(maxEffortCouncil.needsConfirm, true);
assert.match(maxEffortCouncil.confirmReason, /most expensive turn/);

// Max effort on an ordinary single-model turn is not, by itself, a reason to ask.
assert.equal(
  estimateTurnCost({
    chatMode: "normal",
    contextTokens: 20_000,
    reasoningEffort: "max",
  }).needsConfirm,
  false,
);

// A send that dwarfs what this chat has been spending gets flagged from history.
const outsized = estimateTurnCost({
  chatMode: "normal",
  contextTokens: 200_000,
  sessionTotals: totals({ calls: 6, totalTokens: 120_000 }),
});
assert.equal(outsized.needsConfirm, true);
assert.match(outsized.confirmReason, /10× what a call in this chat/);

// Without enough history there is no baseline, so a modest turn stays quiet.
assert.equal(
  estimateTurnCost({
    chatMode: "normal",
    contextTokens: 60_000,
    sessionTotals: totals({ calls: 1, totalTokens: 1_000 }),
  }).needsConfirm,
  false,
);

// Nothing to say when nothing is wrong.
assert.equal(summarizeUsageSafety(undefined), undefined);
assert.equal(
  summarizeUsageSafety({ pause: { active: false, scope: "all" }, budgets: [] }),
  undefined,
);

// A budget pause says which provider ran out and when it lifts by itself.
const budgetPause = summarizeUsageSafety({
  pause: {
    active: true,
    scope: "all",
    reason: { kind: "budgetExhausted", providerId: "anthropic" },
    autoResumeAt: "2026-07-28T23:30:00.000Z",
  },
  budgets: [],
});
assert.equal(budgetPause.tone, "paused");
assert.match(budgetPause.title, /anthropic budget is spent/);
assert.match(budgetPause.detail, /resume on their own/);
assert.equal(budgetPause.canResume, true);

// An automations pause makes clear that chat is unaffected.
assert.match(
  summarizeUsageSafety({
    pause: { active: true, scope: "automations", reason: { kind: "manual" } },
    budgets: [],
  }).title,
  /Chat still runs/,
);

// A pause outranks a budget warning: say why work stopped, not everything.
const paused = summarizeUsageSafety({
  pause: { active: true, scope: "all", reason: { kind: "manual" } },
  budgets: [
    {
      providerId: "openai",
      usedTokens: 95,
      maxTokens: 100,
      percent: 95,
      level: "throttle",
      windowHours: 24,
      windowResetsAt: "2026-07-29T00:00:00.000Z",
      hasEstimates: false,
    },
  ],
});
assert.equal(paused.tone, "paused");
assert.equal(paused.title, "Gyro is paused.");

// Otherwise the worst budget leads, and a throttle explains what still works.
const throttled = summarizeUsageSafety({
  pause: { active: false, scope: "all" },
  budgets: [
    {
      providerId: "openai",
      usedTokens: 750_000,
      maxTokens: 1_000_000,
      percent: 75,
      level: "notify",
      windowHours: 24,
      windowResetsAt: "2026-07-29T00:00:00.000Z",
      hasEstimates: false,
    },
    {
      providerId: "anthropic",
      usedTokens: 940_000,
      maxTokens: 1_000_000,
      percent: 94,
      level: "throttle",
      windowHours: 24,
      windowResetsAt: "2026-07-29T00:00:00.000Z",
      hasEstimates: true,
    },
  ],
});
assert.equal(throttled.tone, "warning");
assert.match(throttled.title, /anthropic: 6% of budget left/);
assert.match(throttled.title, /partly estimated/);
assert.match(throttled.detail, /Ordinary turns still work/);
assert.equal(throttled.canResume, false);

// Window set is provider-shaped: xAI weekly only; Anthropic/OpenAI 5h+week.
// Percent is local spend vs the daily reference (or a configured budget).
assert.deepEqual(ledgerWindows(undefined), []);

const windows = ledgerWindows({
  providerId: "xai",
  dailyReferenceTokens: 2_000_000,
  fiveHour: totals({
    calls: 3,
    estimatedCalls: 3,
    totalTokens: 500_000,
  }),
  week: totals({
    calls: 9,
    measuredCalls: 9,
    totalTokens: 1_400_000,
    byOrigin: [
      { origin: "chat", label: "Chat", calls: 6, totalTokens: 1_000_000 },
      {
        origin: "automation",
        label: "Automations",
        calls: 3,
        totalTokens: 400_000,
      },
    ],
  }),
});
assert.equal(windows.length, 1);
assert.equal(windows[0].id, "week");
// The week scales the daily reference (2M × 7).
assert.equal(windows[0].detail, "12.6M of 14M tokens left");
assert.equal(windows[0].percentLabel, "10%");
assert.equal(windows[0].hasBudget, false);
assert.equal(windows[0].isEstimated, false);
// Origin bars are relative to the biggest spender, not to the window total.
assert.equal(windows[0].origins[0].share, 100);
assert.equal(windows[0].origins[1].share, 40);

// Anthropic keeps 5-hour + weekly; a budget scales into each window length.
const budgeted = ledgerWindows({
  providerId: "anthropic",
  dailyReferenceTokens: 2_000_000,
  fiveHour: totals({ calls: 4, totalTokens: 187_500 }),
  week: totals({ calls: 20, totalTokens: 2_000_000 }),
  budget: {
    providerId: "anthropic",
    usedTokens: 187_500,
    maxTokens: 1_000_000,
    percent: 90,
    level: "throttle",
    windowHours: 24,
    windowResetsAt: "2026-07-30T00:00:00.000Z",
    hasEstimates: false,
  },
});
assert.equal(budgeted.length, 2);
assert.equal(budgeted[0].id, "five-hour");
assert.equal(budgeted[0].hasBudget, true);
// 1M daily budget × 5/24 ≈ 208K; 187.5K is ~90%.
assert.equal(budgeted[0].percentLabel, "90%");
assert.equal(budgeted[0].detail, "20.8K of 208K tokens left");
assert.equal(budgeted[1].id, "week");
assert.equal(budgeted[1].hasBudget, true);
assert.equal(budgeted[1].detail, "5M of 7M tokens left");
assert.equal(budgeted[1].percentLabel, "29%");

// xAI-style weekly only: tiny spend reads as <1%; huge spend caps at 100%.
const tiny = ledgerWindows({
  providerId: "kimi",
  dailyReferenceTokens: 2_000_000,
  fiveHour: totals({ calls: 1, totalTokens: 400 }),
  week: totals({ calls: 1, totalTokens: 400 }),
});
assert.equal(tiny.length, 1);
assert.equal(tiny[0].percentLabel, "<1%");

const saturated = ledgerWindows({
  providerId: "kimi",
  dailyReferenceTokens: 2_000_000,
  fiveHour: totals(),
  week: totals({ calls: 400, totalTokens: 99_000_000 }),
});
assert.equal(saturated[0].percent, 100);

// An idle provider reads 0%, not a blank card (weekly reference = 2M × 7).
const idle = ledgerWindows({
  providerId: "gemini",
  dailyReferenceTokens: 2_000_000,
  fiveHour: totals(),
  week: totals(),
});
assert.equal(idle[0].percentLabel, "0%");
assert.equal(idle[0].detail, "14M of 14M tokens left");
assert.deepEqual(idle[0].origins, []);

console.log("usage ledger checks passed");

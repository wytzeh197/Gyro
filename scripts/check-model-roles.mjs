import assert from "node:assert/strict";
import {
  DEFAULT_MAX_ADVISOR_CALLS_PER_TURN,
  MAX_ADVISOR_CALLS_PER_TURN,
  MAX_REVIEWER_ROLES,
  configuredModelRoleCount,
  configuredRoleSummary,
  formatModelRoleTarget,
  formatReviewerTargets,
  normalizedModelRolesConfig,
  roleTargetSupportsFastMode,
} from "../packages/ui/src/model-roles.ts";
import {
  cleanCouncilPreset,
  councilPresetProblem,
  councilPresetSeats,
  resolveCouncilSeatRequests,
} from "../packages/ui/src/council.ts";

// 1. ModelRoles normalization, deduplication, and clamping
const normalized = normalizedModelRolesConfig({
  orchestrator: {
    providerId: " openai ",
    modelId: " gpt-6.1-sol ",
    reasoningEffort: "xhigh",
    fastMode: true,
  },
  advisor: {
    providerId: "anthropic",
    modelId: "claude-opus-5-5",
  },
  advisorAutoConsult: false,
  maxAdvisorCallsPerTurn: 99,
  workers: {
    providerId: "   ",
    modelId: "deepseek-flash",
  },
  reviewers: [
    { providerId: "openai", modelId: "gpt-6.1-sol" },
    { providerId: "OPENAI", modelId: "GPT-6.1-SOL" },
    { providerId: "google", modelId: "gemini-4-hydrogen", reasoningEffort: "high" },
    { providerId: "anthropic", modelId: "claude-opus-5-5" },
    { providerId: "xai", modelId: "grok-4.7", fastMode: true },
    { providerId: "deepseek", modelId: "deepseek-v4-pro" },
  ],
});

assert.equal(normalized.orchestrator?.providerId, "openai");
assert.equal(normalized.orchestrator?.modelId, "gpt-6.1-sol");
assert.equal(normalized.orchestrator?.reasoningEffort, "xhigh");
assert.equal(normalized.orchestrator?.fastMode, true);
assert.equal(normalized.advisor?.providerId, "anthropic");
assert.equal(normalized.advisorAutoConsult, false);
assert.equal(normalized.maxAdvisorCallsPerTurn, MAX_ADVISOR_CALLS_PER_TURN);
assert.equal(normalized.workers, undefined);
assert.equal(normalized.reviewers.length, MAX_REVIEWER_ROLES);
assert.equal(configuredModelRoleCount(normalized), 3);

// 2. Formatting and fast-mode detection
assert.equal(
  formatModelRoleTarget({
    providerId: "openai",
    modelId: "gpt-6.1-sol",
    reasoningEffort: "xhigh",
    fastMode: true,
  }),
  "GPT-6.1 Sol:fast (XHigh)",
);
assert.equal(
  formatReviewerTargets([
    { providerId: "openai", modelId: "gpt-6.1-sol" },
    { providerId: "anthropic", modelId: "claude-opus-5-5" },
  ]),
  "GPT-6.1 Sol + Claude Opus 5.5",
);
assert.equal(roleTargetSupportsFastMode("openai", "gpt-6.1-sol"), true);
assert.equal(roleTargetSupportsFastMode("anthropic", "claude-opus-5-5"), true);
assert.equal(roleTargetSupportsFastMode("anthropic", "claude-sonnet-5"), false);
assert.equal(roleTargetSupportsFastMode("xai", "grok-4.7"), true);
assert.equal(
  configuredRoleSummary({ modelRoles: undefined }, []),
  "Inheriting active model",
);
assert.equal(
  DEFAULT_MAX_ADVISOR_CALLS_PER_TURN,
  2,
);

// 3. Council upgrades: per-seat effort/fast mode and same-provider pairs
const sameProviderPreset = cleanCouncilPreset({
  id: "custom-same-provider",
  name: "Same provider pair",
  seatProviderIds: [],
  seats: [
    {
      providerId: "openai",
      modelId: "gpt-6.1-sol",
      reasoningEffort: "xhigh",
      fastMode: true,
    },
    {
      providerId: "openai",
      modelId: "gpt-6.1-sol",
      reasoningEffort: "high",
      fastMode: false,
    },
  ],
  synthesizerProviderId: "anthropic",
  synthesizerModelId: "claude-opus-5-5",
  synthesizerReasoningEffort: "high",
  synthesizerFastMode: false,
  toolPolicy: "none",
  builtIn: false,
});

assert.equal(councilPresetProblem(sameProviderPreset), undefined);
assert.equal(councilPresetSeats(sameProviderPreset).length, 2);

const duplicatePreset = {
  ...sameProviderPreset,
  seats: [
    { providerId: "openai", modelId: "gpt-6.1-sol", reasoningEffort: "high" },
    { providerId: "openai", modelId: "gpt-6.1-sol", reasoningEffort: "high" },
  ],
};
assert.ok(councilPresetProblem(duplicatePreset)?.includes("distinct"));

const readyProviders = [
  {
    id: "openai",
    displayName: "OpenAI",
    enabled: true,
    authStatus: "connected",
    defaultModelId: "gpt-6.1-sol",
    models: [{ id: "gpt-6.1-sol", displayName: "GPT-6.1 Sol" }],
  },
  {
    id: "anthropic",
    displayName: "Anthropic",
    enabled: true,
    authStatus: "connected",
    defaultModelId: "claude-opus-5-5",
    models: [{ id: "claude-opus-5-5", displayName: "Claude Opus 5.5" }],
  },
];

const resolution = resolveCouncilSeatRequests(
  {
    modelProviders: readyProviders,
    council: {
      enabled: true,
      defaultPresetId: sameProviderPreset.id,
      activePresetIds: [sameProviderPreset.id],
      presets: [sameProviderPreset],
      maxSeats: 4,
      seatTimeoutSeconds: 300,
      synthesizerTimeoutSeconds: 180,
      synthesizeOnPartial: true,
    },
  },
  readyProviders,
);

assert.equal(resolution.error, undefined);
assert.equal(resolution.seats.length, 2);
assert.equal(resolution.seats[0].reasoningEffort, "xhigh");
assert.equal(resolution.seats[0].fastMode, true);
assert.equal(resolution.seats[1].reasoningEffort, "high");
assert.equal(resolution.seats[1].fastMode, false);
assert.equal(resolution.synthesizerReasoningEffort, "high");
assert.equal(resolution.synthesizerFastMode, false);

console.log("model roles and council upgrade checks passed");

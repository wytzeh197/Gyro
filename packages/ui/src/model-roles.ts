import { humanModelName } from "./model-name.ts";
import {
  getProviderModel,
  isProviderRuntimeUsable,
  providerDefaultModel,
  reasoningEffortLabel,
} from "./provider-catalog.ts";
import type {
  GyroConfig,
  ModelProviderConfig,
  ModelRolesConfig,
  ModelRoleTarget,
  ProviderStatus,
  ReasoningEffort,
} from "./types";

export const MAX_REVIEWER_ROLES = 4;
export const MIN_ADVISOR_CALLS_PER_TURN = 1;
export const MAX_ADVISOR_CALLS_PER_TURN = 5;
export const DEFAULT_MAX_ADVISOR_CALLS_PER_TURN = 2;

export type NormalizedModelRolesConfig = ModelRolesConfig & {
  advisorAutoConsult: boolean;
  maxAdvisorCallsPerTurn: number;
  reviewers: ModelRoleTarget[];
};

export function defaultModelRolesConfig(): NormalizedModelRolesConfig {
  return {
    advisorAutoConsult: true,
    maxAdvisorCallsPerTurn: DEFAULT_MAX_ADVISOR_CALLS_PER_TURN,
    reviewers: [],
  };
}

export function normalizeModelRoleTarget(
  target?: ModelRoleTarget | null,
): ModelRoleTarget | undefined {
  if (!target) return undefined;
  const providerId = (target.providerId ?? "").trim();
  if (!providerId) return undefined;
  const modelId = target.modelId?.trim() || null;
  const reasoningEffort = (target.reasoningEffort?.trim().toLowerCase() ||
    null) as ReasoningEffort | null;
  const normalized: ModelRoleTarget = { providerId };
  if (modelId) normalized.modelId = modelId;
  if (reasoningEffort) normalized.reasoningEffort = reasoningEffort;
  if (typeof target.fastMode === "boolean") normalized.fastMode = target.fastMode;
  return normalized;
}

export function modelRoleTargetKey(target: ModelRoleTarget): string {
  return JSON.stringify([
    (target.providerId ?? "").trim().toLowerCase(),
    (target.modelId ?? "").trim().toLowerCase(),
    (target.reasoningEffort ?? "").trim().toLowerCase(),
    typeof target.fastMode === "boolean" ? target.fastMode : null,
  ]);
}

export function normalizedModelRolesConfig(
  roles?: ModelRolesConfig | null,
): NormalizedModelRolesConfig {
  const defaults = defaultModelRolesConfig();
  if (!roles) return defaults;
  const seen = new Set<string>();
  const reviewers: ModelRoleTarget[] = [];
  for (const reviewer of roles.reviewers ?? []) {
    const clean = normalizeModelRoleTarget(reviewer);
    if (!clean) continue;
    const key = modelRoleTargetKey(clean);
    if (seen.has(key)) continue;
    seen.add(key);
    reviewers.push(clean);
    if (reviewers.length >= MAX_REVIEWER_ROLES) break;
  }
  const orchestrator = normalizeModelRoleTarget(roles.orchestrator);
  const advisor = normalizeModelRoleTarget(roles.advisor);
  const workers = normalizeModelRoleTarget(roles.workers);
  const rawMax = roles.maxAdvisorCallsPerTurn ?? DEFAULT_MAX_ADVISOR_CALLS_PER_TURN;
  const maxAdvisorCallsPerTurn = Math.min(
    MAX_ADVISOR_CALLS_PER_TURN,
    Math.max(MIN_ADVISOR_CALLS_PER_TURN, Math.round(rawMax)),
  );
  return {
    ...(orchestrator ? { orchestrator } : {}),
    ...(advisor ? { advisor } : {}),
    advisorAutoConsult: roles.advisorAutoConsult !== false,
    maxAdvisorCallsPerTurn,
    ...(workers ? { workers } : {}),
    reviewers,
  };
}

/**
 * Check whether a role target's provider/model supports Gyro's Fast mode toggle.
 * Mirrors `crates/gyro-core/src/fast_mode.rs`.
 */
export function roleTargetSupportsFastMode(
  providerId: string,
  modelId?: string | null,
): boolean {
  if (!modelId) return false;
  const normalized = modelId.trim().toLowerCase();
  if (providerId === "openai") {
    return (
      normalized === "gpt-6.1-sol" ||
      normalized === "gpt-6-astra" ||
      normalized === "gpt-6-sol" ||
      normalized === "gpt-6-luna" ||
      normalized === "gpt-5.6-sol" ||
      normalized === "gpt-5.6-terra" ||
      normalized === "gpt-5.6-luna" ||
      normalized === "gpt-5.5"
    );
  }
  if (providerId === "anthropic") {
    return (
      normalized === "claude-opus-5-5" ||
      normalized === "claude-opus-5-5-1m" ||
      normalized === "claude-opus-5" ||
      normalized === "claude-opus-5-1m" ||
      normalized === "claude-opus-4-8" ||
      normalized === "claude-opus-4-8-1m"
    );
  }
  if (providerId === "xai") {
    return normalized === "grok-4.7";
  }
  return false;
}

/** Concise label matching e.g. `Opus 5.5`, `GPT-6.1 Sol:fast (XHigh)`. */
export function formatModelRoleTarget(
  target: ModelRoleTarget,
  providers?: ModelProviderConfig[],
): string {
  const provider = providers?.find((item) => item.id === target.providerId);
  const model = provider
    ? target.modelId
      ? getProviderModel(provider, target.modelId)
      : providerDefaultModel(provider)
    : undefined;
  const base =
    model?.displayName ??
    (target.modelId ? humanModelName(target.modelId) : undefined) ??
    provider?.displayName ??
    target.providerId;
  const fastSuffix = target.fastMode ? ":fast" : "";
  const effortSuffix = target.reasoningEffort
    ? ` (${reasoningEffortLabel(target.reasoningEffort)})`
    : "";
  return `${base}${fastSuffix}${effortSuffix}`;
}

export function formatReviewerTargets(
  reviewers: ModelRoleTarget[],
  providers?: ModelProviderConfig[],
): string {
  return reviewers
    .map((target) => formatModelRoleTarget(target, providers))
    .join(" + ");
}

export function configuredModelRoleCount(roles?: ModelRolesConfig | null): number {
  const normalized = normalizedModelRolesConfig(roles);
  let count = 0;
  if (normalized.orchestrator) count += 1;
  if (normalized.advisor) count += 1;
  if (normalized.workers) count += 1;
  if (normalized.reviewers.length > 0) count += 1;
  return count;
}

export function isRoleTargetProviderReady(
  target: ModelRoleTarget | undefined,
  providers: ModelProviderConfig[],
  statuses?: ProviderStatus[],
): boolean {
  if (!target) return false;
  const provider = providers.find((item) => item.id === target.providerId);
  if (!provider) return false;
  const status = statuses?.find((item) => item.id === provider.id);
  return isProviderRuntimeUsable(provider, status);
}

export function configuredRoleSummary(
  config: GyroConfig,
  providers: ModelProviderConfig[],
): string {
  const roles = normalizedModelRolesConfig(config.modelRoles);
  const count = configuredModelRoleCount(roles);
  if (count === 0) return "Inheriting active model";
  const parts: string[] = [];
  if (roles.orchestrator) {
    parts.push(`Orchestrator: ${formatModelRoleTarget(roles.orchestrator, providers)}`);
  }
  if (roles.advisor) {
    parts.push(`Advisor: ${formatModelRoleTarget(roles.advisor, providers)}`);
  }
  if (roles.workers) {
    parts.push(`Workers: ${formatModelRoleTarget(roles.workers, providers)}`);
  }
  if (roles.reviewers.length > 0) {
    parts.push(`Review: ${formatReviewerTargets(roles.reviewers, providers)}`);
  }
  return count === 1 ? parts[0]! : `${count} roles configured`;
}

import type { SessionModelSelection } from "./use-session-model-save";
import type { GyroConfig, WorkbenchPreferences } from "@gyro-dev/ui";
import {
  providersForConfig,
  providerDefaultModelId,
  getProviderModel,
} from "../../../packages/ui/src/provider-catalog.ts";
/** Snapshot once at draft creation, never while rendering an existing draft. */
export function newChatDefaultSelection(
  config: GyroConfig,
  preferences: WorkbenchPreferences,
): SessionModelSelection | undefined {
  if (!preferences.defaultChatProviderId && !preferences.defaultChatEffort)
    return undefined;
  const providerId =
    preferences.defaultChatProviderId ?? config.selectedProviderId;
  const provider = providersForConfig(config).find((p) => p.id === providerId);
  if (!provider)
    return { providerId, modelId: "", modelLabel: "Provider unavailable" };
  const modelId = providerDefaultModelId(provider);
  const model = getProviderModel(provider, modelId);
  const supported = model?.supportedReasoningEfforts ?? [];
  const effort =
    supported.find((e) => e === preferences.defaultChatEffort) ??
    model?.defaultReasoningEffort;
  return {
    providerId: provider.id,
    modelId,
    modelLabel: model?.displayName ?? modelId,
    reasoningEffort: effort,
  };
}

/** Same pick, ignoring labels that follow the provider catalog. */
function sameSelection(
  a: SessionModelSelection | undefined,
  b: SessionModelSelection | undefined,
) {
  return (
    a?.providerId === b?.providerId &&
    a?.modelId === b?.modelId &&
    a?.reasoningEffort === b?.reasoningEffort &&
    Boolean(a?.fastMode) === Boolean(b?.fastMode)
  );
}

/**
 * Keep the composer's model pick with the message it was written for.
 *
 * Changing the composer's folder re-binds it to another draft key, and that
 * draft's chip would otherwise fall back to the automatic new-chat default, so
 * a model chosen before the switch looks like it reverted on its own. The
 * switch therefore carries the pick, and only stands aside when the target
 * draft holds a pick of its own.
 */
export function carryDraftModelSelection(
  models: Record<string, SessionModelSelection>,
  {
    targetDraftKey,
    sourceDraftKeys,
    fallbackSource,
    automatic,
  }: {
    targetDraftKey: string;
    sourceDraftKeys: string[];
    /** The model of a chat being left, when no draft holds a pick. */
    fallbackSource?: SessionModelSelection;
    automatic?: SessionModelSelection;
  },
): Record<string, SessionModelSelection> {
  const target = models[targetDraftKey];
  // An entry that still matches the automatic default is not a user choice.
  if (target && !sameSelection(target, automatic)) return models;
  const source = sourceDraftKeys.find((key) => models[key]);
  const carried = source ? models[source] : fallbackSource;
  if (!carried) return models;
  return { ...models, [targetDraftKey]: carried };
}

import {
  antigravityModelName,
  isAntigravityGeminiModel,
} from "./antigravity-model-names.ts";
import {
  clearLiveProviderInventory,
  setLiveProviderInventory,
} from "./live-model-context.ts";
import { retiredModelReplacement } from "./model-retirements.ts";
import { getProviderCatalogEntry, providersForConfig } from "./provider-catalog.ts";
import type {
  GyroConfig,
  ProviderId,
  ProviderModel,
  ReasoningEffort,
} from "./types";

const VALID_EFFORTS = new Set<ReasoningEffort>([
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
]);

export type GoogleModelDiscovery = {
  models: Array<{
    id: string;
    displayName: string;
    description?: string | null;
    supportedReasoningEfforts?: ReasoningEffort[] | null;
    defaultReasoningEffort?: ReasoningEffort | null;
  }>;
  currentModelId?: string | null;
};

/**
 * Reconcile Antigravity's picker with the signed-in CLI's live Gemini inventory.
 *
 * When discovery returns live Gemini models, models that the CLI no longer
 * advertises (decommissioned or unavailable on this plan) drop out of the
 * picker, while discovered models inherit verified catalog metadata (context
 * window, descriptions, names) and keep live-discovered effort ramps.
 * Manual user-added Gemini models stay intact; empty/failed discovery leaves
 * the offline baseline catalog intact.
 */
export function applyGoogleModelDiscovery(
  config: GyroConfig,
  providerId: ProviderId,
  discovery: GoogleModelDiscovery,
): GyroConfig {
  if (providerId !== "antigravity") return config;
  const catalogEntry = getProviderCatalogEntry("antigravity");
  const catalogById = new Map(
    (catalogEntry?.models ?? []).map((model) => [model.id, model]),
  );

  const discoveredEntries: Array<{
    id: string;
    displayName: string;
    description?: string;
    supportedReasoningEfforts?: ReasoningEffort[];
    defaultReasoningEffort?: ReasoningEffort;
  }> = [];
  const seenDiscovered = new Set<string>();
  for (const model of discovery.models.slice(0, 500)) {
    const id = model.id.trim();
    if (
      !id ||
      id.length > 200 ||
      /[\u0000-\u001f\u007f]/.test(id) ||
      seenDiscovered.has(id) ||
      !isAntigravityGeminiModel(id) ||
      retiredModelReplacement("antigravity", id)
    ) {
      continue;
    }
    seenDiscovered.add(id);
    const efforts = Array.isArray(model.supportedReasoningEfforts)
      ? model.supportedReasoningEfforts.filter((effort): effort is ReasoningEffort =>
          VALID_EFFORTS.has(effort),
        )
      : undefined;
    const defaultEffort =
      model.defaultReasoningEffort &&
      efforts?.includes(model.defaultReasoningEffort)
        ? model.defaultReasoningEffort
        : undefined;
    discoveredEntries.push({
      id,
      displayName: discoveredName(id, model.displayName),
      description: model.description?.slice(0, 500) ?? undefined,
      supportedReasoningEfforts: efforts,
      defaultReasoningEffort: defaultEffort,
    });
  }

  if (discoveredEntries.length > 0) {
    setLiveProviderInventory(
      "antigravity",
      discoveredEntries.map((entry) => entry.id),
      null,
      new Date().toISOString(),
      30 * 60_000,
    );
  } else {
    clearLiveProviderInventory("antigravity", null);
  }

  return {
    ...config,
    modelProviders: providersForConfig(config).map((provider) => {
      if (provider.id !== providerId) return provider;
      const existingById = new Map(provider.models.map((model) => [model.id, model]));
      const manualModels = provider.models.filter(
        (model) =>
          !model.cliDiscovered &&
          !model.catalogManaged &&
          !catalogById.has(model.id) &&
          isAntigravityGeminiModel(model.id) &&
          !retiredModelReplacement("antigravity", model.id),
      );
      if (discoveredEntries.length === 0) {
        const baseline = provider.models.filter(
          (model) => !model.cliDiscovered && isAntigravityGeminiModel(model.id),
        );
        const ids = new Set(baseline.map((model) => model.id));
        const fallback =
          (provider.defaultModelId && ids.has(provider.defaultModelId)
            ? provider.defaultModelId
            : undefined) ??
          (catalogEntry?.defaultModelId && ids.has(catalogEntry.defaultModelId)
            ? catalogEntry.defaultModelId
            : baseline[0]?.id ?? "");
        return {
          ...provider,
          models: baseline,
          selectedModelId:
            provider.selectedModelId && ids.has(provider.selectedModelId)
              ? provider.selectedModelId
              : fallback,
          defaultModelId: fallback,
        };
      }

      const models: ProviderModel[] = [];
      const ids = new Set<string>();
      for (const entry of discoveredEntries) {
        const catalogModel = catalogById.get(entry.id);
        const existing = existingById.get(entry.id);
        const supportedReasoningEfforts =
          entry.supportedReasoningEfforts ??
          catalogModel?.supportedReasoningEfforts ??
          existing?.supportedReasoningEfforts;
        const defaultReasoningEffort =
          entry.defaultReasoningEffort ??
          (catalogModel?.defaultReasoningEffort &&
          supportedReasoningEfforts?.includes(catalogModel.defaultReasoningEffort)
            ? catalogModel.defaultReasoningEffort
            : undefined) ??
          (supportedReasoningEfforts && supportedReasoningEfforts.length > 0
            ? supportedReasoningEfforts[0]
            : undefined);
        ids.add(entry.id);
        models.push({
          ...(existing ?? {}),
          ...(catalogModel ?? {}),
          id: entry.id,
          displayName: catalogModel?.displayName ?? entry.displayName,
          description:
            catalogModel?.description ??
            entry.description ??
            existing?.description ??
            "Antigravity CLI. Discovered from your connected Antigravity account.",
          contextWindowTokens:
            existing?.contextWindowTokens ?? catalogModel?.contextWindowTokens,
          supportedReasoningEfforts,
          defaultReasoningEffort,
          cliDiscovered: !catalogModel,
        });
      }
      for (const manual of manualModels) {
        if (ids.has(manual.id)) continue;
        ids.add(manual.id);
        models.push(manual);
      }

      const currentId = discovery.currentModelId?.trim();
      const fallback =
        (currentId && ids.has(currentId) ? currentId : undefined) ??
        (catalogEntry?.defaultModelId && ids.has(catalogEntry.defaultModelId)
          ? catalogEntry.defaultModelId
          : undefined) ??
        models[0]?.id ??
        provider.defaultModelId;
      return {
        ...provider,
        models,
        selectedModelId:
          provider.selectedModelId && ids.has(provider.selectedModelId)
            ? provider.selectedModelId
            : fallback,
        defaultModelId:
          provider.defaultModelId && ids.has(provider.defaultModelId)
            ? provider.defaultModelId
            : fallback,
      };
    }),
  };
}

/** The agent's own label wins; a bare id (no label sent) gets Antigravity's name. */
function discoveredName(id: string, label: string | undefined | null) {
  const name = label?.trim().slice(0, 160);
  return name && name !== id ? name : antigravityModelName(id);
}

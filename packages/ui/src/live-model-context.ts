import type { GyroConfig, ProviderModel } from "./types";

export type LiveModelContext = {
  baseUrl?: string | null;
  tokens: number;
  source: "runtime" | "provider" | "local";
  checkedAt: string;
};
export type ModelContextWindow = {
  providerId: string;
  modelId: string;
  contextWindowTokens?: number | null;
  source: "runtime" | "provider" | "local" | "catalog" | "unknown";
  checkedAt: string;
  /** Present when the provider returned an authoritative model inventory. */
  available?: boolean | null;
};

type LiveInventory = {
  availableIds: Set<string>;
  baseUrl: string | null;
  checkedAt: string;
  ttlMs: number;
};

const readings = new Map<string, LiveModelContext>();
const inventories = new Map<string, LiveInventory>();
const keyFor = (providerId: string, modelId: string, baseUrl?: string | null) =>
  JSON.stringify([providerId, modelId, baseUrl ?? null]);
const inventoryKeyFor = (providerId: string, baseUrl?: string | null) =>
  JSON.stringify([providerId, baseUrl ?? null]);

export function setLiveProviderInventory(
  providerId: string,
  availableModelIds: readonly string[],
  baseUrl?: string | null,
  checkedAt = new Date().toISOString(),
  ttlMs = 900_000,
): void {
  const key = inventoryKeyFor(providerId, baseUrl);
  const normalized = availableModelIds
    .map((id) => id.trim().toLowerCase())
    .filter(Boolean);
  if (normalized.length === 0) {
    inventories.delete(key);
    return;
  }
  inventories.set(key, {
    availableIds: new Set(normalized),
    baseUrl: baseUrl ?? null,
    checkedAt,
    ttlMs,
  });
}

export function clearLiveProviderInventory(
  providerId: string,
  baseUrl?: string | null,
): void {
  inventories.delete(inventoryKeyFor(providerId, baseUrl));
}

export function getLiveProviderInventory(
  providerId: string,
  baseUrl?: string | null,
  now = Date.now(),
): ReadonlySet<string> | undefined {
  const entry = inventories.get(inventoryKeyFor(providerId, baseUrl));
  if (!entry) return undefined;
  const age = now - Date.parse(entry.checkedAt);
  if (!Number.isFinite(age) || age < -60_000 || age >= entry.ttlMs) {
    return undefined;
  }
  return entry.availableIds;
}

export function isModelAbsentFromLiveInventory(
  providerId: string,
  modelId: string,
  baseUrl?: string | null,
  now = Date.now(),
): boolean {
  const available = getLiveProviderInventory(providerId, baseUrl, now);
  if (!available || available.size === 0) return false;
  return !available.has(modelId.trim().toLowerCase());
}

export function getLiveModelContext(providerId: string, modelId: string, baseUrl?: string | null): LiveModelContext | undefined {
  if (!readings.size) return undefined;
  const reading = readings.get(keyFor(providerId, modelId, baseUrl));
  return liveModelContextTokens({ liveContextWindow: reading }, Date.now(), baseUrl ?? null) ? reading : undefined;
}

export function liveModelContextTokens(
  model: Pick<ProviderModel, "liveContextWindow">,
  now = Date.now(),
  baseUrl?: string | null,
): number | undefined {
  const reading = model.liveContextWindow;
  if (reading?.baseUrl !== undefined && baseUrl !== undefined && reading.baseUrl !== baseUrl) return undefined;
  if (!reading || !["runtime", "provider", "local"].includes(reading.source) ||
      !Number.isSafeInteger(reading.tokens) || reading.tokens <= 0 ||
      reading.tokens > 100_000_000) return undefined;
  const age = now - Date.parse(reading.checkedAt);
  const ttl = reading.source === "runtime" ? 900_000 : 300_000;
  return Number.isFinite(age) && age >= -60_000 && age < ttl ? reading.tokens : undefined;
}

/** Native metadata is applied only to an existing provider/model pair. */
export function applyModelContextWindows(
  config: GyroConfig,
  windows: ModelContextWindow[],
  now = Date.now(),
): GyroConfig {
  const byModel = new Map(windows.map((window) => [
    JSON.stringify([window.providerId, window.modelId]), window,
  ]));
  const availabilityByProvider = new Map<
    string,
    { availableIds: string[]; hasUnavailable: boolean; checkedAt: string }
  >();
  for (const window of windows) {
    if (window.available !== true && window.available !== false) continue;
    const current = availabilityByProvider.get(window.providerId) ?? {
      availableIds: [],
      hasUnavailable: false,
      checkedAt: window.checkedAt,
    };
    if (window.available === true) current.availableIds.push(window.modelId);
    else current.hasUnavailable = true;
    if (Date.parse(window.checkedAt) > Date.parse(current.checkedAt)) {
      current.checkedAt = window.checkedAt;
    }
    availabilityByProvider.set(window.providerId, current);
  }
  let changed = false;
  const modelProviders = config.modelProviders.map((provider) => {
    const availability = availabilityByProvider.get(provider.id);
    if (availability && availability.availableIds.length > 0) {
      const prevInventory = getLiveProviderInventory(
        provider.id,
        provider.baseUrl ?? null,
        now,
      );
      const nextSet = new Set(
        availability.availableIds.map((id) => id.trim().toLowerCase()),
      );
      const prevKey = prevInventory ? [...prevInventory].sort().join("\n") : "";
      const nextKey = [...nextSet].sort().join("\n");
      setLiveProviderInventory(
        provider.id,
        availability.availableIds,
        provider.baseUrl ?? null,
        availability.checkedAt,
        300_000,
      );
      if (prevKey !== nextKey) changed = true;
    }
    const updatedModels = provider.models.map((model) => {
      const window = byModel.get(JSON.stringify([provider.id, model.id]));
      if (!window || !["runtime", "provider", "local", "catalog", "unknown"].includes(window.source)) return model;
      const liveContextWindow = window.source === "runtime" || window.source === "provider" || window.source === "local"
        ? { tokens: window.contextWindowTokens ?? 0, source: window.source, checkedAt: window.checkedAt, baseUrl: provider.baseUrl ?? null }
        : undefined;
      const tokens = liveModelContextTokens({ liveContextWindow }, now);
      if (tokens === undefined && liveContextWindow) return model; // Malformed metadata never erases a valid reading.
      const key = keyFor(provider.id, model.id, provider.baseUrl);
      const previous = readings.get(key);
      if (previous && liveModelContextTokens({ liveContextWindow: previous }, now)) {
        const previousAt = Date.parse(previous.checkedAt);
        const nextAt = Date.parse(window.checkedAt);
        if (previousAt > nextAt || (previousAt === nextAt &&
            previous.source === "runtime" && liveContextWindow?.source !== "runtime")) return model;
      }
      if (JSON.stringify(previous) !== JSON.stringify(liveContextWindow)) {
        changed = true;
        if (liveContextWindow) readings.set(key, liveContextWindow);
        else readings.delete(key);
      }
      if (JSON.stringify(model.liveContextWindow) === JSON.stringify(liveContextWindow)) return model;
      changed = true;
      return { ...model, liveContextWindow, contextWindowTokens: tokens };
    });
    if (availability && availability.availableIds.length > 0 && availability.hasUnavailable) {
      const availableSet = new Set(
        availability.availableIds.map((id) => id.trim().toLowerCase()),
      );
      const filtered = updatedModels.filter((model) =>
        availableSet.has(model.id.trim().toLowerCase()),
      );
      if (filtered.length > 0 && filtered.length < updatedModels.length) {
        changed = true;
        const filteredIds = new Set(filtered.map((model) => model.id));
        const defaultModelId =
          provider.defaultModelId && filteredIds.has(provider.defaultModelId)
            ? provider.defaultModelId
            : (filtered[0]?.id ?? provider.defaultModelId);
        const selectedModelId =
          provider.selectedModelId && filteredIds.has(provider.selectedModelId)
            ? provider.selectedModelId
            : defaultModelId;
        return {
          ...provider,
          models: filtered,
          defaultModelId,
          selectedModelId,
        };
      }
    }
    return { ...provider, models: updatedModels };
  });
  return changed ? { ...config, modelProviders } : config;
}

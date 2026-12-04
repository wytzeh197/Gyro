import { routineRefresh } from "./mac-resources";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import {
  applyModelContextWindows, getProviderCatalogEntry, providersForConfig,
  type GyroConfig, type ModelContextWindow, type ProviderChatStreamEvent,
} from "@gyro-dev/ui";

/** Refresh metadata without delaying startup or changing the selected provider. */
export function useLiveModelContext(
  config: GyroConfig,
  setConfig: (update: (current: GyroConfig) => GyroConfig) => void,
  optimizing: boolean,
) {
  const current = useRef(config);
  current.current = config;
  const pending = useRef(new Map<string, Promise<ModelContextWindow[]>>());
  const scopeKey = useMemo(() => JSON.stringify(providersForConfig(config).map((provider) => [
    provider.id, provider.baseUrl, provider.authStatus,
    provider.models.map((model) => model.id),
  ])), [config]);

  const refresh = useCallback(async (providerId?: string, force = false) => {
    if (!isTauri()) return [];
    const providers = providersForConfig(current.current)
      .filter((provider) => !providerId || provider.id === providerId);
    const results = await Promise.all(providers.map(async (provider) => {
      if (!provider.models.length) return [];
      const key = JSON.stringify([provider.id, provider.baseUrl, provider.models.map((model) => model.id), force]);
      const existing = pending.current.get(key);
      if (existing) return existing;
      const catalogModelIds =
        getProviderCatalogEntry(provider.id)?.models.map((model) => model.id) ?? [];
      const modelIds = Array.from(
        new Set([...provider.models.map((model) => model.id), ...catalogModelIds]),
      );
      const batches = Array.from({ length: Math.ceil(modelIds.length / 500) }, (_, index) =>
        modelIds.slice(index * 500, (index + 1) * 500),
      );
      const request = Promise.all(batches.map((modelIds) =>
        invoke<ModelContextWindow[]>("refresh_model_context_windows", {
          providerId: provider.id, modelIds, force,
        }),
      )).then((results) => results.flat()).then((windows) => {
        setConfig((saved) => {
          const latest = providersForConfig(saved);
          const match = latest.find((item) => item.id === provider.id);
          // A response for an old endpoint/sign-in cannot overwrite the new configuration.
          if (!match || match.baseUrl !== provider.baseUrl || match.authStatus !== provider.authStatus) return saved;
          const base = { ...saved, modelProviders: latest };
          const next = applyModelContextWindows(base, windows);
          return next === base ? saved : next;
        });
        return windows;
      }).catch(() => []).finally(() => pending.current.delete(key));
      pending.current.set(key, request);
      return request;
    }));
    return results.flat();
  }, [setConfig]);

  useEffect(() => {
    if (!isTauri() || optimizing) return;
    let cancelled = false;
    const refreshVisible = () => {
      if (!cancelled && document.visibilityState === "visible") void refresh();
    };
    void refresh();
    const stop = routineRefresh(refreshVisible, 60_000);
    window.addEventListener("focus", refreshVisible);
    window.addEventListener("online", refreshVisible);
    document.addEventListener("visibilitychange", refreshVisible);
    return () => {
      cancelled = true;
      stop();
      window.removeEventListener("focus", refreshVisible);
      window.removeEventListener("online", refreshVisible);
      document.removeEventListener("visibilitychange", refreshVisible);
    };
  }, [scopeKey, optimizing, refresh, setConfig]);
  // The main stream listener already crosses the native bridge for every
  // token. Reuse its metadata frames without subscribing a second time.
  const observe = useCallback((payload: ProviderChatStreamEvent) => {
    if (payload.phase === "context-usage" && payload.modelId &&
        payload.contextWindowSource === "runtime" && payload.contextUsage?.modelContextWindow) {
      // Apply real runtime limits immediately, even if an older metadata request is pending.
      const reading: ModelContextWindow = {
        providerId: payload.providerId, modelId: payload.modelId,
        contextWindowTokens: payload.contextUsage.modelContextWindow,
        source: "runtime", checkedAt: new Date().toISOString(),
      };
      setConfig((saved) => applyModelContextWindows({
        ...saved, modelProviders: providersForConfig(saved),
      }, [reading]));
    } else if (payload.phase === "context-usage" || payload.status === "done") {
      void refresh(payload.providerId);
    }
  }, [refresh, setConfig]);
  return { refresh, observe };
}

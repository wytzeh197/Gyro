import assert from "node:assert/strict";
import { applyGoogleModelDiscovery } from "../packages/ui/src/google-models.ts";
import {
  providerCatalog,
  providersForConfig,
  providerSupportsApiKey,
  normalizedConfig,
  isProviderId,
} from "../packages/ui/src/provider-catalog.ts";

const source = providerCatalog.find(
  (provider) => provider.id === "antigravity",
);
assert.equal(source.capabilities.executionKind, "antigravity-cli");
assert.equal(source.capabilities.supportsApprovals, true);
assert.equal(source.authMode, "cli");
assert.equal(providerSupportsApiKey("antigravity"), false);
assert.equal(isProviderId("gemini"), false);
assert.equal(providerSupportsApiKey("gemini"), false);
// Old installs must not resurrect Gemini, reuse its OAuth connection, or keep
// a retired CLI entry in New Session.
const legacy = {
  selectedProviderId: "gemini",
  commandProfiles: [
    { id: "gemini-cli", command: "gemini", args: [], providerId: "gemini" },
    { id: "my-shell", command: "zsh", args: [] },
  ],
  modelProviders: [{ id: "gemini", enabled: true, authStatus: "connected" }],
};
const retired = normalizedConfig(legacy);
assert.ok(!retired.modelProviders.some((provider) => provider.id === "gemini"));
assert.equal(retired.selectedProviderId, undefined);
assert.equal(retired.modelProviders.find((provider) => provider.id === "antigravity").enabled, false);
assert.deepEqual(retired.commandProfiles.map((profile) => profile.id), ["my-shell"]);
const connectedReplacement = normalizedConfig({
  ...legacy,
  modelProviders: [...legacy.modelProviders, { ...source, enabled: true, authStatus: "connected" }],
});
assert.equal(connectedReplacement.selectedProviderId, "antigravity");
const original = {
  modelProviders: [
    {
      ...source,
      selectedModelId: "old-discovered",
      models: [
        ...source.models,
        { id: "gemini-manual-custom", displayName: "Manual Gemini" },
        { id: "old-discovered", displayName: "Old model", cliDiscovered: true },
        { id: "claude-opus-5-5", displayName: "Claude Opus 5.5" },
      ],
    },
  ],
};
// Live ACP discovery reconciles the Antigravity picker: decommissioned or
// non-entitled catalog models drop out, discovered catalog models keep their
// 1M context metadata, newly discovered Gemini models keep honest unknown
// context + live-discovered effort ramps, and Claude/GPT/invalid ids are dropped.
const next = applyGoogleModelDiscovery(original, "antigravity", {
  currentModelId: "gemini-4-neon",
  models: [
    {
      id: "gemini-4-neon",
      displayName: "Gemini 4 Neon",
      supportedReasoningEfforts: ["low", "medium", "high", "xhigh"],
      defaultReasoningEffort: "high",
    },
    {
      id: "gemini-4-future-preview",
      displayName: "Gemini 4 Future",
      supportedReasoningEfforts: ["low", "high"],
      defaultReasoningEffort: "high",
    },
    { id: "gemini-4-neon", displayName: "Duplicate" },
    { id: "claude-opus-5-5", displayName: "Claude Opus 5.5" },
    { id: "gpt-oss-120b-medium", displayName: "GPT-OSS 120B (Medium)" },
    { id: "", displayName: "Invalid" },
  ],
});
const provider = providersForConfig(next).find(
  (provider) => provider.id === "antigravity",
);
assert.deepEqual(
  provider.models.map((model) => model.id),
  ["gemini-4-neon", "gemini-4-future-preview", "gemini-manual-custom"],
  "Models absent from live ACP discovery (e.g. decommissioned Argon/3.8 Flash) are pruned",
);
assert.equal(provider.selectedModelId, "gemini-4-neon");
assert.equal(
  provider.models.find((m) => m.id === "gemini-4-neon").contextWindowTokens,
  1_048_576,
  "Catalog metadata (1048576 context) is preserved on discovered catalog models",
);
assert.equal(
  provider.models.find((m) => m.id === "gemini-4-future-preview").contextWindowTokens,
  undefined,
  "Unknown newly discovered models do not invent a context window",
);
assert.deepEqual(
  provider.models.find((m) => m.id === "gemini-4-future-preview").supportedReasoningEfforts,
  ["low", "high"],
);
assert.equal(
  provider.models.find((m) => m.id === "gemini-4-future-preview").defaultReasoningEffort,
  "high",
);
assert.ok(!provider.models.some((model) => model.id === "claude-opus-5-5"));
assert.equal(original.modelProviders[0].models.find((m) => m.id === "old-discovered").id, "old-discovered");
assert.equal(
  applyGoogleModelDiscovery(original, "openai", { models: [] }),
  original,
);
// Empty/offline discovery clears live pruning and falls back to the offline baseline.
const offline = applyGoogleModelDiscovery(next, "antigravity", {
  models: [],
});
const offlineProvider = providersForConfig(offline).find(
  (provider) => provider.id === "antigravity",
);
assert.equal(offlineProvider.selectedModelId, "gemini-4-neon");
assert.ok(
  offlineProvider.models.some((model) => model.id === "gemini-4-carbon"),
  "Empty discovery restores the offline Antigravity baseline",
);
console.log(
  "Google discovery reconciliation, decommissioned pruning, effort inference, provider isolation, and honest metadata checks passed.",
);

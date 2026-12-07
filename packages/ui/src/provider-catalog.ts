import { isAntigravityGeminiModel } from "./antigravity-model-names.ts";
import { humanModelName } from "./model-name.ts";
import { retiredModelReplacement } from "./model-retirements.ts";
import {
  isRetiredCommandProfile,
  isRetiredProviderId,
  retiredProviderReplacement,
} from "./retired-providers.ts";
import {
  getLiveModelContext,
  getLiveProviderInventory,
  liveModelContextTokens,
} from "./live-model-context.ts";
import type {
  GyroConfig,
  ModelProviderConfig,
  ProviderAuthStatus,
  ProviderConnectionStatus,
  ProviderCapabilities,
  ProviderId,
  ProviderModel,
  ProviderRuntimeStatus,
  ProviderCapabilitySupport,
  ProviderStatus,
  ReasoningEffort,
} from "./types";

export const LEGACY_OPENAI_REASONING_EFFORTS: ReasoningEffort[] = [
  "low",
  "medium",
  "high",
  "xhigh",
];

/** Both Luna generations support max, but not Codex automatic delegation. */
export const GPT_LUNA_REASONING_EFFORTS: ReasoningEffort[] = [
  ...LEGACY_OPENAI_REASONING_EFFORTS,
  "max",
];

export const GPT_56_REASONING_EFFORTS: ReasoningEffort[] = [
  ...GPT_LUNA_REASONING_EFFORTS,
  "ultra",
];

/** The levels `claude --effort <level>` accepts. `ultra` has no equivalent. */
export const CLAUDE_REASONING_EFFORTS: ReasoningEffort[] = [
  ...LEGACY_OPENAI_REASONING_EFFORTS,
  "max",
];

/**
 * The levels Grok models offer for `--reasoning-effort`.
 *
 * The CLI's flag parser accepts more words than this, but each model publishes
 * its own selectable set and rejects the rest at turn time. This is the set
 * for Grok 4.5; Grok 4.6 and 4.7 expose xhigh below.
 */
export const GROK_REASONING_EFFORTS: ReasoningEffort[] = [
  "low",
  "medium",
  "high",
];

/** Grok 4.6 and 4.7 expose xhigh. Grok 4.5 stops at high. Fast is a mode, not a model. */
export const GROK_46_REASONING_EFFORTS: ReasoningEffort[] = [
  ...GROK_REASONING_EFFORTS,
  "xhigh",
];

/**
 * The levels DeepSeek's `reasoning_effort` accepts with thinking on.
 *
 * The API takes `none | low | high | max` and defaults to `high`. `none` turns
 * thinking off, which Gyro's effort vocabulary has no word for, so it is left
 * out rather than mislabelled. `medium` and `xhigh` are accepted only as
 * aliases that map to `high`, so offering them would be three names for one
 * setting.
 */
export const DEEPSEEK_REASONING_EFFORTS: ReasoningEffort[] = [
  "low",
  "high",
  "max",
];

/** Full positive effort ramp; routed models below use their published subset. */
export const OPENROUTER_REASONING_EFFORTS: ReasoningEffort[] = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

/**
 * The levels MiniMax's `reasoning_effort` accepts.
 *
 * The API takes `low | medium | high | xhigh | max` and rejects `none`.
 * `MiniMax-M4` and `MiniMax-M3.1-Flash` think by default and cannot turn
 * thinking off; both default to `max` when the field is omitted. `MiniMax-M3`
 * ignores the field, so that model carries no effort control.
 */
export const MINIMAX_REASONING_EFFORTS: ReasoningEffort[] = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

/**
 * The thinking effort levels Kimi K3 and K3.1 accept.
 *
 * Kimi Code provisions these models with `support_efforts` of low, high, and
 * max. K3 defaults to high. K3.1 Pro defaults to max, and thinking cannot be
 * turned off. Any other value is rejected at turn time.
 */
export const KIMI_K3_REASONING_EFFORTS: ReasoningEffort[] = [
  "low",
  "high",
  "max",
];

type ProviderCatalogEntry = ModelProviderConfig & {
  capabilities: ProviderCapabilities;
  defaultModelId: string;
  effort: ProviderStatus["effort"];
  allowedTools: string[];
};

/** Provider ids starting with this prefix are endpoints the user defined. */
export const CUSTOM_PROVIDER_PREFIX = "custom:";

export function isCustomProviderId(providerId: string) {
  return providerId.startsWith(CUSTOM_PROVIDER_PREFIX);
}

/**
 * Launch ids for Fast mode. They stay valid at turn time and stay out of the picker.
 * Grok 4.7 Fast is Grok 4.7 with Fast on, which rewrites to this id.
 */
const PICKER_HIDDEN_MODELS: Record<string, readonly string[]> = {
  xai: ["grok-4.7-build-fast"],
};

export function isPickerHiddenModel(providerId: string, modelId: string) {
  return (
    PICKER_HIDDEN_MODELS[providerId]?.includes(modelId.trim().toLowerCase()) ??
    false
  );
}

/** Providers that can authenticate with a pasted API key kept on this Mac. */
export function providerSupportsApiKey(providerId: string) {
  return (
    providerId === "openai" ||
    providerId === "anthropic" ||
    providerId === "xai" ||
    providerId === "kimi" ||
    providerId === "deepseek" ||
    providerId === "mistral" ||
    providerId === "openrouter" ||
    providerId === "minimax" ||
    // A custom endpoint has no vendor environment variable to name, so its key
    // lives in the private store on this Mac and only the HTTPS runner reads it.
    isCustomProviderId(providerId)
  );
}

export function providerApiKeyEnvName(providerId: string) {
  switch (providerId) {
    case "openai":
      return "OPENAI_API_KEY";
    case "anthropic":
      return "ANTHROPIC_API_KEY";
    case "xai":
      return "XAI_API_KEY";
    case "kimi":
      return "MOONSHOT_API_KEY";
    case "deepseek":
      return "DEEPSEEK_API_KEY";
    case "mistral":
      return "MISTRAL_API_KEY";
    case "openrouter":
      return "OPENROUTER_API_KEY";
    case "minimax":
      return "MINIMAX_API_KEY";
    default:
      return undefined;
  }
}

export const providerCatalog: ProviderCatalogEntry[] = [
  {
    id: "openai",
    displayName: "OpenAI",
    apiKeyRef: "provider-cli:codex",
    enabled: false,
    authMode: "cli",
    authStatus: "not-connected",
    baseUrl: null,
    defaultModelId: "gpt-5.6-sol",
    selectedModelId: "gpt-5.6-sol",
    selectedReasoningEffort: "low",
    capabilities: {
      executionKind: "codex-cli",
      executable: true,
      supportsApprovals: true,
      supportsImages: true,
      supportsResume: true,
      supportsUsage: true,
      visibility: "standard",
    },
    models: [
      {
        id: "gpt-6.1-sol",
        displayName: "GPT-6.1 Sol",
        description:
          "Codex CLI. Near-Astra performance for coding and professional work.",
        // Signed-in Codex serves 500K (475K after its 95% reserve). The API
        // maximum is 1.05M. A logged-out `codex debug models` prints the
        // bundled 272K stub and is not this baseline.
        contextWindowTokens: 500_000,
        defaultReasoningEffort: "low",
        supportedReasoningEfforts: GPT_56_REASONING_EFFORTS,
      },
      {
        id: "gpt-6-astra",
        displayName: "GPT-6 Astra",
        description:
          "Codex CLI. Complex reasoning, coding, and long-running work. OpenRouter's API row serves 1.05M.",
        // Codex CLI's default window; the API offers a different limit.
        contextWindowTokens: 272_000,
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: GPT_56_REASONING_EFFORTS,
      },
      {
        id: "gpt-5.6-sol",
        displayName: "GPT-5.6 Sol",
        description:
          "Codex CLI. Frontier model for complex professional work.",
        // What Codex serves; the API window is larger.
        contextWindowTokens: 272_000,
        defaultReasoningEffort: "low",
        supportedReasoningEfforts: GPT_56_REASONING_EFFORTS,
      },
      {
        id: "gpt-5.6-terra",
        displayName: "GPT-5.6 Terra",
        description:
          "Codex CLI. Balances intelligence and cost for everyday work.",
        // What Codex serves; the API window is larger.
        contextWindowTokens: 272_000,
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: GPT_56_REASONING_EFFORTS,
      },
      {
        id: "gpt-5.6-luna",
        displayName: "GPT-5.6 Luna",
        description:
          "Codex CLI. Fast, cost-sensitive model for lighter workloads.",
        // What Codex serves; the API window is larger.
        contextWindowTokens: 272_000,
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: GPT_LUNA_REASONING_EFFORTS,
      },
    ],
    effort: "extra-high",
    allowedTools: ["files", "terminal", "diff", "browser"],
  },
  {
    id: "anthropic",
    displayName: "Anthropic",
    apiKeyRef: "provider-cli:claude",
    enabled: false,
    authMode: "cli",
    authStatus: "not-connected",
    baseUrl: null,
    defaultModelId: "claude-sonnet-5",
    selectedModelId: "claude-sonnet-5",
    selectedReasoningEffort: "high",
    capabilities: {
      executionKind: "claude-code",
      executable: true,
      supportsApprovals: true,
      supportsImages: true,
      supportsResume: true,
      // Plan windows stream mid-answer and are stored for poll/display.
      supportsUsage: true,
      visibility: "standard",
    },
    models: [
      {
        id: "claude-fable-5-1",
        displayName: "Claude Fable 5.1",
        description:
          "Claude Code. Demanding reasoning and long-running agentic work.",
        contextWindowTokens: 1_000_000,
        defaultReasoningEffort: "high",
        supportedReasoningEfforts: CLAUDE_REASONING_EFFORTS,
      },
      {
        id: "claude-fable-5",
        displayName: "Claude Fable 5",
        description:
          "Claude Code. Previous-generation Fable model for complex work.",
        contextWindowTokens: 1_000_000,
        defaultReasoningEffort: "high",
        supportedReasoningEfforts: CLAUDE_REASONING_EFFORTS,
      },
      {
        id: "claude-opus-5",
        displayName: "Claude Opus 5",
        description:
          "Claude Code. Frontier model for complex agentic coding and long-horizon work. OpenRouter's API row also serves 1M.",
        // Opus 4.7 and later use native 1M context in Claude Code.
        // A runtime report still wins when an account or setting restricts it.
        contextWindowTokens: 1_000_000,
        defaultReasoningEffort: "high",
        supportedReasoningEfforts: CLAUDE_REASONING_EFFORTS,
      },
      {
        id: "claude-opus-4-8",
        displayName: "Claude Opus 4.8",
        description: "Claude Code. Strong model for complex agentic coding.",
        contextWindowTokens: 1_000_000,
        defaultReasoningEffort: "high",
        supportedReasoningEfforts: CLAUDE_REASONING_EFFORTS,
      },
      {
        id: "claude-sonnet-5",
        displayName: "Claude Sonnet 5",
        description:
          "Claude Code. Best speed and intelligence balance. OpenRouter's API row also serves 1M.",
        contextWindowTokens: 1_000_000,
        defaultReasoningEffort: "high",
        supportedReasoningEfforts: CLAUDE_REASONING_EFFORTS,
      },
      {
        id: "claude-haiku-5-5",
        displayName: "Claude Haiku 5.5",
        description:
          "Claude Code. Fast model for lighter coding and high-volume tasks.",
        contextWindowTokens: 1_000_000,
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: CLAUDE_REASONING_EFFORTS,
      },
      {
        id: "claude-haiku-4-5",
        displayName: "Claude Haiku 4.5",
        description: "Claude Code. Fastest option for lighter work.",
        contextWindowTokens: 200_000,
      },
    ],
    effort: "high",
    allowedTools: ["files", "terminal", "diff"],
  },
  {
    id: "kimi",
    displayName: "Kimi",
    apiKeyRef: "provider-cli:kimi",
    enabled: false,
    authMode: "cli",
    authStatus: "not-connected",
    baseUrl: null,
    defaultModelId: "k3",
    selectedModelId: "k3",
    selectedReasoningEffort: "high",
    capabilities: {
      executionKind: "kimi-acp",
      executable: true,
      supportsApprovals: true,
      supportsImages: true,
      supportsResume: true,
      // Plan limits are not read from the Kimi CLI credential file.
      supportsUsage: false,
      visibility: "standard",
    },
    models: [
      {
        id: "k3.1-pro",
        displayName: "Kimi K3.1 Pro",
        description:
          "Kimi Code. Flagship of the K3.1 series. Plus and above, or legacy Moderato and above. Context is 262,144 on Plus and Moderato, and 1,048,576 on Pro, Max, Ultra, and legacy Allegretto and above. Thinking is required.",
        // The offline baseline is the lower ceiling. A session's
        // runtime-reported window takes precedence.
        contextWindowTokens: 262_144,
        defaultReasoningEffort: "high",
        supportedReasoningEfforts: KIMI_K3_REASONING_EFFORTS,
      },
      {
        id: "k3.1-pro-highspeed",
        displayName: "Kimi K3.1 Pro Highspeed",
        description:
          "Kimi Code. The same K3.1 Pro model, about 2-3x faster. Pro, Max, and Ultra, and legacy Allegretto and above. Context is 1,048,576.",
        contextWindowTokens: 1_048_576,
        defaultReasoningEffort: "high",
        supportedReasoningEfforts: KIMI_K3_REASONING_EFFORTS,
      },
      {
        id: "k3",
        displayName: "Kimi K3",
        description:
          "Kimi Code. Previous flagship. Plus and above, or legacy Moderato and above. Context is 262,144 on Plus and Moderato, and 1,048,576 on Pro and above and on legacy Allegretto and above. The OpenRouter API row is a separate 1,048,576.",
        contextWindowTokens: 262_144,
        defaultReasoningEffort: "high",
        supportedReasoningEfforts: KIMI_K3_REASONING_EFFORTS,
      },
      {
        id: "k3-256k",
        displayName: "Kimi K3 256K",
        description:
          "Kimi Code. Fixed 262,144 context version of K3. Plus and above, or legacy Moderato and above. Uses less quota than k3.",
        contextWindowTokens: 262_144,
        defaultReasoningEffort: "high",
        supportedReasoningEfforts: KIMI_K3_REASONING_EFFORTS,
      },
      {
        id: "kimi-for-coding",
        displayName: "Kimi K2.8 Preview",
        description:
          "Kimi Code. K2.8 Preview for code completion and routine development. Plus and above, or legacy Moderato and above. Context is 1,048,576.",
        contextWindowTokens: 1_048_576,
        defaultReasoningEffort: "max",
        supportedReasoningEfforts: KIMI_K3_REASONING_EFFORTS,
      },
      {
        id: "kimi-for-coding-highspeed",
        displayName: "Kimi K2.7 Code Highspeed",
        description:
          "Kimi Code. K2.7 Code Highspeed, about 5-6x faster. Pro, Max, and Ultra, and legacy Allegretto and above. Context is 262,144.",
        contextWindowTokens: 262_144,
        defaultReasoningEffort: "max",
        supportedReasoningEfforts: KIMI_K3_REASONING_EFFORTS,
      },
    ],
    effort: "extra-high",
    allowedTools: ["files", "terminal", "diff"],
  },
  {
    id: "xai",
    displayName: "xAI",
    apiKeyRef: "provider-cli:grok",
    enabled: false,
    authMode: "cli",
    authStatus: "not-connected",
    baseUrl: null,
    defaultModelId: "grok-4.7",
    selectedModelId: "grok-4.7",
    selectedReasoningEffort: "high",
    capabilities: {
      executionKind: "acp-cli",
      executable: true,
      supportsApprovals: true,
      supportsImages: true,
      supportsResume: true,
      // Weekly plan % via Grok ACP `_x.ai/billing` (creditUsagePercent).
      supportsUsage: true,
      visibility: "standard",
    },
    models: [
      {
        id: "grok-4.7",
        displayName: "Grok 4.7",
        description:
          "Grok Build CLI model for coding, agentic tasks, and knowledge work.",
        // Grok Build's served context_window (grok 1.0.67, 2026-10-23).
        // 500K is the optional larger window, not the one the product shows.
        contextWindowTokens: 256_000,
        defaultReasoningEffort: "high",
        supportedReasoningEfforts: GROK_46_REASONING_EFFORTS,
      },
      {
        id: "grok-4.6",
        displayName: "Grok 4.6",
        description:
          "Previous Grok Build CLI model for coding and knowledge work.",
        contextWindowTokens: 256_000,
        defaultReasoningEffort: "high",
        supportedReasoningEfforts: GROK_46_REASONING_EFFORTS,
      },
      {
        id: "grok-4.5",
        displayName: "Grok 4.5",
        description: "xAI's coding-capable model through Grok Build.",
        contextWindowTokens: 256_000,
        defaultReasoningEffort: "high",
        supportedReasoningEfforts: GROK_REASONING_EFFORTS,
      },
    ],
    effort: "medium",
    allowedTools: ["files", "terminal", "diff"],
  },
  {
    id: "antigravity",
    displayName: "Google Antigravity",
    apiKeyRef: "provider-cli:antigravity",
    enabled: false,
    authMode: "cli",
    authStatus: "not-connected",
    baseUrl: null,
    defaultModelId: "gemini-4-neon",
    selectedModelId: "gemini-4-neon",
    // Neon, Carbon, Hydrogen, Argon, and 3.8 Flash all default to medium.
    // A saved selection still wins.
    selectedReasoningEffort: "medium",
    capabilities: {
      executionKind: "antigravity-cli",
      executable: true,
      supportsApprovals: true,
      supportsImages: false,
      supportsResume: true,
      // Plan windows come from `agy -p /usage --output-format json`.
      supportsUsage: true,
      visibility: "standard",
    },
    models: [
      {
        id: "gemini-4-neon",
        displayName: "Gemini 4 Neon",
        description:
          "Antigravity CLI. Flagship coding model on paid Google AI Pro, an eligible Pro trial, Ultra, and Enterprise. Not on Free or Google AI Plus. Hydrogen is the default on those plans.",
        // agy 1.5.20 usage_update size on 2026-11-30. The product page
        // says Neon is up to 512K; the signed-in CLI reports 1048576.
        // Plan-scoped runtime readings still override this baseline.
        contextWindowTokens: 1_048_576,
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: ["low", "medium", "high", "xhigh"],
      },
      {
        id: "gemini-4-carbon",
        displayName: "Gemini 4 Carbon",
        description:
          "Antigravity CLI. Deepest planning and reasoning. Paid Google AI Pro, an eligible Pro trial, Ultra, and Enterprise. Not on Free or Google AI Plus.",
        contextWindowTokens: 1_048_576,
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: ["low", "medium", "high"],
      },
      {
        id: "gemini-4-hydrogen",
        displayName: "Gemini 4 Hydrogen",
        description:
          "Antigravity CLI. Fast implementer for everyday coding. Every plan, including Free and Google AI Plus, and the default on Free, Plus, and a standard Pro trial.",
        contextWindowTokens: 1_048_576,
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: ["low", "medium", "high", "xhigh"],
      },
      {
        id: "gemini-4-argon",
        displayName: "Gemini 4 Argon",
        description:
          "Antigravity CLI. Balanced planner. Paid Google AI Pro, an eligible Pro trial, Ultra, and Enterprise until it leaves on November 30, 2026.",
        contextWindowTokens: 1_048_576,
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: ["low", "medium", "high"],
      },
      {
        id: "gemini-3.8-flash",
        displayName: "Gemini 3.8 Flash",
        description:
          "Antigravity CLI. Previous-generation Flash model on every plan until it leaves on November 30, 2026.",
        contextWindowTokens: 1_000_000,
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: ["low", "medium", "high"],
      },
    ],
    effort: "medium",
    allowedTools: [],
  },
  {
    id: "opencode",
    displayName: "OpenCode",
    apiKeyRef: "provider-cli:opencode",
    enabled: false,
    authMode: "cli",
    authStatus: "not-connected",
    baseUrl: null,
    defaultModelId: "opencode-default",
    selectedModelId: "opencode-default",
    capabilities: {
      executionKind: "acp-cli",
      executable: true,
      supportsApprovals: true,
      supportsImages: true,
      supportsResume: true,
      supportsUsage: false,
      visibility: "standard",
    },
    models: [
      {
        id: "opencode-default",
        displayName: "OpenCode default",
        description: "Uses the model configured in your local OpenCode CLI.",
      },
    ],
    effort: "medium",
    allowedTools: ["files", "terminal", "diff"],
  },
  // API-key presets. These read over HTTPS rather than through a vendor CLI, so
  // the only thing that distinguishes them is the endpoint and the model list;
  // a fourth one would be a table entry, not a new runner.
  {
    id: "deepseek",
    displayName: "DeepSeek",
    apiKeyRef: "provider:deepseek",
    enabled: false,
    authMode: "env",
    authStatus: "not-connected",
    baseUrl: "https://api.deepseek.com/v1",
    defaultModelId: "deepseek-flash",
    selectedModelId: "deepseek-flash",
    capabilities: {
      executionKind: "openai-compatible-api",
      executable: true,
      supportsApprovals: true,
      supportsImages: true,
      supportsResume: true,
      // Token spend lands in the local ledger; there is no plan-window API.
      supportsUsage: false,
      visibility: "experimental",
    },
    // `deepseek-chat` and `deepseek-reasoner` were the V3/R1 era names and no
    // longer resolve. Both current models think by default and take the same
    // effort ramp; the id chooses the model, not the mode.
    models: [
      {
        id: "deepseek-flash",
        displayName: "DeepSeek V4.1 Flash",
        description:
          "DeepSeek API. Fast general coding model, and the cheaper of the two. OpenRouter serves 1,048,576 on a separate route.",
        contextWindowTokens: 1_000_000,
        defaultReasoningEffort: "high",
        supportedReasoningEfforts: DEEPSEEK_REASONING_EFFORTS,
      },
      {
        id: "deepseek-v4-pro",
        displayName: "DeepSeek V4 Pro",
        description:
          "DeepSeek API. Deeper reasoning for harder problems, at a higher price.",
        contextWindowTokens: 1_000_000,
        defaultReasoningEffort: "high",
        supportedReasoningEfforts: DEEPSEEK_REASONING_EFFORTS,
      },
    ],
    effort: "medium",
    allowedTools: ["files", "terminal", "diff", "browser"],
  },
  {
    id: "mistral",
    displayName: "Mistral",
    apiKeyRef: "provider:mistral",
    enabled: false,
    authMode: "env",
    authStatus: "not-connected",
    baseUrl: "https://api.mistral.ai/v1",
    defaultModelId: "mistral-medium-latest",
    selectedModelId: "mistral-medium-latest",
    capabilities: {
      executionKind: "openai-compatible-api",
      executable: true,
      supportsApprovals: true,
      supportsImages: true,
      supportsResume: true,
      supportsUsage: false,
      visibility: "experimental",
    },
    // No model here carries `supportedReasoningEfforts`, and that is deliberate:
    // Mistral's `reasoning_effort` takes only `high` and `none`, which is a
    // thinking switch rather than the ramp the effort control represents, and
    // Gyro's vocabulary has no word for `none`. Offering "low" as a synonym for
    // "off" would put a dial in front of a toggle.
    models: [
      {
        id: "mistral-medium-latest",
        displayName: "Mistral Medium 3.5",
        description:
          "Mistral API. Frontier-class model tuned for agentic and coding work.",
        contextWindowTokens: 256_000,
      },
      {
        id: "mistral-large-latest",
        displayName: "Mistral Large 3",
        description:
          "Mistral API. Open-weight flagship for general multimodal work.",
        contextWindowTokens: 256_000,
      },
      {
        id: "mistral-small-latest",
        displayName: "Mistral Small 4",
        description:
          "Mistral API. Cheapest of the three, and the fastest to first token.",
        contextWindowTokens: 256_000,
      },
      {
        id: "codestral-latest",
        displayName: "Codestral",
        description: "Mistral API. Tuned for code completion and editing.",
        contextWindowTokens: 128_000,
      },
    ],
    effort: "medium",
    allowedTools: ["files", "terminal", "diff", "browser"],
  },
  {
    id: "openrouter",
    displayName: "OpenRouter",
    apiKeyRef: "provider:openrouter",
    enabled: false,
    authMode: "env",
    authStatus: "not-connected",
    baseUrl: "https://openrouter.ai/api/v1",
    // A small curated list; OpenRouter serves hundreds, and Settings can fetch
    // the endpoint's own list. This provider doubles as the worked example of
    // the custom-provider mechanism.
    defaultModelId: "anthropic/claude-sonnet-5",
    selectedModelId: "anthropic/claude-sonnet-5",
    capabilities: {
      executionKind: "openai-compatible-api",
      executable: true,
      supportsApprovals: true,
      supportsImages: true,
      supportsResume: true,
      supportsUsage: false,
      visibility: "experimental",
    },
    models: [
      {
        id: "anthropic/claude-sonnet-5",
        displayName: "Claude Sonnet 5",
        description:
          "OpenRouter API. Strong general coding model. Claude Code also serves 1M on its own connection.",
        contextWindowTokens: 1_000_000,
        defaultReasoningEffort: "high",
        supportedReasoningEfforts: OPENROUTER_REASONING_EFFORTS,
      },
      {
        id: "anthropic/claude-opus-5",
        displayName: "Claude Opus 5",
        description:
          "OpenRouter API. Anthropic's frontier model. Claude Code also serves 1M on its own connection.",
        contextWindowTokens: 1_000_000,
        defaultReasoningEffort: "high",
        supportedReasoningEfforts: OPENROUTER_REASONING_EFFORTS,
      },
      {
        id: "openai/gpt-6-astra",
        displayName: "GPT-6 Astra",
        description:
          "OpenRouter API. OpenAI's frontier model. Codex CLI serves 272K on its own connection.",
        contextWindowTokens: 1_050_000,
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: OPENROUTER_REASONING_EFFORTS,
      },
      {
        id: "google/gemini-3.8-flash",
        displayName: "Gemini 3.8 Flash",
        description: "OpenRouter API. Long-context reasoning.",
        contextWindowTokens: 1_048_576,
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: ["low", "medium", "high"],
      },
      {
        id: "x-ai/grok-4.7",
        displayName: "Grok 4.7",
        description:
          "OpenRouter API. Serves 500K, separate from the Grok Build CLI's 256K.",
        contextWindowTokens: 500_000,
        defaultReasoningEffort: "high",
        supportedReasoningEfforts: ["low", "medium", "high", "xhigh"],
      },
      {
        id: "x-ai/grok-4.6",
        displayName: "Grok 4.6",
        description:
          "OpenRouter API. Serves 500K, separate from the Grok Build CLI's 256K.",
        contextWindowTokens: 500_000,
        defaultReasoningEffort: "high",
        supportedReasoningEfforts: ["low", "medium", "high", "xhigh"],
      },
      {
        id: "deepseek/deepseek-v4.1-flash",
        displayName: "DeepSeek V4.1 Flash",
        description:
          "OpenRouter API. Low-cost general model. DeepSeek's own API serves 1M.",
        contextWindowTokens: 1_048_576,
        defaultReasoningEffort: "high",
        supportedReasoningEfforts: ["low", "high", "max"],
      },
      {
        id: "moonshotai/kimi-k3.1-pro",
        displayName: "Kimi K3.1 Pro",
        description:
          "OpenRouter API. Flagship open-weight model with a 1,048,576 context. Kimi Code's offline baseline for this model is 262,144.",
        contextWindowTokens: 1_048_576,
        defaultReasoningEffort: "max",
        supportedReasoningEfforts: ["low", "high", "max"],
      },
      {
        id: "moonshotai/kimi-k3",
        displayName: "Kimi K3",
        description:
          "OpenRouter API. Open-weights agentic model. Kimi Code's offline baseline is 262,144.",
        contextWindowTokens: 1_048_576,
        defaultReasoningEffort: "max",
        supportedReasoningEfforts: ["low", "high", "max"],
      },
      {
        id: "z-ai/glm-5.3",
        displayName: "GLM 5.3",
        description: "OpenRouter API. Open-weights coding model.",
        contextWindowTokens: 1_048_576,
        defaultReasoningEffort: "max",
        supportedReasoningEfforts: ["low", "high", "max"],
      },
      {
        id: "qwen/qwen3.8-max-0902",
        displayName: "Qwen3.8 Max",
        description: "OpenRouter API. Qwen's frontier model.",
        contextWindowTokens: 1_000_000,
        defaultReasoningEffort: "xhigh",
        supportedReasoningEfforts: ["low", "medium", "high", "xhigh"],
      },
      {
        id: "meta-llama/llama-3.3-70b-instruct",
        displayName: "Llama 3.3 70B",
        // The one model here that does not reason, so it carries no effort.
        description: "OpenRouter API. Open-weights general model.",
        contextWindowTokens: 131_072,
      },
    ],
    effort: "medium",
    allowedTools: ["files", "terminal", "diff", "browser"],
  },
  {
    id: "minimax",
    displayName: "MiniMax",
    apiKeyRef: "provider:minimax",
    enabled: false,
    authMode: "env",
    authStatus: "not-connected",
    baseUrl: "https://api.minimax.io/v1",
    defaultModelId: "MiniMax-M4",
    selectedModelId: "MiniMax-M4",
    capabilities: {
      executionKind: "openai-compatible-api",
      executable: true,
      supportsApprovals: true,
      supportsImages: true,
      supportsResume: true,
      supportsUsage: false,
      visibility: "experimental",
    },
    // Thinking cannot be turned off on M4 and M3.1-Flash, and the endpoint
    // always returns it in `reasoning_content` rather than inside `content`.
    // `reasoning_effort` defaults to `max` when the field is omitted, so the
    // shipped default is the endpoint's own rather than a cheaper level.
    models: [
      {
        id: "MiniMax-M4",
        displayName: "MiniMax M4",
        description:
          "MiniMax API. Flagship multimodal model for long-horizon coding.",
        contextWindowTokens: 1_000_000,
        defaultReasoningEffort: "max",
        supportedReasoningEfforts: MINIMAX_REASONING_EFFORTS,
      },
      {
        id: "MiniMax-M3.1-Flash",
        displayName: "MiniMax M3.1 Flash",
        description:
          "MiniMax API. Multimodal coding model with tunable thinking depth.",
        contextWindowTokens: 1_000_000,
        defaultReasoningEffort: "max",
        supportedReasoningEfforts: MINIMAX_REASONING_EFFORTS,
      },
      {
        id: "MiniMax-M3",
        displayName: "MiniMax M3",
        // The endpoint ignores `reasoning_effort` for this model, so it
        // carries no effort control.
        description:
          "MiniMax API. Previous-generation multimodal coding model.",
        contextWindowTokens: 1_000_000,
      },
    ],
    effort: "medium",
    allowedTools: ["files", "terminal", "diff", "browser"],
  },
  {
    id: "ollama",
    displayName: "Ollama",
    apiKeyRef: "local-runtime:ollama",
    enabled: false,
    authMode: "sdk",
    authStatus: "not-connected",
    baseUrl: "http://localhost:11434/api",
    // The installed-model list is supplied by the local runtime rather than
    // shipping a catalog that could advertise a model this Mac does not have.
    defaultModelId: "",
    selectedModelId: "",
    capabilities: {
      executionKind: "ollama-api",
      executable: true,
      supportsApprovals: true,
      supportsImages: false,
      supportsResume: true,
      supportsUsage: false,
      visibility: "standard",
    },
    models: [],
    effort: "medium",
    allowedTools: ["files", "terminal", "diff", "browser"],
  },
];

export function isProviderId(value: unknown): value is ProviderId {
  return (
    typeof value === "string" &&
    (isCustomProviderId(value) ||
      providerCatalog.some((provider) => provider.id === value))
  );
}

export function getProviderCatalogEntry(providerId: ProviderId) {
  return providerCatalog.find((provider) => provider.id === providerId);
}

export function providerCapabilities(providerId: ProviderId) {
  return getProviderCatalogEntry(providerId)?.capabilities;
}

function allowedToolsFromCapabilityIds(
  capabilityIds: ProviderCapabilitySupport["capabilities"],
) {
  const tools = new Set<string>();
  for (const capabilityId of capabilityIds) {
    if (capabilityId.startsWith("browser-")) tools.add("browser");
    if (capabilityId.startsWith("terminal-")) tools.add("terminal");
    if (
      capabilityId.startsWith("workspace-") ||
      capabilityId.startsWith("ide-") ||
      capabilityId.startsWith("code-")
    ) {
      tools.add("files");
    }
    if (
      capabilityId === "workspace-diff" ||
      capabilityId === "workspace-git-status" ||
      capabilityId.startsWith("github-")
    ) {
      tools.add("diff");
    }
  }
  return ["files", "terminal", "diff", "browser"].filter((tool) =>
    tools.has(tool),
  );
}

/**
 * Apply the backend-owned provider manifest before config normalization.
 * Preview/browser fixtures keep the checked-in catalog as an offline fallback,
 * while the desktop runtime is authoritative whenever it is available.
 */
export function applyProviderCapabilityManifest(
  manifest: ProviderCapabilitySupport[],
) {
  for (const support of manifest) {
    if (support.schema !== "gyro.provider-capability-manifest.v1") continue;
    const provider = providerCatalog.find(
      (candidate) => candidate.id === support.providerId,
    );
    if (!provider || !support.executionKind) continue;
    // A chat adapter can run without connecting Gyro tools.
    const executable = support.executionKind !== "readiness-only";
    provider.capabilities = {
      executionKind: support.executionKind,
      executable,
      supportsApprovals: support.supportsApprovals,
      supportsImages: support.supportsImages,
      supportsResume: support.supportsResume,
      supportsUsage: support.supportsUsage,
      visibility:
        support.supportTier === "experimental"
          ? "experimental"
          : executable
            ? "standard"
            : "readiness-only",
    };
    provider.allowedTools = allowedToolsFromCapabilityIds(support.capabilities);
  }
}

export function isProviderExecutable(providerId: ProviderId) {
  return providerCapabilities(providerId)?.executable === true;
}

export function providerSupportsUsage(providerId: ProviderId) {
  return providerCapabilities(providerId)?.supportsUsage === true;
}

/**
 * Whether turns draw on a plan allowance. API keys are billed per token and
 * local models are free, so neither has a weekly allowance to pace against.
 */
export function providerUsesPlanAllowance(
  provider: Pick<ModelProviderConfig, "authMode"> | undefined,
) {
  return provider?.authMode === "cli";
}

export function getProviderModel(
  provider: ModelProviderConfig,
  modelId?: string,
): ProviderModel | undefined {
  return provider.models.find(
    (model) => model.id === (modelId ?? provider.selectedModelId),
  );
}

export function selectedModelLabel(provider: ModelProviderConfig) {
  return (
    getProviderModel(provider)?.displayName ??
    humanModelName(provider.selectedModelId) ??
    provider.models[0]?.displayName ??
    "Choose model"
  );
}

/**
 * Model a new session on this provider starts with.
 *
 * Falls back through the catalog default and then the first listed model so a
 * provider always resolves to something selectable, even if a saved default
 * points at a model the catalog has since dropped.
 */
export function providerDefaultModelId(provider: ModelProviderConfig) {
  const models = provider.models;
  if (
    provider.defaultModelId &&
    models.some((model) => model.id === provider.defaultModelId)
  ) {
    return provider.defaultModelId;
  }
  const catalogDefault = getProviderCatalogEntry(provider.id)?.defaultModelId;
  if (catalogDefault && models.some((model) => model.id === catalogDefault)) {
    return catalogDefault;
  }
  return models[0]?.id;
}

export function providerDefaultModel(
  provider: ModelProviderConfig,
): ProviderModel | undefined {
  return getProviderModel(provider, providerDefaultModelId(provider));
}

export function defaultModelLabel(provider: ModelProviderConfig) {
  return (
    providerDefaultModel(provider)?.displayName ??
    humanModelName(providerDefaultModelId(provider)) ??
    "Choose model"
  );
}

export function selectedReasoningEffort(provider: ModelProviderConfig) {
  const model = getProviderModel(provider);
  const supported = model?.supportedReasoningEfforts ?? [];
  if (
    provider.selectedReasoningEffort &&
    supported.includes(provider.selectedReasoningEffort)
  ) {
    return provider.selectedReasoningEffort;
  }
  return model?.defaultReasoningEffort ?? supported[0];
}

export function reasoningEffortLabel(effort: ReasoningEffort) {
  if (effort === "xhigh") {
    return "XHigh";
  }
  return `${effort.charAt(0).toUpperCase()}${effort.slice(1)}`;
}

/** Health probes observe provider state; they do not represent logout actions. */
export function providerAuthStatusAfterHealth(
  current: ProviderAuthStatus,
  connectionStatus: ProviderConnectionStatus,
): ProviderAuthStatus {
  return connectionStatus === "connected" ? "connected" : current;
}

export const PROVIDER_SIGN_IN_REJECTED_SUMMARY =
  "The provider rejected the sign-in Gyro sent with. Its status command still reports a stored login, so sign in again to repair it.";

/**
 * Health a provider carries once it has rejected the sign-in Gyro sent with.
 *
 * The provider CLIs answer their status commands from stored credentials
 * without checking them: `claude auth status` reports `loggedIn: true` for a
 * token the API expired weeks ago. A rejected send is the one observation that
 * proves otherwise, so it is recorded as health and, until a sign-in completes,
 * outranks every later probe. Without that precedence the next status command
 * would restore the "verified" claim the send just disproved.
 */
export function providerHealthAfterSignInRejection<
  T extends Pick<
    ProviderStatus,
    "connectionStatus" | "runtimeStatus" | "healthSummary" | "signInRejectedAt"
  >,
>(health: T, rejectedAt: string): T {
  return {
    ...health,
    connectionStatus: "not-configured",
    runtimeStatus: "not-logged-in",
    healthSummary: PROVIDER_SIGN_IN_REJECTED_SUMMARY,
    signInRejectedAt: rejectedAt,
  };
}

/** Whether a provider Gyro believes is connected can actually be used. */
export function providerNeedsSignInRepair(
  provider: Pick<ModelProviderConfig, "authStatus" | "enabled">,
  health?: Pick<ProviderStatus, "connectionStatus" | "runtimeStatus">,
) {
  return (
    provider.authStatus === "connected" &&
    // A missing local model is a runtime setup task, not an expired sign-in.
    // Keeping this distinction here prevents any caller from offering a
    // credential-repair action for a model-install problem.
    health?.runtimeStatus !== "no-models" &&
    !isProviderRuntimeUsable(provider, health)
  );
}

export function providerConnectionStatusFromRuntime(
  runtimeStatus: ProviderRuntimeStatus,
  fallback: ProviderConnectionStatus = "disconnected",
): ProviderConnectionStatus {
  switch (runtimeStatus) {
    case "ready":
      return "connected";
    case "not-installed":
    case "not-logged-in":
    case "no-models":
      return "not-configured";
    case "warning":
      return "failed";
    case "unknown":
    default:
      return fallback;
  }
}

/**
 * Definitive setup failures block execution. Transient warnings retain an
 * enabled provider so an offline or flaky probe cannot disable recoverable
 * work.
 */
export function isProviderRuntimeUsable(
  provider: Pick<ModelProviderConfig, "authStatus" | "enabled">,
  health?: Pick<ProviderStatus, "connectionStatus" | "runtimeStatus">,
) {
  if (!provider.enabled) {
    return false;
  }
  if (
    health?.runtimeStatus === "not-installed" ||
    health?.runtimeStatus === "not-logged-in" ||
    health?.runtimeStatus === "no-models"
  ) {
    return false;
  }
  return (
    provider.authStatus === "connected" ||
    (health?.connectionStatus === "connected" &&
      health.runtimeStatus === "ready")
  );
}

export function providersForConfig(config: GyroConfig): ModelProviderConfig[] {
  if (config.hostModelCatalog) {
    const enriched = providersForConfig({ ...config, hostModelCatalog: false });
    return config.modelProviders.map((host) => {
      const catalog = enriched.find((provider) => provider.id === host.id);
      return {
        ...catalog,
        ...host,
        capabilities: catalog?.capabilities,
        models: host.models.map((model) => {
          const fallback = catalog?.models.find((item) => item.id === model.id);
          const known = getProviderCatalogEntry(host.id)?.models.find(
            (item) => item.id === model.id,
          );
          return {
            ...fallback,
            ...model,
            // Older hosts send IDs only. Do not let that placeholder hide a
            // catalog label, but preserve explicit names supplied by the host.
            displayName:
              model.displayName === model.id
                ? (known?.displayName ?? model.displayName)
                : model.displayName,
          };
        }),
      };
    });
  }
  const savedProviders = new Map(
    config.modelProviders.map((provider) => [provider.id, provider]),
  );

  const catalogProviders = providerCatalog.map((catalogProvider) => {
    const savedProvider = savedProviders.get(catalogProvider.id);
    const liveModels = new Map(
      (savedProvider?.models ?? []).map((model) => [model.id, model]),
    );
    const usesApiKey = savedProvider?.authMode === "env";
    const isAllowedModelId = (id: string) =>
      !isPickerHiddenModel(catalogProvider.id, id) &&
      !retiredModelReplacement(catalogProvider.id, id, usesApiKey) &&
      (catalogProvider.id !== "antigravity" || isAntigravityGeminiModel(id));
    const retainedModels = (savedProvider?.models ?? []).filter(
      (model) => !model.catalogManaged && isAllowedModelId(model.id),
    );
    const savedModels = new Map(
      retainedModels.map((model) => [model.id, model]),
    );
    const catalogModelIds = new Set(
      catalogProvider.models.map((model) => model.id),
    );
    const providerBaseUrl = savedProvider?.baseUrl ?? catalogProvider.baseUrl ?? null;
    const liveInventory = getLiveProviderInventory(
      catalogProvider.id,
      providerBaseUrl,
    );
    const candidateModels = [
      ...catalogProvider.models
        .filter((model) => isAllowedModelId(model.id))
        .map((model) => {
          const baseUrl = savedProvider?.baseUrl ?? catalogProvider.baseUrl;
          const liveContextWindow = getLiveModelContext(catalogProvider.id, model.id, baseUrl)
            ?? liveModels.get(model.id)?.liveContextWindow;
          return {
            ...model,
            ...(model.catalogManaged ? {} : savedModels.get(model.id)),
            contextWindowTokens: liveModelContextTokens({ liveContextWindow }, Date.now(), baseUrl ?? null)
              ?? model.contextWindowTokens,
            liveContextWindow,
            defaultReasoningEffort: model.defaultReasoningEffort,
            supportedReasoningEfforts: model.supportedReasoningEfforts,
          };
        }),
      ...retainedModels
        .filter(
          (model) =>
            !catalogModelIds.has(model.id) &&
            isAllowedModelId(model.id),
        )
        .map((model) => {
        const baseUrl = savedProvider?.baseUrl ?? catalogProvider.baseUrl ?? null;
        const liveContextWindow = getLiveModelContext(catalogProvider.id, model.id, baseUrl) ?? model.liveContextWindow;
        return {
          ...model, liveContextWindow,
          contextWindowTokens: liveModelContextTokens({ liveContextWindow }, Date.now(), baseUrl)
            ?? (model.liveContextWindow ? undefined : model.contextWindowTokens),
        };
      }),
    ];
    // Reconcile catalog entries against a fresh authoritative live inventory so
    // models a connected provider has decommissioned drop out immediately.
    // Manual user-added models stay intact, and pruning never empties the list.
    const liveInventoryApplies =
      liveInventory &&
      candidateModels.some((model) =>
        liveInventory.has(model.id.trim().toLowerCase()),
      );
    const prunedModels = liveInventoryApplies
      ? candidateModels.filter(
          (model) =>
            liveInventory.has(model.id.trim().toLowerCase()) ||
            (!catalogModelIds.has(model.id) &&
              !model.catalogManaged &&
              !model.cliDiscovered),
        )
      : candidateModels;
    const models = prunedModels.length > 0 ? prunedModels : candidateModels;
    const resolveFallbackModelId = (requested: string | undefined, fallback: string) => {
      if (requested && models.some((model) => model.id === requested)) {
        return requested;
      }
      if (requested) {
        const replacement = retiredModelReplacement(
          catalogProvider.id,
          requested,
          usesApiKey,
        );
        if (replacement && models.some((model) => model.id === replacement)) {
          return replacement;
        }
      }
      if (models.some((model) => model.id === fallback)) {
        return fallback;
      }
      return models[0]?.id ?? fallback;
    };
    const defaultModelId = resolveFallbackModelId(
      savedProvider?.defaultModelId,
      catalogProvider.defaultModelId,
    );
    const selectedModelId = resolveFallbackModelId(
      savedProvider?.selectedModelId,
      defaultModelId,
    );
    const authStatus =
      savedProvider?.authStatus ??
      (savedProvider?.enabled ? "connected" : catalogProvider.authStatus);
    const authMode =
      catalogProvider.id === "antigravity"
        ? "cli"
        : savedProvider?.authMode === "cli" ||
            savedProvider?.authMode === "env" ||
            savedProvider?.authMode === "sdk"
          ? savedProvider.authMode
          : catalogProvider.authMode;

    return {
      ...catalogProvider,
      ...savedProvider,
      // Where a credential lives follows the auth mode, so a CLI-auth provider
      // takes the catalog's ref rather than whatever an older release saved.
      // xAI was once env-key based, and its stale `provider-env:XAI_API_KEY`
      // otherwise outlived the switch to CLI sign-in: the provider card claimed
      // an environment variable held the key while the same card said the Grok
      // CLI owned the session, and the `provider-env:` prefix steers the health
      // check toward reading an env var instead of the CLI login.
      apiKeyRef:
        authMode === "cli"
          ? catalogProvider.apiKeyRef
          : (savedProvider?.apiKeyRef ?? catalogProvider.apiKeyRef),
      authMode,
      authStatus,
      capabilities: catalogProvider.capabilities,
      baseUrl: savedProvider?.baseUrl ?? catalogProvider.baseUrl,
      enabled: authStatus === "connected",
      models,
      defaultModelId,
      selectedModelId,
      selectedReasoningEffort: (() => {
        const model = models.find((item) => item.id === selectedModelId);
        const requested =
          savedProvider?.selectedReasoningEffort ??
          catalogProvider.selectedReasoningEffort;
        return requested &&
          model?.supportedReasoningEfforts?.includes(requested)
          ? requested
          : model?.defaultReasoningEffort;
      })(),
    };
  });

  // A provider the user defined has no catalog entry, so the merge above would
  // drop it and it would never reach the picker, the API-key section, or the
  // model list. Append those straight from config.
  const catalogIds = new Set(providerCatalog.map((provider) => provider.id));
  // Retired built-ins must not return as user-defined endpoints on old installs.
  const customProviders = config.modelProviders
    .filter((provider) => !isRetiredProviderId(provider.id) && !catalogIds.has(provider.id))
    .map(customProviderForConfig);

  const removed = new Set(config.removedProviderIds ?? []);
  return [...catalogProviders, ...customProviders].filter(
    (provider) => !removed.has(provider.id),
  );
}

/**
 * Describe a config-only provider the way the rest of the UI expects.
 *
 * A custom provider persists `modelIds`; the `models` objects every surface
 * reads are derived from it here, mirroring what the catalog supplies for a
 * shipped provider.
 */
function customProviderForConfig(
  provider: ModelProviderConfig,
): ModelProviderConfig {
  const models: ProviderModel[] = (provider.modelIds ?? []).map((id) => {
    const saved = provider.models?.find((model) => model.id === id);
    const liveContextWindow = getLiveModelContext(provider.id, id, provider.baseUrl) ?? saved?.liveContextWindow;
    return {
      id,
      displayName: id,
      description: "Model served by this endpoint.",
      liveContextWindow,
      contextWindowTokens: liveModelContextTokens({ liveContextWindow }, Date.now(), provider.baseUrl ?? null),
    };
  });
  const defaultModelId =
    provider.defaultModelId &&
    models.some((model) => model.id === provider.defaultModelId)
      ? provider.defaultModelId
      : (models[0]?.id ?? "");
  return {
    ...provider,
    authMode: provider.authMode ?? "env",
    authStatus:
      provider.authStatus ?? (provider.enabled ? "connected" : "not-connected"),
    capabilities: {
      executionKind: "openai-compatible-api",
      executable: true,
      supportsApprovals: true,
      supportsImages: true,
      supportsResume: true,
      supportsUsage: false,
      visibility: "experimental",
    },
    models,
    defaultModelId,
    selectedModelId: provider.selectedModelId ?? defaultModelId,
  };
}

export function normalizedConfig(config: GyroConfig): GyroConfig {
  const providers = providersForConfig(config);
  // Configs written before selectedProviderId was part of the native schema
  // can contain ready providers but no active choice. Use the first enabled
  // provider in catalog order so a restored installation can start a new chat
  // with the default model it already configured. The native config migration
  // makes the same choice, and future saves preserve it.
  const requestedProviderId = retiredProviderReplacement(
    config.selectedProviderId,
  );
  const selectedProviderId =
    isProviderId(requestedProviderId) &&
    providers.some(
      (provider) =>
        provider.id === requestedProviderId && provider.enabled,
    )
      ? requestedProviderId
      : providers.find((provider) => provider.enabled)?.id;
  return {
    ...config,
    accountOidc: config.accountOidc ?? {
      issuerUrl: "local-device://gyro",
      clientId: "gyro-local-device",
      redirectLoopbackBase: "http://127.0.0.1",
      scopes: ["openid", "profile", "email", "offline_access"],
    },
    accountSession: config.accountSession ?? { signedIn: false },
    selectedProviderId,
    modelProviders: providers,
    commandProfiles: (config.commandProfiles ?? []).filter(
      (profile) => !isRetiredCommandProfile(profile),
    ),
  };
}

export function defaultProviderStatuses(): ProviderStatus[] {
  return providerCatalog.map((provider) => ({
    id: provider.id,
    displayName: provider.displayName,
    connectionStatus: "not-configured",
    defaultModel:
      provider.models.find((model) => model.id === provider.defaultModelId)
        ?.displayName ?? provider.defaultModelId,
    effort: provider.effort,
    allowedTools: provider.allowedTools,
    approvalPolicy: "ask",
    authOwner:
      provider.authMode === "env"
        ? "provider-env"
        : provider.authMode === "sdk"
          ? "provider-sdk"
          : "provider-cli",
    runtimeStatus: "unknown",
    healthDetails: {
      authOwner:
        provider.authMode === "env"
          ? "provider-env"
          : provider.authMode === "sdk"
            ? "provider-sdk"
            : "provider-cli",
      diagnosticsOptIn: false,
      privacyNote:
        "Gyro stores readiness summaries only; provider tokens stay outside Gyro.",
      runtimeStatus: "unknown",
      secretStorage:
        provider.authMode === "env"
          ? "Environment variable or provider SDK store"
          : "Provider CLI, OS Keychain, or provider-owned files",
    },
  }));
}
/**
 * Screenshot capture harness.
 *
 * Installs a fake Tauri IPC layer so the real Gyro UI renders populated demo
 * content in a plain browser. This is a development tool for producing the
 * marketing screenshots under `docs/screenshots/marketing/`; it is never part of
 * the shipped app because `vite build` only takes `index.html` as an entry.
 *
 * Run `node scripts/capture-site-screenshots.mjs` rather than loading
 * `capture.html` by hand.
 *
 * Every value below is invented demo content. Nothing here reads a real
 * session, repository, or provider account.
 */
import appearanceCss from "../../../packages/ui/src/appearance.css?inline";
import { writeTourRecord } from "../../../packages/ui/src/first-run-tour";
import { disconnectedCloudView } from "./cloud-connection-view";

type Invoke = (command: string, args?: Record<string, unknown>) => unknown;

const parameters = new URLSearchParams(location.search);
const scene = parameters.get("scene") ?? "chat";
const theme = parameters.get("theme") === "light" ? "light" : "dark";
const isReelCapture = parameters.get("reel") === "1";
if (parameters.get("motion") === "reduced") {
  // Emulate only this page's Reduce Motion input, including the production
  // CSS rules. A stored preference cannot activate the OS media query.
  const nativeMatchMedia = window.matchMedia.bind(window);
  window.matchMedia = (query) => {
    const media = nativeMatchMedia(query);
    if (query === "(prefers-reduced-motion: reduce)") {
      Object.defineProperty(media, "matches", { value: true });
    }
    return media;
  };
  const reducedRules = appearanceCss.match(
    /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*)\}\s*$/,
  )?.[1];
  if (!reducedRules) throw new Error("Reduce Motion preview rules are missing");
  const style = document.createElement("style");
  style.dataset.captureReducedMotion = "true";
  style.textContent = reducedRules;
  document.head.append(style);
}
// Reproducible appearance combinations for frontend QA. These parameters only
// affect this development harness and never a native preference store.
const capturePreferences = {
  theme,
  density: parameters.get("density") ?? "compact",
  interfaceSize: parameters.get("size") ?? "default",
  ...(parameters.get("accent")
    ? { mainColor: `#${parameters.get("accent")}` }
    : {}),
};
// Opt-in reset for reproducible visual QA. This entry is development-only;
// normal preview navigation and the shipped app retain their saved state.
if (parameters.get("reset") === "1" || isReelCapture) {
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith("gyro.")) localStorage.removeItem(key);
  }
  localStorage.setItem(
    "gyro.workbench-state",
    JSON.stringify({
      preferences: capturePreferences,
      lastSessionsLayout: "thread",
      isToolPanelOpen: false,
    }),
  );
}
const isWebsiteCapture = parameters.get("presentation") === "website";
// Exact-pixel refactor captures represent an already onboarded, settled app.
// Use the real tour record instead of hiding its overlay with capture CSS.
if (parameters.get("tour") === "skip") writeTourRecord(localStorage, "dismissed");
// Chat states the render snapshot (scripts/check-chat-render-snapshot.mjs)
// needs and no scene reaches by clicking: a run that is still working, a reply
// with a fenced code block, and two chats side by side.
const chatEdge = parameters.get("edge");
const isStreamingEdge = chatEdge === "streaming";
const isListLayoutEdge = chatEdge === "markdown-lists";
const isRichResponseEdge = chatEdge === "rich-response";
const isCodeBlockEdge =
  chatEdge === "code-block" || isListLayoutEdge || isRichResponseEdge;
const isStackedEdge = chatEdge === "stacked";
const isThreeEdge = chatEdge === "three";
const isSplitEdge = chatEdge === "split" || isStackedEdge || isThreeEdge;
const SPLIT_SESSION_ID = "ses_capture_2";
const supportedScenes = new Set([
  "chat",
  "welcome",
  "active-chat",
  "companion-layout",
  "workspace-source-control",
  "workspace-diff",
  "selected-diff",
  "appearance",
  "providers",
  "cli",
  "ollama",
  "ollama-empty",
]);
if (!supportedScenes.has(scene)) {
  console.warn(`[capture] unknown scene: ${scene}`);
}
const isOllamaScene = scene === "ollama" || scene === "ollama-empty";
const isOllamaEmptyScene = scene === "ollama-empty";
const WORKSPACE = "/Users/dev/Projects/aurora";
const SESSION_ID = "ses_capture_1";
// Keep relative session ages fresh in marketing captures only.
const NOW = isWebsiteCapture
  ? new Date().toISOString()
  : "2026-07-25T09:41:00.000Z";

if (isStreamingEdge) {
  // A live run shows its elapsed time. Hold the clock still so that label, and
  // everything measured around it, is the same on every load.
  // `new Date()` is frozen too: the sent message prints its own timestamp.
  const frozenNow = Date.parse(NOW) + 42_000;
  const RealDate = Date;
  class FrozenDate extends RealDate {
    constructor(...args: unknown[]) {
      if (args.length === 0) super(frozenNow);
      else super(...(args as [number]));
    }
    static override now() {
      return frozenNow;
    }
  }
  globalThis.Date = FrozenDate as DateConstructor;
}

function at(minutes: number, seconds = 0) {
  const base = Date.parse(NOW);
  return new Date(base + minutes * 60_000 + seconds * 1000).toISOString();
}

const session = {
  id: SESSION_ID,
  title: parameters.get("title")?.trim() || "Bound the sync queue retries",
  workspacePath: WORKSPACE,
  workspaceIdentity: {
    schema: "gyro.workspace.v2",
    revision: 1,
    roots: [{ id: "capture-root", path: WORKSPACE }],
    activeRootId: "capture-root",
  },
  origin: "desktop",
  workspaceMode: "local",
  branch: "main",
  providerId: isOllamaScene ? "ollama" : "anthropic",
  providerLabel: isOllamaScene ? "Ollama" : "Claude Code",
  modelId: isOllamaScene
    ? isOllamaEmptyScene
      ? undefined
      : "qwen3-coder:30b"
    : "claude-opus-5",
  modelLabel: isOllamaScene
    ? isOllamaEmptyScene
      ? undefined
      : "Qwen3 Coder 30B"
    : "Claude Opus 5",
  reasoningEffort: isOllamaScene ? undefined : "high",
  createdAt: at(-18),
  updatedAt: at(0),
  eventsPath: `${WORKSPACE}/.gyro/events.jsonl`,
};

let sessions = [
  session,
  {
    ...session,
    id: "ses_capture_2",
    title: "Fix flaky editor file tree",
    providerLabel: "Codex CLI",
    providerId: "openai",
    modelLabel: "GPT-5.6",
    createdAt: at(-260),
    updatedAt: at(-240),
  },
  {
    ...session,
    id: "ses_capture_3",
    title: "Audit provider argument contracts",
    providerLabel: "Gemini CLI",
    providerId: "gemini",
    modelLabel: "Gemini 3 Pro",
    createdAt: at(-700),
    updatedAt: at(-680),
  },
];

// Opt-in long project list for exercising the real More/Less controls.
if (chatEdge === "sidebar-many") {
  // The sidebar hides the branch chip on main/master, so these chats need a
  // non-default branch for their one- and two-line rows to alternate.
  const featureBranch = "feat/sidebar-many";
  sessions.push(
    ...Array.from({ length: 21 }, (_, index) => ({
      ...session,
      id: `ses_capture_sidebar_${index + 4}`,
      title: `Review workspace task ${index + 4}`,
      // Every other chat has no branch, so one- and two-line rows sit together.
      branch: index % 2 ? "" : featureBranch,
      createdAt: at(-800 - index * 20),
      updatedAt: at(-800 - index * 20),
    })),
  );
}

// Opt-in sidebar with standalone Recents chats and a second project, for
// sidebar spacing reviews against a realistically filled navigator.
if (chatEdge === "sidebar-full") {
  const standalone = (index: number, title: string, providerId: string) => {
    const path = `${WORKSPACE.replace(/\/[^/]+$/, "")}/gyro-chat-2026-11-${10 + index}`;
    return {
      ...session,
      id: `ses_capture_recent_${index}`,
      title,
      providerId,
      providerLabel: providerId === "openai" ? "Codex CLI" : "Claude Code",
      workspacePath: path,
      workspaceIdentity: {
        ...session.workspaceIdentity,
        roots: [{ id: `capture-recent-${index}`, path }],
        activeRootId: `capture-recent-${index}`,
      },
      createdAt: at(-900 - index * 40),
      updatedAt: at(-900 - index * 40),
    };
  };
  const atlas = `${WORKSPACE.replace(/\/[^/]+$/, "")}/atlas`;
  sessions.push(
    {
      ...session,
      id: "ses_capture_atlas",
      title: "Pull latest from GitHub",
      workspacePath: atlas,
      workspaceIdentity: {
        ...session.workspaceIdentity,
        roots: [{ id: "capture-atlas", path: atlas }],
        activeRootId: "capture-atlas",
      },
      createdAt: at(-820),
      updatedAt: at(-820),
    },
    standalone(1, "Traffic lights delay on launch", "anthropic"),
    standalone(2, "Connection test", "anthropic"),
    standalone(3, "Check with GitHub, is the release live", "openai"),
    standalone(4, "Browser acceptance pass", "openai"),
  );
}

let sequence = 0;
let captureSessionSequence = 0;
function sessionEvent(
  kind: string,
  message: string,
  payload: Record<string, unknown> = {},
  minutes = 0,
) {
  sequence += 1;
  return {
    id: `evt_${sequence}`,
    sessionId: SESSION_ID,
    createdAt: at(minutes, sequence),
    turnId: "turn_1",
    kind,
    message,
    payload: { timelineSequence: sequence, ...payload },
  };
}

/**
 * The normal capture transcript belongs to the seeded session above. A send
 * started from the welcome composer creates a different desktop session, so
 * its fixture events must retain that session and turn identity. Otherwise a
 * successful local capture is rendered against the wrong conversation.
 */
function captureSessionEvent(
  sessionId: string,
  turnId: string,
  kind: string,
  message: string,
  payload: Record<string, unknown> = {},
) {
  sequence += 1;
  return {
    id: `evt_capture_${sequence}`,
    sessionId,
    createdAt: at(0, sequence),
    turnId,
    kind,
    message,
    payload: { timelineSequence: sequence, ...payload },
  };
}

/** A `system-event` carrying a provider activity row in the transcript. */
function activity(
  activityKind: "command" | "search" | "tool" | "file",
  label: string,
  detail?: string,
  minutes = 0,
) {
  return sessionEvent(
    "system-event",
    label,
    { kind: "provider-activity", activityKind, label, detail, status: "done" },
    minutes,
  );
}

const chatEvents = [
  sessionEvent(
    "user-message",
    isWebsiteCapture
      ? "Stop sync from retrying forever. Add a retry limit and a test."
      : "The sync queue retries forever when the server returns 503. Add a bounded retry with backoff, and cover it with a test.",
    {},
    -18,
  ),
  sessionEvent(
    "system-event",
    "Claude Code finished",
    {
      kind: "provider-status",
      status: "completed",
      providerId: "anthropic",
      providerLabel: "Claude Code",
      modelLabel: "Claude Opus 5",
      startedAt: at(-18),
      completedAt: at(-12),
      durationMs: 342_000,
    },
    -12,
  ),
  sessionEvent(
    "assistant-message",
    "`drain()` loops on failure with no ceiling, so a 503 spins forever. I'll cap it at 5 attempts with exponential backoff and surface the last error instead of swallowing it.",
    {},
    -16,
  ),
  activity("search", "Searched for retry", "sync.js, queue/*.js", -16),
  activity("command", "npm test -- sync.test.js", "2 passed in 1.42s", -14),
  sessionEvent(
    "assistant-message",
    isWebsiteCapture
      ? "Added a **5-attempt limit** with exponential backoff. Both tests pass.\n\nReady for your review."
      : "Done. `drain()` stops after 5 attempts and backs off between them, and both cases are covered.",
    {},
    -12,
  ),
  // For file activity the `detail` field carries the path; the additions and
  // deletions are matched out of the source-control fixture by that path.
  activity("file", "Edited src/sync.js", "src/sync.js", -12),
  activity("file", "Edited src/sync.test.js", "src/sync.test.js", -12),
  activity("file", "Edited src/queue/backoff.js", "src/queue/backoff.js", -12),
];

// Development-only question preview for the real sidebar and composer popup.
if (parameters.get("edge") === "question") {
  chatEvents.splice(
    0,
    chatEvents.length,
    sessionEvent("user-message", "Help me choose a release scope.", {}, -2),
    sessionEvent(
      "assistant-message",
      "Which release scope should I use?\n- Fixes only (Recommended)\n- Fixes and the new feature",
      {},
      -1,
    ),
  );
}

// Development-only approval preview; no command is executed by these controls.
if (parameters.get("edge") === "inline-approval") {
  const fileChange = parameters.get("approval") === "file";
  chatEvents.splice(
    0,
    chatEvents.length,
    sessionEvent(
      "user-message",
      "Fix the spacing in the settings panel and run the checks.",
      {},
      -2,
    ),
    sessionEvent(
      "assistant-message",
      fileChange
        ? "I’ve prepared the spacing changes for your review."
        : "I’ve adjusted the spacing. I’d like to run the UI checks before wrapping up.",
      {},
      -1,
    ),
    sessionEvent(
      "approval-requested",
      "Approval required",
      {
        kind: "provider-tool-approval",
        approvalId: "capture-inline-approval",
        approvalType: fileChange ? "file-change" : "command",
        providerLabel: "Claude Code",
        status: "pending",
        ...(fileChange
          ? {
              reason: "This updates the settings panel spacing.",
              details: {
                patch: {
                  changes: [
                    {
                      path: "src/settings.css",
                      diff: "-  gap: 8px;\n+  gap: 12px;",
                    },
                  ],
                },
              },
            }
          : {
              command: "pnpm --filter @gyro-dev/ui test",
              reason: "This runs the test script for the UI package.",
            }),
        cwd: WORKSPACE,
      },
      0,
    ),
  );
}

// A live run cannot be seeded: the app only treats a turn as running when its
// own composer sent it. The thread starts empty and `run_provider_chat` below
// holds the send open.
if (isStreamingEdge) chatEvents.splice(0, chatEvents.length);

// A finished reply that uses the markdown the plain fixture never renders.
if (isCodeBlockEdge) {
  chatEvents.splice(
    chatEvents.findIndex(
      (event) =>
        event.kind === "assistant-message" && event.message.startsWith("Done."),
    ),
    1,
    sessionEvent(
      "assistant-message",
      [
        "Done. `drain()` stops after 5 attempts and backs off between them.",
        "",
        "```js",
        "const MAX_ATTEMPTS = 5;",
        "",
        "export async function drain(queue) {",
        "  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {",
        "    if (await queue.flush()) return;",
        "    await backoff(attempt);",
        "  }",
        "  throw queue.lastError;",
        "}",
        "```",
        "",
        "What changed:",
        "",
        "- The retry loop has a ceiling.",
        "- The last error is thrown instead of swallowed.",
        ...(isRichResponseEdge ? [
          "",
          "## Verification",
          "",
          "| Check | Result | Detail |",
          "| :--- | :--- | ---: |",
          "| Retry limit | Passed | 5 attempts |",
          "| Recovery | Passed | 1 successful flush |",
          "| Exhaustion | Passed | Last error preserved |",
          "",
          "Run the focused check:",
          "",
          "```sh",
          "pnpm test --filter sync -- --runInBand --testNamePattern='preserves the last error after all retry attempts are exhausted'",
          "```",
          "",
          "```",
          "All retry checks passed.",
          "```",
        ] : []),
        ...(isListLayoutEdge ? [
          "",
          "Wrapping and numbered steps:",
          "",
          "- A longer item should wrap onto the same text edge, with its marker kept inside the reply column even when the pane is narrow or the interface size is increased.",
          "- The second item keeps the same rhythm and indentation.",
          "",
          "9. Run the focused retry test and inspect the exhausted-retry result before continuing with the next step.",
          "10. Confirm that the final error reaches the caller and that a recovered request stops the retry loop immediately.",
        ] : []),
      ].join("\n"),
      {},
      -12,
    ),
  );
}

// The capture behaves like a small in-memory desktop store. A first message
// causes the UI to refresh that session's transcript while the response is
// arriving; returning an empty array there would erase the optimistic turn
// and make a successful capture look like a blank new chat.
const captureEventsBySessionId = new Map<
  string,
  Array<ReturnType<typeof sessionEvent>>
>([[SESSION_ID, isReelCapture ? [] : chatEvents]]);
if (isSplitEdge) {
  // The second pane needs its own transcript, or it would open as a blank chat.
  captureEventsBySessionId.set(
    SPLIT_SESSION_ID,
    [
      sessionEvent(
        "user-message",
        "The editor file tree test fails about one run in ten. Find out why.",
        {},
        -260,
      ),
      sessionEvent(
        "system-event",
        "Codex CLI finished",
        {
          kind: "provider-status",
          status: "completed",
          providerId: "openai",
          providerLabel: "Codex CLI",
          modelLabel: "GPT-5.6",
          startedAt: at(-260),
          completedAt: at(-258),
          durationMs: 96_000,
        },
        -258,
      ),
      activity("search", "Searched for expandFolder", "tree/*.ts", -259),
      sessionEvent(
        "assistant-message",
        "The test clicks a folder before `expandFolder()` has resolved. It now waits for the row to report expanded, and passed 50 runs in a row.",
        {},
        -258,
      ),
    ].map((event) => ({
      ...event,
      sessionId: SPLIT_SESSION_ID,
      turnId: "turn_split_1",
    })),
  );
}

// Three distinct restored sessions exercise the real one-row layout.
if (isThreeEdge) {
  captureEventsBySessionId.set("ses_capture_3", [
    sessionEvent("user-message", "Audit the provider argument contracts.", {}, -5),
    sessionEvent("assistant-message", "The model and effort arguments now follow each provider's contract.", {}, -4),
  ].map(event => ({ ...event, sessionId: "ses_capture_3", turnId: "turn_capture_3" })));
}

// The reel driver uses the real composer and its send handler. Only the fake
// provider completion is stepped manually, so wall-clock rendering speed
// cannot change the frame on which the review result appears.
let completeReelRequest: (() => void) | undefined;
let reelRequestCompleted = false;
if (isReelCapture) {
  Object.defineProperty(window, "__gyroReelFixture", {
    value: {
      get pending() {
        return Boolean(completeReelRequest);
      },
      get completed() {
        return reelRequestCompleted;
      },
      complete() {
        if (!completeReelRequest) return reelRequestCompleted;
        const complete = completeReelRequest;
        completeReelRequest = undefined;
        complete();
        reelRequestCompleted = true;
        return true;
      },
    },
    configurable: true,
  });
}

const config = {
  telemetryEnabled: false,
  requireCommandApproval: true,
  requireFileEditApproval: true,
  fullAccess: false,
  selectedProviderId: isOllamaScene ? "ollama" : "anthropic",
  modelProviders: [
    {
      id: "anthropic",
      displayName: "Claude Code",
      apiKeyRef: "cli",
      enabled: true,
      authMode: "cli",
      authStatus: "connected",
      defaultModelId: "claude-opus-5",
      selectedModelId: "claude-opus-5",
      selectedReasoningEffort: "high",
      models: [
        { id: "claude-opus-5", displayName: "Claude Opus 5" },
        { id: "claude-sonnet-5", displayName: "Claude Sonnet 5" },
      ],
      capabilities: {
        executionKind: "claude-code",
        executable: true,
        supportsApprovals: true,
        supportsImages: true,
        supportsResume: true,
        supportsUsage: true,
        visibility: "standard",
      },
    },
    {
      id: "openai",
      displayName: "Codex CLI",
      apiKeyRef: "cli",
      enabled: true,
      authMode: "cli",
      authStatus: "connected",
      defaultModelId: "gpt-5.6",
      models: [{ id: "gpt-5.6", displayName: "GPT-5.6" }],
      capabilities: {
        executionKind: "codex-cli",
        executable: true,
        supportsApprovals: true,
        supportsImages: true,
        supportsResume: true,
        supportsUsage: true,
        visibility: "standard",
      },
    },
    ...(scene === "providers"
      ? [
          {
            id: "gemini",
            displayName: "Gemini CLI",
            apiKeyRef: "cli",
            enabled: true,
            authMode: "cli",
            authStatus: "connected",
            models: [],
          },
        ]
      : []),
    ...(isOllamaScene
      ? [
          {
            id: "ollama",
            displayName: "Ollama",
            apiKeyRef: "local-runtime:ollama",
            enabled: true,
            authMode: "sdk",
            authStatus: "connected",
            baseUrl: "http://localhost:11434/api",
            defaultModelId: isOllamaEmptyScene ? undefined : "qwen3-coder:30b",
            selectedModelId: isOllamaEmptyScene ? undefined : "qwen3-coder:30b",
            models: isOllamaEmptyScene
              ? []
              : [
                  {
                    id: "qwen3-coder:30b",
                    displayName: "Qwen3 Coder 30B",
                    description: "Local coding model through Ollama.",
                    supportsTools: true,
                  },
                ],
            capabilities: {
              executionKind: "ollama-api",
              executable: true,
              supportsApprovals: true,
              supportsImages: false,
              supportsResume: true,
              supportsUsage: false,
              visibility: "standard",
            },
          },
        ]
      : []),
  ],
  commandProfiles: [
    {
      id: "shell",
      displayName: "Shell",
      command: "zsh",
      args: ["-l"],
      readiness: "ready",
    },
    {
      id: "claude",
      displayName: "Claude Code",
      command: "claude",
      args: [],
      providerId: "anthropic",
      readiness: "ready",
    },
  ],
};

// First-connection state for the Providers settings visual check.
if (["providers", "welcome"].includes(scene) && parameters.get("edge") === "disconnected") {
  config.modelProviders = config.modelProviders.map((provider) => ({
    ...provider,
    enabled: false,
    authStatus: "not-connected",
  }));
}

/**
 * A mixed working tree: staged and unstaged sides, several languages, and a
 * deletion, so the Source Control groups and their colours all show up in a
 * capture.
 */
// Opt-in palette fixture uses the production file rows in every workspace view.
const fileColorSamples =
  parameters.get("edge") === "file-colors"
    ? [
        "engine.ts",
        "Launch.tsx",
        "App.vue",
        "Server.java",
        "build.rb",
        "sync.js",
        "package.json",
        "theme.css",
        "index.html",
        "README.md",
        "render.sh",
        "ide-shell.png",
        "launch.mp4",
        "Cargo.toml",
        "Cargo.lock",
      ]
    : [];
const changedFiles = [
  {
    path: "src/sync.js",
    state: "modified",
    staged: true,
    additions: 24,
    deletions: 6,
  },
  {
    path: "src/legacy/retry.js",
    state: "deleted",
    staged: true,
    additions: 0,
    deletions: 41,
  },
  {
    path: "src/sync.js",
    state: "modified",
    staged: false,
    additions: 24,
    deletions: 6,
  },
  {
    path: "src/sync.test.js",
    state: "added",
    staged: false,
    additions: 31,
    deletions: 0,
  },
  {
    path: "src/queue/backoff.js",
    state: "added",
    staged: false,
    additions: 18,
    deletions: 0,
  },
  {
    path: "src/app.tsx",
    state: "modified",
    staged: false,
    additions: 9,
    deletions: 2,
  },
  {
    path: "src/theme.css",
    state: "modified",
    staged: false,
    additions: 12,
    deletions: 3,
  },
  {
    path: "package.json",
    state: "modified",
    staged: false,
    additions: 2,
    deletions: 0,
  },
  {
    path: "docs/notes.md",
    state: "untracked",
    staged: false,
    additions: 15,
    deletions: 0,
  },
];

if (fileColorSamples.length > 0) {
  changedFiles.splice(
    0,
    changedFiles.length,
    ...fileColorSamples.map((path) => ({
      path,
      state: "modified",
      staged: false,
      additions: 1,
      deletions: 1,
    })),
  );
}

if (isReelCapture) {
  changedFiles.splice(0, changedFiles.length, {
    path: "src/sync.js",
    state: "modified",
    staged: false,
    additions: 1,
    deletions: 1,
  });
}

const sourceControl = {
  provider: "git",
  available: true,
  branch: "main",
  upstream: "origin/main",
  ahead: 1,
  behind: 0,
  repoRoot: WORKSPACE,
  workspacePath: WORKSPACE,
  additions: isReelCapture ? 1 : 73,
  deletions: isReelCapture ? 1 : 6,
  statsPartial: false,
  comparedToMain: {
    additions: isReelCapture ? 1 : 73,
    deletions: isReelCapture ? 1 : 6,
    partial: false,
  },
  files: changedFiles,
  lastCheckedAt: NOW,
};

const syncSource = `import { backoff, delay } from "./queue/backoff.js";

const MAX_ATTEMPTS = 5;

export class SyncQueue {
  constructor(transport) {
    this.transport = transport;
    this.pending = [];
  }

  enqueue(job) {
    this.pending.push(job);
  }

  async drain() {
    while (this.pending.length) {
      const job = this.pending[0];
      let attempt = 0;
      while (attempt < MAX_ATTEMPTS) {
        try {
          await this.send(job);
          this.pending.shift();
          break;
        } catch (error) {
          attempt += 1;
          if (attempt >= MAX_ATTEMPTS) throw error;
          await delay(backoff(attempt));
        }
      }
    }
  }

  send(job) {
    return this.transport.post("/sync", job);
  }
}
`;

const diff = `diff --git a/src/sync.js b/src/sync.js
--- a/src/sync.js
+++ b/src/sync.js
@@ -12,9 +12,21 @@ export class SyncQueue {
   async drain() {
-    while (this.pending.length) {
-      const job = this.pending[0];
-      try {
-        await this.send(job);
-        this.pending.shift();
-      } catch (error) {
-        continue;
-      }
+    while (this.pending.length) {
+      const job = this.pending[0];
+      let attempt = 0;
+      while (attempt < MAX_ATTEMPTS) {
+        try {
+          await this.send(job);
+          this.pending.shift();
+          break;
+        } catch (error) {
+          attempt += 1;
+          if (attempt >= MAX_ATTEMPTS) throw error;
+          await delay(backoff(attempt));
+        }
+      }
     }
   }
`;

const reelDiff = [
  "diff --git a/src/sync.js b/src/sync.js",
  "--- a/src/sync.js",
  "+++ b/src/sync.js",
  "@@ -1,6 +1,6 @@",
  ' import { backoff, delay } from "./queue/backoff.js";',
  " ",
  "-const MAX_ATTEMPTS = Infinity;",
  "+const MAX_ATTEMPTS = 5;",
  " ",
  " export class SyncQueue {",
  "   constructor(transport) {",
  "",
].join("\n");

function file(relativePath: string, kind: "file" | "directory", depth: number) {
  return {
    path: `${WORKSPACE}/${relativePath}`,
    kind,
    depth,
    workspacePath: WORKSPACE,
    relativePath,
    isWorkspaceRoot: false,
  };
}

const workspaceTree = [
  { ...file("", "directory", 0), path: WORKSPACE, isWorkspaceRoot: true },
  file("src", "directory", 1),
  file("src/queue", "directory", 2),
  file("src/queue/backoff.js", "file", 3),
  file("src/sync.js", "file", 2),
  file("src/sync.test.js", "file", 2),
  file("src/index.js", "file", 2),
  file("package.json", "file", 1),
  file("README.md", "file", 1),
];

if (fileColorSamples.length > 0) {
  workspaceTree.splice(
    1,
    workspaceTree.length - 1,
    ...fileColorSamples.map((path) => file(path, "file", 1)),
  );
}

if (parameters.get("edge") === "lazy-explorer") {
  workspaceTree.push(
    file("node_modules", "directory", 1),
    file("node_modules/example", "directory", 2),
    file("node_modules/example/index.js", "file", 3),
    file("target", "directory", 1),
    file("target/build.log", "file", 2),
  );
  const controls = document.createElement("nav");
  controls.setAttribute("aria-label", "Explorer capture controls");
  controls.style.cssText =
    "position:fixed;right:16px;bottom:36px;z-index:99999";
  const toggle = document.createElement("button");
  toggle.textContent = "Add fixture file";
  toggle.onclick = () => {
    const path = `${WORKSPACE}/src/fixture-refresh.txt`;
    const index = workspaceTree.findIndex((entry) => entry.path === path);
    if (index < 0)
      workspaceTree.push(file("src/fixture-refresh.txt", "file", 2));
    else workspaceTree.splice(index, 1);
    toggle.textContent = index < 0 ? "Delete fixture file" : "Add fixture file";
  };
  controls.append(toggle);
  document.body.append(controls);
}

// Design QA cases remain isolated to the development capture entry point.
if (parameters.get("edge") === "multiple-roots") {
  const otherRoot = "/Users/dev/Clients/aurora";
  workspaceTree.push(
    {
      ...file("", "directory", 0),
      path: otherRoot,
      workspacePath: otherRoot,
      isWorkspaceRoot: true,
    },
    {
      ...file("README.md", "file", 1),
      path: `${otherRoot}/README.md`,
      workspacePath: otherRoot,
    },
    file(
      "a-very-long-workspace-file-name-with-important-details.ts",
      "file",
      1,
    ),
  );
}

const terminalOutput = (
  isReelCapture
    ? [
        "$ npm test -- sync.test.js",
        "",
        "\u001b[32mPASS\u001b[0m  src/sync.test.js",
        "  \u001b[32m✓\u001b[0m stops after 5 attempts (128 ms)",
        "  \u001b[32m✓\u001b[0m backs off exponentially (12 ms)",
        "",
        "Tests:       \u001b[32m2 passed\u001b[0m, 2 total",
        "Time:        1.42 s",
        "",
        "$ ",
      ]
    : [
        "$ gyro doctor",
        "workspace store ready",
        "CLI attach socket ready",
        "approvals required",
        "",
        "$ npm test -- sync.test.js",
        "",
        "PASS  src/sync.test.js",
        "  ✓ stops after 5 attempts (128 ms)",
        "  ✓ backs off exponentially (12 ms)",
        "",
        "Tests:       2 passed, 2 total",
        "Time:        1.42 s",
        "",
        "$ git status --short",
        " M src/sync.js",
        "?? src/queue/backoff.js",
        "?? src/sync.test.js",
        "",
        "$ gyro approvals --pending",
        "1 pending approval",
        "  npm test -- sync.test.js   claude · main",
        "",
        "$ gyro sessions",
        "ses_1  Bound the sync queue retries      claude   31h",
        "ses_2  Fix flaky editor file tree        codex    35h",
        "ses_3  Audit provider argument contracts gemini   43h",
        "",
        "$ ",
      ]
).join("\r\n");

const governedOutput = [
  "Claude Code v2.1.159",
  "~/Projects/aurora · main",
  "",
  "> bound the retry loop in the sync queue",
  "",
  "● Reading src/sync.js",
  "● Editing src/sync.js",
  "● Running npm test -- sync.test.js",
  "",
  "  Gyro approval required",
  "  npm test -- sync.test.js",
  "  [a] approve   [r] reject   [d] diff",
  "",
  "● Edited src/sync.js          +24 -6",
  "● Edited src/sync.test.js     +31",
  "● Edited src/queue/backoff.js +18",
  "",
  "  2 passed in 1.42s",
  "",
  "> ",
].join("\r\n");

const terminalPanes = [
  {
    paneId: "pane_shell",
    title: "Shell",
    profileId: "shell",
    command: "zsh -l",
    output: terminalOutput,
    outputRevision: 1,
    status: "done",
    hasForegroundJob: false,
    exitCode: 0,
    workspacePath: WORKSPACE,
    workingDirectory: WORKSPACE,
    cols: 96,
    rows: 28,
  },
  {
    paneId: "pane_claude",
    title: "Claude Code",
    profileId: "claude",
    command: "claude",
    output: governedOutput,
    outputRevision: 1,
    status: "running",
    hasForegroundJob: true,
    exitCode: null,
    workspacePath: WORKSPACE,
    workingDirectory: WORKSPACE,
    cols: 96,
    rows: 28,
    governedSessionId: SESSION_ID,
    governedProviderId: "anthropic",
  },
];

// `GitBranchCatalog.branches` is a list of names — the picker renders each
// entry directly, so objects here crash the branch menu.
const recentBranchPreview = parameters.get("branches") === "recent";
const branchPreviewNow = Math.floor(Date.now() / 1000);
const branches = {
  available: true,
  current: "main",
  branches: recentBranchPreview
    ? [
        "main",
        "Heads/v0.1.1",
        "v0.1.0",
        "feature/search",
        "fix/retry",
        "release/v0.0.9",
        "backup/old-work",
      ]
    : ["main", "sync-retry-guard"],
  ...(recentBranchPreview
    ? {
        lastCommitAt: {
          main: branchPreviewNow - 86400 * 3,
          "Heads/v0.1.1": branchPreviewNow - 300,
          "v0.1.0": branchPreviewNow - 3600,
          "feature/search": branchPreviewNow - 7200,
          "fix/retry": branchPreviewNow - 86400,
          "release/v0.0.9": branchPreviewNow - 86400 * 14,
          "backup/old-work": branchPreviewNow - 86400 * 60,
        },
      }
    : {}),
  worktrees: [],
};

const preparation = {
  runId: "prep_1",
  workspacePath: WORKSPACE,
  phase: "ready",
  status: "ready",
  completedSteps: 4,
  totalSteps: 4,
  message: "Workspace ready",
  errors: [],
  files: workspaceTree,
  sourceControl,
  branches,
  tasks: [],
  tests: [],
  watcherMode: "event",
  generation: 1,
};

const responses: Record<string, unknown> = {
  cloud_connection_view: disconnectedCloudView,
  // Use the bundled provider catalog in this development-only fixture.
  list_provider_capability_support: [],
  load_config: config,
  git_status: sourceControl,
  // Staging commands answer with the status the app re-renders from, so the
  // harness keeps showing a populated panel instead of emptying it.
  git_stage: sourceControl,
  git_unstage: sourceControl,
  git_discard: sourceControl,
  git_diff: {
    status: "done",
    stdout: isReelCapture ? reelDiff : diff,
    stderr: "",
    exitCode: 0,
  },
  git_review_content: {
    original: syncSource.replace(
      "const MAX_ATTEMPTS = 5;",
      "const MAX_ATTEMPTS = Infinity;",
    ),
    modified: syncSource,
    ...(isReelCapture ? { unified: reelDiff } : {}),
  },
  git_fetch: {
    output: {
      stdout: "Capture fixture: remote status checked.",
      stderr: "",
      status: "done",
    },
    status: sourceControl,
  },
  git_branches: branches,
  list_workspace_tree: workspaceTree,
  watch_workspace: workspaceTree,
  search_workspace: [
    {
      path: "src/sync.js",
      lineNumber:
        syncSource
          .split("\n")
          .findIndex((line) => line.includes("async drain()")) + 1,
      line: "  async drain() {",
      ranges: [{ startColumn: 9, endColumn: 14 }],
    },
    {
      path: "src/queue/backoff.js",
      lineNumber: 3,
      line: "export function backoff(attempt) {",
      ranges: [{ startColumn: 17, endColumn: 24 }],
    },
  ],
  restore_terminal_panes: isReelCapture
    ? [terminalPanes[0]]
    : scene === "cli"
      ? terminalPanes
      : [],
  task_discover: [],
  test_discover: [],
  github_status: { available: false },
  get_provider_usage: {
    providerId: "anthropic",
    windows:
      parameters.get("edge") === "daily-pace"
        ? [
            {
              id: "weekly",
              label: "Weekly window",
              usedPercent: 45,
              resetsAt: new Date(
                Date.now() + 6 * 24 * 60 * 60 * 1000,
              ).toISOString(),
            },
          ]
        : [],
    fetchedAt: NOW,
  },
  get_notification_permission: "granted",
  get_project_capability_policy: {
    schema: "gyro.capability.v1",
    workspaceKey: "aurora",
    revision: 1,
    classes: {
      "workspace-inspect": "allow",
      "workspace-sensitive-read": "ask",
      "ide-reveal": "allow",
      "terminal-execute": "ask",
      "terminal-observe": "allow",
      "browser-inspect": "allow",
      "browser-navigate": "ask",
    },
    grants: [],
    updatedAt: NOW,
  },
  update_capability_ide_evidence: null,
  set_menu_bar_snapshot: null,
  set_menu_bar_visible: null,
  append_editor_event: null,
  lsp_start: {
    serverId: "none",
    languageId: "javascript",
    command: "",
    status: "stopped",
  },
  lsp_stop: null,
  lsp_request: null,
  check_browser_preview: { available: false },
  check_system_access: [],
};

const emptyArray = new Set([
  "artifact_library_list",
  "list_automations",
  "github_workflow_runs",
  "github_pull_requests",
]);

const emptyUsageTotals = {
  calls: 0,
  measuredCalls: 0,
  estimatedCalls: 0,
  inputTokens: 0,
  cachedInputTokens: 0,
  outputTokens: 0,
  totalTokens: 0,
  byOrigin: [],
};

const invoke: Invoke = (command, args) => {
  // Exercise chat's Save as workflow navigation without a native backend.
  // Unknown fixture mutations fail explicitly rather than returning malformed data.
  if (command.startsWith("workflow_")) {
    const action = args?.action;
    const root = session.workspaceIdentity.roots[0]!;
    const project = {
      sessionId: SESSION_ID,
      rootId: root.id,
      title: "aurora",
      path: WORKSPACE,
    };
    if (command === "workflow_run_request") {
      if (action === "projects") return [project];
      if (action === "project") return project;
      if (action === "jobs" || action === "runs") return [];
      if (action === "setup")
        return { rootId: root.id, roots: [root], providers: [], tasks: [] };
    }
    if (command === "workflow_definition_request" && action === "list")
      return { rootId: root.id, roots: [root], definitions: [] };
    if (command === "workflow_extraction_request") {
      if (action === "list") return [];
      if (action === "turns")
        return chatEvents
          .filter((event) => event.kind === "user-message")
          .map((event) => ({
            turnId: event.turnId,
            eventId: event.id,
            request: event.message,
            status: "completed",
            hasAnswer: true,
          }));
    }
    return Promise.reject(
      new Error("Workflow changes are unavailable in this chat preview."),
    );
  }
  if (command === "search_workspace") {
    const request = args?.request as { query: string };
    let pattern: RegExp;
    try {
      pattern = new RegExp(request.query, "g");
    } catch {
      return [];
    }
    const results = responses.search_workspace as Array<{
      path: string;
      lineNumber: number;
      line: string;
    }>;
    return results.flatMap((result) => {
      const ranges = [...result.line.matchAll(pattern)]
        .filter((match) => match[0].length > 0)
        .map((match) => ({
          startColumn: match.index + 1,
          endColumn: match.index + match[0].length + 1,
        }));
      return ranges.length ? [{ ...result, ranges }] : [];
    });
  }
  if (command === "create_terminal_pane") {
    const request = args?.request as {
      paneId: string;
      title?: string;
      workspacePath?: string;
    };
    const pane = {
      ...terminalPanes[0]!,
      paneId: request.paneId,
      title: request.title ?? "Shell",
      workspacePath: request.workspacePath ?? WORKSPACE,
    };
    terminalPanes.push(pane);
    return pane;
  }
  // Deterministic folder choice for exercising project editing in browser QA.
  if (command === "plugin:dialog|open") return "/Users/dev/Projects/components";
  if (command === "timing_diagnostics_enabled") return false;
  if (command === "watch_workspace_update") {
    return args?.knownGeneration === 1
      ? null
      : { generation: 1, files: invoke("watch_workspace", args) };
  }
  if (command === "prepare_workspace") {
    const request = args?.request as
      { runId?: string; workspacePath?: string } | undefined;
    return {
      ...preparation,
      // App accepts progress only for the preparation request it issued.
      runId: request?.runId ?? preparation.runId,
      workspacePath: request?.workspacePath ?? preparation.workspacePath,
      files:
        parameters.get("edge") === "lazy-explorer"
          ? workspaceTree.filter(
              (entry) => entry.isWorkspaceRoot || entry.depth === 1,
            )
          : preparation.files,
    };
  }
  if (parameters.get("edge") === "lazy-explorer") {
    const rootFiles = workspaceTree.filter(
      (entry) => entry.isWorkspaceRoot || entry.depth === 1,
    );
    if (command === "watch_workspace") return rootFiles;
  }
  if (command === "list_workspace_tree" && args?.depth === 1) {
    const directory = String(args.workspacePath);
    return workspaceTree
      .filter(
        (entry) =>
          !entry.isWorkspaceRoot &&
          entry.path.slice(0, entry.path.lastIndexOf("/")) === directory,
      )
      .map((entry) => ({
        path: entry.path.slice(directory.length + 1),
        kind: entry.kind,
        depth: 1,
      }));
  }
  if (
    parameters.get("edge") === "multiple-roots" &&
    ["watch_workspace", "list_workspace_tree"].includes(command)
  ) {
    return workspaceTree.filter(
      (entry) =>
        entry.workspacePath === String(args?.workspacePath ?? WORKSPACE),
    );
  }
  if (command === "plugin:event|listen") {
    const id = Number(args?.handler);
    captureListeners.set(id, String(args?.event));
    return id;
  }
  if (command === "plugin:event|unlisten") {
    captureListeners.delete(Number(args?.eventId));
    return null;
  }
  if (command === "plugin:event|emit") {
    for (const [id, event] of captureListeners) {
      if (event === args?.event)
        callbacks.get(id)?.({ event, id, payload: args?.payload });
    }
    return null;
  }
  if (command.startsWith("plugin:event|")) return 0;
  if (command === "warm_desktop_shell") {
    return {
      ready: true,
      sessionCount: sessions.length,
      providerCount: config.modelProviders.length,
      sessionPoolWarmed: 1,
      automationPoolWarmed: 1,
      elapsedMs: 0,
      integrity: "ok",
    };
  }
  if (command === "get_usage_safety_snapshot") {
    return { pause: { active: false, scope: "all" }, budgets: [] };
  }
  if (command === "list_sessions") {
    return sessions;
  }
  if (command === "delete_session") {
    const sessionId = String(args?.sessionId ?? "");
    const hadSession = sessions.some((item) => item.id === sessionId);
    sessions = sessions.filter((item) => item.id !== sessionId);
    captureEventsBySessionId.delete(sessionId);
    return hadSession;
  }
  if (command === "get_session_usage_totals") {
    return emptyUsageTotals;
  }
  if (command === "check_cli_updates_command") {
    return { offers: [] };
  }
  if (
    command === "resolve_provider_approval" &&
    parameters.get("edge") === "inline-approval"
  ) {
    const request = args?.request as { approvalId: string; decision: string };
    const event = sessionEvent("system-event", "Approval resolved", {
      kind: "provider-tool-approval",
      approvalId: request.approvalId,
      status: request.decision === "reject" ? "rejected" : "approved",
    });
    captureEventsBySessionId.set(SESSION_ID, [
      ...(captureEventsBySessionId.get(SESSION_ID) ?? []),
      event,
    ]);
    for (const [id, name] of captureListeners) {
      if (name === "gyro://provider-capability-event")
        callbacks.get(id)?.({ event: name, id, payload: event });
    }
    return event;
  }
  if (command === "read_session_events") {
    const sessionId = String(args?.sessionId ?? SESSION_ID);
    return {
      events: captureEventsBySessionId.get(sessionId) ?? [],
      contextEvents: [],
      hasMoreBefore: false,
    };
  }
  if (command === "create_desktop_session") {
    captureSessionSequence += 1;
    const created = {
      ...session,
      id: `ses_capture_send_${captureSessionSequence}`,
      title: String(args?.title ?? "New chat"),
      workspacePath: String(args?.workspacePath ?? WORKSPACE),
      providerId: String(args?.providerId ?? session.providerId),
      providerLabel: String(args?.providerLabel ?? session.providerLabel),
      modelId: String(args?.modelId ?? session.modelId),
      modelLabel: String(args?.modelLabel ?? session.modelLabel),
      reasoningEffort: String(
        args?.reasoningEffort ?? session.reasoningEffort ?? "high",
      ),
      createdAt: at(0, captureSessionSequence),
      updatedAt: at(0, captureSessionSequence),
      eventsPath: `${String(args?.workspacePath ?? WORKSPACE)}/.gyro/events.jsonl`,
    };
    // `refreshSessions()` runs immediately after creation in the real app.
    // Keep its capture response consistent with the just-created session.
    sessions = [created, ...sessions];
    captureEventsBySessionId.set(created.id, []);
    return created;
  }
  if (command === "append_chat_context_event") {
    const request = args ?? {};
    const sessionId = String(request.sessionId ?? SESSION_ID);
    const payload =
      (request.payload as Record<string, unknown> | undefined) ?? {};
    const event = captureSessionEvent(
      sessionId,
      String(payload.turnId ?? "turn_capture"),
      String(request.eventKind ?? "chat-mode-changed"),
      String(request.message ?? "Normal mode enabled"),
      payload,
    );
    captureEventsBySessionId.set(sessionId, [
      ...(captureEventsBySessionId.get(sessionId) ?? []),
      event,
    ]);
    return event;
  }
  if (command === "append_user_message") {
    const request = args ?? {};
    const sessionId = String(request.sessionId ?? SESSION_ID);
    const event = captureSessionEvent(
      sessionId,
      String(request.turnId ?? "turn_capture"),
      "user-message",
      String(request.message ?? "Capture message"),
    );
    captureEventsBySessionId.set(sessionId, [
      ...(captureEventsBySessionId.get(sessionId) ?? []),
      event,
    ]);
    return event;
  }
  if (command === "set_session_model") {
    const sessionId = String(args?.sessionId ?? "");
    const current = sessions.find((item) => item.id === sessionId);
    if (!current) {
      throw new Error("capture session not found");
    }
    const updated = {
      ...current,
      providerId: String(args?.providerId ?? current.providerId),
      providerLabel: String(args?.providerLabel ?? current.providerLabel),
      modelId: String(args?.modelId ?? current.modelId),
      modelLabel: String(args?.modelLabel ?? current.modelLabel),
      reasoningEffort: String(
        args?.reasoningEffort ?? current.reasoningEffort ?? "high",
      ),
      updatedAt: at(0, sequence),
    };
    sessions = sessions.map((item) => (item.id === sessionId ? updated : item));
    return updated;
  }
  if (command === "summarize_file_changes") {
    if (isReelCapture) {
      return [
        {
          path: "src/sync.js",
          contentHash: "capture-reel-sync-limit-5",
          summary: "Stops retrying after five attempts.",
          source: "intent",
        },
      ];
    }
    return [];
  }
  if (command === "run_provider_chat") {
    const request =
      (args?.request as Record<string, unknown> | undefined) ?? {};
    const sessionId = String(request.sessionId ?? SESSION_ID);
    const turnId = String(request.turnId ?? "turn_capture");
    const providerLabel = String(request.providerLabel ?? "Claude Code");
    const modelLabel = String(request.modelLabel ?? "Claude Opus 5");
    const responseSession = sessions.find((item) => item.id === sessionId);
    if (isReelCapture) {
      reelRequestCompleted = false;
      return new Promise((resolve) => {
        completeReelRequest = () => {
          // A real composer creates its optimistic running event at the
          // current clock time. Completion must be newer than that event or
          // the UI correctly ignores the fixture's older timing metadata.
          const completedAt = Date.now();
          const activityEvent = captureSessionEvent(
            sessionId,
            turnId,
            "system-event",
            "Edited src/sync.js",
            {
              kind: "provider-activity",
              activityKind: "file",
              activityId: "reel-sync-limit",
              status: "done",
              label: "Edited src/sync.js",
              detail: "src/sync.js",
              path: "src/sync.js",
              additions: 1,
              deletions: 1,
            },
          );
          // Review intentionally reads the turn's recorded mutation receipt,
          // not today's working-tree diff. Give this staged run the same
          // historical patch that its current editor content represents.
          const mutationEvent = captureSessionEvent(
            sessionId,
            turnId,
            "system-event",
            "Applied the retry limit",
            {
              schema: "gyro.mutation.v1",
              proposalId: "reel-sync-limit",
              status: "applied",
              fileChanges: [
                {
                  path: "src/sync.js",
                  additions: 1,
                  deletions: 1,
                  patch: reelDiff,
                },
              ],
            },
          );
          const statusEvent = captureSessionEvent(
            sessionId,
            turnId,
            "system-event",
            `${providerLabel} finished`,
            {
              kind: "provider-status",
              status: "done",
              providerId: request.providerId ?? "anthropic",
              providerLabel,
              modelLabel,
              startedAt: new Date(completedAt - 38_000).toISOString(),
              completedAt: new Date(completedAt).toISOString(),
              durationMs: 38_000,
            },
          );
          const assistantEvent = captureSessionEvent(
            sessionId,
            turnId,
            "assistant-message",
            "Added a **5-attempt limit** with exponential backoff. Both tests pass.\n\nReady for your review.",
          );
          captureEventsBySessionId.set(sessionId, [
            ...(captureEventsBySessionId.get(sessionId) ?? []),
            activityEvent,
            mutationEvent,
            statusEvent,
            assistantEvent,
          ]);
          resolve({
            activityEvents: [activityEvent, mutationEvent],
            statusEvent,
            assistantEvent,
            session: responseSession ?? null,
          });
        };
      });
    }
    // A run that never finishes: a partial reply, one finished search and one
    // command still running. The promise is left pending on purpose.
    if (isStreamingEdge) {
      const emit = (
        kind: string,
        message: string,
        payload: Record<string, unknown> = {},
      ) => {
        const event = captureSessionEvent(
          sessionId,
          turnId,
          kind,
          message,
          payload,
        );
        captureEventsBySessionId.set(sessionId, [
          ...(captureEventsBySessionId.get(sessionId) ?? []),
          event,
        ]);
        for (const [id, name] of captureListeners) {
          if (name === "gyro://provider-capability-event")
            callbacks.get(id)?.({ event: name, id, payload: event });
        }
      };
      window.setTimeout(() => {
        emit(
          "assistant-message",
          "`drain()` loops on failure with no ceiling, so a 503 spins forever. I'll cap it at 5 attempts with exponential backoff and surface the last error instead of swallowing it.",
        );
        emit("system-event", "Searched for retry", {
          kind: "provider-activity",
          activityKind: "search",
          activityId: "capture-streaming-search",
          label: "Searched for retry",
          detail: "sync.js, queue/*.js",
          status: "done",
        });
        emit("system-event", "npm test -- sync.test.js", {
          kind: "provider-activity",
          activityKind: "command",
          activityId: "capture-streaming-command",
          label: "npm test -- sync.test.js",
          status: "running",
        });
      }, 50);
      return new Promise(() => {});
    }
    // Manual steps make streaming placement and the completed review card
    // reproducible without a provider, a real edit, or timing-dependent waits.
    if (parameters.get("edge") === "live-file-changes") {
      return new Promise((resolve) => {
        const activityEvents: ReturnType<typeof captureSessionEvent>[] = [];
        const changes = [
          { path: "src/sync.js", additions: 24, deletions: 6 },
          { path: "src/sync.test.js", additions: 31, deletions: 0 },
          { path: "src/queue/backoff.js", additions: 18, deletions: 0 },
          { path: "src/sync.js", additions: 30, deletions: 7 },
        ];
        let step = 0;
        const controls = document.createElement("nav");
        controls.setAttribute("aria-label", "File change capture controls");
        controls.style.cssText =
          "position:fixed;top:8px;right:8px;z-index:99999;display:flex;gap:8px;background:#fff;padding:8px;border:1px solid #ddd;border-radius:8px";
        const next = document.createElement("button");
        next.textContent = "Report next file change";
        next.onclick = () => {
          const file = changes[step++];
          if (!file) return;
          const event = captureSessionEvent(
            sessionId,
            turnId,
            "system-event",
            `Edited ${file.path}`,
            {
              kind: "provider-activity",
              activityKind: "file",
              activityId: `edit-${step}`,
              status: "done",
              label: `Edited ${file.path}`,
              detail: file.path,
              ...file,
            },
          );
          activityEvents.push(event);
          captureEventsBySessionId.set(sessionId, [
            ...(captureEventsBySessionId.get(sessionId) ?? []),
            event,
          ]);
          for (const [id, name] of captureListeners) {
            if (name === "gyro://provider-capability-event")
              callbacks.get(id)?.({ event: name, id, payload: event });
          }
          next.disabled = step === changes.length;
        };
        const finish = document.createElement("button");
        finish.textContent = "Finish capture run";
        finish.onclick = () => {
          const statusEvent = captureSessionEvent(
            sessionId,
            turnId,
            "system-event",
            `${providerLabel} finished`,
            {
              kind: "provider-status",
              status: "completed",
              providerId: request.providerId ?? "anthropic",
              providerLabel,
              modelLabel,
            },
          );
          const assistantEvent = captureSessionEvent(
            sessionId,
            turnId,
            "assistant-message",
            "Updated the retry logic and its tests. This was a local capture fixture; no files were changed.",
          );
          captureEventsBySessionId.set(sessionId, [
            ...(captureEventsBySessionId.get(sessionId) ?? []),
            statusEvent,
            assistantEvent,
          ]);
          controls.remove();
          resolve({
            activityEvents,
            statusEvent,
            assistantEvent,
            session: responseSession ?? null,
          });
        };
        controls.append(next, finish);
        document.body.append(controls);
      });
    }
    const activityEvent = captureSessionEvent(
      sessionId,
      turnId,
      "system-event",
      "Reviewed the requested workspace context",
      {
        kind: "provider-activity",
        activityKind: "search",
        label: "Reviewed the requested workspace context",
        detail: "Capture fixture only; no provider is contacted.",
        status: "done",
      },
    );
    const statusEvent = captureSessionEvent(
      sessionId,
      turnId,
      "system-event",
      `${providerLabel} finished`,
      {
        kind: "provider-status",
        status: "completed",
        providerId: String(request.providerId ?? "anthropic"),
        providerLabel,
        modelLabel,
        startedAt: at(0),
        completedAt: at(0, 1),
        durationMs: 1,
      },
    );
    const assistantEvent = captureSessionEvent(
      sessionId,
      turnId,
      "assistant-message",
      "Capture response: I reviewed the requested workspace context. This is a local fixture response; no provider was contacted.",
    );
    captureEventsBySessionId.set(sessionId, [
      ...(captureEventsBySessionId.get(sessionId) ?? []),
      activityEvent,
      statusEvent,
      assistantEvent,
    ]);
    return {
      activityEvents: [activityEvent],
      assistantEvent,
      session: responseSession ?? null,
      statusEvent,
    };
  }
  if (scene === "providers" && command === "get_provider_usage") {
    const providerId = String(args?.providerId ?? "openai");
    const edge = parameters.get("edge");
    return {
      providerId,
      windows:
        edge === "unavailable"
          ? []
          : [
              {
                id: "five-hour",
                label: "5-hour window",
                usedPercent:
                  edge === "reset-only"
                    ? undefined
                    : providerId === "openai"
                      ? 32
                      : 76,
                resetsAt: new Date(
                  Date.now() + (providerId === "openai" ? 130 : 47) * 60_000,
                ).toISOString(),
              },
              ...(edge === "weekly"
                ? [
                    {
                      id: "weekly",
                      label: "Weekly window",
                      usedPercent: 98,
                      resetsAt: new Date(Date.now() + 86_400_000).toISOString(),
                    },
                  ]
                : []),
            ],
      fetchedAt: new Date().toISOString(),
    };
  }
  if (command === "provider_api_key_status") {
    return { configured: false };
  }
  if (command === "get_provider_usage_ledger") {
    const providerId = String(args?.providerId ?? "anthropic");
    return {
      providerId,
      fiveHour: emptyUsageTotals,
      day: emptyUsageTotals,
      week: emptyUsageTotals,
      month: emptyUsageTotals,
      metered: false,
      dailyReferenceTokens: 200_000,
    };
  }
  if (command === "discover_ollama_models_command") {
    return {
      baseUrl: String(args?.baseUrl ?? "http://localhost:11434/api"),
      models: isOllamaEmptyScene
        ? []
        : [
            {
              id: "qwen3-coder:30b",
              displayName: "Qwen3 Coder 30B",
              description: "Local coding model through Ollama.",
              contextWindowTokens: undefined,
              supportsTools: true,
            },
          ],
    };
  }
  if (command === "check_provider_health") {
    const providerId = String(
      (args?.request as { providerId?: string } | undefined)?.providerId ?? "",
    );
    if (providerId === "ollama" && isOllamaEmptyScene) {
      return {
        providerId,
        output:
          "Ollama is running, but no models are installed. Run `ollama pull <model>` and refresh Gyro.",
        runtimeStatus: "no-models",
        authOwner: "provider-sdk",
        authCommand: null,
        loginCommand: null,
        accountLabel: null,
        subscriptionLabel: null,
        providerMode: "local Ollama runtime",
        secretStorage:
          "No credentials; Ollama is contacted only over loopback.",
        privacyNote:
          "Gyro sends prompts only to the configured loopback Ollama runtime.",
        diagnosticsOptIn: false,
      };
    }
    return {
      providerId,
      output: `${providerId || "Provider"} capture fixture is ready.`,
      runtimeStatus: "ready",
      authOwner: providerId === "ollama" ? "provider-sdk" : "provider-cli",
      authCommand: null,
      loginCommand: null,
      accountLabel: null,
      subscriptionLabel: null,
      providerMode: providerId === "ollama" ? "local Ollama runtime" : null,
      secretStorage:
        providerId === "ollama"
          ? "No credentials; Ollama is contacted only over loopback."
          : "Provider CLI, OS Keychain, or provider-owned files.",
      privacyNote: "Capture fixture only; no provider is contacted.",
      diagnosticsOptIn: false,
    };
  }
  // Every fixture root exists; without an answer root health reads `null`
  // and the whole app falls to its error boundary.
  if (command === "inspect_workspace_folders") {
    const paths = Array.isArray(args?.paths) ? args.paths : [];
    return paths.map((path) => ({
      path: String(path),
      canonicalPath: String(path),
      status: "ok",
    }));
  }
  if (command in responses) return responses[command];
  if (emptyArray.has(command)) return [];
  if (command === "read_terminal_output") {
    return (
      terminalPanes.find((pane) => pane.paneId === args?.paneId) ??
      terminalPanes[0]
    );
  }
  if (
    command === "read_workspace_file_full" ||
    command === "read_workspace_file"
  ) {
    return {
      path: String(args?.path ?? `${WORKSPACE}/src/sync.js`),
      content: syncSource,
      truncated: false,
      sizeBytes: syncSource.length,
      contentHash: "capture",
    };
  }
  if (command === "stat_workspace_file") {
    return {
      path: String(args?.path ?? `${WORKSPACE}/src/sync.js`),
      kind: "file",
      sizeBytes: syncSource.length,
      contentHash: "capture",
    };
  }
  missing.add(command);
  console.info(`[capture] unstubbed command: ${command}`, args);
  return null;
};

/** The capture script reads this to report commands that still need fixtures. */
const missing = new Set<string>();
(window as unknown as { __captureMissing: () => string[] }).__captureMissing =
  () => [...missing];

const callbacks = new Map<number, (payload: unknown) => void>();
const captureListeners = new Map<number, string>();
let callbackId = 0;

Object.defineProperty(window, "__TAURI_INTERNALS__", {
  value: {
    invoke: (command: string, args?: Record<string, unknown>) =>
      new Promise((resolve, reject) => {
        window.setTimeout(() => {
          try {
            resolve(invoke(command, args));
          } catch (error) {
            reject(error);
          }
        }, 0);
      }),
    transformCallback(callback: (payload: unknown) => void) {
      callbackId += 1;
      callbacks.set(callbackId, callback);
      return callbackId;
    },
    unregisterCallback(id: number) {
      callbacks.delete(id);
    },
    convertFileSrc: (path: string) => path,
    metadata: { currentWindow: { label: "main" } },
  },
  configurable: true,
});

// Tauri v2 keeps event-listener cleanup on a separate global. The normal
// internals object above handles command callbacks; this companion prevents
// React effect cleanup from throwing in the browser-only capture harness.
Object.defineProperty(window, "__TAURI_EVENT_PLUGIN_INTERNALS__", {
  value: {
    unregisterListener(_event: string, id: number) {
      captureListeners.delete(id);
      callbacks.delete(id);
    },
  },
  configurable: true,
});

document.documentElement.dataset.captureScene = scene;
/*
 * The harness owns the theme so a scene is reproducible no matter what the
 * profile carries. Dark is the default because most scenes are shot dark; the
 * light hero passes ?theme=light.
 */
localStorage.setItem("gyro.theme", theme);
// A repeatable starting point for the chat/panel layout comparison. This entry
// point is development-only and its browser profile contains fixture data.
if (scene === "companion-layout") {
  localStorage.setItem(
    "gyro.workbench-state",
    JSON.stringify({
      preferences: {
        ...capturePreferences,
        ...(parameters.get("edge") === "multiple-roots"
          ? { workspaceFolders: { [WORKSPACE]: ["/Users/dev/Clients/aurora"] } }
          : {}),
      },
      ...(parameters.get("edge") === "pending-review"
        ? {
            diffReview: {
              files: [
                {
                  path: "src/sync.js",
                  additions: 1,
                  deletions: 1,
                  source: "agent-generated",
                  state: "pending",
                  comments: 0,
                  lines: [
                    {
                      kind: "removed",
                      content: "const MAX_ATTEMPTS = Infinity;",
                      number: 3,
                    },
                    {
                      kind: "added",
                      content: "const MAX_ATTEMPTS = 5;",
                      number: 3,
                    },
                  ],
                },
              ],
              selectedPath: "src/sync.js",
              approvalState: "pending",
              commitMessage: "",
              collapsedDirectories: [],
              lastAction: "Fixture edit awaiting approval",
            },
          }
        : {}),
      lastSessionsLayout: "thread",
      isToolPanelOpen: false,
    }),
  );
}

// Start the approval preview on its seeded conversation instead of a saved draft.
if (
  parameters.get("edge") === "inline-approval" ||
  isReelCapture ||
  isStreamingEdge ||
  isCodeBlockEdge ||
  isSplitEdge
) {
  const paneId = `session:${SESSION_ID}`;
  localStorage.setItem(
    "gyro.chat-grid-layouts-v1",
    JSON.stringify({
      activeProjectKey: WORKSPACE,
      layouts: {
        [WORKSPACE]: {
          projectKey: WORKSPACE,
          focusedPaneId: paneId,
          ...(isStackedEdge ? { arrangement: "rows", splitDirection: "vertical" } : {}),
          ...(isThreeEdge ? { arrangement: "columns", splitDirection: "horizontal" } : {}),
          slots: [
            {
              paneId,
              kind: "session",
              sessionId: SESSION_ID,
              workspacePath: WORKSPACE,
            },
            isSplitEdge
              ? {
                  paneId: `session:${SPLIT_SESSION_ID}`,
                  kind: "session",
                  sessionId: SPLIT_SESSION_ID,
                  workspacePath: WORKSPACE,
                }
              : null,
            isThreeEdge ? {
              paneId: "session:ses_capture_3",
              kind: "session",
              sessionId: "ses_capture_3",
              workspacePath: WORKSPACE,
            } : null,
            null,
          ],
        },
      },
    }),
  );
}

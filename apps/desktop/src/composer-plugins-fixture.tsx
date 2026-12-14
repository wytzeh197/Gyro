// The same settings and composer as Gyro, with fixture-only workspace actions.
import { useLayoutEffect, useReducer, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  ChatSurface,
  PluginProvider,
  PluginSettings,
  createInitialWorkbenchState,
  workbenchReducer,
  providersForConfig,
  type GyroConfig,
  type SessionEvent,
  type SessionGoal,
} from "@gyro-dev/ui";
import { Blocks, Columns2 } from "@gyro-dev/ui/icons";
import "@gyro-dev/ui/styles.css";
import "./composer-plugins-fixture.css";

const path = "/fixture/Gyro";
const empty: GyroConfig = {
  commandProfiles: [],
  modelProviders: [],
  telemetryEnabled: false,
  requireCommandApproval: false,
  requireFileEditApproval: false,
};
const config: GyroConfig = {
  ...empty,
  selectedProviderId: "openai",
  modelProviders: providersForConfig(empty).map((provider) => ({
    ...provider,
    enabled: provider.id === "openai",
    authStatus: provider.id === "openai" ? "connected" : provider.authStatus,
  })),
};
const stamp = new Date(Date.now() - 46000).toISOString();
const sampleGoal: SessionGoal = {
  text: "Keep browser controls visible in split view",
  status: "active",
  createdAt: stamp,
  updatedAt: stamp,
  run: { id: "preview", status: "running", startedAt: stamp },
};
function event(
  id: string,
  kind: SessionEvent["kind"],
  message: string,
  payload = {},
): SessionEvent {
  return {
    id,
    kind,
    message,
    payload,
    sessionId: "preview",
    turnId: "turn",
    createdAt: stamp,
  };
}
const events = [
  event("request", "user-message", "Fix the browser toolbar in split view."),
  event("edits", "system-event", "Updated the toolbar and layout tests", {
    schema: "gyro.mutation.v1",
    kind: "mutation-approval",
    proposalId: "preview-edits",
    status: "applied",
    timelineSequence: 1,
    fileChanges: [
      "src/browser.tsx",
      "src/browser.css",
      "tests/browser-layout.test.ts",
    ].map((path, i) => ({
      path,
      additions: 8 + i,
      deletions: 2,
      patch:
        "--- a/" + path + "\n+++ b/" + path + "\n@@ -1 +1 @@\n-old\n+updated",
    })),
  }),
];
const sampleQueue = [
  "Check the layout at 420px, too.",
  "Run the browser tests.",
].map((message, i) => ({
  id: "queue-" + i,
  message,
  attachmentCount: 0,
  hasFailed: false,
  isDispatching: false,
}));
const query = new URLSearchParams(location.search);
function Preview() {
  const [theme, setTheme] = useState(
    query.get("theme") === "light" ? "light" : "dark",
  );
  const [narrow, setNarrow] = useState(query.has("narrow"));
  const [working, setWorking] = useState(query.has("working"));
  const [enabled, setEnabled] = useState(!query.has("baseline"));
  const [settings, setSettings] = useState(query.has("settings"));
  const [result, setResult] = useState("");
  const [state, dispatch] = useReducer(workbenchReducer, undefined, () =>
    createInitialWorkbenchState({
      preferences: {
        ...createInitialWorkbenchState().preferences,
        plugins: {
          installed: ["browser", "memory", "review", "files"],
          disabled: [],
          pins: { [path]: ["browser", "memory", "review", "files"] },
        },
      },
    }),
  );
  const save = (plugins: typeof state.preferences.plugins) =>
    dispatch({ type: "set-settings-preferences", patch: { plugins } });
  const [draft, setDraft] = useState("");
  const [queue, setQueue] = useState(sampleQueue);
  const [goal, setGoal] = useState<SessionGoal | undefined>(sampleGoal);
  const [running, setRunning] = useState(true);
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  function switchChat(busy: boolean) {
    setSettings(false);
    setResult("");
    setWorking(busy);
    setGoal(sampleGoal);
    setQueue(sampleQueue);
    setRunning(true);
    setDraft("");
  }
  return (
    <main className="pp-preview" data-theme={theme}>
      <nav aria-label="Preview controls">
        <div className="pp-title">
          <span
            className="gyro-brand-logo gyro-brand-mark"
            aria-hidden="true"
          />
          Composer plugins
        </div>
        <div className="pp-switch">
          <button
            aria-pressed={!working && !settings}
            onClick={() => switchChat(false)}
          >
            New chat
          </button>
          <button
            aria-pressed={working && !settings}
            onClick={() => switchChat(true)}
          >
            Working
          </button>
          <button aria-pressed={settings} onClick={() => setSettings(true)}>
            Settings
          </button>
        </div>
        <div className="pp-tools">
          <button
            aria-pressed={enabled}
            onClick={() => {
              setSettings(false);
              setEnabled(!enabled);
            }}
            title="Compare with the current composer"
          >
            <Blocks size={15} />
            {enabled ? "Plugins on" : "Plugins off"}
          </button>
          <button
            className="pp-icon"
            aria-label="Narrow pane"
            title="Narrow pane"
            aria-pressed={narrow}
            onClick={() => setNarrow(!narrow)}
          >
            <Columns2 size={16} />
          </button>
          <button
            className="pp-icon"
            aria-label="Switch theme"
            title="Switch theme"
            onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <circle
                cx="8"
                cy="8"
                r="6.4"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
              />
              <path d="M8 2a6 6 0 0 0 0 12Z" fill="currentColor" />
            </svg>
          </button>
        </div>
      </nav>
      {settings ? (
        <div className="gyro-settings-surface is-minimal-settings">
          <section
            className="gyro-settings-content"
            data-settings-page="plugins"
          >
            <PluginSettings
              preferences={state.preferences.plugins}
              path={path}
              contributions={state.ide.contributions}
              onChange={save}
              onRegister={(contribution) =>
                dispatch({ type: "ide-register-contribution", contribution })
              }
              onToggle={(id, enabled) =>
                dispatch({ type: "ide-set-contribution-enabled", id, enabled })
              }
              onRemove={(id) =>
                dispatch({ type: "ide-remove-contribution", id })
              }
            />
          </section>
        </div>
      ) : (
        <div className="pp-stage" data-narrow={narrow}>
          <PluginProvider
            value={
              enabled
                ? {
                    preferences: state.preferences.plugins,
                    contributions: state.ide.contributions,
                    activePath: path,
                    save,
                    manage: () => setSettings(true),
                    openView: (view) => setResult("Workspace view · " + view),
                  }
                : null
            }
          >
            <ChatSurface
              key={working ? "working" : "new"}
              onComposerAction={() => {}}
              onOpenCompanionTab={(tab) => setResult("Chat tab · " + tab)}
              config={config}
              events={working ? events : []}
              draft={draft}
              onDraftChange={setDraft}
              paneKey="preview"
              workspacePath="/fixture/Gyro"
              branchName="v0.2.4"
              sessionTitle="Browser toolbar"
              branchCatalog={{
                available: true,
                current: "v0.2.4",
                branches: ["v0.2.4", "v0.2.3", "main"],
              }}
              sessionModel={{
                providerId: "openai",
                modelId: "gpt-6-astra",
                reasoningEffort: "high",
              }}
              sessionGoal={working ? goal : undefined}
              isGoalModeActive={working && Boolean(goal)}
              isComposerSending={working && running}
              queuedMessages={working ? queue : []}
              onRemoveQueuedMessage={(id) =>
                setQueue((current) => current.filter((item) => item.id !== id))
              }
              onEditQueuedMessage={(id) =>
                setDraft(queue.find((item) => item.id === id)?.message || "")
              }
              onGoalAction={(action) => {
                if (action === "clear" || action === "complete")
                  setGoal(undefined);
                if (action === "pause" || action === "resume") {
                  setRunning(action === "resume");
                  setGoal({
                    ...sampleGoal,
                    run: {
                      ...sampleGoal.run!,
                      status: action === "resume" ? "running" : "paused",
                    },
                  });
                }
              }}
              onSend={() => {
                if (!working) {
                  switchChat(true);
                  return;
                }
                if (draft.trim()) {
                  setQueue((current) => [
                    ...current,
                    {
                      id: crypto.randomUUID(),
                      message: draft,
                      attachmentCount: 0,
                      hasFailed: false,
                      isDispatching: false,
                    },
                  ]);
                  setDraft("");
                }
              }}
              onStopChat={() => setRunning(false)}
              shellReady
            />
          </PluginProvider>
        </div>
      )}
      <footer>
        Sample workspace <span>·</span>{" "}
        {settings
          ? "Changes apply to this preview."
          : result ||
            (enabled ? "Change pins in + → Plugins." : "Original composer")}
      </footer>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<Preview />);

// Local design preview. All plugin results and chat activity are sample data.
import { useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  ChatSurface,
  ComposerPlugins,
  providersForConfig,
  type GyroConfig,
  type SessionEvent,
  type SessionGoal,
} from "@gyro-dev/ui";
import {
  Blocks,
  GitPullRequest,
  Globe2,
  Gem,
  Palette,
  ListChecks,
  Pin,
  ChevronLeft,
  X,
  Plus,
  Columns2,
} from "@gyro-dev/ui/icons";
import "@gyro-dev/ui/styles.css";
import "./composer-plugins-fixture.css";

function Vilto({ size = 16 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="11 15 78 74"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M14 24H36L45.5 47.5L34 74Z M63 24H86V32H82V40H56Z M54 44H77V52H73V60H47Z M45 64H68V72H64V80H38Z" />
    </svg>
  );
}
const catalog = [
  {
    id: "vilto",
    icon: Vilto,
    name: "Vilto",
    summary: "~12.4k tokens trimmed",
    caption: "Local estimate from 18 tool calls",
    action: "Add usage summary",
    detail:
      "Vilto trimmed an estimated 12,400 tokens from 18 tool calls. The estimate excludes model and cache effects.",
  },
  {
    id: "github",
    icon: GitPullRequest,
    name: "GitHub",
    summary: "PR #184 · Browser preview",
    caption: "2 checks passed · 1 failed",
    action: "Add failing check",
    detail:
      "PR #184 · Browser preview\nThe split pane test failed. At 420px, the preview toolbar overflows by 12px.",
  },
  {
    id: "browser",
    icon: Globe2,
    name: "Browser",
    summary: "localhost:5173/preview",
    caption: "Split view · 420 × 780",
    action: "Add browser context",
    detail:
      "Browser · localhost:5173/preview\nAt 420 × 780 the refresh button falls outside the preview toolbar.",
  },
  {
    id: "obsidian",
    icon: Gem,
    name: "Obsidian",
    summary: "Gyro · Design notes",
    caption: "JARVIS / Projects / Gyro",
    action: "Add design note",
    detail:
      "Gyro design note · Keep the preview controls on one line. Move secondary actions into an overflow menu in split view.",
  },
  {
    id: "figma",
    icon: Palette,
    name: "Figma",
    summary: "Browser toolbar · Compact",
    caption: "Gyro / Browser / Compact",
    action: "Add selected frame",
    detail:
      "Figma · Compact browser toolbar\nUse a 32px toolbar with 8px side insets. Keep back, forward and reload visible.",
  },
  {
    id: "tests",
    icon: ListChecks,
    name: "Tests",
    summary: "31 passed · 1 failed",
    caption: "browser-layout.test.ts",
    action: "Add failed test",
    detail:
      "browser-layout.test.ts · Compact toolbar fits at 420px\nExpected scrollWidth ≤ 420, received 432.",
  },
];

type Controls = {
  pins: string[];
  panel: string;
  pin: (id: string) => void;
  open: (id: string, trigger: HTMLElement) => void;
  setPanel: (id: string) => void;
  close: (restore: boolean) => void;
  insert: (text: string) => void;
  trigger: HTMLElement | null;
};

function Shortcuts({ controls: p }: { controls: Controls }) {
  const ref = useRef<HTMLDivElement>(null);
  const [cap, setCap] = useState(0);
  // Only use the free end of the context row. Never wrap or compress the workspace chips.
  useLayoutEffect(() => {
    const row = ref.current?.parentElement,
      workspace = ref.current?.previousElementSibling;
    if (!row || !workspace) return;
    const measure = () => {
      const room =
        row.getBoundingClientRect().right -
        workspace.getBoundingClientRect().right;
      setCap(Math.max(0, Math.floor((room - 20) / 30)));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    observer.observe(workspace);
    measure();
    return () => observer.disconnect();
  }, []);
  const pins = p.pins
    .flatMap((id) => catalog.filter((item) => item.id === id))
    .slice(0, Math.max(0, cap - 1));
  return (
    <div
      ref={ref}
      className="pp-pins"
      role="group"
      aria-label="Project plugins"
    >
      {cap > 0 &&
        [...pins, { id: "all", name: "Plugins", icon: Blocks }].map(
          ({ id, name, icon: Icon }) => (
            <button
              type="button"
              className="pp-icon"
              data-id={id}
              key={id}
              aria-label={name}
              aria-expanded={p.panel === id}
              aria-haspopup="dialog"
              onClick={(e) => p.open(id, e.currentTarget)}
            >
              <Icon size={id === "vilto" ? 18 : 16} strokeWidth={1.75} />
              <span className="pp-tip" aria-hidden="true">
                {name}
              </span>
            </button>
          ),
        )}
    </div>
  );
}

function PluginPanel({ controls: p }: { controls: Controls }) {
  const ref = useRef<HTMLElement>(null),
    item = catalog.find((a) => a.id === p.panel);
  const [fromList, setFromList] = useState(false);
  useLayoutEffect(() => {
    const pop = ref.current;
    const host = p.trigger?.closest(".gyro-chat-surface");
    const shell = host?.querySelector(".gyro-composer-shell");
    const dock = host?.querySelector(".gyro-chat-composer-dock") || shell;
    if (!pop || !dock || !shell) return;
    const position = () => {
      const bounds = shell.getBoundingClientRect();
      const top = Math.min(dock.getBoundingClientRect().top, bounds.top);
      const left = p.trigger?.closest(".pp-pins")
        ? bounds.right - pop.offsetWidth
        : bounds.left;
      pop.style.left =
        Math.max(10, Math.min(left, innerWidth - pop.offsetWidth - 10)) + "px";
      pop.style.bottom = Math.max(8, innerHeight - top + 8) + "px";
      pop.style.maxHeight = Math.max(80, top - 18) + "px";
    };
    position();
    const ro = new ResizeObserver(position);
    ro.observe(dock);
    ro.observe(shell);
    const onOutside = (e: PointerEvent) => {
      if (
        e.target instanceof Element &&
        !pop.contains(e.target) &&
        !e.target.closest(".pp-pins")
      )
        p.close(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        p.close(true);
        return;
      }
      if (!["Tab", "ArrowDown", "ArrowUp"].includes(e.key)) return;
      const all = [
        ...pop.querySelectorAll(e.key === "Tab" ? "button" : ".pp-entry"),
      ];
      if (!all.length) return;
      e.preventDefault();
      e.stopPropagation();
      const index = all.findIndex((el) => el === document.activeElement);
      const step = e.key === "ArrowUp" || e.shiftKey ? -1 : 1;
      const next =
        index < 0 && step < 0
          ? all.length - 1
          : (index + step + all.length) % all.length;
      (all[next] as HTMLButtonElement)?.focus();
    };
    document.addEventListener("pointerdown", onOutside, true);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", position);
    pop.focus({ preventScroll: true });
    return () => {
      ro.disconnect();
      document.removeEventListener("pointerdown", onOutside, true);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", position);
    };
  }, [p.panel, p.trigger]);
  const pinned = item && p.pins.includes(item.id);
  return (
    <section
      className="pp-panel"
      role="dialog"
      tabIndex={-1}
      aria-label={item?.name || "Project plugins"}
      ref={ref}
    >
      <header>
        {item && fromList ? (
          <button
            className="pp-icon"
            aria-label="Back to plugins"
            onClick={() => p.setPanel("all")}
          >
            <ChevronLeft size={16} />
          </button>
        ) : null}
        {item ? <item.icon size={16} strokeWidth={1.75} /> : null}
        <strong>{item?.name || "Plugins"}</strong>
        {!item && <span>Gyro</span>}
        <button
          className="pp-icon pp-close"
          aria-label="Close plugins"
          onClick={() => p.close(true)}
        >
          <X size={15} />
        </button>
      </header>
      {!item ? (
        <div className="pp-list">
          {catalog.map(({ icon: Icon, id, name }) => {
            const active = p.pins.includes(id);
            const label = (active ? "Unpin " : "Pin ") + name;
            return (
              <div className="pp-row" key={id}>
                <button
                  className="pp-entry"
                  onClick={() => {
                    setFromList(true);
                    p.setPanel(id);
                  }}
                >
                  <Icon size={16} strokeWidth={1.75} />
                  {name}
                </button>
                <button
                  className="pp-icon pp-pin"
                  aria-label={label}
                  title={label}
                  aria-pressed={active}
                  onClick={() => p.pin(id)}
                >
                  <Pin size={14} fill={active ? "currentColor" : "none"} />
                </button>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="pp-detail">
          <div className="pp-context">
            <strong>{item.summary}</strong>
            <span>{item.caption}</span>
          </div>
          <button className="pp-entry" onClick={() => p.insert(item.detail)}>
            <Plus size={15} />
            {item.action}
          </button>
          <button className="pp-entry" onClick={() => p.pin(item.id)}>
            <Pin size={14} fill={pinned ? "currentColor" : "none"} />
            {pinned ? "Unpin from composer" : "Pin to composer"}
          </button>
        </div>
      )}
    </section>
  );
}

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
  const [pins, setPins] = useState(catalog.slice(0, 4).map((item) => item.id));
  const [panel, setPanel] = useState("");
  const [trigger, setTrigger] = useState<HTMLElement | null>(null);
  const [draft, setDraft] = useState("");
  const [queue, setQueue] = useState(sampleQueue);
  const [goal, setGoal] = useState<SessionGoal | undefined>(sampleGoal);
  const [running, setRunning] = useState(true);
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  function switchChat(busy: boolean) {
    setPanel("");
    setWorking(busy);
    setGoal(sampleGoal);
    setQueue(sampleQueue);
    setRunning(true);
    setDraft("");
  }
  const controls: Controls = {
    pins,
    panel,
    setPanel,
    trigger,
    pin: (id) =>
      setPins((current) =>
        current.includes(id)
          ? current.filter((pin) => pin !== id)
          : [...current, id],
      ),
    open: (id, button) => {
      setTrigger(button);
      setPanel(panel === id ? "" : id);
    },
    close: (restore) => {
      setPanel("");
      if (restore)
        (trigger?.isConnected
          ? trigger
          : document.querySelector<HTMLButtonElement>(
              ".pp-pins button:last-child",
            )
        )?.focus();
    },
    insert: (text) => {
      setPanel("");
      setDraft((current) => (current ? current + "\n" + text : text));
      requestAnimationFrame(() => document.querySelector("textarea")?.focus());
    },
  };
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
          <button aria-pressed={!working} onClick={() => switchChat(false)}>
            New chat
          </button>
          <button aria-pressed={working} onClick={() => switchChat(true)}>
            Working
          </button>
        </div>
        <div className="pp-tools">
          <button
            aria-pressed={enabled}
            onClick={() => {
              setPanel("");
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
      <div className="pp-stage" data-narrow={narrow}>
        <ComposerPlugins.Provider
          value={
            enabled
              ? {
                  shortcuts: <Shortcuts controls={controls} />,
                  open: (button) => controls.open("all", button),
                }
              : null
          }
        >
          <ChatSurface
            key={working ? "working" : "new"}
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
        </ComposerPlugins.Provider>
      </div>
      {panel && <PluginPanel controls={controls} />}
      <footer>
        Sample data <span>·</span>{" "}
        {enabled ? "Change pins in + → Plugins." : "Original composer"}
      </footer>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<Preview />);

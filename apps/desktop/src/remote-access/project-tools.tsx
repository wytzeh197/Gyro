import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArtifactsPage,
  Button,
  type ArtifactDetailResponse,
  type ArtifactListPage,
  type ArtifactsRuntime,
  type ArtifactUpdatedEvent,
  type Session,
  type StoredArtifact,
} from "@gyro-dev/ui";
import {
  AppPreviewPanel,
  type AppPreviewObservation,
  type AppPreviewRuntime,
} from "../../../../packages/ui/src/app-preview-panel";
import type { RemoteHostClient } from "./client";
import { REMOTE_ARTIFACTS_EVENT } from "./use-workspace";

type Props = { client: RemoteHostClient; session: Session };
type Capture = {
  path: string;
  filename: string;
  width: number;
  height: number;
  viewport?: { width: number; height: number };
};
type Item = {
  id: string;
  title?: string;
  label?: string;
  status?: string;
  command?: string;
  args?: string[];
  group?: string;
  prompt?: string;
  updatedAt?: string;
  editable?: boolean;
  turnId?: string;
  summary?: string;
  task?: string;
};
type TaskResult = {
  stdout: string;
  stderr: string;
  status: string;
  diagnostics?: Array<{ message: string }>;
};

export function ProjectArtifacts({
  client,
  session,
  sessions,
  openChat,
  handoff,
  clearHandoff,
}: Props & {
  handoff?: { sessionId: string; artifactId: string };
  clearHandoff(): void;
  sessions: Session[];
  openChat: (id: string) => void;
}) {
  const runtime = useMemo<ArtifactsRuntime>(
    () => ({
      list: (params) =>
        client.projectTool<ArtifactListPage>(
          session.id,
          "artifacts",
          "list",
          params ?? {},
        ),
      listSession: async (sessionId, includeDeleted = false) => {
        const res = await client.projectTool<{ items: StoredArtifact[] }>(
          session.id,
          "artifacts",
          "list_session",
          { sessionId, includeDeleted },
        );
        return res.items ?? [];
      },
      get: (sessionId, artifactId, includeDeleted = true) =>
        client.projectTool<ArtifactDetailResponse>(
          session.id,
          "artifacts",
          "get",
          { sessionId, artifactId, includeDeleted },
        ),
      create: (input) =>
        client.projectTool<ArtifactDetailResponse>(
          session.id,
          "artifacts",
          "create",
          input,
        ),
      update: (input) =>
        client.projectTool<ArtifactDetailResponse>(
          session.id,
          "artifacts",
          "update",
          input,
        ),
      restoreRevision: (sessionId, artifactId, revision) =>
        client.projectTool<ArtifactDetailResponse>(
          session.id,
          "artifacts",
          "restore_revision",
          { sessionId, artifactId, revision },
        ),
      delete: (sessionId, artifactId, permanent = false) =>
        client.projectTool<{
          deleted: boolean;
          permanent: boolean;
          artifactId: string;
        }>(session.id, "artifacts", "delete", {
          sessionId,
          artifactId,
          permanent,
        }),
      restore: (sessionId, artifactId) =>
        client.projectTool<ArtifactDetailResponse>(
          session.id,
          "artifacts",
          "restore",
          { sessionId, artifactId },
        ),
      exportToWorkspace: (input) =>
        client.projectTool<{
          exported: boolean;
          path: string;
          relativePath: string;
          bytes: number;
        }>(session.id, "artifacts", "export_to_workspace", input),
      subscribe: (listener) => {
        const relay = (event: Event) => {
          const { hostId, update } = (event as CustomEvent).detail ?? {};
          if (hostId === client.hostId && update) listener(update as ArtifactUpdatedEvent);
        };
        window.addEventListener(REMOTE_ARTIFACTS_EVENT, relay);
        return () => window.removeEventListener(REMOTE_ARTIFACTS_EVENT, relay);
      },
    }),
    [client, session.id],
  );
  return (
    <ArtifactsPage
      runtime={runtime}
      activeWorkspacePath={session.workspacePath}
      activeSessionId={session.id}
      sessions={sessions}
      initialSelection={handoff}
      onSelectionConsumed={clearHandoff}
      onOpenSession={(id) => {
        if (sessions.some((row) => row.id === id)) openChat(id);
      }}
    />
  );
}

export function ProjectActivity({
  client,
  session,
  tool,
  openChat,
}: Props & {
  tool:
    "agents" | "automations" | "tasks" | "output" | "problems" | "test-results";
  openChat: (id: string) => void;
}) {
  const [items, setItems] = useState<Item[]>();
  const [error, setError] = useState("");
  const [runningTask, setRunningTask] = useState<string>();
  const working = !!runningTask;
  const [output, setOutput] = useState("");
  const [editing, setEditing] = useState<Item>();
  const results =
    tool === "output" || tool === "problems" || tool === "test-results";
  const channel = tool === "agents" || tool === "automations" ? tool : "tasks";
  const refresh = useCallback(async () => {
    if (results) {
      const result = await client.projectTool<TaskResult | null>(
        session.id,
        "tasks",
        tool === "test-results" ? "test-result" : "result",
      );
      const output = !result
        ? "No run recorded yet."
        : tool === "problems"
          ? result.diagnostics?.map((d) => d.message).join("\n") ||
            "No problems reported."
          : [result.status, result.stdout, result.stderr]
              .filter(Boolean)
              .join("\n");
      return { output, items: [] };
    }
    return {
      items: await client.projectTool<Item[]>(session.id, channel, "list"),
    };
  }, [client, session.id, tool, results, channel]);
  useEffect(() => {
    let active = true;
    const update = () =>
      void refresh()
        .then((result) => {
          if (active) {
            setItems(result.items);
            setError("");
            if (result.output !== undefined) setOutput(result.output);
          }
        })
        .catch((reason) => {
          if (active) setError(String(reason));
        });
    update();
    window.addEventListener("focus", update);
    return () => {
      active = false;
      window.removeEventListener("focus", update);
    };
  }, [refresh]);
  async function run(item: Item) {
    setRunningTask(item.id);
    setError("");
    try {
      const result = await client.projectTool<TaskResult>(
        session.id,
        channel,
        item.group === "test" ? "test" : "run",
        { id: item.id, command: item.command, args: item.args },
      );
      setOutput(
        tool === "automations"
          ? `Queued ${item.title} on the host.`
          : [
              result.status,
              result.stdout,
              result.stderr,
              ...(result.diagnostics?.map((d) => d.message) ?? []),
            ]
              .filter(Boolean)
              .join("\n"),
      );
    } catch (reason) {
      setError(String(reason));
    } finally {
      setRunningTask(undefined);
    }
  }
  async function changeAutomation(
    item: Item,
    action: "pause" | "resume" | "edit",
  ) {
    setRunningTask(item.id);
    setError("");
    try {
      await client.projectTool(session.id, "automations", action, {
        id: item.id,
        title: item.title,
        prompt: item.prompt,
        updatedAt: item.updatedAt,
      });
      setEditing(undefined);
      setItems((await refresh()).items);
    } catch (reason) {
      setError(String(reason));
    } finally {
      setRunningTask(undefined);
    }
  }
  return (
    <section className="gyro-remote-project-tool">
      <h3>
        {results
          ? tool === "test-results"
            ? "Test results"
            : tool === "problems"
              ? "Problems"
              : "Output"
          : tool === "tasks"
            ? "Run and test"
            : tool === "agents"
              ? "Session agents"
              : "Project automations"}
      </h3>
      {items?.map((item) => (
        <div key={item.id} className="gyro-remote-actions">
          <span>
            {item.title ?? item.label}
            {(tool === "automations" || tool === "agents") && item.status
              ? " · " + item.status
              : ""}
          </span>
          {tool === "agents" && (
            <>
              <span>{item.summary ?? item.task}</span>
              {item.turnId &&
                (item.status === "running" || item.status === "waiting") && (
                  <Button
                    size="sm"
                    disabled={working}
                    onClick={async () => {
                      setRunningTask(item.id);
                      try {
                        await client.projectTool(session.id, "agents", "stop", {
                          id: item.id,
                          turnId: item.turnId,
                        });
                        setItems((await refresh()).items);
                      } catch (reason) {
                        setError(String(reason));
                      } finally {
                        setRunningTask(undefined);
                      }
                    }}
                  >
                    Stop
                  </Button>
                )}
            </>
          )}
          {tool === "automations" && (
            <>
              <Button
                size="sm"
                variant="ghost"
                disabled={working}
                onClick={() =>
                  void changeAutomation(
                    item,
                    item.status === "paused" ? "resume" : "pause",
                  )
                }
              >
                {item.status === "paused" ? "Resume" : "Pause"}
              </Button>
              {item.editable && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={working}
                  onClick={() => setEditing({ ...item })}
                >
                  Edit
                </Button>
              )}
            </>
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={working}
            onClick={() =>
              tool === "agents" ? openChat(item.id) : void run(item)
            }
          >
            {tool === "agents" ? "Open" : "Run"}
          </Button>
        </div>
      ))}
      {editing && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void changeAutomation(editing, "edit");
          }}
        >
          <label>
            Title
            <input
              required
              value={editing.title ?? ""}
              onChange={(e) =>
                setEditing({ ...editing, title: e.target.value })
              }
            />
          </label>
          <label>
            Prompt
            <textarea
              required
              value={editing.prompt ?? ""}
              onChange={(e) =>
                setEditing({ ...editing, prompt: e.target.value })
              }
            />
          </label>
          <Button type="submit" size="sm" disabled={working}>
            Save
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => setEditing(undefined)}
          >
            Cancel
          </Button>
        </form>
      )}
      {!items && !error && <p role="status">Loading…</p>}
      {!results && items?.length === 0 && (
        <p>
          No {tool} in this {tool === "agents" ? "session" : "project"}.
        </p>
      )}
      {runningTask && channel === "tasks" && (
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            void client
              .projectTool(session.id, "tasks", "cancel", { id: runningTask })
              .catch((reason) => setError(String(reason)))
          }
        >
          Stop task
        </Button>
      )}
      {working && <p role="status">Waiting for the host…</p>}
      {output && <pre>{output}</pre>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

export function ProjectBrowser({ client, session }: Props) {
  const [address, setAddress] = useState("");
  const [text, setText] = useState("");
  const [frame, setFrame] = useState<Capture & { src: string }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const active = useRef(true);
  const inflight = useRef(false);
  useEffect(() => {
    active.current = true;
    void client
      .projectTool<{ url: string } | null>(session.id, "browser", "status")
      .then((result) => {
        if (active.current && result) {
          setAddress((current) => current || result.url);
          void update();
        }
      })
      .catch((reason) => {
        if (active.current) setError(String(reason));
      });
    return () => {
      active.current = false;
    };
  }, [client, session.id]);
  useEffect(
    () => () => {
      if (frame) client.releasePreview(session.id, frame.path, frame.src);
    },
    [client, session.id, frame],
  );
  async function update(
    action?:
      "navigate" | "click" | "back" | "forward" | "reload" | "type" | "scroll",
    payload?: unknown,
  ) {
    if (inflight.current) return;
    inflight.current = true;
    setBusy(true);
    setError("");
    try {
      if (action) {
        const result = await client.projectTool<{ url?: string }>(
          session.id,
          "browser",
          action,
          payload,
        );
        if (result?.url && active.current) setAddress(result.url);
        if (action === "type" && active.current) setText("");
      }
      if (!active.current) return;
      const shot = await client.projectTool<Capture>(
        session.id,
        "browser",
        "capture",
      );
      if (!active.current) return;
      const src = await client.previewImage(session.id, shot.path);
      if (src && active.current) setFrame({ ...shot, src });
      else if (src) client.releasePreview(session.id, shot.path, src);
    } catch (reason) {
      if (active.current) setError(String(reason));
    } finally {
      inflight.current = false;
      if (active.current) setBusy(false);
    }
  }
  return (
    <section className="gyro-remote-project-tool">
      <form
        className="gyro-remote-actions"
        onSubmit={(e) => {
          e.preventDefault();
          void update("navigate", { url: address });
        }}
      >
        {(["back", "forward", "reload"] as const).map((action) => (
          <Button
            key={action}
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => void update(action)}
          >
            {action[0]!.toUpperCase() + action.slice(1)}
          </Button>
        ))}
        <input
          aria-label="Host browser URL"
          value={address}
          onChange={(e) => setAddress(e.target.value)}
        />
        <Button type="submit" size="sm" disabled={!address || busy}>
          Open
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void update()}
        >
          Refresh
        </Button>
      </form>
      {frame && (
        <img
          alt="Host browser page"
          src={frame.src}
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            if (!frame.viewport || !rect.width || !rect.height) return;
            void update("click", {
              captureId: frame.filename,
              x: ((e.clientX - rect.left) * frame.viewport.width) / rect.width,
              y: ((e.clientY - rect.top) * frame.viewport.height) / rect.height,
            });
          }}
        />
      )}
      {frame && (
        <form
          className="gyro-remote-actions"
          onSubmit={(event) => {
            event.preventDefault();
            if (text) void update("type", { captureId: frame.filename, text });
          }}
        >
          <input
            aria-label="Text for the selected browser field"
            placeholder="Type in selected field"
            maxLength={16384}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
          <Button type="submit" size="sm" disabled={busy || !text}>
            Type
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy || !text}
            onClick={() => void update("type", { captureId: frame.filename, text, submit: true })}
          >
            Type + Enter
          </Button>
          {[-1, 1].map((direction) => (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              key={direction}
              disabled={busy}
              onClick={() =>
                void update("scroll", {
                  captureId: frame.filename,
                  dy:
                    direction *
                    Math.round((frame.viewport?.height ?? 600) * 0.8),
                })
              }
            >
              {direction < 0 ? "Page up" : "Page down"}
            </Button>
          ))}
        </form>
      )}
      {busy && <p role="status">Waiting for the host browser…</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

export function ProjectPreview({ client, session }: Props) {
  const pictures = useMemo(
    () => new Map<string, string>(),
    [client, session.id],
  );
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      for (const [path, src] of pictures)
        client.releasePreview(session.id, path, src);
      pictures.clear();
    };
  }, [client, session.id, pictures]);
  const runtime = useMemo<AppPreviewRuntime>(() => {
    const request = <T,>(action: string, data?: unknown) =>
      client.projectTool<T>(session.id, "appPreview", action, data);
    const load = async (shot: AppPreviewObservation["screenshot"]) => {
      const src = await client.previewImage(session.id, shot.path);
      if (src && !alive.current) {
        client.releasePreview(session.id, shot.path, src);
        throw Error("Preview closed");
      }
      if (src) pictures.set(shot.path, src);
      // Keep the current observation and the panel's recent comparison frames.
      while (pictures.size > 16) {
        const [path, old] = pictures.entries().next().value!;
        pictures.delete(path);
        client.releasePreview(session.id, path, old);
      }
      return { ...shot, src };
    };
    const observation = async (action: string, data?: unknown) => {
      const result = await request<AppPreviewObservation>(action, data);
      return { ...result, screenshot: await load(result.screenshot) };
    };
    return {
      key: JSON.stringify([client.hostId, session.id]),
      targets: () => request("targets"),
      select: (id) => request("select", { id }),
      capture: () => observation("capture"),
      schemes: () => request("schemes"),
      run: (choice) =>
        observation("run", { scheme: choice.name, project: choice.project }),
      simulatorFrame: () => request("frame"),
      crop: async (captureId, region) =>
        load(await request("crop", { captureId, region })),
      subscribe: (callback) => {
        const update = () => callback();
        window.addEventListener("focus", update);
        return () => window.removeEventListener("focus", update);
      },
      click: (captureId, x, y) =>
        client.projectTool(session.id, "appPreview", "click", {
          captureId,
          x,
          y,
        }),
    };
  }, [client, session.id, pictures]);
  return (
    <AppPreviewPanel runtime={runtime}>
      <ProjectBrowser client={client} session={session} />
    </AppPreviewPanel>
  );
}

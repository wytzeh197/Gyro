/** Explicit browser fixture only. Never imported by the native application. */
import type {
  Session,
  SessionEvent,
  ProviderChatStreamEvent,
} from "@gyro-dev/ui";
import type { NativePorts } from "./client";
import type {
  AccessStatus,
  HostEvent,
  HostRequest,
  Snapshot,
  TerminalSnapshot,
  SshOptions,
} from "./types";
const hostId = "fixture-host";
const clientId = "fixture-client";
const createdAt = "2026-11-13T10:00:00Z";
const makeSession = (id: string, title: string): Session => ({
  id,
  title,
  workspacePath: "/fixture/remote-project",
  origin: "desktop",
  createdAt,
  updatedAt: createdAt,
  eventsPath: "fixture://events",
  providerId: "openai",
  modelId: "gpt-6.1",
});
export function createPreviewPorts() {
  const status: AccessStatus = {
    settings: { enabled: false, name: "Fixture Mac" },
    sshHosts: [],
    sshHostingActive: false,
    sshClientId: "ssh:fixture-client",
    deviceId: clientId,
    peers: [{ id: hostId, name: "Remote Mac · Fixture", role: "host" }],
    pending: [],
    invitationActive: false,
    projects: [],
    excludedProjects: [],
    controls: {},
    sessionTitles: { "existing-chat": "Existing remote chat" },
  };
  const syncedProjects: unknown[] = [];
  const sessions = [makeSession("existing-chat", "Existing remote chat")];
  const histories = new Map<string, SessionEvent[]>([
    [
      "existing-chat",
      [
        {
          id: "initial-message",
          sessionId: "existing-chat",
          kind: "assistant-message",
          createdAt,
          message:
            "This is an explicit browser fixture of a remote coding session.",
          payload: {},
        },
      ],
    ],
  ]);
  const listeners = new Map<
    string,
    Set<(event: { payload: unknown }) => void>
  >();
  const files = new Map([
    ["src/main.ts", "export const greeting = 'hello';\n"],
  ]);
  const terminals: TerminalSnapshot[] = [];
  const receipts = new Map<string, unknown>();
  let generation = 0;
  let online = true;
  const watches = new Map<unknown, {session: string; host: string}>();
  let control: Snapshot["control"] = { owner: "local", generation: 1 };
  const running = new Set<string>();
  const frames = new Map<string, ProviderChatStreamEvent[]>();
  const requests: HostRequest[] = [];
  let holdFileReads = false;
  const pendingFileReads: Array<() => void> = [];
  let failNextInvite = false;
  let inviteSeconds = 300;
  let approvals: Snapshot["approvals"] = [];
  let mutations: Snapshot["mutations"] = [];
  function emit(
    sessionId: string,
    topic: HostEvent["topic"],
    payload: HostEvent["payload"],
  ) {
    for (const [watchId, watch] of watches) {
      if (watch.session !== sessionId) continue;
    for (const handler of listeners.get("gyro://remote-host-event") ?? [])
      handler({
        payload: {
          hostId: watch.host,
          watchId,
          event: { sessionId, topic, payload },
        },
      });
    }
  }
  const port: NativePorts = {
    async invoke<T>(
      command: string,
      args?: Record<string, unknown>,
    ): Promise<T> {
      if (command === "prepare_chat_attachment") {
        const request = args?.request as Record<string, unknown>;
        return {
          id: crypto.randomUUID(), name: request.name ?? "fixture.png", kind: request.kind,
          path: "/fixture/client-attachments/fixture.png", size: 68,
          contentHash: "fixture-image-hash", available: true,
          previewUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZqkAAAAASUVORK5CYII=",
        } as T;
      }
      if (command === "remote_upload_attachment") {
        if (!online) throw new Error("Host unavailable");
        const attachment = args?.attachment as Record<string, unknown>;
        return { ...attachment, path: `/fixture/host-attachments/${args?.sessionId}/fixture.png` } as T;
      }
      if (command === "remote_access_status")
        return structuredClone(status) as T;
      if (command === "remote_host_watch") {
        if (args?.sessionId) {
          watches.set(args.watchId, {session: String(args.sessionId), host: String(args.hostId)});
        } else watches.delete(args?.watchId);
        return undefined as T;
      }
      if (command === "remote_access_action") {
        const request = args?.request as Record<string, unknown>;
        if (request.action === "sshHosts")
          return ["fixture-ssh-host", "fixture-offline"] as T;
        if (request.action === "sshConnect") {
          await new Promise((resolve) => setTimeout(resolve, 50));
          const existing = status.sshHosts?.find(
            (h) => h.id === request.hostId,
          );
          const options = existing?.options ?? (request.options as SshOptions);
          if (options.host === "fixture-offline")
            throw new Error(
              "SSH connection refused (explicit browser fixture)",
            );
          const id = existing?.id ?? "ssh:fixture-host";
          status.sshHosts = [
            { id, name: "SSH Mac · Fixture", options, connected: true },
          ];
          status.peers = [
            ...status.peers.filter((p) => p.id !== id),
            { id, name: "SSH Mac · Fixture", role: "host", transport: "ssh" },
          ];
          return {
            id,
            name: "SSH Mac · Fixture",
            role: "host",
            transport: "ssh",
          } as T;
        }
        if (
          request.action === "sshDisconnect" ||
          request.action === "sshRemove"
        ) {
          if (request.action === "sshRemove") {
            status.sshHosts = status.sshHosts?.filter(
              (h) => h.id !== request.hostId,
            );
            status.peers = status.peers.filter((p) => p.id !== request.hostId);
          } else
            status.sshHosts = status.sshHosts?.map((h) =>
              h.id === request.hostId ? { ...h, connected: false } : h,
            );
          return undefined as T;
        }
        if (request.action === "configure")
          status.settings = {
            name: String(request.name),
            enabled: Boolean(request.enabled),
          };
        if (request.action === "syncProjects") {
          syncedProjects.push(request.projects);
          const excluded = new Set(
            (status.excludedProjects ?? []).map((p) => p.path),
          );
          status.projects = (
            request.projects as Array<{ path: string; name: string }>
          )
            .filter((p) => !excluded.has(p.path))
            .map((p, i) => ({ ...p, id: `local-${i}` }));
        }
        if (request.action === "unshare") {
          const found = status.projects.find((p) => p.id === request.projectId);
          if (found) {
            status.projects = status.projects.filter(
              (p) => p.id !== request.projectId,
            );
            status.excludedProjects = [
              ...(status.excludedProjects ?? []).filter(
                (p) => p.path !== found.path,
              ),
              { name: found.name, path: found.path },
            ];
          }
        }
        if (request.action === "share") {
          const path = String(request.path);
          const restored = (status.excludedProjects ?? []).find(
            (p) => p.path === path,
          );
          status.excludedProjects = (status.excludedProjects ?? []).filter(
            (p) => p.path !== path,
          );
          if (!status.projects.some((p) => p.path === path)) {
            status.projects = [
              ...status.projects,
              {
                id: `local-${status.projects.length}`,
                name: restored?.name ?? path.split("/").pop() ?? path,
                path,
              },
            ];
          }
        }
        if (request.action === "cancelInvitation")
          status.invitationActive = false;
        if (request.action === "invite") {
          if (failNextInvite) {
            failNextInvite = false;
            throw new Error("Remote access isn't running (fixture)");
          }
          status.invitationActive = true;
          // Real invitations carry a relay address; keep the fixture as long
          // so the QR preview has a realistic density.
          return {
            invitation: `gyro-pair-v1:EXPLICIT-BROWSER-FIXTURE-${"x".repeat(480)}`,
            expiresAt: Math.floor(Date.now() / 1000) + inviteSeconds,
          } as T;
        }
        if (request.action === "revoke")
          status.peers = status.peers.filter(
            (peer) => peer.id !== request.peerId,
          );
        if (request.action === "approve" || request.action === "reject") {
          const peer = status.pending.find((p) => p.id === request.peerId);
          status.pending = status.pending.filter((p) => p !== peer);
          if (peer && request.action === "approve")
            status.peers.push({
              ...peer,
              role: peer.role === "client" ? "client" : "both",
            });
        }
        if (request.action === "pair")
          return { hostId, peerId: clientId, status: "pending" } as T;
        if (request.action === "pairStatus") return { status: "approved" } as T;
        return structuredClone(status) as T;
      }
      if (command !== "remote_host_request")
        throw new Error(`Fixture rejected local command: ${command}`);
      if (!online) throw new Error("Host unavailable (fixture)");
      if (!args) throw new Error("Fixture request requires arguments");
      if (
        args?.hostId !== hostId &&
        !status.sshHosts?.some((h) => h.id === args?.hostId && h.connected)
      )
        throw new Error("Wrong or disconnected fixture host");
      const request = args.request as HostRequest;
      if (receipts.has(request.id))
        return structuredClone(receipts.get(request.id)) as T;
      requests.push(structuredClone(request));
      const op = request.operation;
      let result: unknown;
      switch (op.op) {
        case "hello":
          result = {
            protocol: 1,
            hostId,
            name: "Remote Mac · Fixture",
            experimental: true,
            capabilities: ["liveCatchup", "chat", "files", "git", "terminal", "sessionModel", "deleteSession", "attachments", "imagePreviews", "chatModes", ...(args.hostId === hostId ? ["workspaceCatalog", "projectWorkbench", "multiWatch"] : [])],
            selectedProviderId: "openai",
            fullAccess: true,
            requireCommandApproval: false,
            requireFileEditApproval: false,
            providers: [
              {
                id: "openai",
                displayName: "Fixture provider",
                models: ["gpt-6.1", "gpt-6"],
                modelDetails: [
                  { id: "gpt-6.1", displayName: "Host GPT 6.1", contextWindowTokens: 300000 },
                  { id: "gpt-6", displayName: "Host GPT 6", contextWindowTokens: 500000,
                    supportedReasoningEfforts: ["high", "max"], defaultReasoningEffort: "max" },
                  { id: "not-selectable", displayName: "Metadata without inventory" },
                ],
                defaultModelId: "gpt-6.1",
                runtimeStatus: "ready",
              },
            ],
          };
          break;
        case "focusedSession":
          result = {projectId:"project", sessionId:"existing-chat"};
          break;
        case "workspaceCatalog":
          result = {active: {projectId: "project", sessionId: "existing-chat"}, projects: [{
            project: {id: "project", name: "remote-project", path: "/fixture/remote-project"},
            sessions: sessions.map(session => ({...session, running: running.has(session.id)})),
          }]};
          break;
        case "projectTool":
          if (op.tool === "tasks" && op.action === "list") result = [{id:"check", label:"Project checks", command:"check", args:[]}];
          else if (op.tool === "tasks" && op.action === "run") result = {status:"done", stdout:"Checked on host", stderr:""};
          else if (op.action === "list") result = [];
          else result = null;
          break;
        case "projects":
          result = [
            {
              id: "project",
              name: "remote-project",
              path: "/fixture/remote-project",
            },
          ];
          break;
        case "requestStatus":
          result = { status: receipts.has(op.requestId) ? "done" : "unknown" };
          break;
        case "sessions":
          result = sessions.map((session) => ({
            ...session,
            running: running.has(session.id),
          }));
          break;
        case "createSession": {
          const session = { ...makeSession(crypto.randomUUID(), op.title), ...op.model } as Session;
          sessions.push(session);
          histories.set(session.id, []);
          control = { owner: clientId, generation: ++generation };
          result = { session, control };
          break;
        }
        case "renameSession": {
          if (request.lease !== control?.generation) throw new Error("Stale rename");
          const session = sessions.find((item) => item.id === op.sessionId);
          if (!session) throw new Error("Session not found");
          session.title = op.title;
          result = { ...session };
          break;
        }
        case "deleteSession": {
          if (request.lease !== control?.generation) throw new Error("Stale delete");
          const index = sessions.findIndex((item) => item.id === op.sessionId);
          if (index >= 0) sessions.splice(index, 1);
          histories.delete(op.sessionId);
          result = { deleted: index >= 0 };
          break;
        }
        case "setModel": {
          if (request.lease !== control?.generation) throw new Error("Stale model change");
          const session = sessions.find((item) => item.id === op.sessionId)!;
          Object.assign(session, op.model);
          result = { ...session };
          break;
        }
        case "readImage":
          result = {
            data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZqkAAAAASUVORK5CYII=",
            nextOffset: 68, total: 68, revision: "fixture-image", mimeType: "image/png",
          };
          break;
        case "attachWorkspaceFile":
          result = { id: crypto.randomUUID(), kind: "workspace-file", name: op.path,
            path: op.path, relativePath: op.path, size: 10, contentHash: "fixture-file-hash" };
          break;
        case "snapshot": {
          const fetchedAt = new Date();
          result = {
            session: sessions.find((s) => s.id === op.sessionId),
            running: running.has(op.sessionId),
            liveEvents: op.includeLiveEvents
              ? (frames.get(op.sessionId) ?? [])
              : undefined,
            providerUsage: {
              providerId: "openai",
              status: "available",
              windows: [
                {
                  id: "five-hour",
                  label: "5 hour",
                  usedPercent: 37,
                  resetsAt: new Date(fetchedAt.getTime() + 3_600_000).toISOString(),
                },
                {
                  id: "weekly",
                  label: "Weekly",
                  usedPercent: 62,
                  resetsAt: new Date(fetchedAt.getTime() + 7 * 86_400_000).toISOString(),
                },
              ],
              fetchedAt: fetchedAt.toISOString(),
            },
            control,
            approvals,
            mutations,
          };
          break;
        }
        case "history": {
          const events = histories.get(op.sessionId) ?? [];
          // Match the native host: a known revision returns no transcript body.
          const revision = JSON.stringify(events);
          const unchanged = !op.before && op.revision === revision;
          result = {
            events: unchanged ? [] : events,
            revision,
            hasMoreBefore: false,
            unchanged,
          };
          break;
        }
        case "claim":
          control = { owner: clientId, generation: ++generation };
          result = control;
          break;
        case "stop":
          if (request.lease !== control?.generation)
            throw new Error("Stale write");
          running.delete(op.sessionId);
          emitFrame(op.sessionId, { phase: "cancelled", status: "cancelled" });
          result = null;
          break;
        case "approval":
          approvals = approvals.filter((a) => a.id !== op.approvalId);
          mutations = mutations.filter((m) => m.id !== op.approvalId);
          result = null;
          emit(op.sessionId, "refresh", null);
          break;
        case "release":
          control = undefined;
          result = null;
          break;
        case "submit": {
          if (request.lease !== control?.generation)
            throw new Error("Control changed (fixture)");
          const event: SessionEvent = {
            id: crypto.randomUUID(),
            sessionId: op.sessionId,
            turnId: op.turnId,
            kind: "user-message",
            createdAt: new Date().toISOString(),
            message: op.message,
            payload: { attachments: op.attachments?.map((attachment, index) => ({
              ...attachment, id: `attachment-${index}`, size: 68,
            })) ?? [] },
          };
          const reply: SessionEvent = {
            ...event,
            id: crypto.randomUUID(),
            kind: "assistant-message",
            message:
              "Fixture response: the request ran on the selected remote host.",
          };
          histories.set(op.sessionId, [
            ...(histories.get(op.sessionId) ?? []),
            event,
            reply,
          ]);
          result = { accepted: true, event };
          emit(op.sessionId, "refresh", null);
          break;
        }
        case "files":
          result = [...files.keys()].map((path) => ({
            path,
            kind: "file",
            depth: 2,
          }));
          break;
        case "readFile":
          result = {
            path: op.path,
            content: files.get(op.path),
            contentHash: files.get(op.path),
            truncated: false,
            sizeBytes: files.get(op.path)?.length ?? 0,
          };
          if (holdFileReads)
            await new Promise<void>((resolve) => pendingFileReads.push(resolve));
          break;
        case "writeFile": {
          if (request.lease !== control?.generation)
            throw new Error("Control changed (fixture)");
          if (op.expectedHash !== files.get(op.path))
            throw new Error("File changed since it was read");
          files.set(op.path, op.content);
          result = {
            path: op.path,
            content: op.content,
            contentHash: op.content,
            truncated: false,
            sizeBytes: op.content.length,
          };
          break;
        }
        case "git":
          result =
            op.action === "status"
              ? {
                  revision: "fixture-revision",
                  status: {
                    provider: "git",
                    available: true,
                    branch: "main",
                    ahead: 0,
                    behind: 0,
                    additions: 1,
                    deletions: 0,
                    statsPartial: false,
                    files: [
                      {
                        path: "src/main.ts",
                        state: "modified",
                        staged: false,
                        additions: 1,
                        deletions: 0,
                      },
                    ],
                  },
                }
              : op.action === "branches"
                ? {
                    available: true,
                    current: "main",
                    branches: ["main", "feature/remote-control"],
                  }
              : {
                  stdout:
                    "diff --git a/src/main.ts b/src/main.ts\n+export const greeting = 'hello';\n",
                };
          break;
        case "terminal": {
          if (op.action === "input" && new TextEncoder().encode(op.input ?? "").length > 64 * 1024)
            throw new Error("Terminal input exceeds the host frame limit (fixture)");
          if (op.action === "create" || op.action === "createShared") {
            const terminal: TerminalSnapshot = {
              paneId: crypto.randomUUID(),
              title: "Remote terminal · Fixture",
              status: "running",
              output: "$ Ready on remote fixture\r\n",
              outputRevision: 1,
              outputComplete: false,
              cols: 100,
              rows: 30,
            };
            terminals.push(terminal);
            result = terminal;
          } else if (op.action === "list") result = terminals;
          else {
            const terminal = terminals.find((p) => p.paneId === op.paneId);
            if (terminal && op.input) {
              terminal.output += op.input;
              terminal.outputRevision++;
            }
            result = terminal;
          }
          break;
        }
        case "search":
          result = [...files.keys()]
            .filter((p) => files.get(p)?.includes(op.query))
            .map((path) => ({
              path,
              line: 1,
              column: 1,
              text: files.get(path),
            }));
          break;
        default:
          result = null;
      }
      receipts.set(request.id, structuredClone(result));
      return structuredClone(result) as T;
    },
    async listen<T>(event: string, handler: (event: { payload: T }) => void) {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      const callback = handler as (event: { payload: unknown }) => void;
      set.add(callback);
      return () => {
        set.delete(callback);
      };
    },
  };
  function emitFrame(
    sessionId: string,
    partial: Partial<ProviderChatStreamEvent>,
  ) {
    const previous = frames.get(sessionId) ?? [];
    const frame = {
      sessionId,
      turnId: `live-${sessionId}`,
      providerId: "openai",
      modelId: "gpt-6.1",
      sequence: previous.length,
      eventId: crypto.randomUUID(),
      ...partial,
    } as ProviderChatStreamEvent;
    frames.set(sessionId, [...previous, frame]);
    emit(sessionId, "provider", frame as unknown as Record<string, unknown>);
  }
  return {
    port,
    syncedProjects,
    requests,
    watchedSessions: () => [...watches.values()].map(watch => watch.session),
    pauseFileReads() { holdFileReads = true; },
    pendingFileReadCount() { return pendingFileReads.length; },
    resumeFileReads() {
      holdFileReads = false;
      for (const resolve of pendingFileReads.splice(0)) resolve();
    },
    startHostRun(sessionId = "existing-chat") {
      running.add(sessionId);
      frames.set(sessionId, []);
      histories.set(sessionId, [
        ...(histories.get(sessionId) ?? []),
        {
          id: crypto.randomUUID(),
          sessionId,
          turnId: `live-${sessionId}`,
          kind: "user-message",
          createdAt: new Date().toISOString(),
          message: "Continue work on the host",
          payload: {},
        },
        {
          id: `inspection-${sessionId}`,
          sessionId,
          turnId: `live-${sessionId}`,
          kind: "system-event",
          createdAt: new Date().toISOString(),
          message: "Inspected host working tree",
          payload: {
            kind: "provider-activity",
            activityId: "host-inspection",
            activityKind: "command",
            label: "Inspected host working tree",
            detail: "git status --short",
            status: "done",
          },
        },
      ]);
      emitFrame(sessionId, { phase: "started", status: "running" });
      emitFrame(sessionId, {
        phase: "delta",
        textDelta: "Started on the Mac Mini. ",
      });
      emitFrame(sessionId, {
        phase: "activity",
        activityId: "host-command",
        activityKind: "command",
        activityLabel: "Running host command",
        activityDetail: "pnpm typecheck",
        activityStatus: "running",
      });
      emitFrame(sessionId, {
        phase: "context-usage",
        contextUsage: {
          inputTokens: 12000,
          outputTokens: 100,
          totalTokens: 12100,
          modelContextWindow: 475000,
        },
      });
    },
    streamText(text: string, sessionId = "existing-chat") {
      emitFrame(sessionId, { phase: "delta", textDelta: text });
    },
    startHostCommand(sessionId = "existing-chat", activityId = "host-command") {
      emitFrame(sessionId, {
        phase: "activity",
        activityId,
        activityKind: "command",
        activityLabel: "Running host command",
        activityDetail: "pnpm typecheck",
        activityStatus: "running",
      });
    },
    finishHostCommand(sessionId = "existing-chat", activityId = "host-command") {
      emitFrame(sessionId, {
        phase: "activity",
        activityId,
        activityKind: "command",
        activityLabel: "Ran host command",
        activityDetail: "pnpm typecheck",
        activityStatus: "done",
      });
      // Durable activity has its own event ID, as on the native host.
      histories.set(sessionId, [
        ...(histories.get(sessionId) ?? []),
        {
          id: `saved-command-${sessionId}-${activityId}`,
          sessionId,
          turnId: `live-${sessionId}`,
          kind: "system-event",
          createdAt: new Date().toISOString(),
          message: "Ran host command",
          payload: {
            kind: "provider-activity",
            activityId,
            activityKind: "command",
            label: "Ran host command",
            detail: "pnpm typecheck",
            status: "done",
          },
        },
      ]);
    },
    setOnline(value: boolean) {
      online = value;
    },
    /** Fixture-only: a device asking this Mac to trust it. */
    addPending(name: string, id = "a1b2c3d4e5f60718293a4b5c6d7e8f90") {
      status.invitationActive = false;
      status.pending.push({ id, name, role: "client" });
      for (const callback of listeners.get("gyro://remote-access-changed") ?? []) callback({payload: null});
    },
    /** Fixture-only: make the next invitation fail to be created. */
    failNextInvite() {
      failNextInvite = true;
    },
    /** Fixture-only: lifetime of the next invitations, in seconds. */
    setInviteSeconds(seconds: number) {
      inviteSeconds = seconds;
    },
    addApproval(command: string, cwd = "/fixture/remote-project") {
      approvals = [
        ...approvals,
        {
          id: crypto.randomUUID(),
          turnId: "fixture-turn",
          kind: "provider",
          payload: { command, cwd },
        },
      ];
    },
    addMutation(path: string, content: string) {
      mutations = [
        ...mutations,
        {
          id: crypto.randomUUID(),
          path,
          operation: files.has(path) ? "update" : "create",
          content,
          baseExists: files.has(path),
        },
      ];
    },
    mutateFile() {
      files.set("src/main.ts", "Changed on host\n");
    },
    sessions,
    histories,
  };
}

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Button,
  Dialog,
  Empty,
  Input,
  Spinner,
  ChatSurface,
  confirmAction,
  ChatFileActionsContext,
  type ChatAttachment,
  type ChatSidePanelId,
  type CodeReviewRuntime,
  type ChatEnvironmentRemote,
  type GyroConfig,
  type ProviderId,
  type ReasoningEffort,
  type WorkspaceFile,
} from "@gyro-dev/ui";
import {
  RemoteAccessSlots,
  useRemoteWorkspaceSlots,
} from "../../../../packages/ui/src/remote-access-context";
import {
  Brain, CalendarClock, CirclePlay, FileText, FolderOpen, Globe, Layers, Monitor, Shapes,
  GitBranch,
  Terminal,
} from "@gyro-dev/ui/icons";
import { useRemoteAccess, useRemoteTheme } from "./context";
import { createProjectMemoryClient } from "../project-memory-client";
import { ProjectActivity, ProjectArtifacts, ProjectBrowser, ProjectPreview } from "./project-tools";
import { useRemoteWorkspace } from "./use-workspace";
import { useRemoteAttachments } from "./attachments";
import { RemoteFiles, RemoteGit, RemoteTerminals } from "./workspace-panels";
import { CommandApprovalCard, MutationReviewPanel } from "./workspace-review";
import type { HostInfo, ModelChoice, Peer } from "./types";

function configFromHost(info?: HostInfo, choice?: ModelChoice): GyroConfig {
  return {
    hostModelCatalog: true,
    telemetryEnabled: false,
    fullAccess: info?.fullAccess ?? false,
    requireCommandApproval: info?.requireCommandApproval ?? true,
    requireFileEditApproval: info?.requireFileEditApproval ?? true,
    selectedProviderId: (choice?.providerId ?? info?.selectedProviderId) as
      ProviderId | undefined,
    commandProfiles: [],
    modelProviders: (info?.providers ?? []).map((provider) => ({
      id: provider.id as ProviderId,
      displayName: provider.displayName,
      apiKeyRef: "remote-host",
      enabled: true,
      authMode: "sdk",
      authStatus:
        provider.runtimeStatus === "ready" ? "connected" : "not-connected",
      kind: provider.kind,
      models: provider.models.map((id) => ({
        id,
        displayName: id,
        ...provider.modelDetails?.find((model) => model.id === id),
      })),
      modelIds: provider.models,
      selectedReasoningEffort: choice?.providerId === provider.id
        ? choice.reasoningEffort as ReasoningEffort : undefined,
      defaultModelId: provider.defaultModelId,
      selectedModelId:
        choice?.providerId === provider.id
          ? choice.modelId
          : (provider.defaultModelId ?? provider.models[0]),
    })),
  };
}

const PANELS = [
  { id: "files", label: "Files", Icon: FolderOpen },
  { id: "git", label: "Source Control", Icon: GitBranch },
  { id: "terminal", label: "Terminal", Icon: Terminal },
  { id: "canvas", label: "Canvas", Icon: Shapes },
  { id: "browser", label: "Browser", Icon: Globe },
  { id: "appPreview", label: "App Preview", Icon: Monitor },
  { id: "output", label: "Output", Icon: Terminal },
  { id: "problems", label: "Problems", Icon: FileText },
  { id: "test-results", label: "Test results", Icon: CirclePlay },
  { id: "tasks", label: "Run and test", Icon: CirclePlay },
  { id: "artifacts", label: "Artifacts", Icon: Layers },
  { id: "memory", label: "Project memory", Icon: Brain },
  { id: "review", label: "Review", Icon: GitBranch },
  { id: "automations", label: "Automations", Icon: CalendarClock },
  { id: "agents", label: "Agents", Icon: FileText },
] as const;

import type { RemoteSelection } from "./catalog";

function WatchingChat({host, selection, focus, close}: {
  host: Peer; selection: RemoteSelection; focus(): void; close(): void;
}) {
  const pane = useRemoteWorkspace(host.id, selection, true);
  const session = pane.data.snapshot?.session;
  return <section className="gyro-remote-watching" aria-label="Second chat">
    <div className="gyro-remote-actions">
      <Button size="sm" variant="outline" onClick={focus}>Work in this chat</Button>
      <Button size="sm" variant="ghost" onClick={close}>Close split</Button>
    </div>
    {session ? <ChatSurface config={configFromHost(pane.data.info)} events={pane.events}
      sessionTitle={session.title} workspacePath={session.workspacePath}
      isTiled paneKey={JSON.stringify([host.id, session.id, "watch"])}
      draft={pane.view.drafts[session.id] ?? ""} onDraftChange={() => {}}
      onSend={() => {}} composerBlockedReason="Select Work in this chat to send a message."
      isComposerSending={pane.data.snapshot?.running} isToolPanelAvailable={false} /> :
      <p role="status">{pane.error ?? "Opening chat…"}</p>}
  </section>;
}

export default function RemoteWorkspace({
  host,
  selection,
}: {
  host: Peer;
  selection: RemoteSelection;
}) {
  useRemoteTheme();
  const remoteSlots = useRemoteWorkspaceSlots();
  const workspace = useRemoteWorkspace(host.id, selection);
  const {
    view,
    setView,
    data,
    online,
    canAct,
    busy,
    error,
    run,
    selectSession,
  } = workspace;
  const access = useRemoteAccess();
  const [selected, setSelected] = useState<ModelChoice>();
  useEffect(
    () => setSelected(undefined),
    [selection.projectId, selection.sessionId],
  );
  const [artifact, setArtifact] = useState<{sessionId:string; artifactId:string}>();
  const [worktree, setWorktree] = useState(false);
  const [chatMode, setChatMode] = useState<"normal" | "plan">("normal");
  const [filePickerOpen, setFilePickerOpen] = useState(false);
  const [filePickerQuery, setFilePickerQuery] = useState("");
  const [filePickerItems, setFilePickerItems] = useState<WorkspaceFile[]>([]);
  const [filePickerLoading, setFilePickerLoading] = useState(false);
  const selectionRef = useRef(selection.sessionId);
  selectionRef.current = selection.sessionId;
  const homeDraftKey = `new:${view.projectId ?? ""}`;
  const homeDraft = view.drafts[homeDraftKey] ?? "";
  const media = useRemoteAttachments(
    host.id, view.sessionId ?? homeDraftKey, access.ports, workspace.setError,
  );
  const setHomeDraft = (text: string) =>
    setView((previous) => ({
      ...previous,
      drafts: { ...previous.drafts, [homeDraftKey]: text },
    }));
  useEffect(() => {
    if (selection.draft !== undefined) setHomeDraft(selection.draft);
  }, [selection]);
  // The chat's Environment card holds the connection and remote tools. A
  // tool panel takes its place on the right; the top bar brings it back.
  const [environmentOpen, setEnvironmentOpen] = useState(!selection.splitSessionId);
  const [choosingSplit, setChoosingSplit] = useState(false);
  const splitId = data.info?.capabilities.includes("multiWatch") && selection.splitSessionId !== view.sessionId
    ? selection.splitSessionId : undefined;
  // A prompt typed on the home composer waits here until its new chat is
  // open and owned, then goes through the normal submit path.
  const [queued, setQueued] = useState<{
    sessionId: string; text: string; model: ModelChoice;
    attachments: ChatAttachment[]; mode: "normal" | "plan";
  }>();
  const session =
    (data.snapshot?.session.id === view.sessionId
      ? data.snapshot?.session
      : undefined) ?? data.sessions.find((s) => s.id === view.sessionId);
  const initialProvider =
    data.info?.providers.find((p) => p.id === data.info?.selectedProviderId) ??
    data.info?.providers[0];
  const model = selected ?? {
    providerId: session?.providerId ?? initialProvider?.id ?? "",
    modelId:
      session?.modelId ??
      initialProvider?.defaultModelId ??
      initialProvider?.models[0] ??
      "",
    reasoningEffort: session?.reasoningEffort,
  };
  const config = useMemo(
    () => configFromHost(data.info, model),
    [data.info, model.providerId, model.modelId, model.reasoningEffort],
  );
  const selectedProject = data.projects.find((p) => p.id === view.projectId);
  const panel = view.panel;
  const toolsAvailable = data.info?.capabilities.includes("projectWorkbench") === true;
  const companionTab = panel === "canvas" || panel === "review" || panel === "memory" || panel === "plan" || panel === "trace" ? panel : undefined;
  const toolSession = session?.id;
  const projectClients = useMemo(() => {
    if (!toolSession || !toolsAvailable) return;
    const client = workspace.client;
    const key = JSON.stringify([client.hostId, toolSession]);
    const subscribe = (callback: () => void) => {
      const refresh = () => { if (document.visibilityState === "visible") callback(); };
      const timer = window.setInterval(refresh, 10_000);
      window.addEventListener("focus", refresh);
      return () => { window.clearInterval(timer); window.removeEventListener("focus", refresh); };
    };
    const reviews: CodeReviewRuntime = {key, subscribe, request: (action, payload, rootId) =>
      client.projectTool(toolSession, "reviews", action, payload, rootId)};
    return {reviews, memory: createProjectMemoryClient(key,
      (action, rootId, payload) => client.projectTool(toolSession, "memory", action, payload, rootId), subscribe)};
  }, [workspace.client, toolsAvailable, toolSession]);
  const pendingSubmission = session
    ? view.pendingSubmissions[session.id]
    : undefined;
  const approvals = session ? (data.snapshot?.approvals ?? []) : [];
  const mutations = session ? (data.snapshot?.mutations ?? []) : [];
  const ownDeviceId = host.id.startsWith("ssh:")
    ? access.status?.sshClientId
    : access.status?.deviceId;
  const control = data.snapshot?.control;
  const otherControlOwner =
    session && control && ownDeviceId && control.owner !== ownDeviceId
      ? control.owner
      : undefined;
  const controlRequestedBy =
    session &&
    control &&
    ownDeviceId &&
    control.owner === ownDeviceId &&
    control.requestedBy
      ? control.requestedBy
      : undefined;
  const canDecide = canAct && online && !busy;
  const modelOptions =
    data.info?.providers.flatMap((p) =>
      p.models.map((id) => ({
        providerId: p.id,
        modelId: id,
        label: `${p.displayName} · ${id}`,
      })),
    ) ?? [];
  useEffect(() => {
    if (
      queued &&
      session?.id === queued.sessionId &&
      canAct &&
      online &&
      !busy
    ) {
      setQueued(undefined);
      void workspace.submit(queued.text, queued.model, queued.attachments, queued.mode)
        .then((sent) => { if (sent) media.clear(queued.sessionId, queued.attachments); });
    }
  }, [queued, session?.id, canAct, online, busy]);
  const create = async () => {
    const branch = worktree ? `remote/${Date.now()}` : undefined;
    const id = await workspace.createSession(model, branch);
    if (id) {
      access.selectRemote({
        hostId: host.id,
        projectId: view.projectId,
        sessionId: id,
      });
    }
    return id;
  };
  const canSendInMode = (mode: "normal" | "plan") => {
    if (mode === "normal" || data.info?.capabilities.includes("chatModes")) return true;
    workspace.setError("Update Gyro on the host to use Plan mode remotely.");
    return false;
  };
  const startChat = async (message: string, mode = chatMode) => {
    const text = message.trim() || (media.attachments.length ? "Please review the attached files." : "");
    if (!text || media.preparing || !canSendInMode(mode)) return;
    const attachments = media.attachments;
    const chosenModel = { ...model };
    const id = await create();
    if (id) {
      media.move(homeDraftKey, id);
      setView((previous) => ({
        ...previous,
        drafts: { ...previous.drafts, [id]: text, [homeDraftKey]: "" },
      }));
      setQueued({ sessionId: id, text, model: chosenModel, attachments, mode });
    }
  };
  const openPanel = (value: typeof view.panel) =>
    setView((previous) => ({ ...previous, panel: value }));
  useEffect(() => {
    if (selection.toolIntent) setView(previous => ({...previous, panel: selection.toolIntent!.panel}));
  }, [selection.toolIntent, setView]);
  const openWorkbenchPanel = (id: ChatSidePanelId) => {
    if (id === "environment" || id === "tools") { openPanel("chat"); setEnvironmentOpen(true); return; }
    if (id === "plan" || id === "trace") { openPanel(id); return; }
    if (id === "changes") { openPanel("git"); return; }
    const chosen = PANELS.find(row => row.id === id);
    if (chosen) openPanel(chosen.id);
    else workspace.setError("This tool is unavailable in this host session.");
  };
  const toggleEnvironment = () => {
    if (panel !== "chat") {
      setView((previous) => ({ ...previous, panel: "chat" }));
      setEnvironmentOpen(true);
    } else setEnvironmentOpen((open) => !open);
  };
  const decide = (
    approvalId: string,
    kind: "provider" | "capability" | "mutation",
    decision: "approve" | "reject",
    turnId?: string,
  ) => {
    if (session && canDecide)
      void run({
        op: "approval",
        sessionId: session.id,
        approvalId,
        turnId,
        kind,
        decision,
      });
  };
  const blocked = !online
    ? `Read only until ${host.name} is back.`
    : media.preparing
      ? "Preparing attachments…"
      : pendingSubmission
      ? "Checking the previous submission. Refresh before sending again."
      : busy
        ? "Waiting for the host…"
        : data.snapshot?.running
          ? "A response is running on the host."
          : undefined;
  const readOnly = Boolean(session) && !workspace.loading && !online;
  const reconnect = (
    <div className="gyro-remote-readonly" role="status">
      <span>Read only until {host.name} is back.</span>
      <Button
        type="button"
        size="md"
        disabled={busy}
        onClick={() => void workspace.reconnect()}
      >
        Reconnect
      </Button>
    </div>
  );
  const resolveSubmission = () => {
    if (!session) return;
    void confirmAction(
      "This prompt may already have run on the host. Clear its pending state and keep the draft for manual review?",
    ).then((yes) => {
      if (yes)
        setView((previous) => {
          const pendingSubmissions = { ...previous.pendingSubmissions };
          delete pendingSubmissions[session.id];
          return { ...previous, pendingSubmissions };
        });
    });
  };
  // Above the composer: only what blocks the next prompt.
  const notices = [
    error && !readOnly ? (
      <p key="error" className="gyro-remote-error" role="alert">
        {error}
      </p>
    ) : null,
    pendingSubmission && session ? (
      <div
        key="pending"
        className="gyro-remote-banner is-warning"
        role="status"
      >
        <span>
          The last prompt wasn't acknowledged. Gyro will check it without
          sending it again.
        </span>
        <span className="gyro-remote-spacer" />
        <Button
          type="button"
          variant="outline"
          disabled={!online || busy || data.snapshot?.running}
          onClick={resolveSubmission}
        >
          Resolve submission
        </Button>
      </div>
    ) : null,
    controlRequestedBy && session ? (
      <div
        key="control-request"
        className="gyro-remote-banner is-warning"
        role="status"
      >
        <span>Another device asked for control of this session.</span>
        <span className="gyro-remote-spacer" />
        <Button
          type="button"
          variant="outline"
          disabled={!online || busy}
          onClick={() =>
            void run({
              op: "transferControl",
              sessionId: session.id,
              peerId: controlRequestedBy,
            })
          }
        >
          Transfer control
        </Button>
      </div>
    ) : null,
    ...approvals.map((approval, index) => (
      <CommandApprovalCard
        key={approval.id}
        approval={approval}
        host={host.name}
        branch={session?.worktreeName ?? session?.branch}
        canDecide={canDecide}
        primary={canAct && index === 0}
        onDecide={(decision) =>
          decide(approval.id, approval.kind, decision, approval.turnId)
        }
      />
    )),
  ].filter(Boolean);
  const chatNotice = readOnly ? (
    environmentOpen && panel === "chat" ? undefined : (
      reconnect
    )
  ) : notices.length ? (
    <div className="gyro-remote-stack">{notices}</div>
  ) : undefined;
  const connection = workspace.loading
    ? { status: "connecting" as const, label: "Connecting…" }
    : online
      ? { status: "online" as const, label: "Connected · Experimental" }
      : { status: "offline" as const, label: "Unavailable" };
  const environmentRemote: ChatEnvironmentRemote | undefined = session
    ? {
        host: host.name,
        hostId: host.id,
        status: connection.status,
        statusLabel: connection.label,
        location: [
          selectedProject?.name,
          session.worktreeName ?? session.branch,
        ]
          .filter(Boolean)
          .join(" · "),
        notices: [
          ...(otherControlOwner
            ? [
                {
                  id: "control-owner",
                  text:
                    otherControlOwner === "local"
                      ? `Controlled on ${host.name}. Sending a message or editing takes control.`
                      : "Controlled on another device. Sending a message or editing takes control.",
                },
              ]
            : []),
          ...(workspace.storageWarning
            ? [
                {
                  id: "storage",
                  text: "Remote drafts could not be saved on this Mac. Keep this window open while you check storage and retry.",
                  tone: "warning" as const,
                },
              ]
            : []),
        ],
        rows: online
          ? PANELS.map(({ id, label, Icon }) => ({
              id,
              icon: <Icon size={13} aria-hidden />,
              label,
              pressed: panel === id,
              onClick: () => openPanel(id),
            }))
          : [],
        actions: [
          ...(online && data.info?.capabilities.includes("multiWatch") && data.sessions.length > 1 ? [{
            id:"split", label:"Split chat", onClick:() => setChoosingSplit(true),
          }] : []),
          ...(!online
            ? [
                {
                  id: "reconnect",
                  label: "Reconnect",
                  primary: true,
                  disabled: busy || workspace.loading,
                  onClick: () => void workspace.reconnect(),
                },
              ]
            : []),
          {
            id: "local",
            label: "This Mac",
            onClick: () => access.selectHost(),
          },
        ],
        onRefresh: online ? () => void workspace.load() : undefined,
        isRefreshing: busy,
      }
    : undefined;
  const side =
    session && !readOnly && mutations.length ? (
      <MutationReviewPanel
        mutations={mutations}
        canDecide={canDecide}
        primary={canAct && !approvals.length}
        onDecide={(id, decision) => decide(id, "mutation", decision)}
      />
    ) : session && panel !== "chat" && (!companionTab || !toolsAvailable) ? (
      <aside
        className="gyro-remote-side"
        aria-label={PANELS.find((p) => p.id === panel)?.label}
      >
        {!toolsAvailable && !["files","git","terminal"].includes(panel) ? (
          <p role="status">Update Gyro on {host.name} to use this tool.</p>
        ) : <>
          {panel === "artifacts" && <ProjectArtifacts client={workspace.client} session={session} handoff={artifact} clearHandoff={() => setArtifact(undefined)}
            sessions={data.sessions} openChat={id => access.selectRemote({hostId:host.id, projectId:view.projectId, sessionId:id})} />}
          {panel === "browser" && <ProjectBrowser key={session.id} client={workspace.client} session={session} />}
          {panel === "appPreview" && <ProjectPreview key={session.id} client={workspace.client} session={session} />}
          {(panel === "tasks" || panel === "output" || panel === "problems" || panel === "test-results" || panel === "automations" || panel === "agents") && (
            <ProjectActivity key={session.id + panel} client={workspace.client} session={session} tool={panel}
              openChat={id => access.selectRemote({hostId:host.id, projectId:view.projectId, sessionId:id})} />
          )}
        </>}
        {panel === "files" && (
          <RemoteFiles
            workspace={workspace}
            hostId={host.id}
            session={session}
          />
        )}
        {panel === "git" && (
          <RemoteGit workspace={workspace} session={session} />
        )}
        {panel === "terminal" && (
          <RemoteTerminals workspace={workspace} session={session} />
        )}
      </aside>
    ) : undefined;
  const selectModel = async (choice: ModelChoice) => {
    if (!session) { setSelected(choice); return; }
    if (!data.info?.capabilities.includes("sessionModel")) {
      workspace.setError("Update Gyro on the host to save remote model choices.");
      return;
    }
    const id = session.id;
    const updated = await run({ op: "setModel", sessionId: id, model: choice });
    if (updated && selectionRef.current === id) setSelected(undefined);
  };
  const composerAction = (action: string) => {
    const picker = {
      "attach-files": "any", "select-image": "image", "select-video": "video",
      "select-media": "media", "add-context": "workspace-file", "select-file": "workspace-file",
    } as const;
    if (action in picker) {
      const kind = picker[action as keyof typeof picker];
      if (kind === "workspace-file" && session && online) {
        setFilePickerQuery("");
        setFilePickerOpen(true);
        const loaded = data.files.filter((item) => item.kind === "file");
        if (loaded.length) {
          setFilePickerItems(loaded);
          setFilePickerLoading(false);
        } else {
          setFilePickerItems([]);
          setFilePickerLoading(true);
          void workspace.client
            .request<WorkspaceFile[]>({ op: "files", sessionId: session.id })
            .then((files) => {
              setFilePickerItems(files.filter((item) => item.kind === "file"));
            })
            .catch((reason) => workspace.setError(String(reason)))
            .finally(() => setFilePickerLoading(false));
        }
        return;
      }
      void media.pick(kind);
      return;
    }
    if (action === "set-chat-mode-normal" || action === "set-chat-mode-plan") {
      const mode = action.endsWith("plan") ? "plan" : "normal";
      if (canSendInMode(mode)) setChatMode(mode);
      return;
    }
    if (action.startsWith("refresh-provider-models:") || action.startsWith("check-provider:")) {
      void workspace.load();
      return;
    }
    if (action.startsWith("refresh-provider-usage:")) {
      void workspace.load();
      return;
    }
    if (action === "new-chat") {
      access.selectRemote({ hostId: host.id, projectId: view.projectId });
      return;
    }

    const choice = modelOptions.find(
      (option) =>
        action ===
        `select-provider-model:${option.providerId}:${option.modelId}`,
    );
    if (choice) {
      void selectModel({
        providerId: choice.providerId,
        modelId: choice.modelId,
      });
      return;
    }
    const effort = action.match(
      /^select-provider-effort:.*:(low|medium|high|xhigh|max|ultra)$/,
    )?.[1];
    if (effort) {
      void selectModel({ ...model, reasoningEffort: effort });
      return;
    }
    if (
      action === "set-workspace-mode:worktree" ||
      action === "set-workspace-mode:local"
    ) {
      setWorktree(action.endsWith("worktree"));
      return;
    }
    workspace.setError(
      "This action is unavailable remotely. Manage provider setup and permission policy on the host.",
    );
  };
  const content = (
    <div className="gyro-remote-workspace">
      {choosingSplit && <label className="gyro-remote-actions">Open beside this chat
        <select autoFocus defaultValue="" onChange={e => {
          if (e.target.value) {
            setEnvironmentOpen(false);
            access.selectRemote({...selection, splitSessionId:e.target.value});
          }
          setChoosingSplit(false);
        }}>
          <option value="">Select chat…</option>
          {data.sessions.filter(s => s.id !== view.sessionId).map(s => <option key={s.id} value={s.id}>{s.title}</option>)}
        </select>
        <Button size="sm" variant="ghost" onClick={() => setChoosingSplit(false)}>Cancel</Button>
      </label>}
      {!session && workspace.loading && (
        <div className="gyro-remote-empty" role="status">
          <p><Spinner decorative size="xs" /> Connecting to {host.name}…</p>
        </div>
      )}
      {!session && !workspace.loading && !online && (
        <div className="gyro-remote-home">{reconnect}</div>
      )}
      {!session && !workspace.loading && online && !data.projects.length && (
        <Empty
          className="gyro-remote-empty"
          icon={<FolderOpen size={20} />}
          title={<h2>No shared projects</h2>}
          description={`Projects added to the sidebar on ${host.name} appear here automatically.`}
        />
      )}
      {!session && !workspace.loading && online && data.projects.length > 0 && (
        <div className="gyro-remote-chat">
          <ChatSurface
            config={config}
            events={[]}
            workspacePath={selectedProject?.path}
            workspaceMode={worktree ? "worktree" : "local"}
            paneKey={`remote:${host.id}:${homeDraftKey}`}
            draft={homeDraft}
            onDraftChange={setHomeDraft}
            onSend={(message, context) => void startChat(message, context?.mode)}
            attachments={media.attachments}
            onRemoveAttachment={media.remove}
            onAttachMediaFiles={media.files}
            onAttachMediaPaths={media.paths}
            onMediaDropError={workspace.setError}
            chatMode={chatMode}
            sessionModel={{
              providerId: model.providerId as ProviderId,
              modelId: model.modelId,
              reasoningEffort: model.reasoningEffort as ReasoningEffort,
            }}
            composerBlockedReason={
              media.preparing
                ? "Preparing attachments…"
                : busy
                ? "Starting the session on the host…"
                : !model.modelId
                  ? `No models on ${host.name}`
                  : undefined
            }
            chatNotice={
              error ? (
                <p className="gyro-remote-error" role="alert">
                  {error}
                </p>
              ) : undefined
            }
            isToolPanelAvailable={false}
            onComposerAction={composerAction}
          />
        </div>
      )}
      {session && (
        <div
          className={`gyro-remote-split${splitId ? " has-split-chat" : ""}${side ? (mutations.length && !readOnly ? " has-review" : " has-side") : ""}`}
        >
          <div className={`gyro-remote-chat${readOnly ? " is-readonly" : ""}`}>
            <ChatFileActionsContext.Provider
              value={{
                preview: (path, kind) => kind === "image"
                  ? workspace.client.previewImage(session.id, path) : Promise.resolve(undefined),
                resolveCitedImage: async ({ target }) =>
                  await workspace.client.previewImage(session.id, target) ? target : undefined,
                open: (path) => void workspace.openRemoteFile(path),
              }}
            >
              <ChatSurface
                config={config}
                providerUsageByProvider={
                  data.snapshot?.providerUsage
                    ? {
                        [data.snapshot.providerUsage.providerId]:
                          data.snapshot.providerUsage,
                      }
                    : undefined
                }
                sessionUsage={data.snapshot?.sessionUsage}
                events={workspace.events}
                sessionTitle={session.title}
                workspacePath={session.workspacePath}
                paneKey={`remote:${host.id}:${session.id}`}
                draft={view.drafts[session.id] ?? ""}
                onDraftChange={(text) =>
                  setView((previous) => ({
                    ...previous,
                    drafts: { ...previous.drafts, [session.id]: text },
                  }))
                }
                onSend={(message, context) => {
                  const mode = context?.mode ?? chatMode;
                  if (!canSendInMode(mode)) return;
                  const attachments = media.attachments;
                  void workspace.submit(message, model, attachments, mode)
                    .then((sent) => { if (sent) media.clear(session.id, attachments); });
                }}
                attachments={media.attachments}
                onRemoveAttachment={media.remove}
                onAttachMediaFiles={media.files}
                onAttachMediaPaths={media.paths}
                onMediaDropError={workspace.setError}
                chatMode={chatMode}
                sessionModel={{
                  providerId: model.providerId as ProviderId,
                  modelId: model.modelId,
                  reasoningEffort: model.reasoningEffort as ReasoningEffort,
                }}
                composerBlockedReason={blocked}
                environmentRemote={environmentRemote}
                sourceControl={data.git?.status}
                isEnvironmentRailOpen={environmentOpen && panel === "chat"}
                onToggleEnvironmentRail={toggleEnvironment}
                chatNotice={chatNotice}
                isComposerSending={Boolean(data.snapshot?.running)}
                isToolPanelAvailable={true}
                activeChatPanel={toolsAvailable ? companionTab : undefined}
                companionTabs={companionTab && companionTab !== "plan" && companionTab !== "trace" ? [companionTab] : []}
                onOpenCompanionTab={openWorkbenchPanel}
                onSelectChatPanel={openWorkbenchPanel}
                onCloseCompanionTab={() => openPanel("chat")}
                onCloseCompanionDock={() => openPanel("chat")}
                onOpenArtifactsPage={toolsAvailable ? artifactId => {
                  if (artifactId) setArtifact({ sessionId: session.id, artifactId });
                  openPanel("artifacts");
                } : undefined}
                projectMemory={projectClients?.memory}
                codeReviews={projectClients?.reviews}
                onToggleToolPanel={() => openPanel(panel === "terminal" ? "chat" : "terminal")}
                onOpenToolPanel={tab => openPanel(tab === "diff" ? "git" : tab)}
                onOpenCompanionFile={(path) =>
                  void workspace.openRemoteFile(path)
                }
                onComposerAction={composerAction}
                onStopChat={
                  canAct
                    ? () => void run({ op: "stop", sessionId: session.id })
                    : undefined
                }
                hasMoreBefore={data.history?.hasMoreBefore}
                onLoadEarlier={() => void workspace.loadEarlier()}
                onProviderApprovalAction={(approvalId, decision) => {
                  const pending = approvals.find((p) => p.id === approvalId);
                  if (pending && decision !== "allow-project")
                    decide(approvalId, pending.kind, decision, pending.turnId);
                }}
                onMutationApprovalAction={async (approvalId, decision) => {
                  if (decision === "preview") {
                    const mutation = data.snapshot?.mutations.find(item => item.id === approvalId);
                    if (mutation?.patch === undefined) throw new Error(mutation?.previewError ?? "Refresh the session to load this proposal's changes.");
                    return { patch: mutation.patch };
                  }
                  decide(approvalId, "mutation", decision);
                  return undefined;
                }}
                questionState={{
                  resolvedId: view.resolvedQuestions[session.id],
                  onResolve: (id) => {
                    if (canAct)
                      setView((previous) => ({
                        ...previous,
                        resolvedQuestions: {
                          ...previous.resolvedQuestions,
                          [session.id]: id,
                        },
                      }));
                  },
                }}
              />
            </ChatFileActionsContext.Provider>
          </div>
          {side}
          {splitId && <WatchingChat key={splitId} host={host}
            selection={{hostId:host.id, projectId:view.projectId, sessionId:splitId}}
            close={() => access.selectRemote({...selection, splitSessionId:undefined})}
            focus={() => access.selectRemote({...selection, sessionId:splitId, splitSessionId:session.id})} />}
        </div>
      )}
    </div>
  );
  return (
    <RemoteAccessSlots.Provider
      value={{
        ...remoteSlots,
        composerWorkspace: {
          hostName: host.name,
          projectName: selectedProject?.name,
          projectKey: selectedProject
            ? JSON.stringify([host.id, selectedProject.id])
            : undefined,
        },
      }}
    >
      {content}
      <Dialog.Root
        open={filePickerOpen}
        onOpenChange={setFilePickerOpen}
      >
        <Dialog.Content className="gyro-remote-file-picker-dialog" size="md">
          <Dialog.Title>Attach host project file</Dialog.Title>
          <div className="gyro-remote-file-picker">
            <Input
              className="gyro-settings-input"
              aria-label="Filter host project files"
              placeholder="Filter files or type a relative path…"
              value={filePickerQuery}
              onChange={(event) => setFilePickerQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && filePickerQuery.trim()) {
                  event.preventDefault();
                  const q = filePickerQuery.trim().toLowerCase();
                  const match = filePickerItems.find((file) =>
                    file.path.toLowerCase().includes(q),
                  );
                  media.attachWorkspaceFile(
                    match?.path ?? filePickerQuery.trim(),
                  );
                  setFilePickerOpen(false);
                }
              }}
              autoFocus
              spellCheck={false}
            />
            <div className="gyro-remote-file-picker-list" role="listbox" aria-label="Host project files">
              {filePickerLoading ? (
                <p className="gyro-remote-meta" role="status">
                  <Spinner decorative size="xs" /> Loading files from {host.name}…
                </p>
              ) : (
                (() => {
                  const q = filePickerQuery.trim().toLowerCase();
                  const filtered = (
                    q
                      ? filePickerItems.filter((file) =>
                          file.path.toLowerCase().includes(q),
                        )
                      : filePickerItems
                  ).slice(0, 100);
                  if (!filtered.length) {
                    return (
                      <p className="gyro-remote-meta">
                        {q
                          ? "No matching files found. Press Enter to attach this relative path."
                          : "No files available."}
                      </p>
                    );
                  }
                  return filtered.map((file) => (
                    <button
                      key={file.path}
                      type="button"
                      role="option"
                      aria-selected={false}
                      className="gyro-sidebar-row"
                      onClick={() => {
                        media.attachWorkspaceFile(file.path);
                        setFilePickerOpen(false);
                      }}
                    >
                      {file.path}
                    </button>
                  ));
                })()
              )}
            </div>
            <div className="gyro-remote-actions is-end">
              <Dialog.Close render={<Button variant="outline" size="sm" />}>
                Cancel
              </Dialog.Close>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Root>
    </RemoteAccessSlots.Provider>
  );
}

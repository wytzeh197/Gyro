import { Button, Dialog, CheckWorkContext, CheckWorkActivityContext } from "@gyro-dev/ui";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { RemoteAccessSlots } from "../../../../packages/ui/src/remote-access-context";
import { RemoteAccessContext } from "./context";
import type { AccessStatus, Peer } from "./types";
import { RemoteHostClient, type NativePorts } from "./client";
import { nativePorts } from "./ports";
import "./remote-access.css";
import { useRemoteCatalog, type RemoteSelection } from "./catalog";
import { RemoteNavigation } from "./navigation";

const Settings = lazy(() => import("./settings"));
const Workspace = lazy(() => import("./workspace"));
const STATUS_REFRESH_MS = 5_000;
const PROJECT_RECONCILE_MS = 60_000;
const native = () => "__TAURI_INTERNALS__" in window;
const SELECTION_KEY = "gyro.remote.last-selection.v1";
function restoredSelection(): RemoteSelection | undefined {
  try {
    const raw = localStorage.getItem(SELECTION_KEY);
    if (!raw || raw.length > 2048) return;
    const value = JSON.parse(raw);
    if (typeof value?.hostId === "string" && value.hostId &&
        [value.projectId, value.sessionId, value.splitSessionId].every(id => id === undefined || typeof id === "string"))
      return {hostId: value.hostId, projectId: value.projectId, sessionId: value.sessionId, splitSessionId: value.splitSessionId};
  } catch { /* Storage can be unavailable in a private webview. */ }
  return undefined;
}
function fallback() {
  return <p role="status">Loading remote access…</p>;
}
export function RemoteWorkspaceRoot({
  children,
  ports: suppliedPorts,
}: {
  children: ReactNode;
  ports?: NativePorts;
}) {
  const ports = suppliedPorts ?? nativePorts;
  const [status, setStatus] = useState<AccessStatus>();
  const [error, setError] = useState<string>();
  const [selectedHost, setSelectedHost] = useState<Peer>();
  const [selection, setSelection] = useState<RemoteSelection | undefined>(restoredSelection);
  const navigationEpoch = useRef(0);
  const reconnectPaused = useRef(new Set<string>());
  const [disconnected, setDisconnected] = useState<string[]>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem("gyro.remote.disconnected.v1") ?? "[]");
      return Array.isArray(saved) ? saved.filter((id): id is string => typeof id === "string") : [];
    } catch { return []; }
  });
  useEffect(() => {
    try { localStorage.setItem("gyro.remote.disconnected.v1", JSON.stringify(disconnected)); } catch {}
  }, [disconnected]);
  useEffect(() => {
    try {
      if (selection) {
        const {hostId, projectId, sessionId, splitSessionId} = selection;
        localStorage.setItem(SELECTION_KEY, JSON.stringify({hostId, projectId, sessionId, splitSessionId}));
      } else localStorage.removeItem(SELECTION_KEY);
    } catch { /* Navigation still works without persistent storage. */ }
  }, [selection]);
  const peers = status?.peers ?? [];
  const discoverablePeers = useMemo(
    () =>
      (status?.peers ?? []).filter((peer) => !disconnected.includes(peer.id) && (
        peer.transport === "ssh"
          ? status?.sshHosts?.some((host) => host.id === peer.id && host.connected)
          : status?.settings.enabled && peer.role !== "client"),
      ),
    [status, disconnected],
  );
  const { catalogs, refresh: refreshCatalog } = useRemoteCatalog(
    ports,
    discoverablePeers,
  );
  const latestCatalogs = useRef(catalogs);
  latestCatalogs.current = catalogs;
  const getCatalog = useCallback((id: string) => latestCatalogs.current.find(catalog => catalog.host.id === id), []);
  const refreshSequence = useRef(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [dismissedAlerts, setDismissedAlerts] = useState<string[]>([]);
  const [alertBusy, setAlertBusy] = useState(false);
  const refresh = useCallback(async () => {
    if (!native() && !suppliedPorts) return;
    const sequence = ++refreshSequence.current;
    try {
      const next = await ports.invoke<AccessStatus>("remote_access_status");
      if (sequence === refreshSequence.current) {
        setStatus(next);
        setError(undefined);
      }
    } catch {
      if (sequence === refreshSequence.current)
        setError("Remote access settings are unavailable. Try again.");
    }
  }, [ports, suppliedPorts]);
  const action = useCallback(
    async <T,>(request: Record<string, unknown>) => {
      if (!native() && !suppliedPorts)
        throw new Error("Remote access requires the native Gyro app");
      const id = request.hostId ?? request.peerId;
      if (typeof id === "string" && ["disconnect", "sshDisconnect", "sshRemove", "revoke"].includes(String(request.action))) {
        reconnectPaused.current.add(id);
        setSelection(current => current?.hostId === id ? undefined : current);
        setDisconnected(current => current.includes(id) ? current : [...current, id]);
      }
      const result = await ports.invoke<T>("remote_access_action", { request });
      if (request.action === "sshConnect" && typeof id === "string") {
        reconnectPaused.current.delete(id);
        setDisconnected(current => current.filter(saved => saved !== id));
      }
      await refresh();
      return result;
    },
    [refresh, ports, suppliedPorts],
  );
  useEffect(() => {
    if (!native() && !suppliedPorts) return;
    void refresh();
    let disposed = false;
    let unlisten: (() => void) | undefined;
    let unlistenOpen: (() => void) | undefined;
    if (native() || suppliedPorts) {
      void ports
        .listen("gyro://remote-access-changed", () => void refresh())
        .then((fn) => {
          if (disposed) fn();
          else unlisten = fn;
        })
        .catch(() => {});
      void ports
        .listen("gyro://remote-access-open-settings", () => setSettingsOpen(true))
        .then((fn) => {
          if (disposed) fn();
          else unlistenOpen = fn;
        })
        .catch(() => {});
    }
    return () => {
      disposed = true;
      unlisten?.();
      unlistenOpen?.();
    };
  }, [refresh, ports, suppliedPorts]);
  const pollStatus =
    !status || status.settings.enabled || status.hostingActive ||
    status.sshHostingActive || !!status.sshHosts?.some((host) => host.connected);
  useEffect(() => {
    if (!native() && !suppliedPorts) return;
    let foreground = false;
    let timer: number | undefined;
    const update = (refreshOnReturn: boolean) => {
      const visible = document.visibilityState === "visible" && document.hasFocus();
      if (visible === foreground) return;
      foreground = visible;
      window.clearInterval(timer);
      if (!foreground) return;
      if (refreshOnReturn) void refresh();
      if (pollStatus) timer = window.setInterval(() => void refresh(), STATUS_REFRESH_MS);
    };
    const onForegroundChange = () => update(true);
    update(false);
    window.addEventListener("focus", onForegroundChange);
    window.addEventListener("blur", onForegroundChange);
    document.addEventListener("visibilitychange", onForegroundChange);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onForegroundChange);
      window.removeEventListener("blur", onForegroundChange);
      document.removeEventListener("visibilitychange", onForegroundChange);
    };
  }, [refresh, pollStatus, suppliedPorts]);
  const openSettings = useCallback(() => {
    setSettingsOpen(true);
    void refresh();
  }, [refresh]);
  const selectHost = useCallback((host?: Peer) => {
    navigationEpoch.current++;
    if (host) {
      reconnectPaused.current.delete(host.id);
      setDisconnected(current => current.filter(saved => saved !== host.id));
    }
    setSelectedHost(host);
    setSelection(host ? { hostId: host.id } : undefined);
    setSettingsOpen(false);
  }, []);
  const selectRemote = useCallback((next: RemoteSelection) => {
    navigationEpoch.current++;
    setSelection(next);
    setSettingsOpen(false);
  }, []);
  const selectLocal = useCallback(() => {
    navigationEpoch.current++;
    setSelection(undefined);
  }, []);
  const continueOnHost = useCallback(async (host: Peer) => {
    const epoch = ++navigationEpoch.current;
    const client = new RemoteHostClient(host.id, ports, {catalog:true});
    try {
      const active = await client.request<{projectId:string; sessionId:string} | null>({op:"focusedSession"});
      if (navigationEpoch.current !== epoch) return;
      if (active) selectRemote({hostId:host.id, ...active});
      else selectRemote({hostId:host.id});
    } catch (reason) {
      if (navigationEpoch.current === epoch) {
        setError(String(reason));
        setSettingsOpen(true);
      }
    } finally {client.dispose();}
  }, [ports, selectRemote]);
  const renameRemoteSession = useCallback(
    async (hostId: string, sessionId: string, title: string) => {
      const client = new RemoteHostClient(hostId, ports);
      try {
        await client.request({ op: "claim", sessionId });
        await client.request({ op: "renameSession", sessionId, title });
        await refreshCatalog(hostId);
      } finally {
        client.dispose();
      }
    },
    [ports, refreshCatalog],
  );
  const deleteRemoteSession = useCallback(
    async (hostId: string, projectId: string, sessionId: string) => {
      const client = new RemoteHostClient(hostId, ports);
      try {
        const info = await client.capabilities();
        if (!info.capabilities?.includes("deleteSession")) {
          throw new Error("Update Gyro on the host to delete remote chats.");
        }
        await client.request({ op: "claim", sessionId });
        await client.request({ op: "deleteSession", sessionId });
        setSelection((current) =>
          current?.hostId === hostId && current.sessionId === sessionId
            ? { hostId, projectId }
            : current,
        );
        await refreshCatalog(hostId);
      } finally {
        client.dispose();
      }
    },
    [ports, refreshCatalog],
  );
  const projectSyncKey = useRef<string>();
  const projectSyncedAt = useRef(0);
  const requestedProjects = useRef<Array<{ path: string; name: string }>>();
  const syncProjects = useCallback(
    (projects: Array<{ path: string; name: string }>) => {
      if (!native() && !suppliedPorts) return;
      requestedProjects.current = projects;
      const key = JSON.stringify(projects);
      // The host skips folders it cannot reach (a disconnected disk), so an
      // unchanged list is still re-sent now and then to pick them up later.
      if (
        projectSyncKey.current === key &&
        Date.now() - projectSyncedAt.current < PROJECT_RECONCILE_MS
      )
        return;
      projectSyncKey.current = key;
      projectSyncedAt.current = Date.now();
      void action({ action: "syncProjects", projects }).catch(() => {
        if (projectSyncKey.current === key) projectSyncKey.current = undefined;
        setError(
          "Sidebar projects could not be shared. Try again in Remote access settings.",
        );
      });
    },
    [action, suppliedPorts],
  );
  const hostsProjects = !!(status?.settings.enabled || status?.sshHostingActive);
  useEffect(() => {
    if (!hostsProjects) return;
    let timer: number;
    const reconcile = () => {
      const projects = requestedProjects.current;
      if (projects) syncProjects(projects);
      const untilDue = projects
        ? projectSyncedAt.current + PROJECT_RECONCILE_MS - Date.now()
        : PROJECT_RECONCILE_MS;
      timer = window.setTimeout(reconcile, Math.max(1, untilDue));
    };
    reconcile();
    return () => window.clearTimeout(timer);
  }, [hostsProjects, syncProjects]);
  const focusSession = useCallback((sessionId?: string) => {
    if (!hostsProjects) return;
    void ports.invoke("remote_access_action", { request: { action: "focusSession", sessionId } }).catch(() => {});
  }, [hostsProjects, ports]);
  const activeHost = peers.find(
    (p) =>
      p.id === selection?.hostId &&
      (p.transport === "ssh" || (status?.settings.enabled && p.role !== "client")),
  );
  const selectedSsh = status?.sshHosts?.find(host => host.id === selection?.hostId);
  const sshId = selectedSsh?.id;
  const sshConnected = selectedSsh?.connected;
  useEffect(() => {
    if (!sshId || sshConnected || reconnectPaused.current.has(sshId)) return;
    let stopped = false;
    let pending = false;
    let delay = 1_000;
    let timer: number | undefined;
    const retry = async () => {
      if (stopped || pending || reconnectPaused.current.has(sshId) || document.visibilityState !== "visible") return;
      window.clearTimeout(timer);
      pending = true;
      try {
        await ports.invoke("remote_access_action", {request: {action: "sshConnect", hostId: sshId}});
        if (!stopped) await refresh();
      } catch (reason) {
        if (stopped) return;
        if (/host key|authentication failed|unsupported Gyro|unknown SSH host/i.test(String(reason))) {
          reconnectPaused.current.add(sshId);
          setError(String(reason));
          return;
        }
        timer = window.setTimeout(retry, delay);
        delay = Math.min(30_000, delay * 2);
      } finally { pending = false; }
    };
    void retry();
    window.addEventListener("online", retry);
    window.addEventListener("focus", retry);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      window.removeEventListener("online", retry);
      window.removeEventListener("focus", retry);
    };
  }, [sshId, sshConnected, ports, refresh]);
  useEffect(() => {
    if (selection && status && !activeHost) selectLocal();
  }, [selection, status, activeHost, selectLocal]);
  useEffect(() => {
    if (!selection) return;
    const shortcut = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.defaultPrevented) return;
      if (event.key === ",") {
        event.preventDefault();
        openSettings();
      } else if (event.key.toLowerCase() === "n") {
        event.preventDefault();
        selectRemote({
          hostId: selection.hostId,
          projectId: selection.projectId,
        });
      }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [selection, openSettings, selectRemote]);
  const availableCatalogs = useMemo(() => {
    const discoverableIds = new Set(discoverablePeers.map((peer) => peer.id));
    return catalogs.filter(
      (catalog) => catalog.online && discoverableIds.has(catalog.host.id),
    );
  }, [catalogs, discoverablePeers]);
  const context = useMemo(
    () => ({
      ports,
      status,
      error,
      selectedHost,
      selectHost,
      refresh,
      action,
      openSettings,
      selectRemote,
      refreshCatalog, getCatalog,
      connectedHostIds: availableCatalogs.map((c) => c.host.id),
    }),
    [
      ports,
      status,
      error,
      selectedHost,
      selectHost,
      refresh,
      action,
      openSettings,
      selectRemote,
      refreshCatalog,
      availableCatalogs,
    ],
  );
  const settings = (
    <Suspense fallback={fallback()}>
      <Settings />
    </Suspense>
  );
  const pendingAlert = !settingsOpen
    ? status?.pending?.find(
        (peer) => !dismissedAlerts.includes(`pair:${peer.id}`),
      )
    : undefined;
  const controlAlert =
    !settingsOpen && !pendingAlert && status
      ? Object.entries(status.controls ?? {}).find(
          ([sessionId, control]) =>
            control.owner === "local" &&
            Boolean(control.requestedBy) &&
            !dismissedAlerts.includes(
              `control:${sessionId}:${control.requestedBy}`,
            ),
        )
      : undefined;
  const controlPeerName = controlAlert?.[1].requestedBy
    ? (status?.peers?.find((peer) => peer.id === controlAlert[1].requestedBy)
        ?.name ?? "A paired device")
    : undefined;
  const controlSessionTitle = controlAlert
    ? (status?.sessionTitles?.[controlAlert[0]] ??
      `Session ${controlAlert[0].slice(0, 8)}`)
    : undefined;
  return (
    <RemoteAccessContext.Provider value={context}>
      <RemoteAccessSlots.Provider
        value={{
          settings,
          selectLocal,
          syncProjects,
          openProjectTool: activeHost && selection?.sessionId ? panel => setSelection(current =>
            current && {...current, toolIntent: {panel, id: crypto.randomUUID()}}) : undefined,
          focusSession,
          projectChoices: availableCatalogs.flatMap(({ host, projects }) =>
            projects.map(({ project }) => ({
              key: JSON.stringify([host.id, project.id]),
              hostId: host.id,
              projectId: project.id,
              path: project.path,
              label: project.name,
              hostName: host.name,
            })),
          ),
          selectProject: (key, draft) => {
            for (const catalog of availableCatalogs) {
              const project = catalog.projects.find(
                ({ project }) =>
                  JSON.stringify([catalog.host.id, project.id]) === key,
              );
              if (project) {
                selectRemote({
                  hostId: catalog.host.id,
                  projectId: project.project.id,
                  draft,
                });
                return;
              }
            }
          },
          createSession:
            activeHost && selection
              ? () =>
                  selectRemote({
                    hostId: selection.hostId,
                    projectId: selection.projectId,
                  })
              : undefined,
          projects: (
            <RemoteNavigation
              catalogs={availableCatalogs}
              selection={selection}
              onSelect={selectRemote}
              onContinue={continueOnHost}
              onRenameSession={renameRemoteSession}
              onDeleteSession={deleteRemoteSession}
            />
          ),
          content:
            activeHost && selection ? (
              <Suspense fallback={fallback()}>
                <CheckWorkContext.Provider value={undefined}><CheckWorkActivityContext.Provider value={{}}>
                <Workspace
                  key={activeHost.id}
                  host={activeHost}
                  selection={selection}
                />
                </CheckWorkActivityContext.Provider></CheckWorkContext.Provider>
              </Suspense>
            ) : undefined,
        }}
      >
        {children}
        {(pendingAlert || controlAlert) && (
          <aside
            className="gyro-remote-alert-bar"
            role="status"
            aria-live="polite"
            aria-label="Remote access request"
          >
            {pendingAlert ? (
              <>
                <span>
                  <strong>{pendingAlert.name}</strong> wants to pair with this
                  Mac.
                </span>
                <div className="gyro-remote-actions">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      setDismissedAlerts((old) => [
                        ...old,
                        `pair:${pendingAlert.id}`,
                      ])
                    }
                  >
                    Later
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    onClick={openSettings}
                  >
                    Review
                  </Button>
                </div>
              </>
            ) : controlAlert ? (
              <>
                <span>
                  <strong>{controlPeerName}</strong> asked for control of{" "}
                  <strong>{controlSessionTitle}</strong>.
                </span>
                <div className="gyro-remote-actions">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={alertBusy}
                    onClick={() =>
                      setDismissedAlerts((old) => [
                        ...old,
                        `control:${controlAlert[0]}:${controlAlert[1].requestedBy}`,
                      ])
                    }
                  >
                    Dismiss
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={alertBusy}
                    onClick={() => {
                      if (!controlAlert[1].requestedBy) return;
                      setAlertBusy(true);
                      void action({
                        action: "transfer",
                        sessionId: controlAlert[0],
                        peerId: controlAlert[1].requestedBy,
                      }).finally(() => setAlertBusy(false));
                    }}
                  >
                    Allow
                  </Button>
                </div>
              </>
            ) : null}
          </aside>
        )}
        <Dialog.Root
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          disablePointerDismissal
        >
          <Dialog.Content className="gyro-remote-dialog" size="lg">
            <header className="gyro-remote-dialog-header">
              <Dialog.Title className="gyro-sr-only">Remote access</Dialog.Title>
              <Dialog.Close render={<Button variant="outline" size="sm" />}>
                Close
              </Dialog.Close>
            </header>
            <div className="gyro-settings-surface is-minimal-settings">
              {settings}
            </div>
          </Dialog.Content>
        </Dialog.Root>
      </RemoteAccessSlots.Provider>
    </RemoteAccessContext.Provider>
  );
}

import { useState } from "react";
import { askTextValue, confirmAction } from "@gyro-dev/ui";
import {
  ChevronDown,
  ChevronUp,
  Plus,
} from "@gyro-dev/ui/icons";
import {
  Folder,
  FolderOpen,
} from "../../../../packages/ui/src/workspace-folder-icons";
import {
  SidebarProjectRow,
  SessionSidebarRow,
} from "../../../../packages/ui/src/workspace-sidebar";
import {
  RemoteAccessSlots,
  useRemoteWorkspaceSlots,
} from "../../../../packages/ui/src/remote-access-context";
import type { RemoteCatalog, RemoteSelection } from "./catalog";

export function RemoteNavigation({
  catalogs,
  selection,
  onSelect,
  onContinue,
  onRenameSession,
  onDeleteSession,
}: {
  catalogs: RemoteCatalog[];
  selection?: RemoteSelection;
  onSelect: (selection: RemoteSelection) => void;
  onContinue: (host: RemoteCatalog["host"]) => void;
  onRenameSession?: (
    hostId: string,
    sessionId: string,
    title: string,
  ) => Promise<void>;
  onDeleteSession?: (
    hostId: string,
    projectId: string,
    sessionId: string,
  ) => Promise<void>;
}) {
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [openMenuKey, setOpenMenuKey] = useState<string>();
  const [actionError, setActionError] = useState<string>();
  const slots = useRemoteWorkspaceSlots();
  const [counts, setCounts] = useState<Record<string, number>>({});
  return (
    <>
      {actionError ? (
        <p className="gyro-remote-nav-error" role="alert">
          {actionError}
        </p>
      ) : null}
      {catalogs.map((catalog) => (
        <RemoteAccessSlots.Provider
          key={catalog.host.id}
          value={{
            ...slots,
            projectHost: catalog.host.name,
            projectHostId: catalog.host.id,
            projects: undefined,
          }}
        >
          {catalog.online && catalog.active && (
            <button type="button" className="gyro-sidebar-more-button"
              onClick={() => onContinue(catalog.host)}>
              Continue on {catalog.host.name}
            </button>
          )}
          {catalog.projects.map(({ project, sessions }) => {
            const key = `${catalog.host.id}:${project.id}`;
            const isCollapsed = collapsed.includes(key);
            const count = counts[key] ?? 5;
            const ordered = [...sessions].sort(
              (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
            );
            const visible = ordered.slice(0, count);
            const active =
              selection?.hostId === catalog.host.id &&
              selection.projectId === project.id
                ? ordered.find((s) => s.id === selection.sessionId)
                : undefined;
            if (active && !visible.includes(active))
              visible.splice(Math.max(0, count - 1), 1, active);

            return (
              <div className="gyro-sidebar-project-group" key={key}>
                <div className="gyro-remote-project-header">
                  <SidebarProjectRow
                    icon={isCollapsed ? Folder : FolderOpen}
                    isCollapsed={isCollapsed}
                    label={project.name}
                    onClick={() => {
                      setCollapsed((old) =>
                        isCollapsed
                          ? old.filter((id) => id !== key)
                          : [...old, key],
                      );
                    }}
                  />
                  <button
                    type="button"
                    className="gyro-remote-project-new"
                    aria-label={`New chat in ${project.name}, remote on ${catalog.host.name}`}
                    title={`New chat in ${project.name}`}
                    onClick={() =>
                      onSelect({
                        hostId: catalog.host.id,
                        projectId: project.id,
                      })
                    }
                  >
                    <Plus size={13} aria-hidden />
                  </button>
                </div>
                {!isCollapsed ? (
                  <div className="gyro-sidebar-project-children">
                    {visible.map((session) => {
                      const sessionKey = `${key}:${session.id}`;
                      return (
                        <SessionSidebarRow
                          key={session.id}
                          session={session}
                          isNested
                          isPinned={false}
                          isMenuOpen={openMenuKey === sessionKey}
                          isSending={catalog.online && Boolean(session.running)}
                          isActive={
                            selection?.hostId === catalog.host.id &&
                            selection.projectId === project.id &&
                            selection.sessionId === session.id
                          }
                          onMenuToggle={
                            onRenameSession || onDeleteSession
                              ? () =>
                                  setOpenMenuKey((current) =>
                                    current === sessionKey
                                      ? undefined
                                      : sessionKey,
                                  )
                              : undefined
                          }
                          onMenuClose={() => setOpenMenuKey(undefined)}
                          onRename={
                            onRenameSession
                              ? () => {
                                  setOpenMenuKey(undefined);
                                  setActionError(undefined);
                                  void askTextValue({
                                    title: "Rename remote chat",
                                    initialValue: session.title,
                                  }).then((next) => {
                                    const trimmed = next?.trim();
                                    if (!trimmed || trimmed === session.title)
                                      return;
                                    void onRenameSession(
                                      catalog.host.id,
                                      session.id,
                                      trimmed,
                                    ).catch((reason) =>
                                      setActionError(String(reason)),
                                    );
                                  });
                                }
                              : undefined
                          }
                          onDelete={
                            onDeleteSession
                              ? () => {
                                  setOpenMenuKey(undefined);
                                  setActionError(undefined);
                                  void confirmAction(
                                    `Delete “${session.title}” on ${catalog.host.name}?`,
                                  ).then((yes) => {
                                    if (!yes) return;
                                    void onDeleteSession(
                                      catalog.host.id,
                                      project.id,
                                      session.id,
                                    ).catch((reason) =>
                                      setActionError(String(reason)),
                                    );
                                  });
                                }
                              : undefined
                          }
                          onSelect={() =>
                            onSelect({
                              hostId: catalog.host.id,
                              projectId: project.id,
                              sessionId: session.id,
                            })
                          }
                        />
                      );
                    })}
                    {sessions.length > count || count > 5 ? (
                      <div className="gyro-sidebar-more-actions">
                        {sessions.length > count ? (
                          <button
                            type="button"
                            className="gyro-sidebar-more-button"
                            aria-expanded={count > 5}
                            aria-label={`Show more chats in ${project.name}, remote on ${catalog.host.name}`}
                            onClick={() =>
                              setCounts((old) => ({
                                ...old,
                                [key]: count + 15,
                              }))
                            }
                          >
                            <ChevronDown size={12} aria-hidden />
                            <span>more</span>
                          </button>
                        ) : null}
                        {count > 5 ? (
                          <button
                            type="button"
                            className="gyro-sidebar-more-button"
                            aria-label={`Show fewer chats in ${project.name}, remote on ${catalog.host.name}`}
                            onClick={() =>
                              setCounts((old) => ({ ...old, [key]: 5 }))
                            }
                          >
                            <ChevronUp size={12} aria-hidden />
                            <span>less</span>
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                    {!sessions.length ? (
                      <span className="gyro-sidebar-mini-copy">
                        No chats yet
                      </span>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })}
        </RemoteAccessSlots.Provider>
      ))}
    </>
  );
}

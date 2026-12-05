import { useCallback, useEffect, useMemo, useState } from "react";
import { askConfirmation } from "../confirm-dialog";
import { askTextValue } from "../text-prompt";
import {
  ArrowLeft,
  Check,
  CodeXml,
  Copy,
  Download,
  Eye,
  FileCode2,
  FileText,
  Globe2,
  History,
  Layers,
  ListChecks,
  MessageSquare,
  Network,
  Pencil,
  Pin,
  Plus,
  RotateCcw,
  Table2,
  Terminal,
  Trash2,
  X,
} from "../icons";
import { SearchField, SegmentedControl } from "../primitives/controls";
import { designToDocument, parseDesignDoc } from "../canvas-design";
import { Button, IconButton } from "../primitives/button";
import { Empty } from "../primitives/feedback";
import { ArtifactContentRenderer } from "./artifact-renderer";
import type {
  ArtifactCanvasFormat,
  ArtifactRevision,
  ArtifactsRuntime,
  StoredArtifact,
  StoredArtifactSummary,
} from "./types";
import "./artifacts.css";

type ArtifactsFilterTab =
  | "all"
  | "html"
  | "markdown"
  | "code"
  | "table"
  | "diagram"
  | "pinned"
  | "trash";

type BrowseViewMode = "grid" | "list";

export type ArtifactsPageProps = {
  runtime?: ArtifactsRuntime;
  activeWorkspacePath?: string;
  activeSessionId?: string;
  sessions?: Array<{ id: string; title: string; workspacePath: string }>;
  initialSelection?: { sessionId: string; artifactId: string };
  onSelectionConsumed?: () => void;
  onOpenSession?: (sessionId: string) => void;
  onOpenExternalUrl?: (url: string) => void;
  /** Sends a decision option's prompt to the chat that made the artifact. */
  onChooseDecisionOption?: (sessionId: string, prompt: string) => void;
};

export function ArtifactsPage({
  runtime,
  activeWorkspacePath,
  activeSessionId,
  sessions = [],
  initialSelection,
  onSelectionConsumed,
  onOpenSession,
  onOpenExternalUrl,
  onChooseDecisionOption,
}: ArtifactsPageProps) {
  const [scope, setScope] = useState<"workspace" | "all">(
    activeWorkspacePath ? "workspace" : "all",
  );
  const [filterTab, setFilterTab] = useState<ArtifactsFilterTab>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [viewMode, setViewMode] = useState<BrowseViewMode>("grid");
  const [items, setItems] = useState<StoredArtifactSummary[]>([]);
  const [loading, setLoading] = useState(Boolean(runtime));
  const [error, setError] = useState<string>();

  const [selectedKey, setSelectedKey] = useState<{
    sessionId: string;
    artifactId: string;
  }>();
  const [detail, setDetail] = useState<StoredArtifact>();
  const [revisions, setRevisions] = useState<ArtifactRevision[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);

  const [mode, setMode] = useState<"preview" | "code" | "edit">("preview");
  const [draftTitle, setDraftTitle] = useState("");
  const [draftContent, setDraftContent] = useState("");
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [previewRevision, setPreviewRevision] = useState<ArtifactRevision>();
  const [statusNotice, setStatusNotice] = useState<string>();
  const [undoDelete, setUndoDelete] = useState<{
    sessionId: string;
    artifactId: string;
    title: string;
  }>();

  const [createOpen, setCreateOpen] = useState(false);
  const [createTitle, setCreateTitle] = useState("");
  const [createFormat, setCreateFormat] =
    useState<ArtifactCanvasFormat>("markdown");
  const [createLanguage, setCreateLanguage] = useState("");
  const [createContent, setCreateContent] = useState("");
  const [createSessionId, setCreateSessionId] = useState(
    activeSessionId ?? sessions[0]?.id ?? "",
  );
  const [creating, setCreating] = useState(false);

  const workspaceLabel = useMemo(() => {
    if (!activeWorkspacePath) return "This workspace";
    const parts = activeWorkspacePath.split(/[\\/]/).filter(Boolean);
    return parts[parts.length - 1] || "This workspace";
  }, [activeWorkspacePath]);

  const canCreate = Boolean(
    runtime && (activeSessionId || sessions.length > 0),
  );

  useEffect(() => {
    if (!createSessionId && (activeSessionId || sessions[0]?.id)) {
      setCreateSessionId(activeSessionId ?? sessions[0]?.id ?? "");
    }
  }, [activeSessionId, createSessionId, sessions]);

  useEffect(() => {
    if (!initialSelection) return;
    setSelectedKey(initialSelection);
    setFilterTab("all");
    onSelectionConsumed?.();
  }, [initialSelection, onSelectionConsumed]);

  const loadList = useCallback(async () => {
    if (!runtime) {
      setItems([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(undefined);
    try {
      const params: Parameters<ArtifactsRuntime["list"]>[0] = {
        workspacePath:
          scope === "workspace" && activeWorkspacePath
            ? activeWorkspacePath
            : undefined,
        query: searchQuery.trim() || undefined,
        pinnedOnly: filterTab === "pinned",
        onlyDeleted: filterTab === "trash",
        limit: 200,
      };
      if (
        filterTab === "html" ||
        filterTab === "markdown" ||
        filterTab === "code"
      ) {
        params.kind = "canvas";
        params.format = filterTab;
      } else if (filterTab === "table" || filterTab === "diagram") {
        params.kind = filterTab;
      }
      const page = await runtime.list(params);
      setItems(page.items);
    } catch (err) {
      setError(
        `Could not load artifacts. ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setLoading(false);
    }
  }, [activeWorkspacePath, filterTab, runtime, scope, searchQuery]);

  useEffect(() => {
    const timer = window.setTimeout(
      () => {
        void loadList();
      },
      searchQuery ? 140 : 0,
    );
    return () => window.clearTimeout(timer);
  }, [loadList, searchQuery]);

  const loadDetail = useCallback(
    async (sessionId: string, artifactId: string) => {
      if (!runtime) return;
      setDetailLoading(true);
      setPreviewRevision(undefined);
      try {
        const res = await runtime.get(sessionId, artifactId, true);
        setDetail(res.artifact);
        setRevisions(res.revisions);
        setDraftTitle(res.artifact.title);
        setDraftContent(res.artifact.content);
        setMode(
          res.artifact.kind === "canvas" && res.artifact.format === "text"
            ? "edit"
            : "preview",
        );
      } catch (err) {
        setError(
          `Could not load artifact. ${err instanceof Error ? err.message : String(err)}`,
        );
      } finally {
        setDetailLoading(false);
      }
    },
    [runtime],
  );

  useEffect(() => {
    if (!runtime) return;
    return runtime.subscribe((event) => {
      void loadList();
      if (
        selectedKey &&
        event.sessionId === selectedKey.sessionId &&
        event.artifactId === selectedKey.artifactId
      ) {
        if (event.action === "purged") {
          setSelectedKey(undefined);
          setDetail(undefined);
          setRevisions([]);
          setHistoryOpen(false);
        } else {
          void loadDetail(event.sessionId, event.artifactId);
        }
      }
    });
  }, [loadDetail, loadList, runtime, selectedKey]);

  useEffect(() => {
    if (!selectedKey) {
      setDetail(undefined);
      setRevisions([]);
      setPreviewRevision(undefined);
      setHistoryOpen(false);
      return;
    }
    void loadDetail(selectedKey.sessionId, selectedKey.artifactId);
  }, [loadDetail, selectedKey]);

  useEffect(() => {
    if (!selectedKey || createOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      setSelectedKey(undefined);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [createOpen, selectedKey]);

  const { pinnedItems, recentItems, splitGroups } = useMemo(() => {
    const canSplit = filterTab !== "pinned" && filterTab !== "trash";
    if (!canSplit) {
      return { pinnedItems: [], recentItems: items, splitGroups: false };
    }
    const pinned = items.filter((item) => item.pinned);
    const recent = items.filter((item) => !item.pinned);
    return {
      pinnedItems: pinned,
      recentItems: recent,
      splitGroups: pinned.length > 0 && recent.length > 0,
    };
  }, [filterTab, items]);

  const isDirty =
    Boolean(detail) &&
    !detail?.deletedAt &&
    (draftTitle !== detail?.title || draftContent !== detail?.content);

  const handleSaveEdits = async () => {
    if (!runtime || !detail || !isDirty) return;
    setSaving(true);
    setError(undefined);
    try {
      const res = await runtime.update({
        sessionId: detail.sessionId,
        artifactId: detail.artifactId,
        title: draftTitle.trim() || detail.title,
        content: draftContent,
        expectedRevision: detail.revision,
        changeNote: "Edited on Artifacts page",
      });
      setDetail(res.artifact);
      setRevisions(res.revisions);
      setDraftTitle(res.artifact.title);
      setDraftContent(res.artifact.content);
      setStatusNotice(`Saved revision v${res.artifact.revision}.`);
      void loadList();
    } catch (err) {
      setError(
        `Could not save changes. ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setSaving(false);
    }
  };

  const handleTogglePin = async () => {
    if (!runtime || !detail || detail.deletedAt) return;
    try {
      const res = await runtime.update({
        sessionId: detail.sessionId,
        artifactId: detail.artifactId,
        pinned: !detail.pinned,
      });
      setDetail(res.artifact);
      void loadList();
    } catch (err) {
      setError(
        `Could not update pin state. ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  const handleDelete = async (permanent: boolean) => {
    if (!runtime || !detail) return;
    if (permanent) {
      const confirmed = await askConfirmation({
        title: "Delete artifact permanently?",
        message: `Remove "${detail.title}" and all ${revisions.length || detail.revision} saved revisions. This cannot be undone.`,
        confirmLabel: "Delete permanently",
        cancelLabel: "Keep artifact",
        tone: "danger",
      });
      if (!confirmed) return;
    }
    try {
      await runtime.delete(detail.sessionId, detail.artifactId, permanent);
      if (!permanent) {
        setUndoDelete({
          sessionId: detail.sessionId,
          artifactId: detail.artifactId,
          title: detail.title,
        });
      } else {
        setStatusNotice(`Permanently deleted "${detail.title}".`);
      }
      setSelectedKey(undefined);
      setDetail(undefined);
      setRevisions([]);
      setHistoryOpen(false);
      void loadList();
    } catch (err) {
      setError(
        `Could not delete artifact. ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  const handleRestoreDeleted = async (
    sessionId: string,
    artifactId: string,
  ) => {
    if (!runtime) return;
    try {
      const res = await runtime.restore(sessionId, artifactId);
      setUndoDelete(undefined);
      setFilterTab("all");
      setSelectedKey({ sessionId, artifactId });
      setDetail(res.artifact);
      setRevisions(res.revisions);
      setStatusNotice(`Restored "${res.artifact.title}".`);
      void loadList();
    } catch (err) {
      setError(
        `Could not restore artifact. ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  const handleRestoreRevision = async (rev: ArtifactRevision) => {
    if (!runtime || !detail) return;
    try {
      const res = await runtime.restoreRevision(
        detail.sessionId,
        detail.artifactId,
        rev.revision,
      );
      setDetail(res.artifact);
      setRevisions(res.revisions);
      setDraftTitle(res.artifact.title);
      setDraftContent(res.artifact.content);
      setPreviewRevision(undefined);
      setHistoryOpen(false);
      setStatusNotice(
        `Restored v${rev.revision} as v${res.artifact.revision}.`,
      );
      void loadList();
    } catch (err) {
      setError(
        `Could not restore revision. ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  const handleExportToWorkspace = async () => {
    if (!runtime || !detail) return;
    const ext = extensionForArtifact(detail);
    const suggested = `artifacts/${detail.artifactId}.${ext}`;
    const relativePath = await askTextValue({
      title: "Save artifact to workspace",
      label: "Workspace-relative file path",
      initialValue: suggested,
      confirmLabel: "Save file",
    });
    if (!relativePath?.trim()) return;
    // A design stores a scene; the backend writes `content` as the page.
    const design =
      detail.kind === "canvas" && detail.format === "design"
        ? parseDesignDoc(detail.content)
        : undefined;
    if (design && !("doc" in design)) {
      setError(`Could not save to workspace. ${design.error}`);
      return;
    }
    try {
      const res = await runtime.exportToWorkspace({
        sessionId: detail.sessionId,
        artifactId: detail.artifactId,
        relativePath: relativePath.trim(),
        workspacePath: detail.workspacePath || activeWorkspacePath,
        ...(design ? { content: designToDocument(design.doc) } : {}),
      });
      setStatusNotice(`Saved to ${res.relativePath}.`);
    } catch (err) {
      setError(
        `Could not save to workspace. ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  const handleCreateSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (
      !runtime ||
      !createSessionId ||
      !createTitle.trim() ||
      !createContent.trim()
    ) {
      return;
    }
    setCreating(true);
    setError(undefined);
    try {
      const targetSession = sessions.find((s) => s.id === createSessionId);
      const res = await runtime.create({
        sessionId: createSessionId,
        workspacePath: targetSession?.workspacePath || activeWorkspacePath,
        kind: "canvas",
        format: createFormat,
        language:
          createFormat === "code"
            ? createLanguage.trim() || undefined
            : undefined,
        title: createTitle.trim(),
        content: createContent,
      });
      setCreateOpen(false);
      setCreateTitle("");
      setCreateContent("");
      setCreateLanguage("");
      setFilterTab("all");
      setSelectedKey({
        sessionId: res.artifact.sessionId,
        artifactId: res.artifact.artifactId,
      });
      setDetail(res.artifact);
      setRevisions(res.revisions);
      setStatusNotice(`Created "${res.artifact.title}".`);
      void loadList();
    } catch (err) {
      setError(
        `Could not create artifact. ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setCreating(false);
    }
  };

  const activeContent = previewRevision
    ? previewRevision.content
    : (detail?.content ?? "");
  const activeTitle = previewRevision
    ? previewRevision.title
    : (detail?.title ?? "");

  const isFiltered = Boolean(searchQuery.trim()) || filterTab !== "all";
  const inFocusView = Boolean(selectedKey);

  const openItem = (item: StoredArtifactSummary) => {
    setSelectedKey({
      sessionId: item.sessionId,
      artifactId: item.artifactId,
    });
  };

  const renderCollection = (list: StoredArtifactSummary[]) => {
    if (viewMode === "list") {
      return (
        <ul className="gyro-artifacts-index">
          {list.map((item) => (
            <li key={`${item.sessionId}:${item.artifactId}`}>
              <button
                className="gyro-artifact-index-row"
                onClick={() => openItem(item)}
                type="button"
              >
                <span className="gyro-artifact-index-icon" aria-hidden="true">
                  {renderArtifactKindIcon(item.kind, item.format)}
                </span>
                <span className="gyro-artifact-index-title">
                  <span>{item.title}</span>
                  {item.pinned ? (
                    <Pin
                      className="gyro-artifact-pin-mark"
                      aria-label="Pinned"
                      size={12}
                    />
                  ) : null}
                </span>
                <span className="gyro-artifact-index-chat">
                  {item.sessionTitle ?? ""}
                </span>
                <span className="gyro-artifact-index-kind">
                  <span>{artifactTypeBadge(item.kind, item.format)}</span>
                  <span className="gyro-artifact-index-rev">
                    v{item.revision}
                  </span>
                </span>
                <span className="gyro-artifact-index-time">
                  {formatRelativeTime(item.updatedAt)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      );
    }

    return (
      <div className="gyro-artifacts-grid">
        {list.map((item) => (
          <button
            key={`${item.sessionId}:${item.artifactId}`}
            className="gyro-artifact-card"
            onClick={() => openItem(item)}
            type="button"
          >
            <div className="gyro-artifact-card-preview" aria-hidden="true">
              {renderCardThumbnail(item)}
            </div>
            <div className="gyro-artifact-card-footer">
              <div className="gyro-artifact-card-top">
                <strong className="gyro-artifact-card-title">
                  {item.title}
                </strong>
                {item.pinned ? (
                  <Pin
                    className="gyro-artifact-pin-mark"
                    aria-label="Pinned"
                    size={12}
                  />
                ) : null}
              </div>
              <div className="gyro-artifact-card-sub">
                <span>{artifactTypeBadge(item.kind, item.format)}</span>
                <span>v{item.revision}</span>
                {item.sessionTitle ? (
                  <span className="gyro-artifact-card-chat">
                    {item.sessionTitle}
                  </span>
                ) : null}
                <span>{formatRelativeTime(item.updatedAt)}</span>
              </div>
            </div>
          </button>
        ))}
      </div>
    );
  };

  return (
    <div className="gyro-artifacts-page">
      {inFocusView ? (
        <header className="gyro-artifacts-bar">
          <div className="gyro-artifacts-bar-left">
            <Button
              leading={<ArrowLeft aria-hidden="true" />}
              onClick={() => setSelectedKey(undefined)}
              size="sm"
              variant="ghost"
            >
              Artifacts
            </Button>
            <span className="gyro-artifacts-divider" aria-hidden="true" />
            {detail ? (
              mode === "edit" && !detail.deletedAt ? (
                <input
                  aria-label="Artifact title"
                  className="gyro-artifact-title-input"
                  value={draftTitle}
                  onChange={(event) => setDraftTitle(event.target.value)}
                />
              ) : (
                <div className="gyro-artifact-focus-heading">
                  <h2>{activeTitle}</h2>
                  <p className="gyro-artifact-inline-meta">
                    <span>{artifactTypeBadge(detail.kind, detail.format)}</span>
                    <span>
                      v
                      {previewRevision
                        ? previewRevision.revision
                        : detail.revision}
                    </span>
                    <span>{formatByteCount(activeContent.length)}</span>
                    {detail.sessionTitle ? (
                      <span>{detail.sessionTitle}</span>
                    ) : null}
                  </p>
                </div>
              )
            ) : (
              <span className="gyro-artifact-inline-meta">
                {detailLoading ? "Loading…" : "Artifact"}
              </span>
            )}
          </div>

          {detail ? (
            <div className="gyro-artifacts-bar-right">
              {detail.deletedAt ? (
                <>
                  <Button
                    leading={<RotateCcw aria-hidden="true" />}
                    onClick={() =>
                      void handleRestoreDeleted(
                        detail.sessionId,
                        detail.artifactId,
                      )
                    }
                    size="sm"
                  >
                    Restore
                  </Button>
                  <Button
                    leading={<Trash2 aria-hidden="true" />}
                    onClick={() => void handleDelete(true)}
                    size="sm"
                    variant="destructive-outline"
                  >
                    Delete permanently
                  </Button>
                </>
              ) : (
                <>
                  <SegmentedControl
                    aria-label="Artifact view mode"
                    onValueChange={(next) => {
                      if (next === "edit") setPreviewRevision(undefined);
                      setMode(next);
                    }}
                    options={[
                      {
                        value: "preview",
                        label: "Preview",
                        icon: <Eye aria-hidden="true" size={14} />,
                      },
                      {
                        value: "code",
                        label: "Source",
                        icon: <CodeXml aria-hidden="true" size={14} />,
                      },
                      {
                        value: "edit",
                        label: "Edit",
                        icon: <Pencil aria-hidden="true" size={14} />,
                      },
                    ]}
                    size="sm"
                    value={mode}
                  />

                  {isDirty ? (
                    <Button
                      disabled={saving}
                      onClick={() => void handleSaveEdits()}
                      size="sm"
                    >
                      {saving ? "Saving…" : "Save"}
                    </Button>
                  ) : null}

                  <div className="gyro-artifacts-icon-cluster">
                    <IconButton
                      aria-pressed={detail.pinned}
                      label={detail.pinned ? "Unpin artifact" : "Pin artifact"}
                      onClick={() => void handleTogglePin()}
                      size="sm"
                      title={detail.pinned ? "Unpin" : "Pin"}
                      variant="ghost"
                    >
                      <Pin />
                    </IconButton>
                    <IconButton
                      aria-pressed={historyOpen}
                      label="Revision history"
                      onClick={() => setHistoryOpen((open) => !open)}
                      size="sm"
                      title="Revisions"
                      variant="ghost"
                    >
                      <History />
                    </IconButton>
                    <IconButton
                      label={copied ? "Copied" : "Copy artifact content"}
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(activeContent);
                          setCopied(true);
                          window.setTimeout(() => setCopied(false), 1600);
                        } catch {
                          setCopied(false);
                        }
                      }}
                      size="sm"
                      title={copied ? "Copied" : "Copy"}
                      variant="ghost"
                    >
                      {copied ? <Check /> : <Copy />}
                    </IconButton>
                    <IconButton
                      label="Save to workspace"
                      onClick={() => void handleExportToWorkspace()}
                      size="sm"
                      title="Save to workspace"
                      variant="ghost"
                    >
                      <Download />
                    </IconButton>
                    <IconButton
                      className="gyro-artifacts-delete"
                      label="Delete artifact"
                      onClick={() => void handleDelete(false)}
                      size="sm"
                      title="Move to Trash"
                      variant="ghost"
                    >
                      <Trash2 />
                    </IconButton>
                  </div>

                  {onOpenSession ? (
                    <Button
                      leading={<MessageSquare aria-hidden="true" />}
                      onClick={() => onOpenSession(detail.sessionId)}
                      size="sm"
                      variant="outline"
                    >
                      Open chat
                    </Button>
                  ) : null}
                </>
              )}
            </div>
          ) : null}
        </header>
      ) : (
        <header className="gyro-artifacts-bar">
          <div className="gyro-artifacts-bar-left">
            <h1 className="gyro-artifacts-bar-title">Artifacts</h1>
            {activeWorkspacePath ? (
              <>
                <span className="gyro-artifacts-divider" aria-hidden="true" />
                <select
                  aria-label="Artifact workspace scope"
                  className="gyro-artifacts-ghost-select"
                  value={scope}
                  onChange={(event) =>
                    setScope(event.target.value as "workspace" | "all")
                  }
                >
                  <option value="workspace">{workspaceLabel}</option>
                  <option value="all">All workspaces</option>
                </select>
              </>
            ) : null}
          </div>

          <div className="gyro-artifacts-bar-right">
            <SearchField
              aria-label="Search artifacts"
              className="gyro-artifacts-search"
              onValueChange={setSearchQuery}
              placeholder="Search"
              size="sm"
              value={searchQuery}
            />

            <select
              aria-label="Filter artifacts"
              className="gyro-artifact-select gyro-artifacts-filter-select"
              value={filterTab}
              onChange={(event) =>
                setFilterTab(event.target.value as ArtifactsFilterTab)
              }
            >
              <option value="all">All types</option>
              <option value="html">Prototypes</option>
              <option value="markdown">Documents</option>
              <option value="code">Code</option>
              <option value="table">Tables</option>
              <option value="diagram">Diagrams</option>
              <option value="pinned">Pinned</option>
              <option value="trash">Trash</option>
            </select>

            <SegmentedControl
              aria-label="Artifact layout"
              className="gyro-artifacts-layout"
              onValueChange={setViewMode}
              options={[
                {
                  value: "grid",
                  label: null,
                  icon: <GridIcon />,
                  ariaLabel: "Gallery",
                },
                {
                  value: "list",
                  label: null,
                  icon: <ListIcon />,
                  ariaLabel: "List",
                },
              ]}
              size="sm"
              value={viewMode}
            />

            <IconButton
              disabled={!canCreate}
              label="New artifact"
              onClick={() => setCreateOpen(true)}
              size="sm"
              title="New artifact"
              variant="outline"
            >
              <Plus />
            </IconButton>
          </div>
        </header>
      )}

      {error ? (
        <div className="gyro-artifacts-banner is-error" role="alert">
          <span>{error}</span>
          <Button onClick={() => setError(undefined)} size="sm" variant="ghost">
            Dismiss
          </Button>
        </div>
      ) : null}

      {undoDelete ? (
        <div className="gyro-artifacts-banner" role="status">
          <span>Moved &ldquo;{undoDelete.title}&rdquo; to Trash.</span>
          <div className="gyro-artifacts-banner-actions">
            <Button
              leading={<RotateCcw aria-hidden="true" />}
              onClick={() =>
                void handleRestoreDeleted(
                  undoDelete.sessionId,
                  undoDelete.artifactId,
                )
              }
              size="sm"
              variant="outline"
            >
              Undo
            </Button>
            <IconButton
              label="Dismiss notification"
              onClick={() => setUndoDelete(undefined)}
              size="sm"
              title="Dismiss"
              variant="ghost"
            >
              <X />
            </IconButton>
          </div>
        </div>
      ) : statusNotice ? (
        <div className="gyro-artifacts-banner" role="status">
          <span>{statusNotice}</span>
          <IconButton
            label="Dismiss status"
            onClick={() => setStatusNotice(undefined)}
            size="sm"
            title="Dismiss"
            variant="ghost"
          >
            <X />
          </IconButton>
        </div>
      ) : null}

      {inFocusView ? (
        <section
          className="gyro-artifacts-detail-pane"
          aria-label="Artifact inspector"
        >
          {!detail ? (
            <Empty
              size="compact"
              title={
                detailLoading ? "Loading artifact…" : "Artifact unavailable."
              }
            />
          ) : (
            <>
              {previewRevision ? (
                <div className="gyro-artifacts-banner" role="status">
                  <span>
                    Viewing revision v{previewRevision.revision} (
                    {formatRelativeTime(previewRevision.createdAt)})
                    {previewRevision.changeNote
                      ? ` · ${previewRevision.changeNote}`
                      : ""}
                  </span>
                  <div className="gyro-artifacts-banner-actions">
                    <Button
                      onClick={() =>
                        void handleRestoreRevision(previewRevision)
                      }
                      size="sm"
                    >
                      Restore revision
                    </Button>
                    <Button
                      onClick={() => setPreviewRevision(undefined)}
                      size="sm"
                      variant="ghost"
                    >
                      Back to latest
                    </Button>
                  </div>
                </div>
              ) : null}

              <div className="gyro-artifact-detail-body-wrap">
                <div className="gyro-artifact-detail-body">
                  {mode === "edit" && !detail.deletedAt ? (
                    <textarea
                      aria-label={`${detail.title} content editor`}
                      className={`gyro-artifact-editor${detail.format === "html" || detail.format === "code" || detail.kind !== "canvas" ? " is-mono" : ""}`}
                      spellCheck={
                        detail.format === "text" || detail.format === "markdown"
                      }
                      value={draftContent}
                      onChange={(event) => setDraftContent(event.target.value)}
                    />
                  ) : (
                    <ArtifactContentRenderer
                      content={activeContent}
                      format={
                        (previewRevision?.format ?? detail.format) as
                          ArtifactCanvasFormat | undefined
                      }
                      kind={detail.kind}
                      language={previewRevision?.language ?? detail.language}
                      onChooseOption={
                        onChooseDecisionOption
                          ? (prompt) =>
                              onChooseDecisionOption(detail.sessionId, prompt)
                          : undefined
                      }
                      onOpenExternalUrl={onOpenExternalUrl}
                      title={activeTitle}
                      viewMode={mode === "code" ? "code" : "preview"}
                    />
                  )}
                </div>

                {historyOpen ? (
                  <aside
                    className="gyro-artifact-history-drawer"
                    aria-label="Revision history"
                  >
                    <header>
                      <strong>Revisions ({revisions.length})</strong>
                      <IconButton
                        label="Close revision history"
                        onClick={() => setHistoryOpen(false)}
                        size="sm"
                        title="Close"
                        variant="ghost"
                      >
                        <X />
                      </IconButton>
                    </header>
                    <ul>
                      {revisions.map((rev) => {
                        const isLatest = rev.revision === detail.revision;
                        const isViewing =
                          previewRevision?.revision === rev.revision ||
                          (!previewRevision && isLatest);
                        return (
                          <li key={rev.revision}>
                            <button
                              className={`gyro-artifact-history-row${isViewing ? " is-active" : ""}`}
                              onClick={() =>
                                setPreviewRevision(isLatest ? undefined : rev)
                              }
                              type="button"
                            >
                              <div className="gyro-artifact-history-head">
                                <strong>v{rev.revision}</strong>
                                <span>
                                  {rev.source === "model" ? "AI" : "You"} ·{" "}
                                  {formatRelativeTime(rev.createdAt)}
                                </span>
                              </div>
                              {rev.changeNote ? <p>{rev.changeNote}</p> : null}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </aside>
                ) : null}
              </div>
            </>
          )}
        </section>
      ) : (
        <main className="gyro-artifacts-browse" aria-label="Artifacts library">
          {loading && !items.length ? (
            <Empty size="compact" title="Loading artifacts…" />
          ) : !items.length ? (
            <Empty
              actions={
                isFiltered ? (
                  <Button
                    onClick={() => {
                      setSearchQuery("");
                      setFilterTab("all");
                    }}
                    size="sm"
                    variant="outline"
                  >
                    Clear filters
                  </Button>
                ) : canCreate ? (
                  <Button
                    leading={<Plus aria-hidden="true" />}
                    onClick={() => setCreateOpen(true)}
                    size="sm"
                  >
                    New artifact
                  </Button>
                ) : null
              }
              description={
                filterTab === "trash"
                  ? "Deleted artifacts stay here until you restore or remove them permanently."
                  : isFiltered
                    ? "Try a different search term or reset the filter."
                    : "Prototypes, documents, code, tables, and diagrams from your chats appear here."
              }
              icon={<Layers />}
              title={
                filterTab === "trash"
                  ? "Trash is empty"
                  : isFiltered
                    ? "No matching artifacts"
                    : "No artifacts yet"
              }
            />
          ) : splitGroups ? (
            <div className="gyro-artifacts-sections">
              <section>
                <h2 className="gyro-artifacts-section-label">Pinned</h2>
                {renderCollection(pinnedItems)}
              </section>
              <section>
                <h2 className="gyro-artifacts-section-label">Recent</h2>
                {renderCollection(recentItems)}
              </section>
            </div>
          ) : (
            renderCollection(items)
          )}
        </main>
      )}

      {createOpen ? (
        <div
          className="gyro-artifact-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="New artifact"
        >
          <form
            className="gyro-artifact-modal"
            onSubmit={(e) => void handleCreateSubmit(e)}
          >
            <header>
              <h2>New artifact</h2>
              <IconButton
                label="Close dialog"
                onClick={() => setCreateOpen(false)}
                size="sm"
                title="Close"
                variant="ghost"
              >
                <X />
              </IconButton>
            </header>
            <div className="gyro-artifact-modal-fields">
              <label>
                Title
                <input
                  autoFocus
                  className="gyro-artifact-input"
                  placeholder="e.g. Pricing calculator"
                  required
                  value={createTitle}
                  onChange={(event) => setCreateTitle(event.target.value)}
                />
              </label>
              <div className="gyro-artifact-modal-row">
                <label>
                  Format
                  <select
                    className="gyro-artifact-select"
                    value={createFormat}
                    onChange={(event) =>
                      setCreateFormat(
                        event.target.value as ArtifactCanvasFormat,
                      )
                    }
                  >
                    <option value="markdown">Markdown document</option>
                    <option value="html">HTML prototype</option>
                    <option value="code">Code snippet</option>
                    <option value="text">Plain text</option>
                  </select>
                </label>
                {createFormat === "code" ? (
                  <label>
                    Language
                    <input
                      className="gyro-artifact-input"
                      placeholder="typescript, rust, sql…"
                      value={createLanguage}
                      onChange={(event) =>
                        setCreateLanguage(event.target.value)
                      }
                    />
                  </label>
                ) : null}
                {sessions.length > 0 ? (
                  <label>
                    Attach to chat
                    <select
                      className="gyro-artifact-select"
                      value={createSessionId}
                      onChange={(event) =>
                        setCreateSessionId(event.target.value)
                      }
                    >
                      {sessions.map((session) => (
                        <option key={session.id} value={session.id}>
                          {session.title}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
              </div>
              <label>
                Content
                <textarea
                  className="gyro-artifact-modal-textarea"
                  placeholder="Write or paste content…"
                  required
                  rows={10}
                  value={createContent}
                  onChange={(event) => setCreateContent(event.target.value)}
                />
              </label>
            </div>
            <footer>
              <Button
                onClick={() => setCreateOpen(false)}
                size="sm"
                variant="ghost"
              >
                Cancel
              </Button>
              <Button
                disabled={
                  creating || !createTitle.trim() || !createContent.trim()
                }
                size="sm"
                type="submit"
              >
                {creating ? "Creating…" : "Create artifact"}
              </Button>
            </footer>
          </form>
        </div>
      ) : null}
    </div>
  );
}

function GridIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      aria-hidden="true"
    >
      <rect x="2.25" y="2.25" width="4.75" height="4.75" rx="1" />
      <rect x="9" y="2.25" width="4.75" height="4.75" rx="1" />
      <rect x="2.25" y="9" width="4.75" height="4.75" rx="1" />
      <rect x="9" y="9" width="4.75" height="4.75" rx="1" />
    </svg>
  );
}

function ListIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      aria-hidden="true"
    >
      <path d="M2.75 4.25h10.5M2.75 8h10.5M2.75 11.75h10.5" />
    </svg>
  );
}

function renderCardThumbnail(item: StoredArtifactSummary) {
  if (item.summary) {
    return (
      <div className="gyro-artifact-thumb-excerpt">
        <span className="gyro-artifact-thumb-badge">
          {renderArtifactKindIcon(item.kind, item.format)}
          <span>
            {item.language
              ? item.language
              : artifactTypeBadge(item.kind, item.format)}
          </span>
        </span>
        <p>{item.summary}</p>
      </div>
    );
  }

  if (item.kind === "diagram") {
    return (
      <svg
        className="gyro-artifact-thumb-diagram"
        viewBox="0 0 196 72"
        fill="none"
      >
        <rect x="8" y="23" width="46" height="26" rx="5" />
        <rect x="75" y="23" width="46" height="26" rx="5" />
        <rect x="142" y="23" width="46" height="26" rx="5" />
        <path d="M54 36h21M121 36h21" />
      </svg>
    );
  }

  if (item.kind === "table") {
    return (
      <div className="gyro-artifact-thumb-table">
        <div className="is-head">
          <span />
          <span />
          <span />
        </div>
        <div>
          <span />
          <span />
          <span />
        </div>
        <div>
          <span />
          <span />
          <span />
        </div>
      </div>
    );
  }

  if (item.kind === "canvas" && item.format === "html") {
    return (
      <div className="gyro-artifact-thumb-frame">
        <div className="gyro-artifact-thumb-chrome">
          <span />
          <span />
          <span />
        </div>
        <div className="gyro-artifact-thumb-blocks">
          <span />
          <span />
        </div>
        <div className="gyro-artifact-thumb-bar" />
      </div>
    );
  }

  if (item.kind === "canvas" && item.format === "code") {
    return (
      <div className="gyro-artifact-thumb-code">
        <span className="gyro-artifact-thumb-lang">
          {item.language || "code"}
        </span>
        <span className="gyro-artifact-thumb-line is-w85" />
        <span className="gyro-artifact-thumb-line is-indent is-w65" />
        <span className="gyro-artifact-thumb-line is-indent is-w75" />
        <span className="gyro-artifact-thumb-line is-w45" />
      </div>
    );
  }

  return (
    <div className="gyro-artifact-thumb-doc">
      <span className="gyro-artifact-thumb-line is-heading is-w60" />
      <span className="gyro-artifact-thumb-line is-w90" />
      <span className="gyro-artifact-thumb-line is-w75" />
      <span className="gyro-artifact-thumb-line is-w82" />
    </div>
  );
}

export function renderArtifactKindIcon(kind: string, format?: string) {
  if (kind === "canvas") {
    if (format === "html") return <Globe2 size={14} />;
    if (format === "design") return <Layers size={14} />;
    if (format === "code") return <FileCode2 size={14} />;
    return <FileText size={14} />;
  }
  if (kind === "table") return <Table2 size={14} />;
  if (kind === "diagram") return <Network size={14} />;
  if (kind === "decision") return <ListChecks size={14} />;
  if (kind === "command") return <Terminal size={14} />;
  return <Layers size={14} />;
}

export function artifactTypeBadge(kind: string, format?: string) {
  if (kind === "canvas") {
    if (format === "html") return "Prototype";
    if (format === "design") return "Design";
    if (format === "markdown") return "Document";
    if (format === "code") return "Code";
    return "Note";
  }
  return `${kind.slice(0, 1).toUpperCase()}${kind.slice(1)}`;
}

function extensionForArtifact(artifact: StoredArtifact) {
  if (artifact.kind === "canvas") {
    if (artifact.format === "html") return "html";
    if (artifact.format === "design") return "html";
    if (artifact.format === "markdown") return "md";
    if (artifact.format === "code") {
      const lang = artifact.language?.toLowerCase() ?? "";
      if (lang.includes("ts") || lang.includes("typescript")) return "ts";
      if (lang.includes("js") || lang.includes("javascript")) return "js";
      if (lang.includes("rust") || lang === "rs") return "rs";
      if (lang.includes("py")) return "py";
      if (lang.includes("css")) return "css";
      if (lang.includes("sql")) return "sql";
      if (lang.includes("json")) return "json";
      return "txt";
    }
    return "txt";
  }
  return "json";
}

function formatByteCount(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KiB`;
}

function formatRelativeTime(iso: string) {
  const timestamp = Date.parse(iso);
  if (!Number.isFinite(timestamp)) return "";
  const seconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (seconds < 60) return "Just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  return `${days}d`;
}

import { useEffect, useRef, useState } from "react";

const MIN_CANVAS_ZOOM = 0.25;
const MAX_CANVAS_ZOOM = 4;

function clampCanvasZoom(value: number) {
  const next = Math.round(value * 100) / 100;
  return Math.min(MAX_CANVAS_ZOOM, Math.max(MIN_CANVAS_ZOOM, next));
}
import { ArtifactContentRenderer } from "./artifacts/artifact-renderer";
import type {
  ArtifactCanvasFormat,
  ArtifactRevision,
  ArtifactsRuntime,
} from "./artifacts/types";
import "./artifacts/artifacts.css";
import {
  Check,
  Copy,
  FileText,
  History,
  Layers,
  Minus,
  Plus,
  RotateCcw,
  Trash2,
} from "./icons";
import type { CanvasArtifact } from "./chat-canvas";

export type CanvasDrafts = Record<
  string,
  { content: string; original: string }
>;

export function ChatCanvas({
  artifacts,
  selectedId,
  onSelect,
  onSendPrompt,
  drafts,
  setDrafts,
  sessionId,
  workspacePath,
  artifactsRuntime,
  onOpenArtifactsPage,
}: {
  artifacts: CanvasArtifact[];
  selectedId?: string;
  onSelect: (id: string) => void;
  onSendPrompt: (prompt: string) => void;
  drafts: CanvasDrafts;
  setDrafts: (update: (current: CanvasDrafts) => CanvasDrafts) => void;
  sessionId?: string;
  workspacePath?: string;
  artifactsRuntime?: ArtifactsRuntime;
  onOpenArtifactsPage?: (artifactId?: string) => void;
}) {
  const [request, setRequest] = useState("");
  const [copied, setCopied] = useState(false);
  const [codeIds, setCodeIds] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);
  const [statusError, setStatusError] = useState<string>();
  const [undoDelete, setUndoDelete] = useState<{
    sessionId: string;
    artifactId: string;
    title: string;
  }>();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [revisions, setRevisions] = useState<ArtifactRevision[]>([]);
  const [creatingNew, setCreatingNew] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newFormat, setNewFormat] = useState<ArtifactCanvasFormat>("markdown");
  const [newContent, setNewContent] = useState("");
  const [zoom, setZoom] = useState(1);
  const zoomRef = useRef(1);
  const bodyRef = useRef<HTMLDivElement>(null);

  const artifact =
    artifacts.find((item) => item.id === selectedId) ?? artifacts.at(-1);
  const draft = artifact ? drafts[artifact.id] : undefined;
  const content =
    artifact?.kind === "canvas"
      ? (draft?.content ?? artifact.content)
      : undefined;
  const changed =
    artifact?.kind === "canvas" && draft && draft.content !== artifact.content;

  useEffect(() => {
    setHistoryOpen(false);
    setRevisions([]);
    setStatusError(undefined);
    zoomRef.current = 1;
    setZoom(1);
  }, [artifact?.id, sessionId]);

  useEffect(() => {
    const node = bodyRef.current;
    if (!node) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      if (!node.classList.contains("is-zoomable")) return;
      event.preventDefault();
      const next = clampCanvasZoom(
        zoomRef.current * (event.deltaY > 0 ? 0.92 : 1.08),
      );
      zoomRef.current = next;
      setZoom(next);
    };
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener("wheel", onWheel);
  }, [artifact?.id]);

  useEffect(() => {
    if (!historyOpen || !artifactsRuntime || !sessionId || !artifact?.stored) {
      return;
    }
    let cancelled = false;
    void artifactsRuntime
      .get(sessionId, artifact.id, false)
      .then((res) => {
        if (!cancelled) setRevisions(res.revisions);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [artifact?.id, artifact?.revision, artifact?.stored, artifactsRuntime, historyOpen, sessionId]);

  const canMutateDurable = Boolean(artifactsRuntime && sessionId);

  const handleSaveDraft = async () => {
    if (!artifactsRuntime || !sessionId || !artifact || artifact.kind !== "canvas" || content === undefined) {
      return;
    }
    setSaving(true);
    setStatusError(undefined);
    try {
      if (artifact.stored) {
        await artifactsRuntime.update({
          sessionId,
          artifactId: artifact.id,
          content,
          changeNote: "Saved from Canvas",
        });
      } else {
        await artifactsRuntime.create({
          sessionId,
          workspacePath,
          artifactId: artifact.id,
          kind: "canvas",
          format: artifact.format,
          language: artifact.language,
          title: artifact.title,
          content,
          changeNote: "Saved from Canvas",
        });
      }
      setDrafts((current) => {
        const next = { ...current };
        delete next[artifact.id];
        return next;
      });
    } catch (err) {
      setStatusError(
        `Could not save artifact. ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteArtifact = async () => {
    if (!artifactsRuntime || !sessionId || !artifact) return;
    setStatusError(undefined);
    try {
      await artifactsRuntime.delete(sessionId, artifact.id, false);
      setUndoDelete({
        sessionId,
        artifactId: artifact.id,
        title: artifact.title,
      });
      setDrafts((current) => {
        const next = { ...current };
        delete next[artifact.id];
        return next;
      });
    } catch (err) {
      setStatusError(
        `Could not delete artifact. ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  const handleUndoDelete = async () => {
    if (!artifactsRuntime || !undoDelete) return;
    try {
      await artifactsRuntime.restore(undoDelete.sessionId, undoDelete.artifactId);
      onSelect(undoDelete.artifactId);
      setUndoDelete(undefined);
    } catch (err) {
      setStatusError(
        `Could not restore artifact. ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  const handleCreateManual = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!artifactsRuntime || !sessionId || !newTitle.trim() || !newContent.trim()) {
      return;
    }
    setSaving(true);
    setStatusError(undefined);
    try {
      const res = await artifactsRuntime.create({
        sessionId,
        workspacePath,
        kind: "canvas",
        format: newFormat,
        title: newTitle.trim(),
        content: newContent,
      });
      setCreatingNew(false);
      setNewTitle("");
      setNewContent("");
      onSelect(res.artifact.artifactId);
    } catch (err) {
      setStatusError(
        `Could not create artifact. ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setSaving(false);
    }
  };

  const supportsPreviewToggle =
    artifact?.kind === "canvas" &&
    (artifact.format === "html" || artifact.format === "markdown");
  const showZoom =
    artifact?.kind === "canvas" &&
    (artifact.format === "markdown" || artifact.format === "html") &&
    !codeIds[artifact.id];

  const changeZoom = (next: number) => {
    const clamped = clampCanvasZoom(next);
    zoomRef.current = clamped;
    setZoom(clamped);
  };

  return (
    <section className="gyro-canvas" aria-label="Canvas">
      {undoDelete ? (
        <div className="gyro-canvas-draft-status" role="status">
          <span>Moved &ldquo;{undoDelete.title}&rdquo; to Trash.</span>
          <button type="button" onClick={() => void handleUndoDelete()}>
            <RotateCcw size={13} aria-hidden="true" /> Undo
          </button>
        </div>
      ) : null}
      {statusError ? (
        <div className="gyro-canvas-draft-status" role="alert">
          <span>{statusError}</span>
          <button type="button" onClick={() => setStatusError(undefined)}>
            Dismiss
          </button>
        </div>
      ) : null}
      {creatingNew ? (
        <form
          className="gyro-artifact-modal-fields"
          onSubmit={(event) => void handleCreateManual(event)}
        >
          <strong>New artifact</strong>
          <label>
            Title
            <input
              autoFocus
              className="gyro-artifact-input"
              placeholder="e.g. Architecture notes"
              required
              value={newTitle}
              onChange={(event) => setNewTitle(event.target.value)}
            />
          </label>
          <label>
            Format
            <select
              className="gyro-artifact-select"
              value={newFormat}
              onChange={(event) =>
                setNewFormat(event.target.value as ArtifactCanvasFormat)
              }
            >
              <option value="markdown">Markdown document</option>
              <option value="html">HTML prototype</option>
              <option value="code">Code snippet</option>
              <option value="text">Plain text</option>
            </select>
          </label>
          <label>
            Content
            <textarea
              className="gyro-artifact-modal-textarea"
              placeholder="Write or paste content…"
              required
              rows={8}
              value={newContent}
              onChange={(event) => setNewContent(event.target.value)}
            />
          </label>
          <div className="gyro-artifacts-banner-actions">
            <button
              className="gyro-artifact-action"
              onClick={() => setCreatingNew(false)}
              type="button"
            >
              Cancel
            </button>
            <button
              className="gyro-artifact-action is-primary"
              disabled={saving || !newTitle.trim() || !newContent.trim()}
              type="submit"
            >
              {saving ? "Creating…" : "Create artifact"}
            </button>
          </div>
        </form>
      ) : !artifact ? (
        <div className="gyro-companion-empty">
          <FileText aria-hidden="true" size={24} />
          <strong>Your canvas starts here</strong>
          <span>
            Ask in chat to create a prototype, document, table, or diagram, then
            refine it here.
          </span>
          <div className="gyro-artifacts-banner-actions">
            {canMutateDurable ? (
              <button
                className="gyro-artifact-action is-primary"
                onClick={() => setCreatingNew(true)}
                type="button"
              >
                <Plus size={14} aria-hidden="true" /> New artifact
              </button>
            ) : null}
            {onOpenArtifactsPage ? (
              <button
                className="gyro-artifact-action"
                onClick={() => onOpenArtifactsPage()}
                type="button"
              >
                <Layers size={14} aria-hidden="true" /> Browse all artifacts
              </button>
            ) : null}
          </div>
        </div>
      ) : (
        <>
          <header className="gyro-canvas-toolbar">
            <select
              aria-label="Canvas item"
              value={artifact.id}
              onChange={(event) => {
                onSelect(event.target.value);
                setCopied(false);
              }}
            >
              {artifacts.map((item) => (
                <option value={item.id} key={item.id}>
                  {item.title}
                  {item.revision ? ` (v${item.revision})` : ""}
                </option>
              ))}
            </select>
            {supportsPreviewToggle ? (
              <div className="gyro-canvas-view-switch" aria-label="Canvas view">
                <button
                  type="button"
                  aria-pressed={!codeIds[artifact.id]}
                  onClick={() =>
                    setCodeIds((current) => ({
                      ...current,
                      [artifact.id]: false,
                    }))
                  }
                >
                  Preview
                </button>
                <button
                  type="button"
                  aria-pressed={!!codeIds[artifact.id]}
                  onClick={() =>
                    setCodeIds((current) => ({
                      ...current,
                      [artifact.id]: true,
                    }))
                  }
                >
                  {artifact.format === "html" ? "Code" : "Edit"}
                </button>
              </div>
            ) : null}
            {showZoom ? (
              <div className="gyro-canvas-zoom" role="group" aria-label="Canvas zoom">
                <button
                  aria-label="Zoom out"
                  title="Zoom out"
                  type="button"
                  onClick={() => changeZoom(zoom / 1.25)}
                >
                  <Minus size={14} aria-hidden="true" />
                </button>
                <button
                  aria-label={`Reset zoom, currently ${Math.round(zoom * 100)} percent`}
                  title="Actual size"
                  type="button"
                  onClick={() => changeZoom(1)}
                >
                  {Math.round(zoom * 100)}%
                </button>
                <button
                  aria-label="Zoom in"
                  title="Zoom in"
                  type="button"
                  onClick={() => changeZoom(zoom * 1.25)}
                >
                  <Plus size={14} aria-hidden="true" />
                </button>
              </div>
            ) : null}
            {canMutateDurable ? (
              <button
                aria-label="New artifact"
                title="New artifact"
                type="button"
                onClick={() => setCreatingNew(true)}
              >
                <Plus size={14} aria-hidden="true" />
              </button>
            ) : null}
            {canMutateDurable && artifact.stored ? (
              <button
                aria-label="Revision history"
                aria-pressed={historyOpen}
                title="Revision history"
                type="button"
                onClick={() => setHistoryOpen((open) => !open)}
              >
                <History size={14} aria-hidden="true" />
              </button>
            ) : null}
            {content !== undefined ? (
              <button
                aria-label="Copy artifact"
                title={copied ? "Copied" : "Copy"}
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(content);
                    setCopied(true);
                  } catch {
                    setCopied(false);
                  }
                }}
              >
                {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                <span>{copied ? "Copied" : "Copy"}</span>
              </button>
            ) : null}
            {onOpenArtifactsPage ? (
              <button
                aria-label="Open in Artifacts"
                title="Open in Artifacts"
                type="button"
                onClick={() => onOpenArtifactsPage(artifact.id)}
              >
                <Layers size={14} aria-hidden="true" />
              </button>
            ) : null}
            {canMutateDurable && artifact.stored ? (
              <button
                aria-label={`Delete ${artifact.title}`}
                title="Move to Trash"
                type="button"
                onClick={() => void handleDeleteArtifact()}
              >
                <Trash2 size={14} aria-hidden="true" />
              </button>
            ) : null}
          </header>

          {historyOpen && revisions.length > 0 ? (
            <div className="gyro-canvas-draft-status">
              <span>Revisions:</span>
              <select
                aria-label="Restore revision"
                defaultValue=""
                onChange={async (event) => {
                  const rev = Number(event.target.value);
                  if (!rev || !artifactsRuntime || !sessionId) return;
                  try {
                    await artifactsRuntime.restoreRevision(sessionId, artifact.id, rev);
                    setHistoryOpen(false);
                  } catch (err) {
                    setStatusError(
                      `Could not restore revision. ${err instanceof Error ? err.message : String(err)}`,
                    );
                  }
                }}
              >
                <option value="">Restore a previous revision…</option>
                {revisions.map((rev) => (
                  <option key={rev.revision} value={rev.revision}>
                    v{rev.revision} · {rev.source === "model" ? "AI" : "You"}
                    {rev.changeNote ? ` — ${rev.changeNote}` : ""}
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          {changed ? (
            <div className="gyro-canvas-draft-status">
              <span>
                {draft.original !==
                (artifact.kind === "canvas" ? artifact.content : "")
                  ? "The model updated this item. Your draft is preserved."
                  : "Unsaved local draft"}
              </span>
              <div className="gyro-artifacts-banner-actions">
                {canMutateDurable ? (
                  <button
                    disabled={saving}
                    type="button"
                    onClick={() => void handleSaveDraft()}
                  >
                    {saving ? "Saving…" : "Save"}
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() =>
                    setDrafts((current) => {
                      const next = { ...current };
                      delete next[artifact.id];
                      return next;
                    })
                  }
                >
                  Use model version
                </button>
              </div>
            </div>
          ) : null}

          <div
            ref={bodyRef}
            className={`gyro-canvas-body${artifact.kind === "canvas" && (artifact.format === "html" || artifact.format === "markdown") && !codeIds[artifact.id] ? " is-preview" : ""}${artifact.kind === "diagram" ? " is-diagram" : ""}${showZoom ? " is-zoomable" : ""}`}
          >
            <div
              className="gyro-canvas-scale"
              style={showZoom ? { zoom } : undefined}
            >
            {artifact.kind === "canvas" &&
            (artifact.format === "html" || artifact.format === "markdown") &&
            !codeIds[artifact.id] ? (
              <ArtifactContentRenderer
                content={content ?? artifact.content}
                format={artifact.format}
                kind="canvas"
                language={artifact.language}
                title={artifact.title}
                viewMode="preview"
              />
            ) : artifact.kind === "canvas" ? (
              <textarea
                aria-label={`${artifact.title} content`}
                className={`gyro-canvas-editor is-${artifact.format === "text" || artifact.format === "markdown" ? "text" : "code"}`}
                spellCheck={
                  artifact.format === "text" || artifact.format === "markdown"
                }
                value={content}
                onChange={(event) => {
                  const value = event.target.value;
                  setCopied(false);
                  setDrafts((current) => ({
                    ...current,
                    [artifact.id]: {
                      content: value,
                      original:
                        current[artifact.id]?.original ?? artifact.content,
                    },
                  }));
                }}
              />
            ) : (
              <ArtifactContentRenderer
                content={JSON.stringify(artifact)}
                kind={artifact.kind}
                title={artifact.title}
                viewMode="preview"
              />
            )}
            </div>
          </div>

          <form
            className="gyro-canvas-request"
            onSubmit={(event) => {
              event.preventDefault();
              if (!request.trim() && !changed) return;
              onSendPrompt(
                `Update artifact ${JSON.stringify(artifact.id)} (${artifact.title}${artifact.revision ? `, currently v${artifact.revision}` : ""}), keeping its id. ${request.trim() || "Use my edited draft."}${changed ? `\n\nMy edited draft:\n${content}` : ""}`,
              );
              setRequest("");
            }}
          >
            <input
              aria-label="Request canvas changes"
              placeholder="Describe a change…"
              value={request}
              onChange={(event) => setRequest(event.target.value)}
            />
            <button disabled={!request.trim() && !changed} type="submit">
              Send to chat
            </button>
          </form>
        </>
      )}
    </section>
  );
}

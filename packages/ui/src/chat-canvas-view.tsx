import { useEffect, useRef, useState } from "react";

const MIN_CANVAS_ZOOM = 0.25;
const MAX_CANVAS_ZOOM = 4;

function clampCanvasZoom(value: number) {
  const next = Math.round(value * 100) / 100;
  return Math.min(MAX_CANVAS_ZOOM, Math.max(MIN_CANVAS_ZOOM, next));
}

function visiblePreviewBox(frame: Element) {
  const rect = frame.getBoundingClientRect();
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  const x = Math.max(0, rect.left);
  const y = Math.max(0, rect.top);
  const right = Math.min(viewportWidth, rect.right);
  const bottom = Math.min(viewportHeight, rect.bottom);
  const width = right - x;
  const height = bottom - y;
  if (width < 8 || height < 8) return undefined;
  return { x, y, width, height, viewportWidth, viewportHeight };
}

async function visibleBox(frame: Element) {
  let box = visiblePreviewBox(frame);
  for (let wait = 0; !box && wait < 8; wait += 1) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    box = visiblePreviewBox(frame);
  }
  return box;
}
import { ArtifactContentRenderer } from "./artifacts/artifact-renderer";
import { DesignCanvas, type DesignMenu } from "./canvas-design-view";
import {
  CanvasAnnotator,
  describeNote,
  noteNumber,
  type CanvasNote,
} from "./canvas-annotate";
import { Menu } from "./primitives/popup";
import { parseDesignDoc, designSnapshot } from "./canvas-design";
import {
  askCanvasFrame,
  registerCanvasAgentHost,
  type CanvasAgentOp,
  type CanvasAgentReply,
} from "./canvas-agent";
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
  Download,
  Layers,
  MessageSquare,
  MoreHorizontal,
  Palette,
  Minus,
  Plus,
  RotateCcw,
  Trash2,
} from "./icons";
import { SegmentedControl } from "./primitives/controls";
import { Button, IconButton } from "./primitives/button";
import type { CanvasArtifact } from "./chat-canvas";

export type CanvasDrafts = Record<
  string,
  { content: string; original: string }
>;

export function ChatCanvas({
  artifacts,
  selectedId,
  onSelect,
  onAnnotate,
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
  /** Puts a reference to the artifact in the composer, with a preview picture when one was taken. */
  onAnnotate: (message: string, imagePath?: string) => void;
  drafts: CanvasDrafts;
  setDrafts: (update: (current: CanvasDrafts) => CanvasDrafts) => void;
  sessionId?: string;
  workspacePath?: string;
  artifactsRuntime?: ArtifactsRuntime;
  onOpenArtifactsPage?: (artifactId?: string) => void;
}) {
  const [marking, setMarking] = useState(false);
  const [capturing, setCapturing] = useState(false);
  // Notes per artifact, with the revision they were made on, so switching keeps them.
  const [notesById, setNotesById] = useState<
    Record<string, { revision?: number; notes: CanvasNote[] }>
  >({});
  const [menuOpen, setMenuOpen] = useState(false);
  const designMenu = useRef<DesignMenu>(undefined);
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
  const frameRef = useRef<HTMLIFrameElement>(null);
  const agentState = useRef({
    artifacts,
    sessionId,
    selectedId,
    onSelect,
    drafts,
  });
  agentState.current = { artifacts, sessionId, selectedId, onSelect, drafts };
  const runAgentRef = useRef<(op: CanvasAgentOp) => Promise<CanvasAgentReply>>(
    async () => ({ ok: false, error: "Canvas is not ready." }),
  );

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
    setMarking(false);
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
  }, [
    artifact?.id,
    artifact?.revision,
    artifact?.stored,
    artifactsRuntime,
    historyOpen,
    sessionId,
  ]);

  const canMutateDurable = Boolean(artifactsRuntime && sessionId);

  const handleSaveDraft = async () => {
    if (
      !artifactsRuntime ||
      !sessionId ||
      !artifact ||
      artifact.kind !== "canvas" ||
      content === undefined
    ) {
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
      await artifactsRuntime.restore(
        undoDelete.sessionId,
        undoDelete.artifactId,
      );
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
    if (
      !artifactsRuntime ||
      !sessionId ||
      !newTitle.trim() ||
      !newContent.trim()
    ) {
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
    (artifact.format === "html" ||
      artifact.format === "markdown" ||
      artifact.format === "design");
  const showZoom =
    artifact?.kind === "canvas" &&
    (artifact.format === "markdown" || artifact.format === "html") &&
    !codeIds[artifact.id];

  const changeZoom = (next: number) => {
    const clamped = clampCanvasZoom(next);
    zoomRef.current = clamped;
    setZoom(clamped);
  };

  useEffect(() => {
    return registerCanvasAgentHost({
      matches: (candidate) => agentState.current.sessionId === candidate,
      prepare: (artifactId) => {
        const state = agentState.current;
        const item = artifactId
          ? state.artifacts.find((entry) => entry.id === artifactId)
          : (state.artifacts.find((entry) => entry.id === state.selectedId) ??
            state.artifacts.at(-1));
        if (!item) return;
        state.onSelect(item.id);
        if (
          item.kind === "canvas" &&
          (item.format === "html" || item.format === "design")
        ) {
          setCodeIds((current) => ({ ...current, [item.id]: false }));
        }
      },
      run: (op) => runAgentRef.current(op),
    });
  }, []);

  const openFrame = async () => {
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const frame = frameRef.current;
      if (frame?.contentWindow) return frame;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return null;
  };
  const runCanvasAgent = async (
    op: CanvasAgentOp,
  ): Promise<CanvasAgentReply> => {
    const state = agentState.current;
    const item = op.artifactId
      ? state.artifacts.find((entry) => entry.id === op.artifactId)
      : (state.artifacts.find((entry) => entry.id === state.selectedId) ??
        state.artifacts.at(-1));
    if (!item) {
      return {
        ok: false,
        error: op.artifactId
          ? `No canvas item with id ${op.artifactId}.`
          : "This chat has no canvas item. Create an HTML canvas item first.",
      };
    }
    const draft = state.drafts[item.id];
    const meta = {
      id: item.id,
      title: item.title,
      kind: item.kind,
      format: item.kind === "canvas" ? item.format : item.kind,
      ...(item.revision ? { revision: item.revision } : {}),
      draft: Boolean(
        draft && item.kind === "canvas" && draft.content !== item.content,
      ),
    };
    if (item.kind === "canvas" && item.format === "design") {
      // The scene is already in the pane, so a read costs no panel round trip
      // and no picture: return the bounded snapshot the model can edit against.
      const parsed = parseDesignDoc(draft?.content ?? item.content);
      if (!("doc" in parsed)) {
        return {
          ok: false,
          error: `Design canvas ${item.id} is not a valid gyro.design.v1 document: ${parsed.error}`,
        };
      }
      const reply: CanvasAgentReply = {
        ok: true,
        artifact: meta,
        source: "design",
        design: designSnapshot(parsed.doc),
      };
      if (op.op === "pointer") {
        // Only the painted scene knows which node sits under a point and where
        // a drop would land, so the pointer asks the frame and the host turns
        // the answer into one move op.
        const frame = await openFrame();
        if (!frame) {
          return {
            ok: false,
            error: "The design preview is not open yet.",
            artifact: meta,
          };
        }
        let lastError = "The design preview did not respond.";
        for (let attempt = 0; attempt < 8; attempt += 1) {
          try {
            const result = await askCanvasFrame(frame, op);
            if (result.ok) {
              return {
                ok: true,
                artifact: meta,
                source: "design",
                snapshot: result.snapshot,
              };
            }
            const message = result.error ?? lastError;
            // Right after an apply or a selection the design may not be painted
            // yet; that is the one failure worth waiting out.
            if (!message.includes("not a design canvas")) {
              return { ok: false, error: message, artifact: meta };
            }
            lastError = message;
          } catch (error) {
            lastError = error instanceof Error ? error.message : String(error);
          }
          await new Promise((resolve) => setTimeout(resolve, 80));
        }
        return { ok: false, error: lastError, artifact: meta };
      }
      if (op.op !== "read" || !(op.layout || op.screenshot)) return reply;
      // Only the pane knows where nodes landed, so measure the painted scene.
      const frame = await openFrame();
      if (!frame) {
        return {
          ...reply,
          screenshotNote:
            "The design preview is not open yet, so there is no layout.",
        };
      }
      let layout: unknown;
      let layoutError = "The design preview did not respond.";
      for (let attempt = 0; attempt < 10; attempt += 1) {
        try {
          const result = await askCanvasFrame(frame, { op: "layout" });
          if (result.ok) layout = result.snapshot;
          else layoutError = result.error ?? layoutError;
        } catch (error) {
          layoutError = error instanceof Error ? error.message : String(error);
        }
        // Right after an apply the patch may still be on its way: wait for it.
        const painted = (layout as { revision?: number } | undefined)?.revision;
        if (layout && (!item.revision || painted === item.revision)) break;
        await new Promise((resolve) => setTimeout(resolve, 80));
      }
      const previewBox = await visibleBox(frame);
      return {
        ...reply,
        ...(layout ? { layout } : { layoutNote: layoutError }),
        ...(previewBox
          ? { previewBox }
          : {
              screenshotNote:
                "The design preview is not visible, so there is no picture.",
            }),
      };
    }
    if (item.kind === "canvas" && item.format === "html") {
      setCodeIds((current) => ({ ...current, [item.id]: false }));
      const frame = await openFrame();
      if (!frame) {
        return {
          ok: false,
          error: "The HTML preview is not open yet.",
          artifact: meta,
        };
      }
      let lastError = "Canvas preview did not respond.";
      for (let attempt = 0; attempt < 4; attempt += 1) {
        try {
          const result = await askCanvasFrame(frame, op);
          if (!result.ok) {
            return {
              ok: false,
              error: result.error ?? lastError,
              artifact: meta,
            };
          }
          const previewBox = await visibleBox(frame);
          return {
            ok: true,
            artifact: meta,
            source: "preview",
            snapshot: result.snapshot,
            ...(previewBox
              ? { previewBox }
              : {
                  screenshotNote:
                    "The HTML preview is not visible, so there is no picture.",
                }),
          };
        } catch (error) {
          lastError = error instanceof Error ? error.message : String(error);
          await new Promise((resolve) => setTimeout(resolve, 80));
        }
      }
      return { ok: false, error: lastError, artifact: meta };
    }
    if (op.op !== "read") {
      return {
        ok: false,
        error:
          "Pointer and typing work on an HTML preview. This item is source.",
        artifact: meta,
      };
    }
    const sourceText =
      item.kind === "canvas"
        ? (draft?.content ?? item.content)
        : bodyRef.current?.innerText || JSON.stringify(item);
    return {
      ok: true,
      artifact: meta,
      source: "editor",
      text: sourceText.slice(0, 4000),
    };
  };
  runAgentRef.current = runCanvasAgent;

  // Marks need a rendered view: previews and diagrams, not the code editor.
  const canMark = artifact?.kind !== "canvas" || Boolean(supportsPreviewToggle);
  const noted = artifact ? notesById[artifact.id] : undefined;
  const notes = noted?.notes ?? [];
  const setNotes = (next: CanvasNote[]) =>
    artifact &&
    setNotesById((current) => ({
      ...current,
      [artifact.id]: {
        revision: current[artifact.id]?.revision ?? artifact.revision,
        notes: next,
      },
    }));
  const stale =
    notes.length > 0 &&
    noted?.revision !== undefined &&
    noted.revision !== artifact?.revision;

  const toggleMarking = () => {
    if (!artifact) return;
    if (!canMark) return void sendNotes();
    if (!marking && codeIds[artifact.id])
      setCodeIds((current) => ({ ...current, [artifact.id]: false }));
    setMarking(!marking);
  };

  const sendNotes = async () => {
    if (!artifact) return;
    setCapturing(true);
    // Let the bubble and hover outline leave the screen before the picture.
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
    const body = bodyRef.current;
    const box =
      body && artifactsRuntime?.capturePreview
        ? await visibleBox(body)
        : undefined;
    // No picture (no native host) still sends the text.
    const shot = box
      ? await artifactsRuntime?.capturePreview?.(box).catch(() => undefined)
      : undefined;
    setCapturing(false);
    const revision = noted?.revision ?? artifact.revision;
    const draftNote = changed ? `My edited draft:\n${content}\n\n` : "";
    const lines = notes.map(
      (note, index) =>
        `${noteNumber(index)} ${describeNote(note)}: ${note.comment}`,
    );
    const staleNote = stale
      ? `\n(Marked on v${revision}; the canvas is now v${artifact.revision}.)`
      : "";
    onAnnotate(
      `${draftNote}Update artifact ${JSON.stringify(artifact.id)} (${artifact.title}${revision ? `, v${revision}` : ""}), keeping its id:${lines.length ? `\n${lines.join("\n")}${staleNote}` : " "}`,
      shot?.path,
    );
    setNotesById(({ [artifact.id]: _sent, ...rest }) => rest);
    setMarking(false);
  };

  // Read while the menu is open; the design view refreshes it every render.
  const design = menuOpen ? designMenu.current : undefined;

  return (
    <section
      className="gyro-canvas"
      aria-label="Canvas"
      onKeyDown={(event) => {
        const target = event.target as HTMLElement;
        if (
          event.key.toLowerCase() !== "a" ||
          event.metaKey ||
          event.ctrlKey ||
          event.altKey ||
          target.closest("input, textarea, select, [contenteditable]")
        )
          return;
        event.preventDefault();
        toggleMarking();
      }}
    >
      {undoDelete ? (
        <div className="gyro-canvas-draft-status" role="status">
          <span>Moved &ldquo;{undoDelete.title}&rdquo; to Trash.</span>
          <Button
            leading={<RotateCcw aria-hidden="true" />}
            onClick={() => void handleUndoDelete()}
            size="sm"
            variant="outline"
          >
            Undo
          </Button>
        </div>
      ) : null}
      {statusError ? (
        <div className="gyro-canvas-draft-status" role="alert">
          <span>{statusError}</span>
          <Button
            onClick={() => setStatusError(undefined)}
            size="sm"
            variant="ghost"
          >
            Dismiss
          </Button>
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
            <Button
              onClick={() => setCreatingNew(false)}
              size="sm"
              variant="ghost"
            >
              Cancel
            </Button>
            <Button
              disabled={saving || !newTitle.trim() || !newContent.trim()}
              size="sm"
              type="submit"
            >
              {saving ? "Creating…" : "Create artifact"}
            </Button>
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
              <Button
                leading={<Plus aria-hidden="true" />}
                onClick={() => setCreatingNew(true)}
                size="sm"
              >
                New artifact
              </Button>
            ) : null}
            {onOpenArtifactsPage ? (
              <Button
                leading={<Layers aria-hidden="true" />}
                onClick={() => onOpenArtifactsPage()}
                size="sm"
                variant="outline"
              >
                Browse all artifacts
              </Button>
            ) : null}
          </div>
        </div>
      ) : (
        <>
          <header className="gyro-canvas-toolbar">
            <select
              aria-label="Canvas item"
              title={artifact.title}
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
              <SegmentedControl
                aria-label="Canvas view"
                className="gyro-canvas-view-switch"
                onValueChange={(next) =>
                  setCodeIds((current) => ({
                    ...current,
                    [artifact.id]: next === "code",
                  }))
                }
                options={[
                  { value: "preview", label: "Preview" },
                  {
                    value: "code",
                    label:
                      artifact.format === "design"
                        ? "JSON"
                        : artifact.format === "html"
                          ? "Code"
                          : "Edit",
                  },
                ]}
                size="sm"
                value={codeIds[artifact.id] ? "code" : "preview"}
              />
            ) : null}
            {showZoom && !marking ? (
              <div
                className="gyro-canvas-zoom"
                role="group"
                aria-label="Canvas zoom"
              >
                <IconButton
                  label="Zoom out"
                  onClick={() => changeZoom(zoom / 1.25)}
                  size="sm"
                  title="Zoom out"
                  variant="ghost"
                >
                  <Minus aria-hidden="true" />
                </IconButton>
                <Button
                  aria-label={`Reset zoom, currently ${Math.round(zoom * 100)} percent`}
                  className="is-percent"
                  onClick={() => changeZoom(1)}
                  size="sm"
                  title="Actual size"
                  variant="ghost"
                >
                  {Math.round(zoom * 100)}%
                </Button>
                <IconButton
                  label="Zoom in"
                  onClick={() => changeZoom(zoom * 1.25)}
                  size="sm"
                  title="Zoom in"
                  variant="ghost"
                >
                  <Plus aria-hidden="true" />
                </IconButton>
              </div>
            ) : null}
            {content !== undefined ? (
              <IconButton
                label={copied ? "Copied" : "Copy"}
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(content);
                    setCopied(true);
                  } catch {
                    setCopied(false);
                  }
                }}
                size="sm"
                title={copied ? "Copied" : "Copy"}
                variant="ghost"
              >
                {copied ? (
                  <Check aria-hidden="true" />
                ) : (
                  <Copy aria-hidden="true" />
                )}
              </IconButton>
            ) : null}
            <Button
              aria-pressed={canMark ? marking : undefined}
              className="gyro-canvas-annotate"
              disabled={capturing}
              leading={<MessageSquare aria-hidden="true" />}
              onClick={toggleMarking}
              size="sm"
              title={
                canMark
                  ? "Mark up this canvas for chat (A)"
                  : "Reference this canvas in chat"
              }
              variant="ghost"
            >
              Annotate
            </Button>
            <Menu.Root open={menuOpen} onOpenChange={setMenuOpen}>
              <Menu.Trigger
                render={
                  <IconButton
                    label="More canvas actions"
                    size="sm"
                    title="More"
                    variant="ghost"
                  />
                }
              >
                <MoreHorizontal aria-hidden="true" />
              </Menu.Trigger>
              <Menu.Content
                align="end"
                aria-label="Canvas actions"
                minWidth={220}
              >
                {design ? (
                  <Menu.Group>
                    <Menu.GroupLabel>{design.caption}</Menu.GroupLabel>
                    <Menu.Item
                      icon={<Palette size={13} />}
                      onClick={design.toggleScheme}
                    >
                      Preview in {design.otherScheme.toLowerCase()}
                    </Menu.Item>
                    <Menu.Item
                      icon={<Download size={13} />}
                      onClick={design.exportPage}
                    >
                      Export HTML
                    </Menu.Item>
                    {design.nodes.length ? (
                      <Menu.SubmenuRoot>
                        <Menu.SubmenuTrigger>Select node</Menu.SubmenuTrigger>
                        <Menu.Content aria-label="Design nodes" minWidth={200}>
                          <Menu.RadioGroup
                            onValueChange={(id) =>
                              design.selectNode(String(id))
                            }
                            value={design.selectedId ?? ""}
                          >
                            {design.nodes.map((node) => (
                              <Menu.RadioItem key={node.id} value={node.id}>
                                {node.label}
                              </Menu.RadioItem>
                            ))}
                          </Menu.RadioGroup>
                        </Menu.Content>
                      </Menu.SubmenuRoot>
                    ) : null}
                    {canMutateDurable || onOpenArtifactsPage ? (
                      <Menu.Separator />
                    ) : null}
                  </Menu.Group>
                ) : null}
                {canMutateDurable ? (
                  <Menu.Item
                    icon={<Plus size={13} />}
                    onClick={() => setCreatingNew(true)}
                  >
                    New artifact
                  </Menu.Item>
                ) : null}
                {canMutateDurable && artifact.stored ? (
                  <Menu.Item
                    icon={<History size={13} />}
                    onClick={() => setHistoryOpen((open) => !open)}
                  >
                    {historyOpen ? "Hide revision history" : "Revision history"}
                  </Menu.Item>
                ) : null}
                {onOpenArtifactsPage ? (
                  <Menu.Item
                    icon={<Layers size={13} />}
                    onClick={() => onOpenArtifactsPage(artifact.id)}
                  >
                    Open in Artifacts
                  </Menu.Item>
                ) : null}
                {canMutateDurable && artifact.stored ? (
                  <>
                    <Menu.Separator />
                    <Menu.Item
                      icon={<Trash2 size={13} />}
                      onClick={() => void handleDeleteArtifact()}
                      tone="danger"
                    >
                      Move to Trash
                    </Menu.Item>
                  </>
                ) : null}
              </Menu.Content>
            </Menu.Root>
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
                    await artifactsRuntime.restoreRevision(
                      sessionId,
                      artifact.id,
                      rev,
                    );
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
                  <Button
                    disabled={saving}
                    onClick={() => void handleSaveDraft()}
                    size="sm"
                  >
                    {saving ? "Saving…" : "Save"}
                  </Button>
                ) : null}
                <Button
                  onClick={() =>
                    setDrafts((current) => {
                      const next = { ...current };
                      delete next[artifact.id];
                      return next;
                    })
                  }
                  size="sm"
                  variant="ghost"
                >
                  Use model version
                </Button>
              </div>
            </div>
          ) : null}

          <div
            ref={bodyRef}
            className={`gyro-canvas-body${artifact.kind === "canvas" && (artifact.format === "html" || artifact.format === "markdown" || artifact.format === "design") && !codeIds[artifact.id] ? " is-preview" : ""}${artifact.kind === "diagram" ? " is-diagram" : ""}${showZoom && !marking ? " is-zoomable" : ""}`}
          >
            <div
              className="gyro-canvas-scale"
              style={showZoom ? { zoom } : undefined}
            >
              {artifact.kind === "canvas" &&
              artifact.format === "design" &&
              !codeIds[artifact.id] ? (
                <DesignCanvas
                  artifactId={artifact.id}
                  artifactsRuntime={artifactsRuntime}
                  content={content ?? artifact.content}
                  frameRef={frameRef}
                  menuRef={designMenu}
                  revision={artifact.revision}
                  sessionId={sessionId}
                  title={artifact.title}
                />
              ) : artifact.kind === "canvas" &&
                (artifact.format === "html" ||
                  artifact.format === "markdown") &&
                !codeIds[artifact.id] ? (
                <ArtifactContentRenderer
                  artifactKey={artifact.id}
                  content={content ?? artifact.content}
                  format={artifact.format}
                  frameRef={artifact.format === "html" ? frameRef : undefined}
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
            {marking && bodyRef.current ? (
              <CanvasAnnotator
                body={bodyRef.current}
                capturing={capturing}
                frame={frameRef.current}
                notes={notes}
                onExit={() => setMarking(false)}
                setNotes={setNotes}
              />
            ) : null}
          </div>
          {marking || notes.length ? (
            <div
              className="gyro-canvas-draft-status gyro-canvas-notes"
              role="status"
            >
              <span>
                {notes.length
                  ? `${notes.length} ${notes.length === 1 ? "note" : "notes"}${stale ? " · the canvas changed since you marked it" : ""}`
                  : "Click an element or drag a box · Esc to cancel"}
              </span>
              {notes.length ? (
                <>
                  <Button
                    onClick={() => setNotes([])}
                    size="sm"
                    variant="ghost"
                  >
                    Clear
                  </Button>
                  <Button
                    disabled={capturing}
                    onClick={() => void sendNotes()}
                    size="sm"
                    variant="outline"
                  >
                    Send to chat
                  </Button>
                </>
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

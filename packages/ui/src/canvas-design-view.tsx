import { useEffect, useMemo, useState } from "react";
import { CanvasSurface } from "./canvas-preview-view";
import { Button } from "./primitives/button";
import {
  designNodeList,
  designToDocument,
  designToHtml,
  parseDesignDoc,
  type DesignDoc,
} from "./canvas-design";
import type { ArtifactRevision, ArtifactsRuntime } from "./artifacts/types";
import "./canvas-design.css";

/**
 * A design canvas is a scene, not a document: select a node, scrub history,
 * export the page. The iframe is keyed by artifact id, so a model edit patches
 * the existing frame instead of remounting it.
 */
export function DesignCanvas({
  content,
  artifactId,
  title,
  revision,
  sessionId,
  artifactsRuntime,
  frameRef,
}: {
  content: string;
  artifactId: string;
  title: string;
  revision?: number;
  sessionId?: string;
  artifactsRuntime?: ArtifactsRuntime;
  frameRef?: React.Ref<HTMLIFrameElement>;
}) {
  const parsed = useMemo(() => parseDesignDoc(content), [content]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [revisions, setRevisions] = useState<ArtifactRevision[]>([]);
  const [viewing, setViewing] = useState<number | "live">("live");
  const [status, setStatus] = useState<string | undefined>();
  // Scheme preview is local: flipping it re-renders the frame without
  // touching the stored scene.
  const [previewScheme, setPreviewScheme] = useState<"light" | "dark" | null>(
    null,
  );

  useEffect(() => {
    setSelectedId(null);
    setViewing("live");
    setStatus(undefined);
    setPreviewScheme(null);
  }, [artifactId]);

  useEffect(() => {
    if (!artifactsRuntime || !sessionId) return;
    let cancelled = false;
    void artifactsRuntime
      .get(sessionId, artifactId)
      .then((detail) => {
        if (!cancelled) setRevisions(detail.revisions);
      })
      .catch(() => {
        if (!cancelled) setRevisions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [artifactsRuntime, sessionId, artifactId, revision]);

  const liveDoc: DesignDoc | undefined =
    "doc" in parsed ? parsed.doc : undefined;
  const doc = useMemo(() => {
    if (!liveDoc) return undefined;
    if (viewing === "live") return liveDoc;
    const raw = revisions.find((entry) => entry.revision === viewing)?.content;
    if (!raw) return liveDoc;
    const older = parseDesignDoc(raw);
    return "doc" in older ? older.doc : liveDoc;
  }, [liveDoc, revisions, viewing]);
  const html = useMemo(
    () =>
      doc
        ? designToHtml(
            previewScheme ? { ...doc, colorScheme: previewScheme } : doc,
          )
        : "",
    [doc, previewScheme],
  );
  const nodes = useMemo(() => (doc ? designNodeList(doc) : []), [doc]);
  const latest = revision ?? revisions[0]?.revision ?? 1;
  const selected = nodes.find((node) => node.id === selectedId);

  const exportPage = async () => {
    if (!doc) return;
    if (!artifactsRuntime || !sessionId) {
      setStatus("Open this canvas from a chat to export it.");
      return;
    }
    setStatus("Exporting…");
    try {
      const result = await artifactsRuntime.exportToWorkspace({
        sessionId,
        artifactId,
        relativePath: `canvas/${artifactId}.html`,
        content: designToDocument(doc),
      });
      setStatus(
        `Exported ${result.relativePath} · ${Math.round(result.bytes / 1024)} KiB`,
      );
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    }
  };

  if (!doc) {
    return (
      <div className="gyro-design-view">
        <div className="gyro-design-empty" role="alert">
          <strong>This design could not be read.</strong>
          <span>
            {"error" in parsed
              ? parsed.error
              : "The scene is not a gyro.design.v1 document."}{" "}
            Open Code to inspect the stored JSON.
          </span>
        </div>
      </div>
    );
  }

  const label = (doc.name ?? "").trim() || title;
  return (
    <div className="gyro-design-view">
      <div className="gyro-design-toolbar">
        <div className="gyro-design-meta">
          <strong>{label}</strong>
          <span>
            {nodes.length} nodes ·{" "}
            {doc.colorScheme === "dark" ? "dark" : "light"} ·{" "}
            {Math.round(doc.width ?? 1200)}×{Math.round(doc.height ?? 800)}
          </span>
        </div>
        <label className="gyro-design-field">
          <span>Node</span>
          <select
            aria-label="Select a design node"
            value={selectedId ?? ""}
            onChange={(event) => setSelectedId(event.target.value || null)}
          >
            <option value="">Nothing selected</option>
            {nodes.map((node) => (
              <option key={node.id} value={node.id}>
                {`${"— ".repeat(node.depth)}${node.name?.trim() || node.id}`}
              </option>
            ))}
          </select>
        </label>
        <label className="gyro-design-field">
          <span>Version</span>
          <input
            aria-label="Design revision"
            max={Math.max(latest, 1)}
            min={1}
            onChange={(event) => {
              const next = Number(event.target.value);
              setViewing(next >= latest ? "live" : next);
            }}
            type="range"
            value={viewing === "live" ? latest : viewing}
          />
          <span className="gyro-design-version">
            {viewing === "live" ? `v${latest}` : `v${viewing}`}
          </span>
        </label>
        <div className="gyro-design-actions">
          {viewing !== "live" ? (
            <Button
              onClick={() => setViewing("live")}
              size="sm"
              variant="outline"
            >
              Live
            </Button>
          ) : null}
          <Button
            onClick={() =>
              setPreviewScheme((current) => {
                const scheme =
                  current ?? (doc.colorScheme === "dark" ? "dark" : "light");
                return scheme === "dark" ? "light" : "dark";
              })
            }
            size="sm"
            variant="ghost"
            title="Preview the other color scheme; the stored scene is unchanged"
          >
            {(previewScheme ??
              (doc.colorScheme === "dark" ? "dark" : "light")) === "dark"
              ? "Light"
              : "Dark"}
          </Button>
          <Button onClick={() => void exportPage()} size="sm" variant="outline">
            Export HTML
          </Button>
        </div>
      </div>
      <div className="gyro-design-stage">
        <CanvasSurface
          artifactKey={artifactId}
          frameRef={frameRef}
          html={html}
          onSelectNode={setSelectedId}
          revision={viewing === "live" ? latest : viewing}
          selectedId={selectedId}
          title={title}
          width="100%"
        />
      </div>
      <div className="gyro-design-footer">
        {selected ? (
          <span className="gyro-design-selection">
            <code>{selected.id}</code>
            <span>
              {selected.type}
              {selected.text ? ` · ${selected.text.slice(0, 48)}` : ""}
            </span>
            <Button
              onClick={() => {
                void navigator.clipboard?.writeText(selected.id);
                setStatus(`Copied ${selected.id}.`);
              }}
              size="sm"
              variant="ghost"
            >
              Copy id
            </Button>
          </span>
        ) : (
          <span>
            Click a node in the design, or pick one above to name it in chat.
          </span>
        )}
        {status ? (
          <span className="gyro-design-status" role="status">
            {status}
          </span>
        ) : null}
      </div>
    </div>
  );
}

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { designToDocument, parseDesignDoc } from "../canvas-design";
import { CanvasPreview } from "../canvas-preview-view";
import {
  Copy,
  Check,
  ArrowUp,
  ArrowDown,
  Globe2,
  FileText,
  Minus,
  Plus,
  ScanLine,
} from "../icons";
import { InlineMarkdown } from "../inline-markdown";
import { Button, IconButton } from "../primitives/button";
import type { ArtifactCanvasFormat } from "./types";

type ParsedTable = {
  columns: string[];
  rows: string[][];
};

type ParsedDiagram = {
  nodes: Array<{ id: string; label: string }>;
  edges: Array<{ from: string; to: string; label?: string }>;
};

export function ArtifactContentRenderer({
  kind,
  format,
  language,
  title,
  content,
  viewMode = "preview",
  onOpenExternalUrl,
  frameRef,
  artifactKey,
  onChooseOption,
}: {
  kind: string;
  format?: ArtifactCanvasFormat;
  language?: string;
  title: string;
  content: string;
  viewMode?: "preview" | "code";
  onOpenExternalUrl?: (url: string) => void;
  frameRef?: React.Ref<HTMLIFrameElement>;
  artifactKey?: string;
  /** Sends a decision option's prompt to the artifact's chat. */
  onChooseOption?: (prompt: string) => void;
}) {
  if (kind === "canvas") {
    if (format === "design" && viewMode === "preview") {
      const design = parseDesignDoc(content);
      if ("doc" in design) {
        return (
          <CanvasPreview
            artifactKey={artifactKey}
            content={designToDocument(design.doc)}
            frameRef={frameRef}
            title={title}
          />
        );
      }
      return <CodeArtifactView content={content} language="json" />;
    }
    if (format === "html" && viewMode === "preview") {
      return (
        <CanvasPreview
          artifactKey={artifactKey}
          content={content}
          frameRef={frameRef}
          title={title}
        />
      );
    }
    if (format === "markdown" && viewMode === "preview") {
      return <MarkdownArtifactView content={content} />;
    }
    if (format === "code" || viewMode === "code") {
      return (
        <CodeArtifactView content={content} language={language ?? format} />
      );
    }
    return <pre className="gyro-artifact-plain-text">{content}</pre>;
  }

  if (kind === "table") {
    const parsed = parseTablePayload(content);
    if (parsed) {
      return <InteractiveArtifactTable table={parsed} />;
    }
    return <CodeArtifactView content={content} language="json" />;
  }

  if (kind === "diagram") {
    const parsed = parseDiagramPayload(content);
    if (parsed && viewMode === "preview") {
      return <VisualDiagramView diagram={parsed} />;
    }
    return <CodeArtifactView content={content} language="json" />;
  }

  const parsed = safeJsonObject(content);
  if (kind === "preview" && parsed) {
    const url = typeof parsed.url === "string" ? parsed.url : undefined;
    const description =
      typeof parsed.description === "string" ? parsed.description : undefined;
    return (
      <div className="gyro-artifact-structured">
        <div className="gyro-artifact-structured-row">
          <Globe2 size={15} aria-hidden="true" />
          <strong>{url || title}</strong>
        </div>
        {description ? <p>{description}</p> : null}
        {url && onOpenExternalUrl ? (
          <Button
            onClick={() => onOpenExternalUrl(url)}
            size="sm"
            variant="outline"
          >
            Open URL
          </Button>
        ) : null}
      </div>
    );
  }

  if (kind === "workspace" && parsed && Array.isArray(parsed.files)) {
    return (
      <ul className="gyro-artifact-file-list">
        {parsed.files.map((entry, idx) => {
          const item =
            entry && typeof entry === "object"
              ? (entry as Record<string, unknown>)
              : {};
          const path = typeof item.path === "string" ? item.path : "";
          const description =
            typeof item.description === "string" ? item.description : "";
          return (
            <li key={`${path}-${idx}`}>
              <FileText size={14} aria-hidden="true" />
              <div>
                <strong>{path || "Unnamed file"}</strong>
                {description ? <p>{description}</p> : null}
              </div>
            </li>
          );
        })}
      </ul>
    );
  }

  if (kind === "decision" && parsed && Array.isArray(parsed.options)) {
    const question =
      typeof parsed.question === "string" && parsed.question !== title
        ? parsed.question
        : undefined;
    const summary =
      typeof parsed.summary === "string" ? parsed.summary : undefined;
    return (
      <div className="gyro-artifact-structured">
        {question ? <p>{question}</p> : null}
        {summary ? <p>{summary}</p> : null}
        <div className="gyro-chat-artifact-options">
          {parsed.options.map((entry, idx) => {
            const option =
              entry && typeof entry === "object"
                ? (entry as Record<string, unknown>)
                : {};
            const label =
              typeof option.label === "string" ? option.label : "Option";
            const description =
              typeof option.description === "string"
                ? option.description
                : undefined;
            const prompt =
              typeof option.prompt === "string"
                ? option.prompt
                : `Choose ${label}.`;
            const recommended = option.recommended === true;
            return (
              <button
                className={recommended ? "is-recommended" : undefined}
                disabled={!onChooseOption}
                key={typeof option.id === "string" ? option.id : idx}
                onClick={() => onChooseOption?.(prompt)}
                type="button"
              >
                <span>
                  <strong>{label}</strong>
                  {recommended ? <small>Recommended</small> : null}
                </span>
                {description ? <em>{description}</em> : null}
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  if (kind === "command" && parsed && typeof parsed.command === "string") {
    return (
      <div className="gyro-artifact-structured">
        {typeof parsed.purpose === "string" ? <p>{parsed.purpose}</p> : null}
        <CodeArtifactView content={parsed.command} language="shell" />
      </div>
    );
  }

  return (
    <CodeArtifactView
      content={parsed ? JSON.stringify(parsed, null, 2) : content}
      language="json"
    />
  );
}

function CodeArtifactView({
  content,
  language,
}: {
  content: string;
  language?: string;
}) {
  const [copied, setCopied] = useState(false);
  const lines = useMemo(() => content.split("\n"), [content]);
  return (
    <div className="gyro-artifact-code-view">
      <div className="gyro-artifact-code-bar">
        <span>{language || "source"}</span>
        <span>
          {lines.length} {lines.length === 1 ? "line" : "lines"}
        </span>
        <IconButton
          label={copied ? "Copied" : "Copy source"}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(content);
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1600);
            } catch {
              setCopied(false);
            }
          }}
          size="sm"
          title={copied ? "Copied" : "Copy source"}
          variant="ghost"
        >
          {copied ? <Check /> : <Copy />}
        </IconButton>
      </div>
      <pre className="gyro-artifact-code-pre">
        <code>{content}</code>
      </pre>
    </div>
  );
}

/** Lightweight safe Markdown renderer without raw HTML injection. */
function MarkdownArtifactView({ content }: { content: string }) {
  const blocks = useMemo(() => parseMarkdownBlocks(content), [content]);
  return (
    <article className="gyro-artifact-markdown">
      {blocks.map((block, index) => {
        if (block.type === "heading") {
          const Tag = `h${Math.min(4, Math.max(1, block.level))}` as
            "h1" | "h2" | "h3" | "h4";
          return <Tag key={index}>{renderInlineMarkdown(block.text)}</Tag>;
        }
        if (block.type === "code") {
          return (
            <pre className="gyro-artifact-md-code" key={index}>
              <code>{block.text}</code>
            </pre>
          );
        }
        if (block.type === "list") {
          const ListTag = block.ordered ? "ol" : "ul";
          return (
            <ListTag key={index}>
              {block.items.map((item, itemIdx) => (
                <li key={itemIdx}>{renderInlineMarkdown(item)}</li>
              ))}
            </ListTag>
          );
        }
        if (block.type === "quote") {
          return (
            <blockquote key={index}>
              {renderInlineMarkdown(block.text)}
            </blockquote>
          );
        }
        if (block.type === "hr") {
          return <hr key={index} />;
        }
        return <p key={index}>{renderInlineMarkdown(block.text)}</p>;
      })}
    </article>
  );
}

type MdBlock =
  | { type: "heading"; level: number; text: string }
  | { type: "code"; lang: string; text: string }
  | { type: "list"; ordered: boolean; items: string[] }
  | { type: "quote"; text: string }
  | { type: "hr" }
  | { type: "paragraph"; text: string };

function parseMarkdownBlocks(source: string): MdBlock[] {
  const lines = source.replaceAll("\r\n", "\n").split("\n");
  const blocks: MdBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    if (!trimmed) {
      i += 1;
      continue;
    }
    if (trimmed.startsWith("```")) {
      const lang = trimmed.slice(3).trim();
      const buf: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? "").trim().startsWith("```")) {
        buf.push(lines[i] ?? "");
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ type: "code", lang, text: buf.join("\n") });
      continue;
    }
    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      blocks.push({
        type: "heading",
        level: (headingMatch[1] ?? "#").length,
        text: headingMatch[2] ?? "",
      });
      i += 1;
      continue;
    }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ type: "hr" });
      i += 1;
      continue;
    }
    if (trimmed.startsWith("> ")) {
      const buf: string[] = [];
      while (i < lines.length && (lines[i] ?? "").trim().startsWith("> ")) {
        buf.push((lines[i] ?? "").trim().slice(2));
        i += 1;
      }
      blocks.push({ type: "quote", text: buf.join(" ") });
      continue;
    }
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+]\s+/.test((lines[i] ?? "").trim())) {
        items.push((lines[i] ?? "").trim().replace(/^[-*+]\s+/, ""));
        i += 1;
      }
      blocks.push({ type: "list", ordered: false, items });
      continue;
    }
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test((lines[i] ?? "").trim())) {
        items.push((lines[i] ?? "").trim().replace(/^\d+\.\s+/, ""));
        i += 1;
      }
      blocks.push({ type: "list", ordered: true, items });
      continue;
    }
    const para: string[] = [];
    while (i < lines.length) {
      const nextTrimmed = (lines[i] ?? "").trim();
      if (
        !nextTrimmed ||
        nextTrimmed.startsWith("```") ||
        /^(#{1,6})\s+/.test(nextTrimmed) ||
        /^[-*+]\s+/.test(nextTrimmed) ||
        /^\d+\.\s+/.test(nextTrimmed) ||
        nextTrimmed.startsWith("> ")
      ) {
        break;
      }
      para.push(nextTrimmed);
      i += 1;
    }
    blocks.push({ type: "paragraph", text: para.join(" ") });
  }
  return blocks;
}

function renderInlineMarkdown(text: string): React.ReactNode {
  return <InlineMarkdown text={text} />;
}

function InteractiveArtifactTable({ table }: { table: ParsedTable }) {
  const [sortCol, setSortCol] = useState<number | null>(null);
  const [sortAsc, setSortAsc] = useState(true);
  const [filterText, setFilterText] = useState("");
  const [copiedCsv, setCopiedCsv] = useState(false);

  const visibleRows = useMemo(() => {
    const query = filterText.trim().toLowerCase();
    let rows = query
      ? table.rows.filter((row) =>
          row.some((cell) => cell.toLowerCase().includes(query)),
        )
      : [...table.rows];
    if (sortCol !== null) {
      rows.sort((a, b) => {
        const av = a[sortCol] ?? "";
        const bv = b[sortCol] ?? "";
        const an = Number(av);
        const bn = Number(bv);
        const cmp =
          Number.isFinite(an) &&
          Number.isFinite(bn) &&
          av.trim() !== "" &&
          bv.trim() !== ""
            ? an - bn
            : av.localeCompare(bv, undefined, { numeric: true });
        return sortAsc ? cmp : -cmp;
      });
    }
    return rows;
  }, [filterText, sortAsc, sortCol, table.rows]);

  const csv = useMemo(
    () =>
      [table.columns, ...visibleRows]
        .map((row) =>
          row
            .map((cell) =>
              /[",\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell,
            )
            .join(","),
        )
        .join("\n"),
    [table.columns, visibleRows],
  );

  return (
    <div className="gyro-artifact-table-panel">
      <div className="gyro-artifact-table-tools">
        <input
          aria-label="Filter table rows"
          className="gyro-artifact-input"
          placeholder="Filter rows…"
          value={filterText}
          onChange={(event) => setFilterText(event.target.value)}
        />
        <span className="gyro-artifact-meta-pill">
          {visibleRows.length} / {table.rows.length} rows
        </span>
        <Button
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(csv);
              setCopiedCsv(true);
              window.setTimeout(() => setCopiedCsv(false), 1600);
            } catch {
              setCopiedCsv(false);
            }
          }}
          size="sm"
          variant="outline"
        >
          {copiedCsv ? "Copied CSV" : "Copy CSV"}
        </Button>
      </div>
      <div className="gyro-artifact-table-scroll">
        <table className="gyro-artifact-table">
          <thead>
            <tr>
              {table.columns.map((column, colIdx) => (
                <th key={`${column}-${colIdx}`}>
                  <button
                    className="gyro-artifact-table-sort"
                    onClick={() => {
                      if (sortCol === colIdx) {
                        setSortAsc((prev) => !prev);
                      } else {
                        setSortCol(colIdx);
                        setSortAsc(true);
                      }
                    }}
                    type="button"
                  >
                    <span>{column}</span>
                    {sortCol === colIdx ? (
                      sortAsc ? (
                        <ArrowUp size={12} aria-hidden="true" />
                      ) : (
                        <ArrowDown size={12} aria-hidden="true" />
                      )
                    ) : null}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visibleRows.map((row, rowIdx) => (
              <tr key={rowIdx}>
                {table.columns.map((_, colIdx) => (
                  <td key={colIdx}>{row[colIdx] ?? ""}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const MIN_DIAGRAM_ZOOM = 0.2;
const MAX_DIAGRAM_ZOOM = 6;

function clampDiagramZoom(value: number) {
  if (!Number.isFinite(value) || value <= 0) return 1;
  return Math.min(MAX_DIAGRAM_ZOOM, Math.max(MIN_DIAGRAM_ZOOM, value));
}

/** Layered SVG diagram layout for structured node/edge artifacts. */
function VisualDiagramView({ diagram }: { diagram: ParsedDiagram }) {
  const layout = useMemo(() => {
    const incoming = new Map<string, number>();
    const adj = new Map<string, string[]>();
    for (const node of diagram.nodes) {
      incoming.set(node.id, 0);
      adj.set(node.id, []);
    }
    for (const edge of diagram.edges) {
      if (adj.has(edge.from) && incoming.has(edge.to)) {
        adj.get(edge.from)!.push(edge.to);
        incoming.set(edge.to, (incoming.get(edge.to) ?? 0) + 1);
      }
    }
    // Topological layering with cycle-safe fallback.
    const depth = new Map<string, number>();
    const queue = diagram.nodes
      .filter((n) => (incoming.get(n.id) ?? 0) === 0)
      .map((n) => n.id);
    const firstNode = diagram.nodes[0];
    if (!queue.length && firstNode) {
      queue.push(firstNode.id);
    }
    for (const id of queue) depth.set(id, 0);
    let head = 0;
    while (head < queue.length) {
      const current = queue[head++];
      if (!current) continue;
      const curDepth = depth.get(current) ?? 0;
      for (const next of adj.get(current) ?? []) {
        if (!depth.has(next)) {
          depth.set(next, curDepth + 1);
          queue.push(next);
        }
      }
    }
    for (const node of diagram.nodes) {
      if (!depth.has(node.id)) depth.set(node.id, 0);
    }
    const layers = new Map<number, Array<{ id: string; label: string }>>();
    for (const node of diagram.nodes) {
      const level = depth.get(node.id) ?? 0;
      const list = layers.get(level) ?? [];
      list.push(node);
      layers.set(level, list);
    }
    const nodeW = 164;
    const nodeH = 44;
    const gapX = 36;
    const gapY = 64;
    const pad = 28;
    const sortedLevels = [...layers.keys()].sort((a, b) => a - b);
    const maxCols = Math.max(
      1,
      ...sortedLevels.map((lvl) => layers.get(lvl)?.length ?? 1),
    );
    const width = Math.max(
      420,
      pad * 2 + maxCols * nodeW + (maxCols - 1) * gapX,
    );
    const height = Math.max(
      180,
      pad * 2 +
        sortedLevels.length * nodeH +
        Math.max(0, sortedLevels.length - 1) * gapY,
    );
    const positions = new Map<
      string,
      { x: number; y: number; label: string }
    >();
    sortedLevels.forEach((lvl, rowIdx) => {
      const items = layers.get(lvl) ?? [];
      const rowWidth =
        items.length * nodeW + Math.max(0, items.length - 1) * gapX;
      const startX = (width - rowWidth) / 2;
      const y = pad + rowIdx * (nodeH + gapY);
      items.forEach((item, colIdx) => {
        positions.set(item.id, {
          x: startX + colIdx * (nodeW + gapX),
          y,
          label: item.label,
        });
      });
    });
    return { width, height, nodeW, nodeH, positions };
  }, [diagram]);

  const stageRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef({ scale: 1, x: 24, y: 24 });
  const [view, setView] = useState(viewRef.current);
  const adjusted = useRef(false);
  const drag = useRef<{
    px: number;
    py: number;
    x: number;
    y: number;
  } | null>(null);

  const commit = (next: { scale: number; x: number; y: number }) => {
    viewRef.current = next;
    setView(next);
  };

  const fit = () => {
    const stage = stageRef.current;
    if (!stage || stage.clientWidth < 80 || stage.clientHeight < 80) return;
    const margin = 48;
    const scale = clampDiagramZoom(
      Math.min(
        (stage.clientWidth - margin) / layout.width,
        (stage.clientHeight - margin) / layout.height,
      ),
    );
    commit({
      scale,
      x: (stage.clientWidth - layout.width * scale) / 2,
      y: (stage.clientHeight - layout.height * scale) / 2,
    });
  };

  const zoomBy = (factor: number) => {
    const stage = stageRef.current;
    if (!stage) return;
    adjusted.current = true;
    const current = viewRef.current;
    const scale = clampDiagramZoom(current.scale * factor);
    const cx = stage.clientWidth / 2;
    const cy = stage.clientHeight / 2;
    const ratio = scale / current.scale;
    commit({
      scale,
      x: cx - (cx - current.x) * ratio,
      y: cy - (cy - current.y) * ratio,
    });
  };

  const actualSize = () => {
    const stage = stageRef.current;
    if (!stage) return;
    adjusted.current = true;
    commit({
      scale: 1,
      x: (stage.clientWidth - layout.width) / 2,
      y: (stage.clientHeight - layout.height) / 2,
    });
  };

  useLayoutEffect(() => {
    adjusted.current = false;
    fit();
  }, [layout.height, layout.width]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const observer = new ResizeObserver(() => {
      if (!adjusted.current) fit();
    });
    observer.observe(stage);
    return () => observer.disconnect();
  }, [layout.height, layout.width]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      adjusted.current = true;
      const rect = stage.getBoundingClientRect();
      const px = event.clientX - rect.left;
      const py = event.clientY - rect.top;
      const current = viewRef.current;
      const scale = clampDiagramZoom(
        current.scale * (event.deltaY > 0 ? 0.9 : 1.1),
      );
      const ratio = scale / current.scale;
      commit({
        scale,
        x: px - (px - current.x) * ratio,
        y: py - (py - current.y) * ratio,
      });
    };
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => stage.removeEventListener("wheel", onWheel);
  }, []);

  return (
    <div
      ref={stageRef}
      className="gyro-artifact-diagram-stage"
      tabIndex={0}
      role="application"
      aria-label="Diagram. Scroll to zoom, drag to pan."
      onKeyDown={(event) => {
        if (event.key === "+" || event.key === "=") {
          event.preventDefault();
          zoomBy(1.25);
        } else if (event.key === "-" || event.key === "_") {
          event.preventDefault();
          zoomBy(0.8);
        } else if (event.key === "0") {
          event.preventDefault();
          adjusted.current = false;
          fit();
        } else if (event.key === "1") {
          event.preventDefault();
          actualSize();
        }
      }}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        if ((event.target as HTMLElement).closest("button")) return;
        const current = viewRef.current;
        drag.current = {
          px: event.clientX,
          py: event.clientY,
          x: current.x,
          y: current.y,
        };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        const active = drag.current;
        if (!active) return;
        adjusted.current = true;
        commit({
          scale: viewRef.current.scale,
          x: active.x + event.clientX - active.px,
          y: active.y + event.clientY - active.py,
        });
      }}
      onPointerUp={() => {
        drag.current = null;
      }}
      onPointerCancel={() => {
        drag.current = null;
      }}
    >
      <svg
        className="gyro-artifact-diagram-svg"
        width={layout.width}
        height={layout.height}
        viewBox={`0 0 ${layout.width} ${layout.height}`}
        role="img"
        aria-label="Diagram visualization"
        style={{
          transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
          transformOrigin: "0 0",
        }}
      >
        <defs>
          <marker
            id="gyro-artifact-arrow"
            markerWidth="8"
            markerHeight="8"
            refX="7"
            refY="4"
            orient="auto"
          >
            <path
              d="M 0 1 L 7 4 L 0 7 z"
              className="gyro-artifact-diagram-arrow"
            />
          </marker>
        </defs>
        {diagram.edges.map((edge, idx) => {
          const from = layout.positions.get(edge.from);
          const to = layout.positions.get(edge.to);
          if (!from || !to) return null;
          const x1 = from.x + layout.nodeW / 2;
          const y1 = from.y + layout.nodeH;
          const x2 = to.x + layout.nodeW / 2;
          const y2 = to.y;
          const midY = (y1 + y2) / 2;
          const path =
            y2 >= y1
              ? `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2 - 2}`
              : `M ${x1} ${from.y} C ${x1} ${from.y - 28}, ${x2} ${to.y - 28}, ${x2} ${to.y}`;
          return (
            <g key={`${edge.from}-${edge.to}-${idx}`}>
              <path
                className="gyro-artifact-diagram-edge"
                d={path}
                fill="none"
                markerEnd="url(#gyro-artifact-arrow)"
              />
              {edge.label ? (
                <text
                  className="gyro-artifact-diagram-edge-label"
                  textAnchor="middle"
                  x={(x1 + x2) / 2}
                  y={midY - 4}
                >
                  {edge.label.slice(0, 28)}
                </text>
              ) : null}
            </g>
          );
        })}
        {[...layout.positions.entries()].map(([id, pos]) => (
          <g key={id} transform={`translate(${pos.x}, ${pos.y})`}>
            <rect
              className="gyro-artifact-diagram-node"
              height={layout.nodeH}
              rx={8}
              width={layout.nodeW}
            />
            <text
              className="gyro-artifact-diagram-node-label"
              dominantBaseline="middle"
              textAnchor="middle"
              x={layout.nodeW / 2}
              y={layout.nodeH / 2}
            >
              {pos.label.length > 22 ? `${pos.label.slice(0, 21)}…` : pos.label}
            </text>
          </g>
        ))}
      </svg>
      <div
        className="gyro-artifact-diagram-controls"
        role="group"
        aria-label="Diagram zoom"
        onPointerDown={(event) => event.stopPropagation()}
      >
        <IconButton
          label="Zoom out"
          onClick={() => zoomBy(0.8)}
          size="sm"
          title="Zoom out"
          variant="ghost"
        >
          <Minus aria-hidden="true" />
        </IconButton>
        <Button
          aria-label={`Actual size, currently ${Math.round(view.scale * 100)} percent`}
          className="is-percent"
          onClick={actualSize}
          size="sm"
          title="Actual size"
          variant="ghost"
        >
          {Math.round(view.scale * 100)}%
        </Button>
        <IconButton
          label="Zoom in"
          onClick={() => zoomBy(1.25)}
          size="sm"
          title="Zoom in"
          variant="ghost"
        >
          <Plus aria-hidden="true" />
        </IconButton>
        <IconButton
          label="Fit diagram"
          onClick={() => {
            adjusted.current = false;
            fit();
          }}
          size="sm"
          title="Fit"
          variant="ghost"
        >
          <ScanLine aria-hidden="true" />
        </IconButton>
      </div>
    </div>
  );
}

function safeJsonObject(content: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(content);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function parseTablePayload(content: string): ParsedTable | undefined {
  const obj = safeJsonObject(content);
  if (!obj || !Array.isArray(obj.columns)) return undefined;
  const columns = obj.columns.map((c) => String(c ?? ""));
  const rows = Array.isArray(obj.rows)
    ? obj.rows.map((row) =>
        Array.isArray(row) ? row.map((cell) => String(cell ?? "")) : [],
      )
    : [];
  return columns.length ? { columns, rows } : undefined;
}

function parseDiagramPayload(content: string): ParsedDiagram | undefined {
  const obj = safeJsonObject(content);
  if (!obj || !Array.isArray(obj.nodes)) return undefined;
  const nodes = obj.nodes.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const rec = entry as Record<string, unknown>;
    const id = typeof rec.id === "string" ? rec.id.trim() : "";
    const label = typeof rec.label === "string" ? rec.label.trim() : "";
    return id && label ? [{ id, label }] : [];
  });
  const edges = Array.isArray(obj.edges)
    ? obj.edges.flatMap((entry) => {
        if (!entry || typeof entry !== "object") return [];
        const rec = entry as Record<string, unknown>;
        const from = typeof rec.from === "string" ? rec.from.trim() : "";
        const to = typeof rec.to === "string" ? rec.to.trim() : "";
        const label =
          typeof rec.label === "string" ? rec.label.trim() : undefined;
        return from && to ? [{ from, to, label }] : [];
      })
    : [];
  return nodes.length ? { nodes, edges } : undefined;
}

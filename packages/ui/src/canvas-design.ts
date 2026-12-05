/**
 * `gyro.design.v1` on the pane side: parse a scene, render it to HTML the
 * runtime can paint, and flatten it for the node list and the model readout.
 * Node semantics (limits, allowed properties) are enforced in gyro-core; this
 * module stays total so a bad draft can never blank the pane.
 */
export const DESIGN_SCHEMA = "gyro.design.v1";

export type DesignColorScheme = "light" | "dark";
export type DesignNodeKind = "frame" | "text" | "rect" | "instance";
export type DesignDimension = number | "fill" | "hug" | "fit";
export type DesignAlign = "start" | "center" | "end" | "stretch";

export type DesignLayout = {
  dir?: "col" | "row";
  gap?: number;
  pad?: number;
  padX?: number;
  padY?: number;
  align?: DesignAlign;
  justify?: DesignAlign;
  wrap?: boolean;
  grow?: boolean;
};

export type DesignSize = { w?: DesignDimension; h?: DesignDimension };

export type DesignStyle = {
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  radius?: number;
  opacity?: number;
  shadow?: string;
};

export type DesignFont = {
  size?: number;
  weight?: number;
  color?: string;
  lineHeight?: number;
  letterSpacing?: number;
  align?: "left" | "center" | "right";
};

export type DesignNode = {
  id: string;
  type: DesignNodeKind;
  parent?: string | null;
  name?: string;
  text?: string;
  layout?: DesignLayout;
  size?: DesignSize;
  style?: DesignStyle;
  font?: DesignFont;
  component?: string;
  overrides?: Record<string, string>;
  visible?: boolean;
};

export type DesignDoc = {
  schema?: string;
  name?: string;
  width?: number;
  height?: number;
  colorScheme?: DesignColorScheme;
  theme?: Record<string, string>;
  components?: Record<string, DesignNode>;
  nodes?: DesignNode[];
};

export type DesignNodeEntry = {
  id: string;
  type: DesignNodeKind;
  parent?: string;
  name?: string;
  text?: string;
  component?: string;
  depth: number;
  children: number;
};

const NODE_KINDS = new Set<DesignNodeKind>([
  "frame",
  "text",
  "rect",
  "instance",
]);
const TOKEN_KEY = /^[a-z][a-z0-9-]{0,31}$/;

function textValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** Parse stored content. Returns a message instead of throwing. */
export function parseDesignDoc(
  content: string,
): { doc: DesignDoc } | { error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : "Design is not JSON.",
    };
  }
  if (!parsed || typeof parsed !== "object") {
    return { error: "Design content must be a JSON object." };
  }
  const doc = parsed as DesignDoc;
  if (doc.schema !== undefined && doc.schema !== DESIGN_SCHEMA) {
    return { error: `Expected schema ${DESIGN_SCHEMA}.` };
  }
  if (doc.nodes !== undefined && !Array.isArray(doc.nodes)) {
    return { error: "Design nodes must be an array." };
  }
  return { doc };
}

export function designNodes(doc: DesignDoc): DesignNode[] {
  return (doc.nodes ?? []).filter(
    (node) => node && typeof node.id === "string" && NODE_KINDS.has(node.type),
  );
}

export function designNodeList(doc: DesignDoc): DesignNodeEntry[] {
  const nodes = designNodes(doc);
  const children = new Map<string | undefined, DesignNode[]>();
  for (const node of nodes) {
    const parent = node.parent ?? undefined;
    const list = children.get(parent) ?? [];
    list.push(node);
    children.set(parent, list);
  }
  const entries: DesignNodeEntry[] = [];
  const walk = (parent: string | undefined, depth: number) => {
    for (const node of children.get(parent) ?? []) {
      entries.push({
        id: node.id,
        type: node.type,
        ...(parent ? { parent } : {}),
        ...(node.name ? { name: node.name } : {}),
        ...(node.text ? { text: node.text } : {}),
        ...(node.component ? { component: node.component } : {}),
        depth,
        children: (children.get(node.id) ?? []).length,
      });
      walk(node.id, depth + 1);
    }
  };
  walk(undefined, 0);
  return entries;
}

export function designSnapshot(doc: DesignDoc): Record<string, unknown> {
  const all = designNodes(doc);
  const listed = all.slice(0, 80);
  return {
    schema: DESIGN_SCHEMA,
    name: doc.name ?? "Untitled design",
    width: numberOr(doc.width, 1200),
    height: numberOr(doc.height, 800),
    colorScheme: doc.colorScheme === "dark" ? "dark" : "light",
    theme: doc.theme ?? {},
    components: Object.keys(doc.components ?? {}),
    nodeCount: all.length,
    ...(all.length > listed.length ? { nodesTruncated: true } : {}),
    nodes: listed.map((node) => ({
      id: node.id,
      type: node.type,
      ...(node.parent ? { parent: node.parent } : {}),
      ...(node.name ? { name: node.name } : {}),
      ...(node.text ? { text: node.text.slice(0, 240) } : {}),
      ...(node.component ? { component: node.component } : {}),
      ...(node.visible === false ? { hidden: true } : {}),
      children: all.filter((child) => child.parent === node.id).length,
    })),
  };
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Reject anything that could close the attribute or the declaration. */
function cssValue(
  value: string | undefined,
  theme: Record<string, string>,
): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed || /[<>{};"\\]/.test(trimmed)) return undefined;
  if (trimmed.startsWith("$")) {
    const token = trimmed.slice(1);
    return TOKEN_KEY.test(token) ? `var(--gyro-${token})` : undefined;
  }
  return trimmed;
}

function px(value: unknown): string | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return `${Math.round(value * 100) / 100}px`;
}

function dimension(value: DesignDimension | undefined): string | undefined {
  if (typeof value === "number") return px(value);
  if (value === "fill") return "100%";
  if (value === "hug" || value === "fit") return "fit-content";
  return undefined;
}

function themeDeclarations(doc: DesignDoc): {
  css: string;
  theme: Record<string, string>;
} {
  const theme = doc.theme ?? {};
  const declarations: string[] = [];
  for (const [key, raw] of Object.entries(theme)) {
    if (!TOKEN_KEY.test(key) || typeof raw !== "string") continue;
    const value = cssValue(raw, theme);
    if (value) declarations.push(`--gyro-${key}:${value}`);
  }
  return { css: declarations.join(";"), theme };
}

function frameStyle(node: DesignNode, theme: Record<string, string>): string {
  const layout = node.layout ?? {};
  const size = node.size ?? {};
  const style = node.style ?? {};
  const declarations = [
    "display:flex",
    `flex-direction:${layout.dir === "row" ? "row" : "column"}`,
    layout.grow ? "flex-grow:1" : "",
    layout.gap ? `gap:${px(layout.gap)}` : "",
    (() => {
      const pad = px(layout.pad);
      if (pad) return `padding:${pad}`;
      const padY = px(layout.padY);
      const padX = px(layout.padX);
      if (padY || padX) return `padding:${padY ?? "0"} ${padX ?? "0"}`;
      return "";
    })(),
    layout.align ? `align-items:${layout.align}` : "",
    layout.justify ? `justify-content:${layout.justify}` : "",
    layout.wrap ? "flex-wrap:wrap" : "",
    dimension(size.w) ? `width:${dimension(size.w)}` : "",
    dimension(size.h) ? `min-height:${dimension(size.h)}` : "",
    layout.wrap || (size.w !== "fill" && size.w !== undefined)
      ? ""
      : "align-self:stretch",
  ];
  return [...declarations, ...commonStyle(style, theme)]
    .filter(Boolean)
    .join(";");
}

function commonStyle(
  style: DesignStyle,
  theme: Record<string, string>,
): string[] {
  const fill = cssValue(style.fill, theme);
  const stroke = cssValue(style.stroke, theme);
  return [
    fill ? `background:${fill}` : "",
    stroke ? `border:${px(style.strokeWidth ?? 1)} solid ${stroke}` : "",
    style.radius !== undefined ? `border-radius:${px(style.radius)}` : "",
    style.opacity !== undefined ? `opacity:${style.opacity}` : "",
    style.shadow ? `box-shadow:${cssValue(style.shadow, theme) ?? ""}` : "",
    "box-sizing:border-box",
  ];
}

function textStyle(node: DesignNode, theme: Record<string, string>): string {
  const font = node.font ?? {};
  const style = node.style ?? {};
  const declarations = [
    "margin:0",
    `font-size:${px(font.size ?? 16)}`,
    `font-weight:${font.weight ?? 400}`,
    `line-height:${font.lineHeight ?? 1.5}`,
    font.letterSpacing ? `letter-spacing:${px(font.letterSpacing)}` : "",
    cssValue(font.color, theme) ? `color:${cssValue(font.color, theme)}` : "",
    font.align ? `text-align:${font.align}` : "",
    ...commonStyle(style, theme),
  ];
  return declarations.filter(Boolean).join(";");
}

function rectStyle(node: DesignNode, theme: Record<string, string>): string {
  const size = node.size ?? {};
  const style = node.style ?? {};
  return [
    "display:block",
    `width:${dimension(size.w) ?? "100%"}`,
    `min-height:${dimension(size.h) ?? "48px"}`,
    ...commonStyle(style, theme),
  ]
    .filter(Boolean)
    .join(";");
}

/**
 * Render the scene to a body fragment. Every element carries `data-gyro-node`,
 * so the runtime patches only the nodes whose markup changed.
 */
export function designToHtml(doc: DesignDoc): string {
  const nodes = designNodes(doc);
  const { css, theme } = themeDeclarations(doc);
  const scheme = doc.colorScheme === "dark" ? "dark" : "light";
  const background =
    cssValue(theme.bg, theme) ?? (scheme === "dark" ? "#0b0c10" : "#ffffff");
  const ink =
    cssValue(theme.ink, theme) ?? (scheme === "dark" ? "#f5f6f8" : "#111318");
  const children = new Map<string | undefined, DesignNode[]>();
  for (const node of nodes) {
    if (node.visible === false) continue;
    const parent = node.parent ?? undefined;
    const list = children.get(parent) ?? [];
    list.push(node);
    children.set(parent, list);
  }
  const render = (
    node: DesignNode,
    kind: DesignNodeKind,
    content: string[],
    attrs: string,
    style: string,
  ) =>
    `<div data-gyro-node="${escapeHtml(node.id)}" data-gyro-type="${kind}"${attrs} style="${escapeHtml(style)}">${content.join("")}</div>`;
  const renderNode = (node: DesignNode): string => {
    if (node.type === "instance") {
      const master = doc.components?.[node.component ?? ""];
      if (!master) {
        return `<div data-gyro-node="${escapeHtml(node.id)}" data-gyro-type="instance" data-gyro-missing="${escapeHtml(node.component ?? "")}" style="padding:8px 12px;border:1px dashed #e11d2e;border-radius:8px;font:12px system-ui;color:#e11d2e">Missing component ${escapeHtml(node.component ?? "")}</div>`;
      }
      const overridden: DesignNode = {
        ...master,
        id: node.id,
        type: master.type === "instance" ? "rect" : master.type,
        text: node.overrides?.text ?? master.text,
        parent: node.parent,
        style: { ...master.style, ...node.style },
      };
      return renderNode(overridden).replace(
        `data-gyro-type="${overridden.type}"`,
        `data-gyro-type="instance" data-gyro-component="${escapeHtml(node.component ?? "")}"`,
      );
    }
    if (node.type === "text") {
      return render(
        node,
        "text",
        [escapeHtml(node.text ?? "")],
        "",
        textStyle(node, theme),
      );
    }
    if (node.type === "rect") {
      return render(node, "rect", [], "", rectStyle(node, theme));
    }
    const kids = (children.get(node.id) ?? []).map(renderNode);
    return render(node, "frame", kids, "", frameStyle(node, theme));
  };
  const body = (children.get(undefined) ?? []).map(renderNode).join("");
  const rootStyle = [
    "width:min(100%," + px(numberOr(doc.width, 1200)) + ")",
    "margin:0 auto",
    `min-height:${px(numberOr(doc.height, 800))}`,
    "display:flex",
    "flex-direction:column",
    `background:${background}`,
    `color:${ink}`,
    `color-scheme:${scheme}`,
    "font-family:system-ui,-apple-system,'Segoe UI',sans-serif",
    css,
  ]
    .filter(Boolean)
    .join(";");
  return `<div data-gyro-design="1" data-gyro-node="__root" style="${escapeHtml(rootStyle)}">${body}</div>`;
}

/** Standalone page for export: same markup, no runtime, no parent. */
export function designToDocument(doc: DesignDoc): string {
  const title = escapeHtml(doc.name?.trim() || "Gyro design");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>html,body{margin:0;padding:0;background:#f4f5f7}</style>
</head>
<body>
${designToHtml(doc)}
</body>
</html>
`;
}

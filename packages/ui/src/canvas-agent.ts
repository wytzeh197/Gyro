/**
 * Parent side of the Canvas agent. The script that answers these requests
 * lives inside the sealed preview document (apps/desktop/public/
 * canvas-runtime.html), so it survives every paint and patch. Nothing here is
 * evaluated in the app page.
 */
export type CanvasAgentOp = {
  op: "read" | "pointer" | "type" | "layout" | "hit";
  artifactId?: string;
  /** Design documents only: return the delta since this revision. */
  sinceRevision?: number;
  /** Request a PNG of the frame. Off by default. */
  screenshot?: boolean;
  /** Design canvases: node boxes and layout issues, measured in the pane. */
  layout?: boolean;
  action?: string;
  ref?: string;
  x?: number;
  y?: number;
  toX?: number;
  toY?: number;
  dx?: number;
  dy?: number;
  text?: string;
  submit?: boolean;
};

export type CanvasPreviewBox = {
  x: number;
  y: number;
  width: number;
  height: number;
  viewportWidth: number;
  viewportHeight: number;
};

export type CanvasAgentReply = {
  ok: boolean;
  error?: string;
  artifact?: {
    id: string;
    title: string;
    kind: string;
    format?: string;
    revision?: number;
    draft?: boolean;
  };
  snapshot?: unknown;
  source?: string;
  text?: string;
  /** Bounded scene for a design canvas: read without a panel or a picture. */
  design?: unknown;
  /** Design canvases: what the runtime measured, when asked for. */
  layout?: unknown;
  layoutNote?: string;
  /** Window rectangle of the iframe. Stripped before the model sees the reply. */
  previewBox?: CanvasPreviewBox;
  screenshot?: { path: string; width: number; height: number };
  screenshotNote?: string;
};

type CanvasAgentHost = {
  matches: (sessionId: string) => boolean;
  prepare: (artifactId?: string) => void;
  run: (op: CanvasAgentOp) => Promise<CanvasAgentReply>;
};

const prepares = new Set<(sessionId: string, artifactId?: string) => void>();
const hosts = new Set<CanvasAgentHost>();

export function registerCanvasAgentPrepare(
  prepare: (sessionId: string, artifactId?: string) => void,
) {
  prepares.add(prepare);
  return () => {
    prepares.delete(prepare);
  };
}

export function registerCanvasAgentHost(host: CanvasAgentHost) {
  hosts.add(host);
  return () => {
    hosts.delete(host);
  };
}

export async function dispatchCanvasAgent(
  sessionId: string,
  op: CanvasAgentOp,
): Promise<CanvasAgentReply> {
  let host: CanvasAgentHost | undefined;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    host = [...hosts].find((candidate) => candidate.matches(sessionId));
    if (host) break;
    await new Promise((resolve) => window.setTimeout(resolve, 50));
  }
  if (!host) {
    return {
      ok: false,
      error: "The Canvas panel is not open for this chat.",
    };
  }
  host.prepare(op.artifactId);
  return host.run(op);
}

/** Ask the sealed preview directly. It answers only the parent frame. */
export async function askCanvasFrame(
  frame: HTMLIFrameElement,
  op: CanvasAgentOp,
  timeoutMs = 1200,
): Promise<{ ok: boolean; error?: string; snapshot?: unknown }> {
  const id = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      window.removeEventListener("message", onMessage);
      reject(new Error("Canvas preview did not respond."));
    }, timeoutMs);
    function onMessage(event: MessageEvent) {
      if (event.source !== frame.contentWindow) return;
      const data = event.data as {
        type?: string;
        id?: string;
        ok?: boolean;
        error?: string;
        snapshot?: unknown;
      };
      if (!data || data.type !== "gyro.canvas.agent.result" || data.id !== id) {
        return;
      }
      window.clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      resolve({ ok: !!data.ok, error: data.error, snapshot: data.snapshot });
    }
    window.addEventListener("message", onMessage);
    frame.contentWindow?.postMessage(
      {
        type: "gyro.canvas.agent",
        id,
        op: op.op,
        action: op.action,
        ref: op.ref,
        x: op.x,
        y: op.y,
        toX: op.toX,
        toY: op.toY,
        dx: op.dx,
        dy: op.dy,
        text: op.text,
        submit: op.submit,
      },
      "*",
    );
  });
}

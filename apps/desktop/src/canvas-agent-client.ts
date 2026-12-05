import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  dispatchCanvasAgent,
  type CanvasAgentOp,
  type CanvasAgentReply,
  type CanvasPreviewBox,
} from "@gyro-dev/ui";

type CanvasAgentEvent = {
  id: string;
  sessionId: string;
  op: CanvasAgentOp["op"];
  arguments?: Record<string, unknown>;
};

const number = (value: unknown) =>
  typeof value === "number" ? value : undefined;

// A PNG costs thousands of tokens and a macOS window capture. Keep the one
// picture per (artifact, revision) and only take it when the model asked.
const shots = new Map<
  string,
  { path: string; width: number; height: number }
>();
const MAX_SHOTS = 12;

function shotKey(result: CanvasAgentReply) {
  const artifact = result.artifact;
  if (!artifact?.id || typeof artifact.revision !== "number") return undefined;
  return `${artifact.id}@${artifact.revision}`;
}

function captureError(error: unknown) {
  const message =
    typeof error === "string"
      ? error
      : error instanceof Error
        ? error.message
        : "";
  return message.slice(0, 200) || "The preview picture could not be captured.";
}

async function attachCanvasScreenshot(
  result: CanvasAgentReply,
  screenshot: boolean,
) {
  const previewBox: CanvasPreviewBox | undefined = result.previewBox;
  delete result.previewBox;
  if (!result.ok || !previewBox || !screenshot) return result;
  const key = shotKey(result);
  const cached = key ? shots.get(key) : undefined;
  if (cached) {
    result.screenshot = cached;
    return result;
  }
  try {
    const shot = await invoke<{
      path?: string;
      width?: number;
      height?: number;
    }>("canvas_preview_capture", { rect: previewBox });
    if (
      typeof shot?.path === "string" &&
      typeof shot.width === "number" &&
      typeof shot.height === "number"
    ) {
      const meta = { path: shot.path, width: shot.width, height: shot.height };
      result.screenshot = meta;
      if (key) {
        shots.set(key, meta);
        if (shots.size > MAX_SHOTS) {
          const oldest = shots.keys().next().value;
          if (oldest) shots.delete(oldest);
        }
      }
    } else if (!result.screenshotNote) {
      result.screenshotNote = "The preview picture could not be captured.";
    }
  } catch (error) {
    result.screenshotNote = captureError(error);
  }
  return result;
}

export function listenForCanvasAgent() {
  return listen<CanvasAgentEvent>("gyro://canvas-agent", async (event) => {
    const args = event.payload.arguments ?? {};
    const op: CanvasAgentOp = {
      op: event.payload.op,
      artifactId: typeof args.id === "string" ? args.id : undefined,
      action: typeof args.action === "string" ? args.action : undefined,
      ref: typeof args.ref === "string" ? args.ref : undefined,
      x: number(args.x),
      y: number(args.y),
      toX: number(args.toX),
      toY: number(args.toY),
      dx: number(args.dx),
      dy: number(args.dy),
      text: typeof args.text === "string" ? args.text : undefined,
      submit: args.submit === true,
      screenshot: args.screenshot === true,
      layout: args.layout === true,
    };
    const result = await dispatchCanvasAgent(event.payload.sessionId, op).catch(
      (error: unknown): CanvasAgentReply => ({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    await attachCanvasScreenshot(result, args.screenshot === true);
    await invoke("canvas_agent_reply", { id: event.payload.id, result }).catch(
      () => undefined,
    );
  });
}

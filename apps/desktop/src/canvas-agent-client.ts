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

const number = (value: unknown) => (typeof value === "number" ? value : undefined);

function captureError(error: unknown) {
  const message =
    typeof error === "string"
      ? error
      : error instanceof Error
        ? error.message
        : "";
  return message.slice(0, 200) || "The preview picture could not be captured.";
}

async function attachCanvasScreenshot(result: CanvasAgentReply) {
  const previewBox: CanvasPreviewBox | undefined = result.previewBox;
  delete result.previewBox;
  if (!result.ok || !previewBox) return result;
  try {
    const shot = await invoke<{ path?: string; width?: number; height?: number }>(
      "canvas_preview_capture",
      { rect: previewBox },
    );
    if (
      typeof shot?.path === "string" &&
      typeof shot.width === "number" &&
      typeof shot.height === "number"
    ) {
      result.screenshot = { path: shot.path, width: shot.width, height: shot.height };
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
    };
    const result = await dispatchCanvasAgent(event.payload.sessionId, op).catch(
      (error: unknown): CanvasAgentReply => ({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    await attachCanvasScreenshot(result);
    await invoke("canvas_agent_reply", { id: event.payload.id, result }).catch(
      () => undefined,
    );
  });
}

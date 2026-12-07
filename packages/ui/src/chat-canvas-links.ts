/**
 * A reply can point at a canvas it just wrote.
 *
 * The link is something the reader follows, not a surface that interrupts: the
 * model writes `[Explorer](gyro-canvas:explorer)` — or the bare
 * `gyro-canvas:explorer` — and the reply renders it as a button that opens that
 * artifact in this chat's Canvas. Nothing here decides whether the panel should
 * already be open; `canvas-reveal.ts` answers that for model-driven updates.
 */
export const CHAT_CANVAS_LINK_SCHEME = "gyro-canvas:";

/** Artifact ids are the ones GYRO_ARTIFACTS accepts: kebab-case, no spaces. */
const canvasIdPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/**
 * The artifact id a canvas link names, or `undefined` when this is an ordinary
 * link. `gyro-canvas://explorer` and `gyro-canvas:explorer` are both accepted,
 * because a model that has only ever written web URLs reaches for the `//`.
 */
export function chatCanvasLinkId(target: string): string | undefined {
  const trimmed = target.trim();
  if (!trimmed.toLowerCase().startsWith(CHAT_CANVAS_LINK_SCHEME)) {
    return undefined;
  }
  const rest = trimmed.slice(CHAT_CANVAS_LINK_SCHEME.length);
  const id = rest.startsWith("//") ? rest.slice(2) : rest;
  return canvasIdPattern.test(id) ? id : undefined;
}

/**
 * A bare token in prose, split the way `chatBareUrlPattern` splits URLs. The
 * capture group keeps the token in the output so the renderer can turn it into
 * a button; a streaming reply renders its id as it is typed.
 */
export const chatCanvasLinkPattern =
  /(gyro-canvas:(?:\/\/)?[A-Za-z0-9][A-Za-z0-9._-]{0,63})/gi;

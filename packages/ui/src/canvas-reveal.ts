/**
 * Whether a Canvas update should take a surface, or stay behind the chat.
 *
 * The Canvas panel is the chat's right rail, so "the model drew something" and
 * "the reader is looking at it" are separate facts. They used to be welded
 * together: every canvas artifact revealed the panel. In a split layout that
 * meant an agent working in the right panel covered the transcript of the pane
 * the user was reading, and the agent never needed it — a design reads from the
 * session store without a panel, and an unrevealed canvas still takes revisions.
 * Revealing is therefore a question about the person watching; that answer
 * lives here so the reasoning is one testable rule instead of four call sites.
 *
 * The artifact events cannot say "the user asked to see this": a marker artifact
 * reports `openPanel` for every create and update, so the flag means "something
 * changed", not "show it". A tiled layout therefore keeps every model-driven
 * canvas in the background, and the reply's `gyro-canvas:` link is the way in.
 */
export type CanvasRevealRequest = {
  /** The reader clicked a canvas link, card, or tab: their action always wins. */
  isUserInitiated: boolean;
  /** Two or more chat panes are tiled, so the panel covers a live transcript. */
  isSplitView: boolean;
  /** This pane's rail already shows Canvas, so its content updates in place. */
  isCanvasVisible: boolean;
};

export type CanvasRevealReason =
  | "user-initiated"
  | "already-visible"
  | "split-view-background"
  | "solo-chat";

export type CanvasRevealDecision =
  | { reveal: true; reason: "user-initiated" | "solo-chat" }
  | { reveal: false; reason: "already-visible" | "split-view-background" };

export function resolveCanvasReveal(
  request: CanvasRevealRequest,
): CanvasRevealDecision {
  if (request.isUserInitiated) {
    return { reveal: true, reason: "user-initiated" };
  }
  // Nothing to take the surface from: this pane is already painting the canvas,
  // so the new selection lands where the reader is looking anyway.
  if (request.isCanvasVisible) {
    return { reveal: false, reason: "already-visible" };
  }
  // Split view is the case this rule exists for: an agent's canvas work stays
  // in the panel it owns, and the reply's canvas link is how the reader gets
  // to it. A solo chat keeps the familiar reveal.
  if (request.isSplitView) {
    return { reveal: false, reason: "split-view-background" };
  }
  return { reveal: true, reason: "solo-chat" };
}

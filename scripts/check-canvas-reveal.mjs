#!/usr/bin/env node
import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "./read-product-source.mjs";
import { resolveCanvasReveal } from "../packages/ui/src/canvas-reveal.ts";
import {
  chatCanvasLinkId,
  chatCanvasLinkPattern,
} from "../packages/ui/src/chat-canvas-links.ts";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// The defect this rule exists for: with two chats tiled, an agent's canvas work
// revealed the panel and covered the transcript of the pane the user was
// reading. The agent never needed that panel — a design reads from the session
// store — so a split layout leaves the surface where the reader put it.
assert.deepEqual(
  resolveCanvasReveal({
    isUserInitiated: false,
    isSplitView: true,
    isCanvasVisible: false,
  }),
  { reveal: false, reason: "split-view-background" },
  "A tiled layout must keep an agent's canvas behind the chat",
);

// A solo chat keeps the familiar reveal: the canvas is the whole result.
assert.deepEqual(
  resolveCanvasReveal({
    isUserInitiated: false,
    isSplitView: false,
    isCanvasVisible: false,
  }),
  { reveal: true, reason: "solo-chat" },
  "A solo chat still opens the canvas it was given",
);

// The reader's own click always takes the panel, tiled or not.
for (const isSplitView of [true, false]) {
  assert.deepEqual(
    resolveCanvasReveal({
      isUserInitiated: true,
      isSplitView,
      isCanvasVisible: false,
    }),
    { reveal: true, reason: "user-initiated" },
    "A canvas link or card click must reach the panel",
  );
}

// A rail already showing Canvas updates in place: selecting is enough.
assert.deepEqual(
  resolveCanvasReveal({
    isUserInitiated: false,
    isSplitView: true,
    isCanvasVisible: true,
  }),
  { reveal: false, reason: "already-visible" },
  "An open canvas panel must not be re-toggled",
);

// Reply links: only the canvas scheme names an artifact, and ids stay strict so
// a stray path or sentence never becomes a panel link.
assert.equal(chatCanvasLinkId("gyro-canvas:explorer"), "explorer");
assert.equal(chatCanvasLinkId("gyro-canvas://explorer"), "explorer");
assert.equal(chatCanvasLinkId("gyro-canvas:sign-in.v2"), "sign-in.v2");
assert.equal(chatCanvasLinkId("https://gyro.dev/gyro-canvas:x"), undefined);
assert.equal(chatCanvasLinkId("gyro-canvas:"), undefined);
assert.equal(chatCanvasLinkId("gyro-canvas:two words"), undefined);
assert.equal(chatCanvasLinkId("gyro-canvas:../escape"), undefined);
assert.equal(chatCanvasLinkId("https://example.com/docs"), undefined);

// A bare token splits out of a sentence, so a reply that never used brackets
// still links to its canvas while it streams in.
assert.deepEqual(
  "Built it: gyro-canvas:hero once.".split(chatCanvasLinkPattern).filter(Boolean),
  ["Built it: ", "gyro-canvas:hero", " once."],
);

// Wiring: the surface has to ask the rule instead of revealing on its own, and
// the reply renderer has to read the scheme the guide teaches.
const surface = readFileSync(
  resolve(repoRoot, "packages/ui/src/surfaces.tsx"),
  "utf8",
);
assert.ok(
  surface.includes("isSplitView: isTiled"),
  "Model canvas updates must consult the reveal rule with the split layout",
);
assert.ok(
  surface.includes("chatCanvasLinkId(link.target)"),
  "A gyro-canvas: reply link must become a canvas button",
);
assert.ok(
  surface.includes("gyro-response-canvas-link"),
  "The canvas link must carry its own class",
);
// Marker artifacts report `openPanel` for every create and update, so the flag
// cannot stand in for "the reader asked to see this".
assert.ok(
  !surface.includes("revealRequested"),
  "No artifact event may claim the reader asked to see the canvas",
);

const guide = readFileSync(
  resolve(repoRoot, "docs/product-knowledge/side-panel.md"),
  "utf8",
);
assert.ok(
  guide.includes("gyro-canvas:"),
  "The side-panel guide must teach the canvas link the renderer understands",
);

console.log("canvas reveal checks passed");

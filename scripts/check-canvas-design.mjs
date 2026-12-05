// Shared fixture, pane renderer. The Rust side parses the same file in
// gyro-core (design::tests::shared_landing_fixture_...), so a scene that one
// half accepts is a scene the other half paints.
//
// Run: node --experimental-strip-types scripts/check-canvas-design.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  designNodeList,
  designSnapshot,
  designToDocument,
  designToHtml,
  parseDesignDoc,
} from "../packages/ui/src/canvas-design.ts";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
const raw = await read(
  "../crates/gyro-core/tests/fixtures/design/landing.design.json",
);
const parsed = parseDesignDoc(raw);
assert.ok(
  "doc" in parsed,
  `fixture parses: ${"error" in parsed ? parsed.error : ""}`,
);
const doc = parsed.doc;
const html = designToHtml(doc);

assert.match(html, /data-gyro-design="1"/);
assert.match(html, /data-gyro-node="hero"/);
assert.match(html, /data-gyro-node="title"/);
assert.match(html, /--gyro-accent:#5b8cff/);
assert.match(html, /Get started/, "a component instance paints its override");
assert.equal(
  html,
  designToHtml(doc),
  "the same scene always paints the same bytes",
);

const ids = [...html.matchAll(/data-gyro-node="([^"]+)"/g)].map(
  (match) => match[1],
);
assert.equal(new Set(ids).size, ids.length, "every node id paints once");

// One text edit changes one string. The runtime morphs text, not the frame.
const retitled = {
  ...doc,
  nodes: doc.nodes.map((node) =>
    node.id === "title" ? { ...node, text: "Ship much faster" } : node,
  ),
};
assert.equal(
  designToHtml(retitled),
  html.replace("Ship faster with a canvas you can edit", "Ship much faster"),
  "a single text edit repaints a single string",
);

const page = designToDocument(doc);
assert.match(page, /^<!doctype html>/);
assert.doesNotMatch(page, /gyro-canvas-root/);

// A readout is a delta budget, not a document dump.
const many = {
  ...doc,
  nodes: Array.from({ length: 120 }, (_, index) => ({
    id: `node-${index}`,
    type: "text",
    text: `Node ${index}`,
  })),
};
const snapshot = designSnapshot(many);
assert.equal(snapshot.nodeCount, 120);
assert.equal(snapshot.nodes.length, 80, "the readout lists at most 80 nodes");
assert.equal(snapshot.nodesTruncated, true);

// Text is text: a hostile label cannot become markup.
const hostile = {
  ...doc,
  nodes: [{ id: "x", type: "text", text: "<img src=x onerror=alert(1)>" }],
};
const hostileHtml = designToHtml(hostile);
assert.doesNotMatch(hostileHtml, /<img/);
assert.match(hostileHtml, /&lt;img/);

// The pane never throws on a bad draft; it reports and keeps the frame blank.
assert.ok("error" in parseDesignDoc("{"));
assert.ok("error" in parseDesignDoc('{"schema":"gyro.design.v9","nodes":[]}'));
assert.ok("error" in parseDesignDoc('{"schema":"gyro.design.v1","nodes":{}}'));

// The node list is document order with depth, which is what the picker shows.
const list = designNodeList(doc);
const features = list.findIndex((entry) => entry.id === "features");
const card = list.find((entry) => entry.id === "card-fast");
assert.ok(card && card.depth === 1, "a frame child nests one level");
assert.ok(
  features >= 0 &&
    list.findIndex((entry) => entry.id === "card-fast") > features,
);

console.log(
  `Canvas design checks passed: ${list.length} nodes, ${snapshot.nodeCount}-node readout bounded at ${snapshot.nodes.length}, deterministic paint, single-node text patch, escaped text, invalid drafts rejected.`,
);

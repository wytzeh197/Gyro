// Decision and design artifacts render as themselves on the Artifacts page,
// not as raw JSON.
//
// Run: node scripts/check-artifact-renderer.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const requireUi = createRequire(
  new URL("../packages/ui/package.json", import.meta.url),
);
const requireDesktop = createRequire(
  new URL("../apps/desktop/package.json", import.meta.url),
);
const { build } = createRequire(requireDesktop.resolve("vite"))("esbuild");
const { createElement } = requireUi("react");
const { renderToStaticMarkup } = requireUi("react-dom/server");
const compiled = await build({
  stdin: {
    contents: `export { ArtifactContentRenderer } from "./packages/ui/src/artifacts/artifact-renderer.tsx";`,
    resolveDir: fileURLToPath(new URL("../", import.meta.url)),
    sourcefile: "artifact-renderer-fixture.tsx",
    loader: "tsx",
  },
  bundle: true,
  write: false,
  format: "cjs",
  platform: "node",
  jsx: "automatic",
  external: ["react", "react-dom", "lucide-react"],
  loader: { ".css": "empty", ".svg": "dataurl" },
  logLevel: "silent",
});
const mod = { exports: {} };
new Function("require", "module", "exports", compiled.outputFiles[0].text)(
  requireUi,
  mod,
  mod.exports,
);
const { ArtifactContentRenderer } = mod.exports;
// The canvas frame picks its runtime URL from the page protocol.
globalThis.window ??= { location: { protocol: "http:" } };
const render = (props) =>
  renderToStaticMarkup(createElement(ArtifactContentRenderer, props));

const decision = JSON.stringify({
  question: "Should I commit these changes?",
  options: [
    { id: "commit", label: "Commit changes", recommended: true },
    { id: "later", label: "Not now", prompt: "Leave it for now." },
  ],
});
const withHandler = render({
  kind: "decision",
  title: "Should I commit these changes?",
  content: decision,
  onChooseOption: () => {},
});
assert.match(withHandler, /gyro-chat-artifact-options/);
assert.match(
  withHandler,
  /<strong>Commit changes<\/strong><small>Recommended<\/small>/,
);
assert.doesNotMatch(withHandler, /&quot;options&quot;/, "no raw JSON");
assert.doesNotMatch(withHandler, /disabled/, "options are clickable");
assert.doesNotMatch(
  withHandler,
  /<p>Should I commit/,
  "question equal to title is not repeated",
);
assert.match(
  render({ kind: "decision", title: "t", content: decision }),
  /disabled=""/,
  "without a chat to send to, options are shown but not clickable",
);

const scene = await readFile(
  new URL(
    "../crates/gyro-core/tests/fixtures/design/landing.design.json",
    import.meta.url,
  ),
  "utf8",
);
const design = render({
  kind: "canvas",
  format: "design",
  title: "Landing",
  content: scene,
});
assert.match(design, /gyro-canvas-preview/, "design previews as a page");
assert.doesNotMatch(design, /gyro-artifact-plain-text/);
const broken = render({
  kind: "canvas",
  format: "design",
  title: "x",
  content: "not a scene",
});
assert.doesNotMatch(
  broken,
  /gyro-canvas-preview/,
  "an unreadable scene shows its source",
);

console.log("artifact renderer: ok");

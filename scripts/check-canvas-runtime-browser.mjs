// The no-reload probe. Serves the real canvas runtime beside a tiny harness,
// paints a design, marks the frame's window, patches one text node, and proves
// the window, the untouched node element, and an in-frame marker all survived.
//
// Run: node --experimental-strip-types scripts/check-canvas-runtime-browser.mjs
// Browser: GYRO_CAPTURE_BROWSER, else Brave, else Chrome.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  designToHtml,
  parseDesignDoc,
} from "../packages/ui/src/canvas-design.ts";

const probe = `<!doctype html><html><head><meta charset="utf-8"></head>
<body style="margin:0"><iframe id="frame" src="/canvas-runtime.html" style="width:720px;height:480px;border:0"></iframe>
<script>
  const frame = document.getElementById("frame");
  window.__painted = 0;
  window.__last = null;
  addEventListener("message", (event) => {
    if (event.source !== frame.contentWindow) return;
    if (event.data && event.data.type === "gyro.canvas.painted") {
      window.__painted += 1;
      window.__last = event.data;
    }
  });
  window.paint = (html, revision) => frame.contentWindow.postMessage({ type: "gyro.canvas.patch", html, revision }, "*");
  window.paintFull = (html, revision) => frame.contentWindow.postMessage({ type: "gyro.canvas.paint", html, revision }, "*");
  window.select = (id) => frame.contentWindow.postMessage({ type: "gyro.canvas.select", id }, "*");
  window.mark = () => { frame.contentWindow.__probeMarker = "kept"; };
  window.marker = () => frame.contentWindow.__probeMarker;
  window.frameWindow = () => frame.contentWindow;
  window.ask = (op) => new Promise((resolve) => {
    const id = Math.random().toString(36).slice(2);
    const onResult = (event) => {
      if (event.source !== frame.contentWindow || !event.data || event.data.type !== "gyro.canvas.agent.result" || event.data.id !== id) return;
      removeEventListener("message", onResult);
      resolve(event.data);
    };
    addEventListener("message", onResult);
    const message = typeof op === "string" ? { op } : op;
    frame.contentWindow.postMessage({ type: "gyro.canvas.agent", id, ...message }, "*");
  });
  window.designNode = (id) => frame.contentDocument.querySelector('[data-gyro-node="' + id + '"]');
</script></body></html>`;

const browserPath =
  process.env.GYRO_CAPTURE_BROWSER ||
  [
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
  ].find((path) => existsSync(path));
assert.ok(browserPath, "a Chromium-family browser is installed");

const runtime = await readFile(
  new URL("../apps/desktop/public/canvas-runtime.html", import.meta.url),
  "utf8",
);
const server = createServer((request, response) => {
  if (request.url === "/probe.html") {
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end(probe);
    return;
  }
  if (request.url === "/canvas-runtime.html") {
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end(runtime);
    return;
  }
  response.statusCode = 404;
  response.end("not found");
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const profile = await mkdtemp(join(tmpdir(), "gyro-canvas-runtime-"));
const debugPort = 9474;
const browser = spawn(
  browserPath,
  [
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${debugPort}`,
    "about:blank",
  ],
  { stdio: "ignore" },
);
let ws;
try {
  const target = await (async () => {
    for (let attempt = 0; attempt < 120; attempt += 1) {
      try {
        const list = await (
          await fetch(`http://127.0.0.1:${debugPort}/json/list`)
        ).json();
        const page = list.find((entry) => entry.type === "page");
        if (page?.webSocketDebuggerUrl) return page;
      } catch {
        // The browser is still starting.
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("The probe browser never exposed a page target.");
  })();

  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let nextId = 0;
  const pending = new Map();
  ws.onmessage = (event) => {
    const message = JSON.parse(String(event.data));
    const callback = pending.get(message.id);
    if (!callback) return;
    pending.delete(message.id);
    message.error
      ? callback.reject(new Error(message.error.message))
      : callback.resolve(message.result);
  };
  const call = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) => {
    const result = await call("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails)
      throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  const until = async (predicate, label, timeoutMs = 5000) => {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (await predicate()) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`timed out waiting for ${label}`);
  };
  await call("Page.enable");
  await call("Runtime.enable");
  await call("Page.navigate", { url: `${origin}/probe.html` });
  await until(
    () =>
      evaluate(
        "!!document.getElementById('frame')?.contentDocument?.getElementById('gyro-canvas-root')",
      ),
    "the runtime document",
  );
  const raw = await readFile(
    new URL(
      "../crates/gyro-core/tests/fixtures/design/landing.design.json",
      import.meta.url,
    ),
    "utf8",
  );
  const parsed = parseDesignDoc(raw);
  assert.ok("doc" in parsed, "the fixture parses");
  const first = designToHtml(parsed.doc);
  const retitled = {
    ...parsed.doc,
    nodes: parsed.doc.nodes.map((node) =>
      node.id === "title" ? { ...node, text: "Patched headline" } : node,
    ),
  };
  const second = designToHtml(retitled);

  await evaluate(`window.paint(${JSON.stringify(first)}, 1)`);
  await until(() => evaluate("window.__painted === 1"), "the first paint");
  await evaluate("window.mark()");
  await evaluate("window.__card = window.designNode('features')");

  await evaluate(`window.paint(${JSON.stringify(second)}, 2)`);
  await until(() => evaluate("window.__painted === 2"), "the patch");
  assert.equal(
    await evaluate("window.marker()"),
    "kept",
    "patching never reloads the frame",
  );
  assert.equal(
    await evaluate("window.__card === window.designNode('features')"),
    true,
    "an untouched node keeps its DOM element",
  );
  assert.equal(
    await evaluate("window.designNode('title').textContent"),
    "Patched headline",
  );
  assert.equal(await evaluate("window.__last.revision"), 2);

  await evaluate("window.select('title')");
  assert.equal(
    await evaluate(
      "window.designNode('title').classList.contains('gyro-canvas-selected')",
    ),
    true,
    "a selected node is outlined",
  );
  await evaluate("window.select(null)");
  assert.equal(
    await evaluate(
      "window.designNode('title').classList.contains('gyro-canvas-selected')",
    ),
    false,
  );

  // A full paint is still a repaint, not a document reload.
  await evaluate(`window.paintFull(${JSON.stringify(second)}, 3)`);
  await until(() => evaluate("window.__painted === 3"), "the full paint");
  assert.equal(
    await evaluate("window.marker()"),
    "kept",
    "a full paint keeps the frame alive",
  );

  // Layout: where nodes landed, and a node pushed outside its parent.
  const clean = await evaluate("window.ask('layout')");
  assert.equal(clean.ok, true, clean.error);
  assert.equal(clean.snapshot.revision, 3, "layout names the painted revision");
  // The frame's width, less a scrollbar when the design is taller than it.
  assert.ok(
    clean.snapshot.width > 680 && clean.snapshot.width <= 720,
    `laid out at the frame's width, got ${clean.snapshot.width}`,
  );
  assert.deepEqual(clean.snapshot.boxes.__root.slice(0, 2), [0, 0]);
  assert.equal(clean.snapshot.boxes.title.length, 4);
  assert.ok(
    !clean.snapshot.issues.some((issue) => issue.id === "wide"),
    "no wide node yet",
  );
  const wide = designToHtml({
    ...retitled,
    nodes: [
      ...retitled.nodes,
      { id: "wide", type: "rect", parent: "hero", size: { w: 2000, h: 20 } },
    ],
  });
  await evaluate(`window.paint(${JSON.stringify(wide)}, 4)`);
  await until(() => evaluate("window.__painted === 4"), "the wide patch");
  const measured = await evaluate("window.ask('layout')");
  const flagged = measured.snapshot.issues.find((issue) => issue.id === "wide");
  assert.equal(flagged?.issue, "outside-parent", JSON.stringify(measured.snapshot.issues));
  // The hero centers its children, so 2000 px spills about 650 px a side.
  assert.ok(flagged.by[0] > 600, `names how far it spills: ${JSON.stringify(flagged)}`);

  // The design pointer: a click selects a node, a drag says where it lands.
  await evaluate(`window.paint(${JSON.stringify(second)}, 5)`);
  await until(() => evaluate("window.__painted === 5"), "the pointer paint");
  const byRef = await evaluate(
    `window.ask({ op: "pointer", action: "click", ref: "title" })`,
  );
  assert.equal(byRef.ok, true, byRef.error);
  assert.equal(byRef.snapshot.design, true);
  assert.equal(byRef.snapshot.selected, "title");
  assert.equal(byRef.snapshot.box.length, 4);
  assert.equal(
    await evaluate(
      "window.designNode('title').classList.contains('gyro-canvas-selected')",
    ),
    true,
    "a pointer click selects the node it names",
  );
  const point = await evaluate(
    `(() => { const r = window.designNode('card-fast-title').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
  );
  const byPoint = await evaluate(
    `window.ask({ op: "pointer", action: "click", x: ${point.x}, y: ${point.y} })`,
  );
  assert.equal(byPoint.snapshot.selected, "card-fast-title");
  // Dropping into the gap before the first card reorders inside its frame.
  const gap = await evaluate(
    `(() => { const r = window.designNode('features').getBoundingClientRect(); return { x: r.x + 6, y: r.y + r.height / 2 }; })()`,
  );
  const reordered = await evaluate(
    `window.ask({ op: "pointer", action: "drag", ref: "card-cheap", x: ${gap.x}, y: ${gap.y}, toX: ${gap.x}, toY: ${gap.y} })`,
  );
  assert.equal(reordered.ok, true, reordered.error);
  assert.deepEqual(reordered.snapshot.drag, {
    id: "card-cheap",
    parent: "features",
    index: 0,
  });
  // The frame only reports; the host commits the op. Once the scene shows the
  // node there, the same drag has nothing left to do.
  const moved = {
    ...retitled,
    nodes: [
      ...retitled.nodes.filter((node) => node.id === "card-cheap"),
      ...retitled.nodes.filter((node) => node.id !== "card-cheap"),
    ],
  };
  await evaluate(`window.paint(${JSON.stringify(designToHtml(moved))}, 6)`);
  await until(() => evaluate("window.__painted === 6"), "the reordered paint");
  const still = await evaluate(
    `window.ask({ op: "pointer", action: "drag", ref: "card-cheap", x: ${gap.x}, y: ${gap.y}, toX: ${gap.x}, toY: ${gap.y} })`,
  );
  assert.equal(still.ok, true, still.error);
  assert.equal(still.snapshot.drag, null, "a node already there is not moved again");
  assert.ok(String(still.snapshot.note).includes("already"), still.snapshot.note);

  // The HTML pointer: the click lands at once, the cursor glides after it.
  const page = `<div style="padding:40px"><button id="go" style="width:200px;height:60px">Go</button><p id="out">idle</p></div>
<script>document.getElementById("go").addEventListener("click", () => { document.getElementById("out").textContent = "clicked"; });</script>`;
  await evaluate(`window.paint(${JSON.stringify(page)}, 7)`);
  await until(() => evaluate("window.__painted === 7"), "the html paint");
  const pressed = await evaluate(
    `window.ask({ op: "pointer", action: "click", x: 140, y: 70 })`,
  );
  assert.equal(pressed.ok, true, pressed.error);
  assert.equal(
    await evaluate(
      "window.frameWindow().document.getElementById('out').textContent",
    ),
    "clicked",
    "the click landed without waiting for the cursor to arrive",
  );
  assert.ok(
    await evaluate(
      "!!window.frameWindow().document.getElementById('gyro-canvas-cursor')",
    ),
    "the model pointer is visible",
  );
  await until(
    () =>
      evaluate(
        `(() => { const c = window.frameWindow().document.getElementById('gyro-canvas-cursor'); return !!c && c.style.transform.includes('translate3d(138px, 68px'); })()`,
      ),
    "the cursor gliding to the click point",
  );

  console.log(
    "Canvas runtime probe passed: patched a design with no frame reload, kept an untouched node element and a frame marker, outlined a selected node, repainted in place, measured a layout that flags a node outside its parent, selected and dragged design nodes with the pointer, and clicked an HTML control while the cursor glided behind it.",
  );
} finally {
  ws?.close();
  browser.kill("SIGTERM");
  server.close();
  await rm(profile, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 100,
  });
}

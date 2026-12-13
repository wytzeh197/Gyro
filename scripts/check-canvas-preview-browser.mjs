import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const origin = process.env.GYRO_TEST_ORIGIN || "http://127.0.0.1:1420";
const browserPath =
  process.env.GYRO_CAPTURE_BROWSER ||
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser";
const profile = await mkdtemp(join(tmpdir(), "gyro-canvas-test-"));
const port = 9473;
const browser = spawn(
  browserPath,
  [
    "--headless=new",
    "--disable-gpu",
    "--window-size=1280,800",
    "--disable-site-isolation-trials",
    "--no-first-run",
    "--no-default-browser-check",
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${port}`,
    "about:blank",
  ],
  { stdio: "ignore" },
);
browser.once("error", (error) => {
  console.error(
    `Could not launch Canvas test browser at ${browserPath}: ${error.message}`,
  );
});
browser.once("exit", (code, signal) => {
  if (code !== null && code !== 0) {
    console.error(
      `Canvas test browser exited early (code ${code}, signal ${signal})`,
    );
  }
});
const pause = () => new Promise((resolve) => setTimeout(resolve, 100));
async function until(check) {
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    try {
      const value = await check();
      if (value) return value;
    } catch {}
    await pause();
  }
  throw new Error(
    `Timed out waiting for Canvas (browser exit ${browser.exitCode}, signal ${browser.signalCode}, CDP port ${port})`,
  );
}
let ws;
try {
  const page = await until(async () => {
    const pages = await (
      await fetch(`http://127.0.0.1:${port}/json/list`)
    ).json();
    return pages.find(
      (candidate) =>
        candidate.type === "page" && candidate.webSocketDebuggerUrl,
    );
  });
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (event) => {
    const result = JSON.parse(String(event.data));
    const callback = pending.get(result.id);
    if (callback) {
      pending.delete(result.id);
      result.error
        ? callback.reject(result.error)
        : callback.resolve(result.result);
    }
  };
  const call = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const requestId = ++id;
      pending.set(requestId, { resolve, reject });
      ws.send(JSON.stringify({ id: requestId, method, params }));
    });
  const evaluate = async (expression, contextId) => {
    const result = await call("Runtime.evaluate", {
      expression,
      contextId,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails)
      throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  await call("Page.enable");
  await call("Runtime.enable");
  await call("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await call("Page.navigate", { url: origin + "/canvas-fixture.html" });
  await until(() =>
    evaluate(
      `[...document.querySelectorAll('button')].some(x=>x.textContent==='Build UI piece')`,
    ),
  );
  const click = (label) =>
    evaluate(
      `[...document.querySelectorAll('button')].find(x=>x.textContent===${JSON.stringify(label)}).click()`,
    );
  await click("Build UI piece");
  await until(() =>
    evaluate("!!document.querySelector('.gyro-canvas iframe')"),
  );
  async function frameContext() {
    const tree = await call("Page.getFrameTree");
    const frame = tree.frameTree.childFrames?.find((item) =>
      item.frame.url.includes("canvas-runtime"),
    );
    assert.ok(frame, "Canvas runtime frame exists");
    return (
      await call("Page.createIsolatedWorld", {
        frameId: frame.frame.id,
        worldName: "canvas-test",
      })
    ).executionContextId;
  }
  async function waitForFrame(expression) {
    // A revision may replace the iframe after the click returns. Reacquire its
    // world on each poll instead of repeatedly querying a retired context.
    return until(async () => {
      const candidate = await frameContext();
      return (await evaluate(expression, candidate)) ? candidate : undefined;
    });
  }
  let context = await waitForFrame(
    "document.querySelector('#count')?.textContent === '0 of 3 complete'",
  );
  const read = await evaluate(`new Promise((resolve, reject) => {
    const frame = document.querySelector('.gyro-canvas iframe');
    const id = 'agent-read';
    const timer = setTimeout(() => { removeEventListener('message', onMessage); reject(new Error('canvas agent read timed out')); }, 4000);
    function onMessage(event) {
      if (event.source !== frame.contentWindow) return;
      const data = event.data;
      if (!data || data.type !== 'gyro.canvas.agent.result' || data.id !== id) return;
      clearTimeout(timer);
      removeEventListener('message', onMessage);
      resolve(data);
    }
    addEventListener('message', onMessage);
    frame.contentWindow.postMessage({ type: 'gyro.canvas.agent', id, op: 'read' }, '*');
  })`);
  assert.equal(read.ok, true);
  assert.match(read.snapshot.text, /0 of 3 complete/);
  const finish = read.snapshot.elements.find(
    (item) => item.name === "Mark all complete",
  );
  assert.ok(finish, "canvas readout names the finish button");
  const clicked = await evaluate(`new Promise((resolve, reject) => {
    const frame = document.querySelector('.gyro-canvas iframe');
    const id = 'agent-click';
    const timer = setTimeout(() => { removeEventListener('message', onMessage); reject(new Error('canvas agent click timed out')); }, 4000);
    function onMessage(event) {
      if (event.source !== frame.contentWindow) return;
      const data = event.data;
      if (!data || data.type !== 'gyro.canvas.agent.result' || data.id !== id) return;
      clearTimeout(timer);
      removeEventListener('message', onMessage);
      resolve(data);
    }
    addEventListener('message', onMessage);
    frame.contentWindow.postMessage({ type: 'gyro.canvas.agent', id, op: 'pointer', action: 'click', ref: ${JSON.stringify(finish.ref)} }, '*');
  })`);
  assert.equal(clicked.ok, true);
  assert.match(clicked.snapshot.text, /3 of 3 complete/);
  assert.equal(
    await evaluate("!!document.getElementById('gyro-canvas-cursor')", context),
    true,
    "The model pointer is visible in the preview",
  );
  context = await frameContext();
  await evaluate("document.querySelector('#finish').click()", context);
  assert.equal(
    await evaluate("document.querySelector('#count').textContent", context),
    "3 of 3 complete",
  );
  assert.equal(
    await evaluate(
      "try { parent.document.body; false } catch { true }",
      context,
    ),
    true,
    "Parent DOM is isolated",
  );
  assert.equal(
    await evaluate(
      "try { localStorage.setItem('probe', 'x'); false } catch { true }",
      context,
    ),
    true,
    "Storage is isolated",
  );
  assert.equal(
    await evaluate("typeof window.__TAURI_INTERNALS__", context),
    "undefined",
  );
  assert.equal(
    await evaluate(
      `fetch('${origin}/canvas-network-probe').then(()=>false,()=>true)`,
      context,
    ),
    true,
    "Network fetch is blocked",
  );
  await click("Revise UI piece");
  context = await waitForFrame(
    "document.querySelector('h1')?.textContent === 'Make it yours.'",
  );
  assert.equal(
    await evaluate(
      "document.querySelectorAll('select[aria-label=\"Canvas item\"] option').length",
    ),
    1,
    "Revision replaces the same item",
  );
  await click("Code");
  await until(() =>
    evaluate(
      "document.querySelector('textarea[aria-label=\"Project card content\"]')?.value.includes('Make it yours.')",
    ),
  );
  assert.equal(
    await evaluate(
      "document.querySelector('textarea[aria-label=\"Project card content\"]').value.includes('Make it yours.')",
    ),
    true,
  );
  await evaluate(
    `const input=document.querySelector('textarea[aria-label="Project card content"]'); const setter=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set; setter.call(input,input.value.replace('Make it yours.','My edited UI')); input.dispatchEvent(new Event('input',{bubbles:true}));`,
  );
  await click("Preview");
  context = await waitForFrame(
    "document.querySelector('h1')?.textContent === 'My edited UI'",
  );
  await click("Build UI piece");
  // React's discrete-event update can commit after Runtime.evaluate returns.
  // Wait for the revision itself; a fixed delay races the CI browser.
  await until(() =>
    evaluate(
      "document.querySelector('.gyro-canvas-draft-status')?.textContent.includes('preserved')",
    ),
  );
  assert.equal(
    await evaluate(
      "document.querySelector('.gyro-canvas-draft-status').textContent.includes('preserved')",
    ),
    true,
    "A model revision preserves an unsent draft",
  );
  // Annotate: pick the heading, box a second area, send both numbered notes.
  const mouse = async (type, x, y, held = type === "mousePressed") =>
    call("Input.dispatchMouseEvent", {
      type,
      x,
      y,
      button: type === "mouseMoved" && !held ? "none" : "left",
      buttons: held ? 1 : 0,
      clickCount: 1,
    });
  const note = async (text) => {
    await until(() =>
      evaluate(
        "document.activeElement?.getAttribute('aria-label') === 'What should change?'",
      ),
    );
    await call("Input.insertText", { text });
    await call("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
    });
    await call("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
    });
  };
  await click("Annotate");
  await until(() =>
    evaluate("!!document.querySelector('.gyro-canvas-annotator')"),
  );
  const frameBox = await evaluate(
    "JSON.parse(JSON.stringify(document.querySelector('.gyro-canvas iframe').getBoundingClientRect()))",
  );
  const heading = await evaluate(
    "JSON.parse(JSON.stringify(document.querySelector('h1').getBoundingClientRect()))",
    context,
  );
  const hx = frameBox.x + heading.x + 8;
  const hy = frameBox.y + heading.y + heading.height / 2;
  await mouse("mouseMoved", hx, hy);
  await until(() =>
    evaluate("!!document.querySelector('.gyro-canvas-mark.is-hover')"),
  );
  await mouse("mousePressed", hx, hy);
  await mouse("mouseReleased", hx, hy);
  await note("make this bolder");
  // A box in the visible top-left of the panel (the fixture panel is short).
  const panel = await evaluate(
    "document.querySelector('.gyro-canvas-body').getBoundingClientRect().toJSON()",
  );
  const bx = panel.x + 20;
  const by = panel.y + 10;
  await mouse("mousePressed", bx, by);
  await mouse("mouseMoved", bx + 30, by + 20, true);
  await mouse("mouseMoved", bx + 60, by + 40, true);
  await mouse("mouseReleased", bx + 60, by + 40);
  await note("too much space here");
  await until(() =>
    evaluate("document.querySelectorAll('.gyro-canvas-pin').length === 2"),
  );
  await click("Send to chat");
  const composer = `document.querySelector('textarea[data-tour="composer.input"]')`;
  await until(() =>
    evaluate(`${composer}?.value.includes('too much space here')`),
  );
  const message = await evaluate(`${composer}.value`);
  assert.ok(message.includes("keeping its id"), message);
  assert.ok(message.includes("My edited UI"), message);
  assert.ok(
    /\u2460 element `[^`]*h1[^`]*`.*: make this bolder/.test(message),
    message,
  );
  assert.ok(
    /\u2461 box \d+×\d+ at \(-?\d+, -?\d+\): too much space here/.test(message),
    message,
  );
  assert.equal(
    await evaluate("document.querySelectorAll('.gyro-canvas-pin').length"),
    0,
  );
  await click("Use model version");
  context = await waitForFrame(
    "document.querySelector('h1')?.textContent === 'Ready for the next step.'",
  );
  await evaluate(
    `const select=document.querySelector('select[aria-label="Preview width"]'); select.value='375'; select.dispatchEvent(new Event('change',{bubbles:true}));`,
  );
  await until(() =>
    evaluate(
      "document.querySelector('.gyro-canvas iframe')?.style.width === '375px'",
    ),
  );
  assert.equal(
    await evaluate("document.querySelector('.gyro-canvas iframe').style.width"),
    "375px",
  );

  // A design canvas is patched, not remounted: the iframe element and its
  // document survive a revision, and only the changed text is new.
  await click("Create design");
  context = await waitForFrame(
    "document.querySelector('[data-gyro-node=\"heading\"]')?.textContent === 'Patched, not reloaded'",
  );
  await evaluate(
    "window.__designFrame = document.querySelector('.gyro-canvas iframe'); true",
  );
  await evaluate(
    "document.documentElement.dataset.gyroProbe = 'kept'",
    context,
  );
  await click("Revise design");
  context = await waitForFrame(
    "document.querySelector('[data-gyro-node=\"heading\"]')?.textContent === 'Patched in one op'",
  );
  assert.equal(
    await evaluate(
      "document.querySelector('.gyro-canvas iframe') === window.__designFrame",
    ),
    true,
    "A design revision keeps the same iframe element",
  );
  assert.equal(
    await evaluate("document.documentElement.dataset.gyroProbe", context),
    "kept",
    "A design revision does not reload the frame document",
  );

  console.log(
    "Canvas browser checks passed: interaction, revision, draft preservation/restore, responsive sizing, request handoff, parent/storage isolation, blocked network, design patch without a reload.",
  );
} finally {
  ws?.close();
  browser.kill("SIGTERM");
  await new Promise((resolve) => {
    if (browser.exitCode !== null) resolve();
    else browser.once("exit", resolve);
  });
  await rm(profile, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 100,
  });
}

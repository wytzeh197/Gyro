// Injected only into the disposable benchmark server's production HTML.
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const frame = () => new Promise((resolve, reject) => {
  const timeout = setTimeout(() => reject(Error("WebKit stopped presenting frames")), 2000);
  requestAnimationFrame(() => {
    clearTimeout(timeout);
    resolve();
  });
});
const post = (endpoint, value) => fetch(endpoint, {
  method: "POST", headers: { "X-Benchmark-Run": config.nonce }, body: JSON.stringify(value),
}).then(response => { if (!response.ok) throw Error(endpoint + " failed"); });

async function until(read, description, timeout = 10000) {
  const deadline = performance.now() + timeout;
  while (performance.now() < deadline) {
    const value = read();
    if (value) return value;
    await frame();
  }
  throw Error("Timed out waiting for " + description);
}

function inViewport(element) {
  if (!element) return false;
  const r = element.getBoundingClientRect();
  return r.height > 0 && r.width > 0 && r.bottom > 0 && r.top < innerHeight && r.left < innerWidth && r.right > 0;
}

// Check the actual glyph range against both the viewport and its scroll container.
function visibleText(container, marker) {
  if (!container || !container.textContent.includes(marker)) return false;
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const offset = node.data.indexOf(marker);
    if (offset < 0) continue;
    const range = document.createRange();
    range.setStart(node, offset);
    range.setEnd(node, offset + marker.length);
    const r = range.getBoundingClientRect();
    const clip = container.getBoundingClientRect();
    if (r.height && r.width && r.bottom > Math.max(0, clip.top) && r.top < Math.min(innerHeight, clip.bottom)
      && r.right > Math.max(0, clip.left) && r.left < Math.min(innerWidth, clip.right)) return true;
  }
  return false;
}

async function painted(check, label) {
  await frame();
  await until(check, label);
  await frame();
  if (document.hidden || !document.hasFocus() || !check()) throw Error("Lost visible " + label);
  return performance.now();
}

async function run() {
  const native = window.__TAURI_INTERNALS__;
  await post("/phase", "Connecting to the native store");
  const sessions = await native.invoke("list_sessions");
  const session = sessions.find(s => s.title === "Journey chat" && s.workspacePath === config.workspace);
  if (sessions.length !== 1 || !session) throw Error("Requires the seeded disposable Gyro store");
  const snapshot = await native.invoke("mac_resource_snapshot");
  if (JSON.stringify(snapshot.stages) !== JSON.stringify(config.stages)) throw Error("Unexpected stages");
  const pane = "session:" + session.id;
  localStorage.setItem("gyro.chat-grid-layouts-v1", JSON.stringify({
    activeProjectKey: config.workspace, layouts: { [config.workspace]: {
      projectKey: config.workspace, focusedPaneId: pane,
      slots: [{ paneId: pane, kind: "session", sessionId: session.id, workspacePath: config.workspace }, null, null, null],
    } },
  }));
  localStorage.setItem("gyro.first-run-tour", JSON.stringify({
    version: 2, status: "dismissed", recordedAt: new Date().toISOString(), seen: { project: 2, composer: 2, model: 2 },
  }));
  let received, watcherCount = 0;
  const listen = (event, callback) => native.invoke("plugin:event|listen", {
    event, target: { kind: "Any" }, handler: native.transformCallback(({ payload }) => callback(payload)),
  });
  const channel = "gyro://provider-chat-event";
  await listen(channel, event => {
    if (event.sequence === 1 && event.phase === "delta") received = performance.now();
  });
  await listen("gyro://workspace-changed", event => {
    if (event.workspacePath === config.workspace && event.changedPaths?.some(p => p.endsWith("latency.txt"))) watcherCount++;
  });
  await import(config.entry);
  await post("/phase", "Waiting for the seeded conversation");
  const transcript = () => document.querySelector(".gyro-chat-transcript");
  await until(() => transcript()?.textContent.includes("journey line 79"), "seeded conversation", 20000);
  const findComposer = () => [...document.querySelectorAll(".gyro-composer-shell textarea")].find(inViewport);
  await until(findComposer, "composer");
  await native.invoke("show_main_window");
  const composer = await until(() => {
    const input = findComposer();
    if (!input) return;
    if (document.activeElement !== input || !document.hasFocus()) input.focus();
    if (document.activeElement === input && document.hasFocus()) return input;
  }, "focused native composer");
  await delay(700);
  await post("/phase", "Replaying streamed turns and composer input");
  const measurements = { typing: [], firstText: [], fileEdit: [] };
  let simulatedWarning;
  function warningApplied() {
    const policy = window.__gyroBenchmarkPolicy;
    return policy?.snapshot?.pressure === 1 && policy.snapshot.revision === Number.MAX_SAFE_INTEGER
      && !policy.adaptive && JSON.stringify(policy.snapshot.stages) === JSON.stringify(config.stages);
  }
  const total = config.samples + 2;
  for (let i = 0; i < total; i++) {
    const turnId = crypto.randomUUID();
    const marker = "GyroReply" + String(i).padStart(4, "0");
    let sequence = 0;
    const emit = (phase, textDelta) => native.invoke("plugin:event|emit", {
      event: channel, payload: { sessionId: session.id, turnId, sequence: sequence++, eventId: crypto.randomUUID(),
        providerId: "openai", phase, textDelta },
    });
    if (config.matchedPressure) {
      if (i === 2) {
        if (config.simulateWarning) {
          const before = window.__gyroBenchmarkPolicy;
          if (!before?.snapshot || before.adaptive !== config.stages.includes("render"))
            throw Error("Unexpected render policy before the simulated warning");
          // Keep real host notifications from superseding this fixture in the disposable window.
          const warning = { ...before.snapshot, revision: Number.MAX_SAFE_INTEGER, pressure: 1 };
          await native.invoke("plugin:event|emit", { event: "gyro://mac-resources", payload: warning });
          await until(warningApplied, "application to apply simulated warning");
          simulatedWarning = { before, after: window.__gyroBenchmarkPolicy };
        }
        await post("/measurement-ready", i);
      }
      const input = await until(findComposer, "visible composer before turn");
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
      await post("/turn-start", i);
    }
    await emit("started");
    await delay(13 + i * 7 % 39);
    received = undefined;
    await emit("delta", marker);
    const firstPaint = painted(() => visibleText(transcript(), marker), "first reply " + i);
    const tail = (async () => {
      for (let j = 0; j < 12; j++) {
        await delay(8);
        await emit("delta", " " + String.fromCharCode(97 + j));
      }
    })();
    await delay(5 + i * 7 % 27);
    const activeInput = config.matchedPressure ? findComposer() : composer;
    if (!activeInput || document.activeElement !== activeInput) throw Error("Composer lost focus before input at turn " + i);
    const expected = activeInput.value + "x";
    const typeStart = performance.now();
    if (!document.execCommand("insertText", false, "x")) throw Error("WebKit rejected text insertion");
    const typed = await painted(() => document.activeElement === activeInput && activeInput.value === expected && inViewport(activeInput),
      "composer input " + i).catch(error => {
        throw Error(error.message + " (connected=" + activeInput.isConnected + ", active=" +
          (document.activeElement === activeInput) + ", expected length=" + expected.length +
          ", received=" + activeInput.value.length + ")");
      });
    const first = await firstPaint;
    if (received == null || received > first) throw Error("Missing provider receipt");
    await tail;
    await until(() => transcript().textContent.includes(marker + " a b c d e f g h i j k l"), "ordered stream tail");
    await emit("completed");
    if (config.matchedPressure) {
      await post("/turn-end", i);
      if (config.simulateWarning && i >= 2 && !warningApplied()) throw Error("Lost simulated warning during replay");
    }
    if (i >= 2) {
      measurements.typing.push(typed - typeStart);
      measurements.firstText.push(first - received);
    }
  }
  if (config.matchedPressure) {
    delete measurements.fileEdit;
    return { measurements, snapshot, simulatedWarning, userAgent: navigator.userAgent };
  }
  await post("/phase", "Opening the file through quick open");
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "p", metaKey: true, bubbles: true }));
  const option = await until(() => [...document.querySelectorAll("button,[role=option]")]
    .find(e => inViewport(e) && e.textContent.includes("latency.txt")), "file in quick open");
  option.click();
  const editor = () => document.querySelector(".monaco-editor .view-lines");
  await until(() => visibleText(editor(), "GyroFileInitial"), "open editor");
  await post("/phase", "Replaying external file edits");
  for (let i = 0; i < total; i++) {
    await delay(19 + i * 11 % 43);
    const previousCount = watcherCount;
    const start = performance.now();
    await post("/external-edit", i);
    const marker = "GyroFile" + String(i).padStart(4, "0");
    const end = await painted(() => visibleText(editor(), marker), "external file edit " + i);
    await until(() => watcherCount > previousCount, "native file watcher");
    if (i >= 2) measurements.fileEdit.push(end - start);
  }
  return { measurements, snapshot, userAgent: navigator.userAgent, watcherCount };
}

run().catch(error => ({
  error: String(error), visible: !document.hidden, focus: document.hasFocus(),
  text: document.body?.innerText.slice(-3500), buttons: [...document.querySelectorAll("button")].filter(inViewport)
    .map(e => e.getAttribute("aria-label") || e.title || e.innerText).slice(-90),
})).then(result => post("/receipt", result));

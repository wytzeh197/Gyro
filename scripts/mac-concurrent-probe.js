// Served only in the disposable native benchmark window.
const native = window.__TAURI_INTERNALS__;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const frame = () => new Promise(requestAnimationFrame);
const report = value => fetch("/receipt", {
  method: "POST", headers: { "X-Benchmark-Run": config.nonce }, body: JSON.stringify(value),
});
async function until(read, label) {
  const deadline = performance.now() + 20000;
  while (performance.now() < deadline) {
    const result = read();
    if (result) return result;
    await wait(30);
  }
  throw Error("Timed out waiting for " + label);
}

// Confirm that the first marker is inside the scrolling transcript and WebKit
// has had a presentation opportunity. Date.now shares the Mac clock with Python.
async function firstVisibleReply(transcript) {
  const deadline = performance.now() + 20000;
  while (performance.now() < deadline) {
    await frame();
    const container = transcript();
    if (!container || !container.textContent.includes("G0-000")) continue;
    const clip = container.getBoundingClientRect();
    const nodes = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    while (nodes.nextNode()) {
      const node = nodes.currentNode, index = node.data.indexOf("G0-000");
      if (index < 0) continue;
      const range = document.createRange();
      range.setStart(node, index);
      range.setEnd(node, index + 6);
      const r = range.getBoundingClientRect();
      if (r.width && r.height && r.bottom > Math.max(0, clip.top) && r.top < Math.min(innerHeight, clip.bottom)
          && r.right > Math.max(0, clip.left) && r.left < Math.min(innerWidth, clip.right)) {
        await frame();
        return Date.now();
      }
    }
  }
  throw Error("First reply never appeared in the selected transcript");
}

async function run() {
  const existing = await native.invoke("list_sessions");
  if (existing.length !== 1 || existing[0].title !== "Journey chat" || existing[0].workspacePath !== config.workspace)
    throw Error("Expected a freshly seeded, disposable debug app");
  const sessions = [...existing];
  const settings = await native.invoke("load_config");
  settings.selectedProviderId = "ollama";
  for (const provider of settings.modelProviders) {
    provider.enabled = provider.id === "ollama";
    if (provider.enabled) {
      provider.baseUrl = config.endpoint;
      provider.defaultModelId = config.model;
    }
  }
  await native.invoke("save_config", { config: settings });
  await native.invoke("set_session_model", {
    sessionId: sessions[0].id, providerId: "ollama", providerLabel: "Ollama",
    modelId: config.model, modelLabel: config.model,
  });
  for (let index = 1; index < config.agents; index++) {
    sessions.push(await native.invoke("create_desktop_session", {
      workspacePath: config.workspace, title: "Benchmark " + index, providerId: "ollama", modelId: config.model,
    }));
  }
  // The selected chat has 80 historical messages. Other turns run in the sidebar.
  const selected = sessions[0];
  const pane = "session:" + selected.id;
  localStorage.setItem("gyro.chat-grid-layouts-v1", JSON.stringify({
    activeProjectKey: config.workspace, layouts: { [config.workspace]: {
      projectKey: config.workspace, focusedPaneId: pane,
      slots: [{ paneId: pane, kind: "session", sessionId: selected.id, workspacePath: config.workspace }, null, null, null],
    } },
  }));
  localStorage.setItem("gyro.first-run-tour", JSON.stringify({
    version: 2, status: "dismissed", recordedAt: new Date().toISOString(), seen: { project: 2, composer: 2, model: 2 },
  }));
  await import(config.entry);
  const transcript = () => document.querySelector(".gyro-chat-transcript");
  await until(() => transcript()?.textContent.includes("journey line 79"), "selected chat");
  await native.invoke("show_main_window");
  const input = () => [...document.querySelectorAll(".gyro-composer-shell textarea")].find(e => e.clientHeight > 0);
  await until(input, "mounted composer");
  // Wait for startup discovery before activating the measured window. Some
  // macOS helpers briefly own keyboard focus while settling a new launch.
  await wait(10000);
  for (let attempt = 0; attempt < 4; attempt++) {
    await native.invoke("show_main_window");
    await fetch("/focus", { method: "POST", headers: { "X-Benchmark-Run": config.nonce } });
    input()?.focus();
    await wait(250);
    if (document.hasFocus() && document.activeElement === input()) break;
  }
  await until(() => { input()?.focus(); return input() && document.hasFocus(); }, "native composer");
  if (!document.querySelector(".gyro-sidebar")) document.querySelector(".gyro-sidebar-toggle-button")?.click();
  document.querySelector('[data-sidebar-mode="sessions"]:not([aria-pressed="true"])')?.click();
  await wait(200);
  document.querySelector('.gyro-sidebar-project-toggle[aria-expanded="false"]')?.click();
  await wait(150);
  document.querySelector(".gyro-sidebar-more-button")?.click();
  // Use the same selection, composer and Send handlers as a user. Send the
  // long, visible conversation last so the benchmark ends on its transcript.
  let firstReply;
  for (let index = sessions.length - 1; index >= 0; index--) {
    const row = await until(() => [...document.querySelectorAll(".gyro-sidebar-thread-main")]
      .find(e => e.title === sessions[index].title), "sidebar chat " + sessions[index].title);
    row.click();
    await until(() => row.getAttribute("aria-current") === "page" && input(), "chat selection");
    const editor = input();
    editor.focus();
    if (!document.execCommand("insertText", false, "Reply for GyroBenchAgent" + index + "."))
      throw Error("Could not fill composer for agent " + index);
    const send = await until(() => {
      const button = editor.closest(".gyro-composer-shell")?.querySelector('.gyro-send-button[aria-label="Send message"]');
      return button && !button.disabled && button;
    }, "enabled Send button for agent " + index);
    if (index === 0) firstReply = firstVisibleReply(transcript);
    send.click();
    await until(() => row.closest(".gyro-session-row")?.classList.contains("is-sending"), "working chat " + index);
  }
  input().focus();
  const measurements = await (async () => {
    const firstPresentedMs = await firstReply;
    const startSampling = await fetch("/sampling", { method: "POST", headers: { "X-Benchmark-Run": config.nonce } });
    if (!startSampling.ok) throw Error("Resource sampler failed");
    const gaps = [], typing = [];
    let previous, running = true;
    function observe(time) {
      if (!running) return;
      if (previous !== undefined) gaps.push(time - previous);
      previous = time;
      requestAnimationFrame(observe);
    }
    requestAnimationFrame(observe);
    const end = performance.now() + config.seconds * 1000;
    try {
      while (performance.now() + 180 < end) {
        await wait(140);
        const composer = input();
        if (!composer) throw Error("Visible composer disappeared during sampling");
        // A completed setup render can replace the input after Send. Target
        // the current composer before checking WebKit focus and timing input.
        if (document.activeElement !== composer || !document.hasFocus()) composer.focus();
        if (document.hidden || !document.hasFocus()) throw Error("Native benchmark window lost focus");
        if (document.activeElement !== composer) throw Error("Composer could not receive input");
        const expected = composer.value + "x";
        const begin = performance.now();
        if (!document.execCommand("insertText", false, "x")) throw Error("Input failed");
        await frame();
        await frame();
        if (composer.value !== expected || !composer.isConnected) throw Error("Composer input lost");
        typing.push(performance.now() - begin);
      }
    } finally { running = false; }
    const rings = [...document.querySelectorAll(".gyro-session-time.is-working svg")];
    return { gaps, typing, firstPresentedMs, runningRings: rings.length, ongoingRings: rings.filter(el =>
      el.getAnimations().some(a => a.animationName === "gyro-chat-activity-spin" && a.playState === "running")).length };
  })();
  if (measurements.runningRings !== config.agents) throw Error("Lost a working indicator");
  await until(() => !document.querySelector(".gyro-session-row.is-sending"), "all turns to settle");
  // Check every persisted response, including every chunk and its ordering.
  for (let agent = 0; agent < sessions.length; agent++) {
    const expected = Array.from({ length: config.chunks }, (_, i) =>
      "G" + agent + "-" + String(i).padStart(3, "0")).join(" ");
    const history = await native.invoke("read_session_events", { sessionId: sessions[agent].id, fullHistory: false });
    if (!history.events.some(e =>
      e.kind === "assistant-message" && e.message.trim() === expected)) {
      throw Error("Incomplete output for agent " + agent);
    }
  }
  return { ...measurements, completed: sessions.length, verifiedChunks: config.agents * config.chunks };
}
run().catch(error => ({ error: String(error), focused: document.hasFocus(), visibility: document.visibilityState, visible: document.body?.innerText.slice(-1000), rows: [...document.querySelectorAll(".gyro-sidebar-thread-main")].map(e => e.title), buttons: [...document.querySelectorAll("button")].slice(0,65).map(e => e.title || e.getAttribute("aria-label") || e.innerText) })).then(report);

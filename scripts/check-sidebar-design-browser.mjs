import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Production sidebar in an isolated fixture browser; no real provider calls.
const profile = await mkdtemp(join(tmpdir(), "gyro-sidebar-ui-"));
const browser = spawn(
  process.env.GYRO_CAPTURE_BROWSER ??
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  [
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-features=BraveRewards,BraveVPN",
    "--remote-debugging-address=127.0.0.1",
    "--remote-debugging-port=0",
    "--user-data-dir=" + profile,
    "about:blank",
  ],
  { stdio: "ignore" },
);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, label) {
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    try {
      const value = await check();
      if (value) return value;
    } catch {}
    await pause(100);
  }
  throw Error("Timed out: " + label);
}
let ws;
try {
  const port = await until(
    async () =>
      Number(
        (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split(
          "\n",
        )[0],
      ),
    "browser start",
  );
  const page = await until(
    async () =>
      (
        await (await fetch("http://127.0.0.1:" + port + "/json/list")).json()
      ).find((item) => item.type === "page"),
    "page",
  );
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let sequence = 0;
  const pending = new Map();
  const browserErrors = [];
  ws.onmessage = (event) => {
    const message = JSON.parse(String(event.data));
    if (message.method === "Runtime.exceptionThrown") {
      const detail = message.params.exceptionDetails;
      browserErrors.push(detail.exception?.description ?? detail.text);
    }
    const callback = pending.get(message.id);
    if (!callback) return;
    pending.delete(message.id);
    message.error
      ? callback.reject(message.error)
      : callback.resolve(message.result);
  };
  const call = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++sequence;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  await call("Runtime.enable");
  const evaluate = async (expression) => {
    const result = await call("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails)
      throw Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  const click = async (selector) => {
    const center = (requireHit) => evaluate(
      `(() => {
        const element = document.querySelector(${JSON.stringify(selector)});
        if (!element) return null;
        element.scrollIntoView({ block: "nearest" });
        const rect = element.getBoundingClientRect();
        if (!rect.width || !rect.height) return null;
        const x = rect.x + rect.width / 2;
        const y = rect.y + rect.height / 2;
        return !${requireHit} || element.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
      })()`,
    );
    const hover = await until(() => center(false), `positioned control ${selector}`);
    await call("Input.dispatchMouseEvent", { type: "mouseMoved", ...hover });
    const point = await until(
      () => center(true),
      `interactive control ${selector}`,
    );
    await call("Input.dispatchMouseEvent", {
      type: "mousePressed",
      button: "left",
      clickCount: 1,
      ...point,
    });
    await call("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      button: "left",
      clickCount: 1,
      ...point,
    });
  };
  const key = async (key, code, windowsVirtualKeyCode) => {
    await call("Input.dispatchKeyEvent", {
      type: "keyDown",
      key,
      code,
      windowsVirtualKeyCode,
      ...(key === "Enter" ? { text: "\r", unmodifiedText: "\r" } : {}),
    });
    await call("Input.dispatchKeyEvent", {
      type: "keyUp",
      key,
      code,
      windowsVirtualKeyCode,
    });
  };

  const output =
    process.env.GYRO_CAPTURE_OUTPUT ??
    "docs/screenshots/2026-11-11-sidebar-implementation";
  const origin = process.env.GYRO_TEST_ORIGIN ?? "http://127.0.0.1:1420";
  await mkdir(output, { recursive: true });
  const shot = async (name) => {
    await call("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: 700,
      y: 500,
    });
    await pause(250);
    const { data } = await call("Page.captureScreenshot", { format: "png" });
    await writeFile(join(output, name + ".png"), Buffer.from(data, "base64"));
    const sidebar = await evaluate(
      "(()=>{const r=document.querySelector('.gyro-sidebar').getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,scale:2}})()",
    );
    const detail = await call("Page.captureScreenshot", {
      format: "png",
      clip: sidebar,
    });
    await writeFile(
      join(output, name + "-detail.png"),
      Buffer.from(detail.data, "base64"),
    );
  };
  const load = async (query, width = 1440) => {
    await call("Emulation.setDeviceMetricsOverride", {
      width,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await call("Page.navigate", {
      url: origin + "/capture.html?tour=skip&" + query,
    });
    await until(
      () =>
        evaluate(
          "!!document.querySelector('.gyro-sidebar-quick-actions') && !document.querySelector('.gyro-early-shell')",
        ),
      "mount",
    );
    await pause(1200);
  };
  for (const theme of ["light", "dark"]) {
    await load(`scene=chat&theme=${theme}&reset=1`);
    assert.deepEqual(
      await evaluate(
        "[...document.querySelectorAll('.gyro-sidebar-quick-actions > button')].map(button => button.getAttribute('aria-label') ?? button.textContent.trim())",
      ),
      ["Search", "Projects", "Artifacts", "Workflows"],
    );
    const geometry = await evaluate(
      `(()=>{const r=s=>document.querySelector(s).getBoundingClientRect();const toggle=r('.gyro-sidebar-toggle-button'), mode=r('.gyro-titlebar-switch'), actions=r('.gyro-sidebar-quick-actions'), list=r('.gyro-sidebar-project-chat-list');return {gap:mode.left-toggle.right, actions:actions.height, overlap:actions.bottom>list.top+1, row:r('.gyro-sidebar-thread-main').height, overflow:[...document.querySelectorAll('.gyro-sidebar-quick-actions,.gyro-sidebar-project-chat-list')].some(e=>e.scrollWidth>e.clientWidth+1)};})()`,
    );
    assert.ok(geometry.gap >= 0 && geometry.gap <= 8, JSON.stringify(geometry));
    assert.ok(
      !geometry.overlap && !geometry.overflow,
      JSON.stringify(geometry),
    );
    assert.ok(geometry.row >= 32, JSON.stringify(geometry));
    await click(".gyro-sidebar-thread-main");
    await until(
      () => evaluate("!!document.querySelector('.gyro-session-row.is-active')"),
      "selected session",
    );
    await evaluate("document.activeElement?.blur()");
    assert.equal(
      await evaluate(
        "!!document.querySelector('.gyro-sidebar-project-memory')",
      ),
      false,
    );
    await shot(`sidebar-${theme}`);
    await click(".gyro-sidebar-project-pin");
    await until(
      () =>
        evaluate(
          "document.querySelector('.gyro-sidebar-project-pin').getAttribute('aria-pressed')==='true'",
        ),
      "project pinned",
    );
    await until(
      () =>
        evaluate(
          "Object.values(JSON.parse(localStorage.getItem('gyro.workbench-state')).preferences.projectDetails??{}).some(p=>p.pinned)",
        ),
      "pin persisted",
    );
    await click(".gyro-sidebar-project-toggle");
    await until(
      () =>
        evaluate("!document.querySelector('.gyro-sidebar-project-children')"),
      "collapse",
    );
    await load(`scene=chat&theme=${theme}`);
    assert.equal(
      await evaluate(
        "document.querySelector('.gyro-sidebar-project-toggle').getAttribute('aria-expanded')",
      ),
      "false",
    );
    assert.equal(
      await evaluate(
        "document.querySelector('.gyro-sidebar-project-pin').getAttribute('aria-pressed')",
      ),
      "true",
    );
    await click(".gyro-sidebar-project-toggle");
    await click(".gyro-sidebar-new-session > button");
    // The Base UI menu mounts its popup a frame after the click.
    await until(
      () => evaluate("!!document.querySelector('[aria-label=\"New Chat\"]')"),
      "new session menu",
    );
    await click('[aria-label="New Chat"]');
    await until(
      () =>
        evaluate("!!document.querySelector('.gyro-composer-input textarea') && document.querySelector('.gyro-sidebar-new-session > button')?.getAttribute('aria-expanded') !== 'true'"),
      "new chat",
    );
    await click('.gyro-sidebar-quick-actions [aria-label="Search"]');
    await until(
      () => evaluate("!!document.querySelector('.gyro-command-palette')"),
      "search",
    );
    await key("Escape", "Escape", 27);
    await until(
      () => evaluate("!document.querySelector('.gyro-command-palette')"),
      "search closes",
    );
    await click('[aria-label="Hide sidebar"]');
    await until(
      () =>
        evaluate(
          "!!document.querySelector('.gyro-app-shell.is-sidebar-hidden')",
        ),
      "hide sidebar",
    );
    await click('[aria-label="Show sidebar"]');
    await until(
      () =>
        evaluate(
          "!document.querySelector('.gyro-app-shell.is-sidebar-hidden')",
        ),
      "restore sidebar",
    );
    await evaluate(`(async () => {
      const sidebar = document.querySelector('.gyro-sidebar');
      for (const animation of sidebar.getAnimations()) await animation.finished.catch(() => {});
    })()`);
    assert.equal(await evaluate(`(() => {
      const button = document.querySelector('.gyro-sidebar-quick-actions [aria-label="Workflows"]');
      button?.focus();
      return document.activeElement === button;
    })()`), true);
    await key("Enter", "Enter", 13);
    try {
      await until(
        () => evaluate("!!document.querySelector('[aria-label=\"Workflow views\"]')"),
        "workflows",
      );
    } catch (error) {
      console.error(await evaluate("document.body.innerText.slice(0,1500)"), browserErrors);
      throw error;
    }
    console.log(
      theme +
        ": geometry, pin persistence, collapse persistence, new chat, search, workflows, hide/restore passed",
    );
  }
  await load("scene=chat&theme=dark&reset=1", 860);
  const sessionCount = () =>
    evaluate("window.__TAURI_INTERNALS__.invoke('list_sessions').then(items => items.length)");
  const beforeDelete = await sessionCount();
  const dialog = "document.querySelector('.gyro-workbench-confirmation[role=alertdialog]')";
  const openDelete = async () => {
    await click('.gyro-session-row [aria-label="Chat options"]');
    await until(
      () => evaluate(`[...document.querySelectorAll('[role="menuitem"]')].some(item => item.textContent.trim() === 'Delete')`),
      "chat delete menu item",
    );
    await evaluate(`[...document.querySelectorAll('[role="menuitem"]')].find(item => item.textContent.trim() === 'Delete').click()`);
    await until(
      () => evaluate(`(${dialog})?.contains(document.activeElement) && document.activeElement.textContent.trim() === "Cancel"`),
      "delete dialog focuses the safe action",
    );
  };
  await openDelete();
  assert.equal(
    await evaluate(`document.getElementById((${dialog}).getAttribute("aria-labelledby"))?.textContent.trim()`),
    "Delete this chat?",
  );
  await key("Escape", "Escape", 27);
  await until(() => evaluate(`!(${dialog})`), "Escape closes the delete dialog");
  assert.equal(await sessionCount(), beforeDelete, "Escape preserves the chat");
  await openDelete();
  for (const type of ["mousePressed", "mouseReleased"]) {
    await call("Input.dispatchMouseEvent", {
      type,
      x: 20,
      y: 20,
      button: "left",
      clickCount: 1,
    });
  }
  await until(() => evaluate(`!(${dialog})`), "backdrop closes the delete dialog");
  assert.equal(await sessionCount(), beforeDelete, "the backdrop preserves the chat");
  await openDelete();
  await evaluate(`[...(${dialog}).querySelectorAll('button')].find(button => button.textContent.trim() === "Delete chat").click()`);
  await until(
    async () => (await sessionCount()) === beforeDelete - 1,
    "explicit confirmation deletes the fixture chat",
  );
  console.log("Session deletion confirms explicitly. Escape and the backdrop preserve the chat.");

  // The host receives new chats from another device without reloading or
  // changing the active conversation. Repeat delivery must not duplicate rows.
  await load("scene=chat&theme=light&reset=1");
  await click(".gyro-sidebar-thread-main");
  await until(
    () => evaluate("!!document.querySelector('.gyro-session-row.is-active')"),
    "existing conversation selected before remote creation",
  );
  const activeBeforeRemote = await evaluate(
    "document.querySelector('.gyro-session-row.is-active')?.textContent",
  );
  assert.ok(activeBeforeRemote, "an existing conversation is active");
  await evaluate(
    `(async()=>{
      const api=window.__TAURI_INTERNALS__;
      const [base]=await api.invoke('list_sessions');
      const session={...base,id:'10000000-0000-4000-8000-000000000099',title:'Chat created from MacBook',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()};
      await api.invoke('plugin:event|emit',{event:'gyro://session-created',payload:session});
      await api.invoke('plugin:event|emit',{event:'gyro://session-created',payload:session});
    })()`,
  );
  await until(
    () =>
      evaluate(
        "[...document.querySelectorAll('.gyro-sidebar-thread-main')].filter(e=>e.textContent.includes('Chat created from MacBook')).length===1",
      ),
    "remote-created chat appears once in the host sidebar",
  );
  assert.equal(
    await evaluate(
      "document.querySelector('.gyro-session-row.is-active')?.textContent",
    ),
    activeBeforeRemote,
    "remote creation preserves the active conversation",
  );
  await evaluate(
    `window.__TAURI_INTERNALS__.invoke('plugin:event|emit',{event:'gyro://session-title-updated',payload:{id:'10000000-0000-4000-8000-000000000099',title:'Renamed remote chat'}})`,
  );
  await until(
    () =>
      evaluate(
        "[...document.querySelectorAll('.gyro-sidebar-thread-main')].some(e=>e.textContent.includes('Renamed remote chat'))",
      ),
    "remote-created chat receives later title updates",
  );
  console.log(
    "Remote creation: live sidebar update, duplicate delivery, active conversation and title update passed",
  );

  for (const theme of ["light", "dark"]) {
    await load(`scene=chat&theme=${theme}&edge=sidebar-many&reset=1`);
    const rows = () =>
      evaluate(
        "document.querySelectorAll('.gyro-sidebar-project-children > .gyro-session-row').length",
      );
    const more =
      '.gyro-sidebar-project-children [aria-label="Show more chats in aurora"]';
    const less =
      '.gyro-sidebar-project-children [aria-label="Show fewer chats in aurora"]';
    const checkEnd = async () => {
      const line = await evaluate(
        `(()=>{const rows=[...document.querySelectorAll('.gyro-sidebar-project-children > .gyro-session-row')],last=rows.at(-1),stem=last.querySelector('.gyro-sidebar-tree-branch'),r=last.getBoundingClientRect(),s=stem.getBoundingClientRect(),css=getComputedStyle(stem);return {bottom:s.bottom,mid:r.top+r.height/2,radius:parseFloat(css.borderBottomLeftRadius),border:css.borderBottomWidth};})()`,
      );
      assert.ok(
        Math.abs(line.bottom - line.mid) <= 1 &&
          line.radius > 0 &&
          line.border === "1px",
        JSON.stringify(line),
      );
    };
    assert.equal(await rows(), 5);
    // The fixture alternates branch and no-branch chats; a branch adds a 12px meta line.
    const meta = await evaluate(
      `[...document.querySelectorAll('.gyro-sidebar-project-children > .gyro-session-row')].map((row)=>{const main=row.querySelector('.gyro-sidebar-thread-main');return {height:main.getBoundingClientRect().height,chips:[...row.querySelectorAll('.gyro-session-badge')].map((chip)=>({text:chip.textContent,width:chip.getBoundingClientRect().width}))};})`,
    );
    const twoLine = meta.filter((row) => row.chips.length);
    const oneLine = meta.filter((row) => !row.chips.length);
    assert.ok(twoLine.length && oneLine.length, JSON.stringify(meta));
    for (const row of twoLine) {
      assert.ok(
        Math.abs(row.height - oneLine[0].height - 12) <= 1,
        JSON.stringify(meta),
      );
      // Nested rows sit under their project, so the only chip is the branch.
      // The fixture's branch is non-default: main/master would hide the chip.
      assert.deepEqual(
        row.chips.map((chip) => chip.text),
        ["feat/sidebar-many"],
      );
      assert.ok(row.chips.every((chip) => chip.width <= 132));
    }
    assert.ok(oneLine.every((row) => row.height === oneLine[0].height));
    await checkEnd();
    await shot(`sidebar-more-${theme}`);
    await click(more);
    await until(
      async () => (await rows()) === 20,
      "More reveals the next batch",
    );
    assert.ok(
      await evaluate(`!!document.querySelector(${JSON.stringify(less)})`),
    );
    await checkEnd();
    await shot(`sidebar-expanded-${theme}`);
    await click(more);
    await until(async () => (await rows()) === 24, "More reaches final chat");
    assert.equal(
      await evaluate(`!!document.querySelector(${JSON.stringify(more)})`),
      false,
    );
    await checkEnd();
    await click(less);
    await until(
      async () => (await rows()) === 5,
      "Less restores the initial preview",
    );
    assert.equal(
      await evaluate(`!!document.querySelector(${JSON.stringify(less)})`),
      false,
    );
    await checkEnd();
    console.log(
      theme + ": More 5→20→24, Less 24→5 and curved final connector passed",
    );
  }
  await load(
    "scene=chat&theme=light&size=large&density=comfortable&reset=1",
    1024,
  );
  await shot("sidebar-large");
  assert.ok(
    await evaluate(
      "[...document.querySelectorAll('.gyro-sidebar-quick-actions,.gyro-sidebar-project-chat-list')].every(e=>e.scrollWidth<=e.clientWidth+1)",
    ),
  );
  await click('[data-sidebar-mode="workspace"]');
  await until(
    () => evaluate("!!document.querySelector('.gyro-sidebar-explorer-tree')"),
    "workspace switch",
  );
  assert.ok(
    await evaluate(
      "(()=>{const t=document.querySelector('.gyro-sidebar-toggle-button').getBoundingClientRect(), s=document.querySelector('.gyro-titlebar-switch').getBoundingClientRect();return s.left-t.right>=0 && s.left-t.right<=8;})()",
    ),
  );
  await pause(600); // Let the wider Workspace rail finish its layout transition.
  await click('[data-sidebar-mode="sessions"]');
  await until(
    () => evaluate("!!document.querySelector('.gyro-sidebar-quick-actions')"),
    "sessions switch",
  );
  await call("Page.navigate", {
    url: origin + "/v012-feature-fixture.html?shell=1&theme=light",
  });
  await until(
    () => evaluate("!!document.querySelector('.gyro-sidebar-project-toggle')"),
    "project fixture entry",
  );
  assert.equal(
    await evaluate("!!document.querySelector('.gyro-sidebar-project-memory')"),
    false,
  );
  await evaluate(
    "document.querySelector('.gyro-sidebar-project-toggle').focus()",
  );
  await key("ArrowRight", "ArrowRight", 39);
  await until(
    () => evaluate("!!document.querySelector('.gyro-project-hover-card')"),
    "project details",
  );
  await click(".gyro-project-card-edit");
  await until(
    () => evaluate("!!document.querySelector('.gyro-project-edit-dialog[role=dialog]')"),
    "project settings dialog",
  );
  await click(".gyro-project-settings-views button:last-child");
  await until(
    () =>
      evaluate(
        "!!document.querySelector('.gyro-project-edit-dialog[role=dialog] .gyro-memory-list')",
      ),
    "memory in project settings",
  );
  const { data } = await call("Page.captureScreenshot", { format: "png" });
  await writeFile(
    join(output, "sidebar-memory-light.png"),
    Buffer.from(data, "base64"),
  );
  await key("Escape", "Escape", 27);
  await until(
    () =>
      evaluate(
        "document.activeElement?.classList.contains('gyro-sidebar-project-toggle')",
      ),
    "project restores focus",
  );
  console.log(
    "Large interface geometry, surface switching and project-settings memory/focus passed. Browser fixture only; no native picker or provider calls.",
  );
} finally {
  ws?.close();
  browser.kill("SIGTERM");
}

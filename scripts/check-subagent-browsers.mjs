import { readFileSync } from "./read-product-source.mjs";
import { readRepoSource } from "./read-repo-source.mjs";
import assert from "node:assert/strict";

import vm from "node:vm";

const source = readFileSync(
  new URL(
    "../apps/desktop/src-tauri/src/browser_background_pointer.js",
    import.meta.url,
  ),
  "utf8",
);
const createPointer = vm.runInNewContext(source);

function page(hasFocus = false) {
  const events = [];
  let focused = false;
  let blocked = false;
  let sensitiveDestination = false;
  const element = {
    isConnected: true,
    closest: () => null,
    focus: () => {
      focused = true;
    },
    dispatchEvent: (event) => {
      events.push(event);
      return true;
    },
  };
  class PageEvent {
    constructor(type, options) {
      this.type = type;
      Object.assign(this, options);
    }
  }
  const window = {
    innerWidth: 1280,
    innerHeight: 800,
    PointerEvent: PageEvent,
    MouseEvent: PageEvent,
  };
  const document = { hasFocus: () => hasFocus, elementFromPoint: () => element };
  const agent = {
    pointerTarget: ({ x }) => ({
      ok: true,
      blocked,
      sensitive: sensitiveDestination && x > 100,
      blockedReason: blocked ? "protected target" : undefined,
    }),
  };
  return {
    events,
    run: createPointer(agent, window, document),
    get focused() {
      return focused;
    },
    block: () => {
      blocked = true;
    },
    sensitiveDestination: () => {
      sensitiveDestination = true;
    },
  };
}

const parent = page();
const first = page();
const second = page();
const click = first.run({ action: "click", x: 40, y: 50 });
assert.equal(click.ok, true);
assert.equal(click.inputMode, "page-events");
assert.match(click.verification, /cannot provide trusted OS events/);
assert.deepEqual(
  first.events.slice(-5).map((event) => event.type),
  ["pointerdown", "mousedown", "pointerup", "mouseup", "click"],
);
assert.equal(first.events.at(-1).clientX, 40);
assert.equal(first.events.at(-1).clientY, 50);
assert.equal(first.focused, false, "private input cannot take keyboard focus");
const foreground = page(true);
assert.equal(foreground.run({ action: "click", x: 40, y: 50 }).ok, true);
assert.equal(foreground.focused, true, "focused pages retain normal field focus");
assert.equal(parent.events.length, 0);
assert.equal(second.events.length, 0);
assert.equal(parent.focused, false);

assert.equal(second.run({ action: "hover", x: 20, y: 30 }).ok, true);
assert.ok(second.events.some((event) => event.type === "mouseenter"));
assert.ok(
  second.events.every(
    (event) => !["click", "pointerdown", "mousedown"].includes(event.type),
  ),
);
assert.equal(second.focused, false);

const drag = page();
assert.equal(
  drag.run({ action: "drag", x: 10, y: 20, toX: 200, toY: 300 }).ok,
  true,
);
assert.equal(drag.events.at(-1).type, "mouseup");
assert.equal(drag.events.at(-1).clientX, 200);
assert.equal(drag.events.at(-1).clientY, 300);
assert.equal(
  drag.events.filter(
    (event) => event.type === "pointermove" && event.buttons === 1,
  ).length,
  12,
);

const secondary = page();
assert.equal(
  secondary.run({ action: "secondary-click", x: 10, y: 20 }).ok,
  true,
);
assert.equal(secondary.events.at(-1).type, "contextmenu");
assert.equal(secondary.events.at(-1).button, 2);

for (const args of [
  { action: "click", x: -1, y: 20 },
  { action: "click", x: 1280, y: 20 },
  { action: "click", x: NaN, y: 20 },
  { action: "drag", x: 10, y: 20, toX: 50, toY: 800 },
  { action: "unsupported", x: 10, y: 20 },
]) {
  const invalid = page();
  assert.equal(invalid.run(args).ok, false);
  assert.equal(invalid.events.length, 0);
}
const protectedPage = page();
protectedPage.block();
assert.equal(protectedPage.run({ action: "click", x: 10, y: 20 }).ok, false);
assert.equal(protectedPage.events.length, 0);
const sensitive = page();
sensitive.sensitiveDestination();
assert.equal(
  sensitive.run({ action: "drag", x: 10, y: 20, toX: 200, toY: 30 }).ok,
  false,
);
assert.equal(sensitive.events.length, 0);

// Captured drags must work without a native active pointer, release exactly
// once, and leave the page's pointer-capture methods unchanged.
{
  const observed = [];
  class Capturable {
    isConnected = true;

    closest() {
      return null;
    }
    focus() {}
    setPointerCapture() {
      throw new Error("No native active pointer");
    }
    releasePointerCapture() {
      throw new Error("No native active pointer");
    }
    hasPointerCapture() {
      return false;
    }
    dispatchEvent(event) {
      observed.push(event);
      if (event.type === "pointerdown") this.setPointerCapture(event.pointerId);
      if (event.type === "pointermove" && event.buttons) {
        assert.equal(this.hasPointerCapture(event.pointerId), true);
      }
      if (event.type === "pointerup")
        this.releasePointerCapture(event.pointerId);
      return true;
    }
  }
  class InputEvent {
    constructor(type, options) {
      this.type = type;
      Object.assign(this, options);
    }
  }
  const original = Object.getOwnPropertyDescriptors(Capturable.prototype);
  const origin = new Capturable();
  const destination = new Capturable();
  const privateWindow = {
    Element: Capturable,
    PointerEvent: InputEvent,
    MouseEvent: InputEvent,
    innerWidth: 1280,
    innerHeight: 800,
  };
  const run = createPointer(
    { pointerTarget: () => ({ ok: true }) },
    privateWindow,
    { hasFocus: () => false, elementFromPoint: (x) => (x > 100 ? destination : origin) },
  );
  assert.equal(
    run({ action: "drag", x: 10, y: 20, toX: 200, toY: 30 }).ok,
    true,
  );
  assert.equal(
    observed.filter((event) => event.type === "pointerup").length,
    1,
  );
  assert.equal(
    observed.filter((event) => event.type === "gotpointercapture").length,
    1,
  );
  assert.equal(
    observed.filter((event) => event.type === "lostpointercapture").length,
    1,
  );
  assert.deepEqual(
    Object.getOwnPropertyDescriptors(Capturable.prototype),
    original,
  );
  const rejected = createPointer(
    { pointerTarget: ({ x }) => ({ ok: true, sensitive: x > 80 && x < 120 }) },
    privateWindow,
    { hasFocus: () => false, elementFromPoint: () => origin },
  );
  const before = observed.length;
  assert.equal(
    rejected({ action: "drag", x: 10, y: 20, toX: 200, toY: 30 }).ok,
    false,
  );
  assert.equal(
    observed.length,
    before,
    "protected intermediate targets block before dispatch",
  );
}

// HTML drop handlers receive the same page-local transfer created at dragstart.
{
  const observed = [];
  class Transfer {
    constructor() {
      this.values = new Map();
    }
    setData(type, value) {
      this.values.set(type, value);
    }
    getData(type) {
      return this.values.get(type) ?? "";
    }
  }
  class DragEvent {
    constructor(type, options) {
      this.type = type;
      Object.assign(this, options);
    }
  }
  const sourceElement = {
    isConnected: true,
    closest: (selector) =>
      selector === '[draggable="true"]' ? sourceElement : null,
    focus() {},
    dispatchEvent(event) {
      observed.push(event.type);
      if (event.type === "dragstart")
        event.dataTransfer.setData("text/plain", "assigned-item");
      return true;
    },
  };
  let received;
  const destination = {
    dispatchEvent(event) {
      observed.push(event.type);
      if (event.type === "drop")
        received = event.dataTransfer.getData("text/plain");
      return true;
    },
  };
  const run = createPointer(
    { pointerTarget: () => ({ ok: true }) },
    {
      innerWidth: 1280,
      innerHeight: 800,
      DragEvent,
      DataTransfer: Transfer,
      PointerEvent: DragEvent,
      MouseEvent: DragEvent,
    },
    { hasFocus: () => false, elementFromPoint: (x) => (x > 100 ? destination : sourceElement) },
  );
  const result = run({ action: "drag", x: 10, y: 20, toX: 200, toY: 30 });
  assert.equal(result.ok, true);
  assert.equal(result.dragMode, "html-drag-events");
  assert.equal(received, "assigned-item");
  assert.equal(observed.filter((type) => type === "drop").length, 1);
  assert.equal(observed.at(-1), "dragend");
}

// Native range controls need a value/input/change default in private pages;
// secondary clicks must not alter the control.
{
  const events = [];
  class RangeInput {
    isConnected = true;

    constructor() {
      this.tagName = "INPUT";
      this.type = "range";
      this.min = "0";
      this.max = "5";
      this.step = "1";
      this.current = "1";
    }
    get value() {
      return this.current;
    }
    set value(value) {
      this.current = value;
    }
    closest() {
      return null;
    }
    focus() {}
    getBoundingClientRect() {
      return { left: 0, width: 100, height: 20 };
    }
    dispatchEvent(event) {
      events.push(event.type);
      return true;
    }
  }
  class InputEvent {
    constructor(type, options) {
      this.type = type;
      Object.assign(this, options);
    }
  }
  const input = new RangeInput();
  const run = createPointer(
    { pointerTarget: () => ({ ok: true }) },
    {
      innerWidth: 1280,
      innerHeight: 800,
      HTMLInputElement: RangeInput,
      Event: InputEvent,
      PointerEvent: InputEvent,
      MouseEvent: InputEvent,
    },
    { hasFocus: () => false, elementFromPoint: () => input },
  );
  assert.equal(
    run({ action: "drag", x: 25, y: 10, toX: 90, toY: 10 }).ok,
    true,
  );
  assert.equal(input.value, "5");
  assert.equal(events.filter((type) => type === "change").length, 1);
  events.length = 0;
  assert.equal(run({ action: "secondary-click", x: 10, y: 10 }).ok, true);
  assert.equal(input.value, "5");
  assert.equal(
    events.filter((type) => type === "input" || type === "change").length,
    0,
  );
}

// Native presentation wiring must keep all three frontend event paths private,
// while the child still receives its normal capability-call process events.
const browser = readFileSync(
  new URL("../apps/desktop/src-tauri/src/session_browser.rs", import.meta.url),
  "utf8",
);
const native = readRepoSource(
  new URL(
    "../apps/desktop/src-tauri/src/capabilities/execute.rs",
    import.meta.url,
  ),
  "utf8",
);
// Compile the full injected agent, including the separately embedded factory.
// Rust format's doubled braces and constants are substituted as in production.
const injected = browser
  .slice(
    browser.indexOf("fn agent_initialization_script"),
    browser.indexOf("fn cors_response"),
  )
  .match(/r#"([\s\S]*?)"#/)?.[1]
  .replaceAll("{{", "{")
  .replaceAll("}}", "}")
  .replaceAll("{background_pointer}", source.trim().replace(/;$/, ""))
  .replaceAll(
    "{native_pointer}",
    readFileSync(
      new URL(
        "../apps/desktop/src-tauri/src/browser_native_pointer.js",
        import.meta.url,
      ),
      "utf8",
    )
      .trim()
      .replace(/;$/, ""),
  )
  .replaceAll(
    "{pointer_feedback}",
    readFileSync(
      new URL(
        "../apps/desktop/src-tauri/src/browser_pointer_feedback.js",
        import.meta.url,
      ),
      "utf8",
    )
      .trim()
      .replace(/;$/, ""),
  )
  .replaceAll(
    "{annotations}",
    readFileSync(
      new URL(
        "../apps/desktop/src-tauri/src/browser_annotations.js",
        import.meta.url,
      ),
      "utf8",
    )
      .trim()
      .replace(/;$/, ""),
  )
  .replaceAll(
    "{trace_capture}",
    readFileSync(new URL("../apps/desktop/src-tauri/src/browser_trace_capture.js", import.meta.url), "utf8").trim(),
  )
  .replaceAll("{nonce}", '"test-nonce"')
  .replace(
    /\{(MAX_[A-Z_]+)\}/g,
    (_, name) =>
      browser.match(new RegExp(`const ${name}: [^=]+ = (\\d+);`))?.[1] ?? "100",
  );
assert.ok(injected);
new vm.Script(injected);
const installedEvents = [];
class InstalledEvent {
  constructor(type, options) {
    this.type = type;
    Object.assign(this, options);
  }
}
const installedTarget = {
  isConnected: true,
  closest: () => null,
  focus() {},
  dispatchEvent(event) {
    installedEvents.push(event);
    return true;
  },
};
const installedWindow = {
  addEventListener() {},
  fetch: async () => ({}),
  innerWidth: 1280,
  innerHeight: 800,
  PointerEvent: InstalledEvent,
  MouseEvent: InstalledEvent,
};
const quietConsole = Object.fromEntries(
  ["log", "info", "warn", "error", "debug"].map((name) => [name, () => {}]),
);
vm.runInNewContext(injected, {
  window: installedWindow,
  MutationObserver: class {
    observe() {}
    takeRecords() {
      return [];
    }
  },
  document: { hasFocus: () => false, elementFromPoint: () => installedTarget },
  console: quietConsole,
  addEventListener() {},
});
installedWindow.__gyroBrowserAgent.pointerTarget = () => ({ ok: true });
assert.equal(
  installedWindow.__gyroBrowserAgent.backgroundPointer({
    action: "click",
    x: 30,
    y: 40,
  }).ok,
  true,
);
assert.equal(installedEvents.at(-1).type, "click");
assert.match(
  browser,
  /#\[cfg\(not\(target_os = "macos"\)\)\]\s*return page_events\(options\);/,
);
assert.match(browser, /if manager.background_only\(session_id\)\? \{/);
assert.match(
  browser,
  /browser_visibility\(manager.background_only\(session_id\)\?, visible\)/,
);
assert.match(
  browser,
  /!matches!\(kind, "console" \| "network"\)\s*&& lease\.validate\(&manager\)\.is_ok\(\)\s*&& !is_background_browser/,
);
assert.match(
  browser,
  /if !background_only\s*&& app\s*\.state::<SessionBrowserManager>\(\)\s*\.navigation_is_finished\(&lease, navigation_id\)\s*\{\s*let _ = app.emit\(/,
);
assert.match(browser, /if !background_only \{\s*let _ = app_for_title.emit\(/);
assert.match(
  native,
  /if !snapshot.background_only \{\s*let _ = app.emit\(\s*"session-browser-opened"/,
);
assert.match(
  native,
  /resource.kind != "browser"\s*\|\| !session_browser::is_background_browser/,
);
assert.match(
  browser,
  /background_throttling\([\s\S]*?BackgroundThrottlingPolicy::Disabled/,
);
assert.match(browser, /incognito\(true\)/);
console.log(
  "sub-agent browsers: private input, independent pages, protected targets, and hidden frontend routing passed",
);

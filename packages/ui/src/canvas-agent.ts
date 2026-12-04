/**
 * The HTML preview stays sealed. This script runs inside it and only answers
 * the parent: a readout, a pointer action, or a field edit. It has no Gyro
 * tools, workspace access, or network.
 */
export const CANVAS_AGENT_SCRIPT = `(function(){
  if (window.__gyroCanvasAgent) return;
  var errors = [];
  var refs = new Map();
  function pushError(message) {
    var text = String(message == null ? "Script error" : message).replace(/\\s+/g, " ").trim().slice(0, 300);
    if (!text) return;
    errors.push(text);
    if (errors.length > 8) errors.shift();
  }
  window.addEventListener("error", function (event) { pushError(event.message); });
  window.addEventListener("unhandledrejection", function (event) {
    var reason = event.reason;
    pushError(reason && reason.message ? reason.message : reason);
  });
  var report = console.error;
  console.error = function () {
    pushError(Array.prototype.map.call(arguments, String).join(" "));
    return report.apply(console, arguments);
  };
  function clean(value) {
    return String(value || "").replace(/\\s+/g, " ").trim().slice(0, 120);
  }
  function textOf(node) {
    var value = node.getAttribute("aria-label") || node.getAttribute("placeholder") || node.getAttribute("alt") || "";
    if (!value && node.labels && node.labels[0]) value = node.labels[0].innerText || "";
    if (!value) value = node.innerText || node.textContent || "";
    if (!value && "value" in node && node.type !== "checkbox" && node.type !== "radio") value = node.value;
    return clean(value);
  }
  function interactive(node) {
    if (!node || node.id === "gyro-canvas-cursor" || !node.tagName) return false;
    var tag = node.tagName.toLowerCase();
    if (tag === "button" || tag === "a" || tag === "input" || tag === "textarea" || tag === "select" || tag === "summary" || tag === "label") return true;
    var role = node.getAttribute("role");
    if (role === "button" || role === "link" || role === "textbox" || role === "checkbox" || role === "radio" || role === "tab" || role === "slider" || role === "switch") return true;
    if (node.isContentEditable) return true;
    return typeof node.onclick === "function" || node.hasAttribute("onclick");
  }
  function boxOf(node) {
    var rect = node.getBoundingClientRect();
    return { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) };
  }
  function read() {
    refs = new Map();
    var elements = [];
    var nodes = document.body ? document.body.querySelectorAll("*") : [];
    for (var i = 0; i < nodes.length && elements.length < 40; i++) {
      var node = nodes[i];
      if (!interactive(node)) continue;
      var rect = node.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) continue;
      var ref = "e" + (elements.length + 1);
      refs.set(ref, node);
      var entry = { ref: ref, tag: node.tagName.toLowerCase(), name: textOf(node), disabled: !!node.disabled, box: boxOf(node) };
      var role = node.getAttribute("role");
      var type = node.getAttribute("type");
      if (role) entry.role = role;
      if (type) entry.type = type;
      elements.push(entry);
    }
    var text = document.body ? (document.body.innerText || "") : "";
    text = text.replace(/[ \\t]+\\n/g, "\\n").trim();
    if (text.length > 4000) text = text.slice(0, 4000) + "…";
    var root = getComputedStyle(document.body || document.documentElement);
    var cursor = document.getElementById("gyro-canvas-cursor");
    var cursorBox = cursor ? { x: Math.round(cursor.getBoundingClientRect().x), y: Math.round(cursor.getBoundingClientRect().y) } : undefined;
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight, scrollX: Math.round(window.scrollX), scrollY: Math.round(window.scrollY) },
      background: root.backgroundColor,
      color: root.color,
      text: text,
      elements: elements,
      errors: errors.slice(),
      cursor: cursorBox
    };
  }
  function cursor() {
    var node = document.getElementById("gyro-canvas-cursor");
    if (!node) {
      node = document.createElement("div");
      node.id = "gyro-canvas-cursor";
      node.setAttribute("aria-hidden", "true");
      node.style.cssText = "position:fixed;left:0;top:0;width:12px;height:12px;margin:0;border-radius:50%;background:#e11d2e;outline:2px solid #fff;pointer-events:none;z-index:2147483647;transform:translate(-50%,-50%)";
    }
    (document.body || document.documentElement).appendChild(node);
    return node;
  }
  function placeCursor(x, y) {
    var node = cursor();
    node.style.left = x + "px";
    node.style.top = y + "px";
  }
  function target(ref, x, y) {
    if (ref) {
      var found = refs.get(ref);
      if (!found || !found.isConnected) throw new Error("Ref " + ref + " is stale. Call gyro_canvas_read again.");
      return found;
    }
    if (typeof x === "number" && typeof y === "number") return document.elementFromPoint(x, y) || document.body;
    throw new Error("Pass a ref from gyro_canvas_read, or x and y in preview pixels.");
  }
  function point(node, x, y) {
    if (typeof x === "number" && typeof y === "number") return { x: x, y: y };
    var rect = node.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  }
  function fire(node, type, x, y, button) {
    var common = { bubbles: true, cancelable: true, clientX: x, clientY: y, button: button || 0, view: window };
    var pointer = type === "mousedown" ? "pointerdown" : type === "mouseup" ? "pointerup" : type === "mousemove" ? "pointermove" : "";
    if (pointer) node.dispatchEvent(new PointerEvent(pointer, common));
    node.dispatchEvent(new MouseEvent(type, common));
  }
  function pointer(action, ref, x, y, toX, toY, dx, dy) {
    if (action === "scroll") {
      var scroller = ref ? target(ref) : (document.scrollingElement || document.documentElement);
      if (scroller && scroller !== document.body && scroller.scrollHeight > scroller.clientHeight + 1) scroller.scrollBy(dx || 0, dy || 0);
      else window.scrollBy(dx || 0, dy || 0);
      var origin = scroller && scroller.getBoundingClientRect ? scroller.getBoundingClientRect() : { x: 8, y: 8 };
      placeCursor(origin.x + 8, origin.y + 8);
      return read();
    }
    var node = target(ref, x, y);
    var from = point(node, x, y);
    placeCursor(from.x, from.y);
    if (action === "move" || action === "hover") {
      fire(node, "mouseover", from.x, from.y, 0);
      fire(node, "mousemove", from.x, from.y, 0);
      return read();
    }
    var button = action === "secondary-click" ? 2 : 0;
    var dest = action === "drag" ? { x: Number(toX), y: Number(toY) } : from;
    if (action === "drag" && (!isFinite(dest.x) || !isFinite(dest.y))) throw new Error("Drag requires toX and toY.");
    fire(node, "mousedown", from.x, from.y, button);
    if (action === "drag") {
      for (var step = 1; step <= 8; step++) {
        var px = from.x + (dest.x - from.x) * step / 8;
        var py = from.y + (dest.y - from.y) * step / 8;
        placeCursor(px, py);
        fire(document.elementFromPoint(px, py) || node, "mousemove", px, py, button);
      }
    }
    var landed = document.elementFromPoint(dest.x, dest.y) || node;
    placeCursor(dest.x, dest.y);
    fire(landed, "mouseup", dest.x, dest.y, button);
    if (action === "secondary-click") {
      landed.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: dest.x, clientY: dest.y, button: 2 }));
    } else if (action !== "drag") {
      landed.click();
    }
    return read();
  }
  function typeInto(ref, text, submit) {
    var node = ref ? target(ref) : document.activeElement;
    if (!node || node === document.body || node === document.documentElement) throw new Error("No field to type into. Pass a ref from gyro_canvas_read.");
    node.focus();
    var value = text == null ? "" : String(text);
    if (node.tagName === "SELECT") {
      node.value = value;
      node.dispatchEvent(new Event("input", { bubbles: true }));
      node.dispatchEvent(new Event("change", { bubbles: true }));
    } else if ((node.type === "checkbox" || node.type === "radio") && node.tagName === "INPUT") {
      throw new Error("Click that control with gyro_canvas_pointer.");
    } else if (node.tagName === "INPUT" || node.tagName === "TEXTAREA") {
      var proto = node.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value").set.call(node, value);
      node.dispatchEvent(new Event("input", { bubbles: true }));
      node.dispatchEvent(new Event("change", { bubbles: true }));
    } else if (node.isContentEditable) {
      node.textContent = value;
      node.dispatchEvent(new InputEvent("input", { bubbles: true, data: value }));
    } else {
      throw new Error("That element does not accept text. Click it with gyro_canvas_pointer.");
    }
    if (submit) {
      node.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true }));
      if (node.form && node.form.requestSubmit) node.form.requestSubmit();
    }
    var rect = node.getBoundingClientRect();
    placeCursor(rect.x + Math.min(12, rect.width / 2), rect.y + rect.height / 2);
    return read();
  }
  window.__gyroCanvasAgent = { read: read };
  window.addEventListener("message", function (event) {
    if (event.source !== parent) return;
    var data = event.data;
    if (!data || data.type !== "gyro.canvas.agent" || typeof data.id !== "string") return;
    var result;
    try {
      if (data.op === "read") result = { ok: true, snapshot: read() };
      else if (data.op === "pointer") result = { ok: true, snapshot: pointer(data.action, data.ref, data.x, data.y, data.toX, data.toY, data.dx, data.dy) };
      else if (data.op === "type") result = { ok: true, snapshot: typeInto(data.ref, data.text, !!data.submit) };
      else result = { ok: false, error: "Unknown canvas action." };
    } catch (error) {
      result = { ok: false, error: String(error && error.message || error) };
    }
    result.type = "gyro.canvas.agent.result";
    result.id = data.id;
    parent.postMessage(result, "*");
  });
})();`;

export type CanvasAgentOp = {
  op: "read" | "pointer" | "type";
  artifactId?: string;
  action?: string;
  ref?: string;
  x?: number;
  y?: number;
  toX?: number;
  toY?: number;
  dx?: number;
  dy?: number;
  text?: string;
  submit?: boolean;
};

export type CanvasPreviewBox = {
  x: number;
  y: number;
  width: number;
  height: number;
  viewportWidth: number;
  viewportHeight: number;
};

export type CanvasAgentReply = {
  ok: boolean;
  error?: string;
  artifact?: {
    id: string;
    title: string;
    kind: string;
    format?: string;
    revision?: number;
    draft?: boolean;
  };
  snapshot?: unknown;
  source?: string;
  text?: string;
  /** Window rectangle of the iframe. Stripped before the model sees the reply. */
  previewBox?: CanvasPreviewBox;
  screenshot?: { path: string; width: number; height: number };
  screenshotNote?: string;
};

type CanvasAgentHost = {
  matches: (sessionId: string) => boolean;
  prepare: (artifactId?: string) => void;
  run: (op: CanvasAgentOp) => Promise<CanvasAgentReply>;
};

const prepares = new Set<(sessionId: string, artifactId?: string) => void>();
const hosts = new Set<CanvasAgentHost>();

export function registerCanvasAgentPrepare(
  prepare: (sessionId: string, artifactId?: string) => void,
) {
  prepares.add(prepare);
  return () => {
    prepares.delete(prepare);
  };
}

export function registerCanvasAgentHost(host: CanvasAgentHost) {
  hosts.add(host);
  return () => {
    hosts.delete(host);
  };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function dispatchCanvasAgent(
  sessionId: string,
  op: CanvasAgentOp,
): Promise<CanvasAgentReply> {
  for (const prepare of prepares) prepare(sessionId, op.artifactId);
  const deadline = Date.now() + 3000;
  let host: CanvasAgentHost | undefined;
  while (Date.now() < deadline) {
    host = [...hosts].find((item) => item.matches(sessionId));
    if (host) break;
    await wait(50);
  }
  if (!host) {
    return {
      ok: false,
      error:
        "This chat has no Canvas panel to read. Create an HTML canvas item and try again.",
    };
  }
  host.prepare(op.artifactId);
  return host.run(op);
}

export function askCanvasFrame(
  frame: HTMLIFrameElement,
  op: CanvasAgentOp,
  timeoutMs = 1200,
): Promise<{ ok: boolean; error?: string; snapshot?: unknown }> {
  const id = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      window.removeEventListener("message", onMessage);
      reject(new Error("Canvas preview did not respond."));
    }, timeoutMs);
    function onMessage(event: MessageEvent) {
      if (event.source !== frame.contentWindow) return;
      const data = event.data as {
        type?: string;
        id?: string;
        ok?: boolean;
        error?: string;
        snapshot?: unknown;
      };
      if (
        !data ||
        data.type !== "gyro.canvas.agent.result" ||
        data.id !== id
      ) {
        return;
      }
      window.clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      resolve({ ok: !!data.ok, error: data.error, snapshot: data.snapshot });
    }
    window.addEventListener("message", onMessage);
    frame.contentWindow?.postMessage(
      {
        type: "gyro.canvas.agent",
        id,
        op: op.op,
        action: op.action,
        ref: op.ref,
        x: op.x,
        y: op.y,
        toX: op.toX,
        toY: op.toY,
        dx: op.dx,
        dy: op.dy,
        text: op.text,
        submit: op.submit,
      },
      "*",
    );
  });
}

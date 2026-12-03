// Page-side guard for trusted WebKit mouse input sent by the model.
// Listeners are installed at document start, so they run before page handlers.
(function createNativePointer(agent, window, document) {
  const ACTIVATION_MS = 5000;
  const PICKERS = new Set([
    "color",
    "date",
    "datetime-local",
    "month",
    "time",
    "week",
  ]);
  let armed;
  let lastInput = -Infinity;
  const now = () => window.performance.now();
  const near = (event, x, y) =>
    Math.abs(event.clientX - x) <= 2 && Math.abs(event.clientY - y) <= 2;
  const stop = (event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const check = (x, y, token) => {
    const target = agent.pointerTarget({ x, y });
    if (!target.ok) return target.error || "pointer target is unavailable";
    if (target.blocked)
      return target.blockedReason || "this target needs user takeover";
    if (target.sensitive) return "this target needs user takeover";
    if (target.disabled) return "this pointer target is disabled";
    const { expected } = armed;
    if (
      expected &&
      (target.url !== expected.url ||
        !Object.keys(target.viewport).every(
          (key) => target.viewport[key] === expected.viewport[key],
        ))
    )
      return "browser page or viewport changed; take a new screenshot";
    if (token && token !== target.targetToken)
      return "browser target changed before the pointer press; take a new screenshot";
  };
  const onPress = (event) => {
    if (!event.isTrusted) return;
    if (armed && now() > armed.expires) armed = undefined;
    if (!armed) {
      // The person is using the page, so later panels belong to them.
      if (event.type === "pointerdown") lastInput = -Infinity;
      return;
    }
    if (event.type === "pointerdown") {
      if (!near(event, armed.x, armed.y)) return;
      // A double-click's first press may legitimately relabel its target.
      armed.error ||= check(
        armed.x,
        armed.y,
        armed.pressed ? undefined : armed.expected?.source,
      );
      if (!armed.error) armed.pressed = true;
      armed.open = true;
      lastInput = now();
    }
    if (!armed.open) return;
    if (event.type === "pointerup" || event.type === "pointercancel") {
      armed.releases += 1;
      lastInput = now();
    }
    if (armed.error) stop(event);
  };
  for (const type of [
    "pointerdown",
    "mousedown",
    "pointerup",
    "pointercancel",
    "mouseup",
    "click",
    "dblclick",
  ])
    window.addEventListener(type, onPress, { capture: true, passive: false });
  // An OS drag session would take over the person's real pointer.
  window.addEventListener(
    "dragstart",
    (event) => {
      if (armed && event.isTrusted && now() <= armed.expires) stop(event);
    },
    { capture: true },
  );
  // Trusted input grants activation. Never let it open fullscreen or a native
  // picker over the person's screen. File panels are refused natively.
  for (const [owner, name] of [
    ["Element", "requestFullscreen"],
    ["Element", "webkitRequestFullscreen"],
    ["Element", "webkitRequestFullScreen"],
    ["HTMLVideoElement", "webkitEnterFullscreen"],
    ["HTMLVideoElement", "webkitEnterFullScreen"],
    ["HTMLInputElement", "showPicker"],
    ["HTMLSelectElement", "showPicker"],
  ]) {
    const prototype = window[owner]?.prototype;
    const descriptor =
      prototype && Object.getOwnPropertyDescriptor(prototype, name);
    if (typeof descriptor?.value !== "function") continue;
    const original = descriptor.value;
    Object.defineProperty(prototype, name, {
      ...descriptor,
      value: {
        [name](...args) {
          if (now() - lastInput > ACTIVATION_MS)
            return original.apply(this, args);
          const error = new window.DOMException(
            "Needs a user gesture",
            "NotAllowedError",
          );
          if (name === "requestFullscreen") return Promise.reject(error);
          throw error;
        },
      }[name],
    });
  }
  const deepest = (x, y) => {
    let hit = document.elementFromPoint(x, y);
    for (;;) {
      const inner = hit?.shadowRoot?.elementFromPoint(x, y);
      if (!inner || inner === hit) return hit;
      hit = inner;
    }
  };
  return {
    // mode "page" keeps the older page-event path for controls whose native
    // behavior opens macOS UI or starts an OS drag.
    arm(options) {
      const { action, x, y, toX = x, toY = y, expected } = options;
      armed = {
        x,
        y,
        expected,
        releases: 0,
        needed: action === "double-click" ? 2 : 1,
        expires: now() + 10000,
      };
      const fail = (error) => {
        armed = undefined;
        return { ok: false, error };
      };
      const error =
        check(x, y, expected?.source) ||
        (action === "drag" && check(toX, toY, expected?.destination));
      if (error) return fail(error);
      const hit = deepest(x, y);
      if (hit?.matches("iframe,input[type=password]"))
        return fail("this target needs user takeover in the Browser");
      const label = hit?.closest("label");
      const control = hit?.closest("select,input") || label?.control;
      if (control?.type === "file")
        return fail("choosing a file needs user takeover in the Browser");
      const page =
        action === "secondary-click" ||
        control?.tagName === "SELECT" ||
        PICKERS.has(control?.type) ||
        !!control?.list ||
        (action === "drag" && !!hit?.closest('[draggable="true"]'));
      if (page) armed = undefined;
      return { ok: true, mode: page ? "page" : "native" };
    },
    outcome() {
      if (!armed) return { ok: false, error: "browser pointer guard expired" };
      const done = armed.releases >= armed.needed;
      if (!done) return { ok: true, done };
      const { error } = armed;
      armed = undefined;
      return error ? { ok: false, error } : { ok: true, done };
    },
    release() {
      armed = undefined;
      return { ok: true };
    },
  };
});

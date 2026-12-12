type Rect = { left: number; right: number; top: number; bottom: number };
type Cutout = { rect: DOMRect; radius: number };
type Hole = Rect & { radius: number };

function overlaps(a: Rect, b: Rect) {
  return (
    a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
  );
}

function round(value: number) {
  return Math.round(value * 100) / 100;
}

function rectangle({ left, right, top, bottom }: Rect) {
  return `M${round(left)} ${round(top)}H${round(right)}V${round(bottom)}H${round(left)}Z`;
}

function roundedRectangle({ left, right, top, bottom, radius }: Hole) {
  const width = right - left;
  const height = bottom - top;
  if (width <= 0 || height <= 0) return "";
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  if (r <= 0.5) return rectangle({ left, right, top, bottom });
  const l = round(left);
  const t = round(top);
  const ri = round(right);
  const b = round(bottom);
  const rad = round(r);
  return (
    `M${round(left + r)} ${t}` +
    `H${round(right - r)}` +
    `A${rad} ${rad} 0 0 1 ${ri} ${round(top + r)}` +
    `V${round(bottom - r)}` +
    `A${rad} ${rad} 0 0 1 ${round(right - r)} ${b}` +
    `H${round(left + r)}` +
    `A${rad} ${rad} 0 0 1 ${l} ${round(bottom - r)}` +
    `V${round(top + r)}` +
    `A${rad} ${rad} 0 0 1 ${round(left + r)} ${t}Z`
  );
}

function cutoutPath(bounds: DOMRect, cutouts: Cutout[]) {
  const paths = [
    rectangle({ left: 0, top: 0, right: bounds.width, bottom: bounds.height }),
  ];
  // Inset by 1px inside each popup's border so rounded corners never expose
  // un-tinted native glass outside the popup edge.
  const inset = 1;
  const holes: Hole[] = cutouts
    .filter(({ rect }) => overlaps(rect, bounds))
    .map(({ rect, radius }) => ({
      left: Math.max(0, rect.left - bounds.left + inset),
      top: Math.max(0, rect.top - bounds.top + inset),
      right: Math.min(bounds.width, rect.right - bounds.left - inset),
      bottom: Math.min(bounds.height, rect.bottom - bounds.top - inset),
      radius: Math.max(0, radius - inset),
    }))
    .filter((hole) => hole.right > hole.left && hole.bottom > hole.top);
  if (!holes.length) return "";

  const overlapping: Hole[] = [];
  for (let i = 0; i < holes.length; i++) {
    const hole = holes[i]!;
    const collides = holes.some((other, j) => i !== j && overlaps(hole, other));
    if (collides) {
      overlapping.push(hole);
    } else {
      const path = roundedRectangle(hole);
      if (path) paths.push(path);
    }
  }

  // Union overlapping rectangles in horizontal bands. Even-odd fill would
  // otherwise repaint the intersection of two overlapping popup cutouts.
  if (overlapping.length) {
    const edges = [
      ...new Set(overlapping.flatMap(({ top, bottom }) => [top, bottom])),
    ].sort((a, b) => a - b);
    for (let i = 0; i + 1 < edges.length; i++) {
      const top = edges[i]!;
      const bottom = edges[i + 1]!;
      const intervals = overlapping
        .filter((hole) => hole.top <= top && hole.bottom >= bottom)
        .sort((a, b) => a.left - b.left);
      let merged: Rect | undefined;
      for (const interval of intervals) {
        if (merged && interval.left <= merged.right) {
          merged.right = Math.max(merged.right, interval.right);
        } else {
          if (merged) paths.push(rectangle(merged));
          merged = { left: interval.left, right: interval.right, top, bottom };
        }
      }
      if (merged) paths.push(rectangle(merged));
    }
  }
  return `path(evenodd, "${paths.join("")}")`;
}

/** Update the shared backdrop only while a portaled popup occupies it. */
export function observeGlassOverlays(shell: HTMLElement) {
  const { documentElement, body } = shell.ownerDocument;
  const reducedTransparency = window.matchMedia(
    "(prefers-reduced-transparency: reduce)",
  );
  const property = "--gyro-glass-cutout";
  let frame = 0;
  let marked: HTMLElement[] = [];
  let previous = "";
  const render = () => {
    frame = 0;
    const enabled =
      documentElement.dataset.nativeMaterial === "sidebar" &&
      !reducedTransparency.matches;
    // A popup only hides the hole while it is fully painted. While it fades in
    // or out it is see-through, so the hole would show as a rectangle left
    // behind on the sidebar; a popup that already unmounted must drop it too.
    const candidates = enabled
      ? [
          ...body.querySelectorAll<HTMLElement>(
            ".gyro-popup[data-open], .gyro-popup[data-starting-style], .gyro-popup[data-ending-style]",
          ),
        ].filter((popup) => !shell.contains(popup))
      : [];
    const popups = candidates.filter(
      (popup) =>
        popup.hasAttribute("data-open") &&
        !popup.hasAttribute("data-ending-style") &&
        popup.getClientRects().length > 0 &&
        // The entrance still reports opacity 0 for a frame after its
        // starting style clears, so read the painted value, not the flag.
        Number(getComputedStyle(popup).opacity) >= 0.99,
    );
    const cutouts: Cutout[] = popups.map((popup) => ({
      rect: popup.getBoundingClientRect(),
      radius: parseFloat(window.getComputedStyle(popup).borderTopLeftRadius) || 0,
    }));
    const rects = cutouts.map(({ rect }) => rect);
    const dialogs = popups.length
      ? [...body.querySelectorAll(".gyro-dialog[data-open]")].map((dialog) =>
          dialog.getBoundingClientRect(),
        )
      : [];
    const next = popups.filter((_, index) =>
      [...dialogs, ...rects.slice(0, index)].some((rect) =>
        overlaps(rect, rects[index]!),
      ),
    );
    for (const popup of marked)
      if (!next.includes(popup)) popup.removeAttribute("data-glass-backed");
    for (const popup of next)
      if (!marked.includes(popup)) popup.setAttribute("data-glass-backed", "");
    marked = next;

    const clip = cutouts.length
      ? cutoutPath(shell.getBoundingClientRect(), cutouts)
      : "";
    if (clip !== previous) {
      if (clip) shell.style.setProperty(property, clip);
      else shell.style.removeProperty(property);
      previous = clip;
    }
    // Keep watching through a fade so the hole follows the popup's own state.
    if (candidates.length) schedule();
  };
  const schedule = () => {
    if (!frame) frame = window.requestAnimationFrame(render);
  };
  const observer = new MutationObserver(schedule);
  const updateObservation = () => {
    observer.disconnect();
    if (
      documentElement.dataset.nativeMaterial === "sidebar" &&
      !reducedTransparency.matches
    ) {
      observer.observe(body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["data-open"],
      });
    }
    schedule();
  };
  const materialObserver = new MutationObserver(updateObservation);
  materialObserver.observe(documentElement, {
    attributes: true,
    attributeFilter: ["data-native-material"],
  });
  reducedTransparency.addEventListener("change", updateObservation);
  updateObservation();
  return () => {
    window.cancelAnimationFrame(frame);
    observer.disconnect();
    materialObserver.disconnect();
    reducedTransparency.removeEventListener("change", updateObservation);
    shell.style.removeProperty(property);
    for (const popup of marked) popup.removeAttribute("data-glass-backed");
  };
}

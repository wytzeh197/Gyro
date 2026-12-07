import { useEffect, useRef, useState } from "react";

// Text lands in bursts (provider chunks, ~80ms UI batches). Reveal it a little
// every frame instead, draining the backlog in about this long.
const CATCH_UP_MS = 120;

/** While streaming, returns a prefix of `text` that grows every frame toward it. */
export function useSmoothStreamText(text: string, streaming: boolean): string {
  // Whatever is already there on mount shows at once: switching to a chat
  // mid-reply must not replay it.
  const [shown, setShown] = useState(text);
  const shownRef = useRef(text);
  const textRef = useRef(text);
  textRef.current = text;

  useEffect(() => {
    if (!streaming || !text.startsWith(shownRef.current)) {
      // Finished, or the text was rewritten rather than extended: show it all.
      shownRef.current = text;
      setShown(text);
      return;
    }
    if (shownRef.current.length >= text.length) return;
    let last = performance.now();
    let frame = requestAnimationFrame(function reveal(now) {
      const target = textRef.current;
      const backlog = target.length - shownRef.current.length;
      if (backlog <= 0) return;
      let end =
        shownRef.current.length +
        Math.max(1, Math.ceil((backlog * Math.min(1, (now - last) / CATCH_UP_MS))));
      last = now;
      // Never cut an emoji or other surrogate pair in half.
      if (end < target.length && /[\uDC00-\uDFFF]/.test(target[end] ?? "")) end += 1;
      shownRef.current = target.slice(0, end);
      setShown(shownRef.current);
      frame = requestAnimationFrame(reveal);
    });
    return () => cancelAnimationFrame(frame);
  }, [text, streaming]);

  return streaming && text.startsWith(shown) ? shown : text;
}

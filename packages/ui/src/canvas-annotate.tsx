import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { askCanvasFrame } from "./canvas-agent";
import { placeAnnotationBubble } from "./browser-annotation-controls";
import { X } from "./icons";

type Rect = { x: number; y: number; width: number; height: number };

export type CanvasNoteTarget = {
  /** Design node id. */
  id?: string;
  type?: string;
  /** HTML element. */
  tag?: string;
  selector?: string;
  name?: string;
};

export type CanvasNote = {
  /** Body content pixels, so a mark stays put while the panel scrolls. */
  rect: Rect;
  /** The same area in preview pixels, when there is a preview frame. */
  frameRect?: Rect;
  target?: CanvasNoteTarget;
  comment: string;
};

export const noteNumber = (index: number) =>
  index < 20 ? String.fromCharCode(0x2460 + index) : `(${index + 1})`;

const round = (rect: Rect) =>
  `${Math.round(rect.width)}×${Math.round(rect.height)} at (${Math.round(rect.x)}, ${Math.round(rect.y)})`;

/** How a mark is named to the model: the exact node or element, else the box. */
export function describeNote(note: CanvasNote) {
  const t = note.target;
  const name = t?.name ? ` "${t.name}"` : "";
  if (t?.id) return `node \`${t.id}\`${t.type ? ` (${t.type}${name})` : name}`;
  if (t?.selector) return `element \`${t.selector}\`${name}`;
  return `box ${round(note.frameRect ?? note.rect)}`;
}

const shortName = (note: CanvasNote) =>
  note.target?.name ||
  note.target?.id ||
  note.target?.selector ||
  "Selected area";

export function CanvasAnnotator({
  body,
  frame,
  notes,
  setNotes,
  capturing,
  onExit,
}: {
  body: HTMLDivElement;
  frame: HTMLIFrameElement | null;
  notes: CanvasNote[];
  setNotes: (notes: CanvasNote[]) => void;
  /** Hides the hover outline and bubble while the picture is taken. */
  capturing: boolean;
  onExit: () => void;
}) {
  const [hover, setHover] = useState<{
    rect: Rect;
    target: CanvasNoteTarget;
  }>();
  const [drag, setDrag] = useState<{ x: number; y: number; rect?: Rect }>();
  const [editing, setEditing] = useState<{ index: number; note: CanvasNote }>();
  const [position, setPosition] = useState({ left: 0, top: 0 });
  const seq = useRef(0);
  const form = useRef<HTMLFormElement>(null);
  const live = useRef({ editing, onExit });
  live.current = { editing, onExit };

  const local = (event: { clientX: number; clientY: number }) => {
    const b = body.getBoundingClientRect();
    return {
      x: event.clientX - b.left - body.clientLeft + body.scrollLeft,
      y: event.clientY - b.top - body.clientTop + body.scrollTop,
    };
  };
  // Frame origin and scale in body content pixels (the panel may be zoomed).
  const frameMap = () => {
    if (!frame?.isConnected) return undefined;
    const f = frame.getBoundingClientRect();
    const origin = local({ clientX: f.left, clientY: f.top });
    return { ...origin, scale: f.width / (frame.offsetWidth || f.width || 1) };
  };
  const toFrame = (rect: Rect) => {
    const m = frameMap();
    return m
      ? {
          x: (rect.x - m.x) / m.scale,
          y: (rect.y - m.y) / m.scale,
          width: rect.width / m.scale,
          height: rect.height / m.scale,
        }
      : undefined;
  };

  const lookup = async (point: { x: number; y: number }) => {
    const m = frameMap();
    const id = ++seq.current;
    if (!m || !frame) return setHover(undefined);
    const reply = await askCanvasFrame(
      frame,
      { op: "hit", x: (point.x - m.x) / m.scale, y: (point.y - m.y) / m.scale },
      400,
    ).catch(() => undefined);
    if (id !== seq.current) return;
    const hit = reply?.snapshot as (CanvasNoteTarget & { box: Rect }) | null;
    if (!hit) return setHover(undefined);
    const { box, ...target } = hit;
    setHover({
      target,
      rect: {
        x: m.x + box.x * m.scale,
        y: m.y + box.y * m.scale,
        width: box.width * m.scale,
        height: box.height * m.scale,
      },
    });
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      if (live.current.editing) setEditing(undefined);
      else live.current.onExit();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Place the bubble in the visible part of the panel, beside its mark.
  useLayoutEffect(() => {
    if (!editing || !form.current) return;
    const spot = placeAnnotationBubble(
      { width: body.clientWidth, height: body.clientHeight },
      {
        ...editing.note.rect,
        x: editing.note.rect.x - body.scrollLeft,
        y: editing.note.rect.y - body.scrollTop,
      },
      { width: form.current.offsetWidth, height: form.current.offsetHeight },
    );
    setPosition({
      left: spot.left + body.scrollLeft,
      top: spot.top + body.scrollTop,
    });
  }, [editing?.index, body]);

  const save = () => {
    if (!editing || !editing.note.comment.trim()) return;
    const next = notes.slice();
    next[editing.index] = {
      ...editing.note,
      comment: editing.note.comment.trim(),
    };
    setNotes(next);
    setEditing(undefined);
  };

  const box = (rect: Rect) => ({
    left: rect.x,
    top: rect.y,
    width: rect.width,
    height: rect.height,
  });

  return (
    <div
      className="gyro-canvas-annotator"
      data-capturing={capturing || undefined}
      style={{ width: body.scrollWidth, height: body.scrollHeight }}
      onPointerDown={(event) => {
        if (event.button !== 0 || editing) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        setDrag(local(event));
      }}
      onPointerMove={(event) => {
        const point = local(event);
        if (!drag) return void lookup(point);
        const rect = {
          x: Math.min(drag.x, point.x),
          y: Math.min(drag.y, point.y),
          width: Math.abs(point.x - drag.x),
          height: Math.abs(point.y - drag.y),
        };
        setDrag({
          ...drag,
          rect: rect.width > 4 || rect.height > 4 ? rect : undefined,
        });
        if (drag.rect) setHover(undefined);
      }}
      onPointerUp={() => {
        if (!drag) return;
        const rect = drag.rect;
        setDrag(undefined);
        const note: CanvasNote | undefined =
          rect && rect.width >= 8 && rect.height >= 8
            ? { rect, frameRect: toFrame(rect), comment: "" }
            : hover
              ? {
                  rect: hover.rect,
                  frameRect: toFrame(hover.rect),
                  target: hover.target,
                  comment: "",
                }
              : undefined;
        if (note) setEditing({ index: notes.length, note });
      }}
      onPointerLeave={() => !drag && setHover(undefined)}
    >
      {hover && !drag && !editing ? (
        <div className="gyro-canvas-mark is-hover" style={box(hover.rect)}>
          <span className="gyro-canvas-mark-label">
            {shortName({ ...hover, comment: "" })}
          </span>
        </div>
      ) : null}
      {drag?.rect ? (
        <div className="gyro-canvas-mark is-drawing" style={box(drag.rect)} />
      ) : null}
      {editing && editing.index === notes.length ? (
        <div
          className="gyro-canvas-mark is-pending"
          style={box(editing.note.rect)}
        />
      ) : null}
      {notes.map((note, index) => (
        <div className="gyro-canvas-mark" key={index} style={box(note.rect)}>
          <button
            aria-label={`Edit note ${index + 1}: ${note.comment}`}
            className="gyro-canvas-pin"
            onClick={() => setEditing({ index, note })}
            onPointerDown={(event) => event.stopPropagation()}
            title={note.comment}
            type="button"
          >
            {index + 1}
          </button>
        </div>
      ))}
      {editing ? (
        <form
          aria-label="Canvas note"
          className="gyro-browser-feedback-form gyro-browser-annotation-form is-bubble"
          onPointerDown={(event) => event.stopPropagation()}
          onPointerMove={(event) => event.stopPropagation()}
          onPointerUp={(event) => event.stopPropagation()}
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
          ref={form}
          style={position}
        >
          <div className="gyro-annotation-heading">
            <span className="gyro-annotation-target">
              {editing.index + 1} · {shortName(editing.note)}
            </span>
            <button
              aria-label="Close note"
              onClick={() => setEditing(undefined)}
              type="button"
            >
              <X size={14} />
            </button>
          </div>
          <textarea
            aria-label="What should change?"
            autoFocus
            maxLength={1000}
            onChange={(event) =>
              setEditing({
                ...editing,
                note: { ...editing.note, comment: event.target.value },
              })
            }
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault();
                save();
              }
            }}
            placeholder="What should change?"
            value={editing.note.comment}
          />
          <div className="gyro-annotation-footer">
            {editing.index < notes.length ? (
              <button
                onClick={() => {
                  setNotes(notes.filter((_, index) => index !== editing.index));
                  setEditing(undefined);
                }}
                type="button"
              >
                Remove
              </button>
            ) : null}
            <button disabled={!editing.note.comment.trim()} type="submit">
              {editing.index < notes.length ? "Save" : "Add note"}
            </button>
          </div>
        </form>
      ) : null}
    </div>
  );
}

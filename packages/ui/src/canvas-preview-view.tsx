import { useCallback, useEffect, useRef, useState } from "react";
import { SegmentedControl } from "./primitives/controls";
import { Button } from "./primitives/button";
import { RotateCcw } from "./icons";

// Development and Browser previews use Vite's isolated document. Packaged
// macOS uses a dedicated protocol so the app's own CSP stays unchanged.
function runtimeSource() {
  return window.location.protocol === "tauri:"
    ? "gyro-canvas://localhost/"
    : "/canvas-runtime.html";
}

/**
 * The one iframe. Content changes are patched into the running document, so a
 * revision keeps scroll, script state, and painted nodes. Only a different
 * artifact or an explicit restart remounts the frame.
 */
export function CanvasSurface({
  html,
  artifactKey,
  revision = 0,
  selectedId,
  restart = 0,
  title,
  frameRef,
  onSelectNode,
  width,
}: {
  html: string;
  artifactKey: string;
  revision?: number;
  selectedId?: string | null;
  restart?: number;
  title: string;
  frameRef?: React.Ref<HTMLIFrameElement>;
  onSelectNode?: (id: string) => void;
  width?: number | string;
}) {
  const internal = useRef<HTMLIFrameElement | null>(null);
  const ready = useRef(false);
  const lastHtml = useRef<string | null>(null);
  const latest = useRef({ html, revision });
  latest.current = { html, revision };
  const selectListener = useRef(onSelectNode);
  selectListener.current = onSelectNode;

  const setRef = useCallback(
    (node: HTMLIFrameElement | null) => {
      internal.current = node;
      if (!frameRef) return;
      if (typeof frameRef === "function") frameRef(node);
      else (frameRef as { current: HTMLIFrameElement | null }).current = node;
    },
    [frameRef],
  );

  const post = useCallback((message: Record<string, unknown>) => {
    internal.current?.contentWindow?.postMessage(message, "*");
  }, []);

  const paint = useCallback(
    (force = false) => {
      if (!ready.current) return;
      const type =
        force || lastHtml.current === null
          ? "gyro.canvas.paint"
          : "gyro.canvas.patch";
      post({
        type,
        html: latest.current.html,
        revision: latest.current.revision,
      });
      lastHtml.current = latest.current.html;
    },
    [post],
  );

  useEffect(() => {
    paint();
  }, [html, paint]);

  useEffect(() => {
    if (!ready.current) return;
    post({ type: "gyro.canvas.select", id: selectedId ?? null });
  }, [post, selectedId]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== internal.current?.contentWindow) return;
      const data = event.data as { type?: string; id?: string };
      if (
        data?.type === "gyro.canvas.selected" &&
        typeof data.id === "string"
      ) {
        selectListener.current?.(data.id);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  return (
    <iframe
      ref={setRef}
      key={`${artifactKey}:${restart}`}
      title={title + " preview"}
      src={runtimeSource()}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      style={{ width }}
      allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'"
      onLoad={() => {
        ready.current = true;
        lastHtml.current = null;
        paint(true);
        post({ type: "gyro.canvas.select", id: selectedId ?? null });
      }}
    />
  );
}

export function CanvasPreview({
  content,
  title,
  artifact = false,
  artifactKey,
  frameRef,
}: {
  content: string;
  title: string;
  artifact?: boolean;
  artifactKey?: string;
  frameRef?: React.Ref<HTMLIFrameElement>;
}) {
  const [size, setSize] = useState("responsive");
  const [restart, setRestart] = useState(0);
  return (
    <div
      className="gyro-canvas-preview"
      data-artifact-canvas={artifact || undefined}
    >
      <div className="gyro-canvas-preview-tools">
        {artifact ? (
          <SegmentedControl
            aria-label="Preview width"
            size="sm"
            value={size}
            onValueChange={setSize}
            options={[
              { value: "responsive", label: "Fit", ariaLabel: "Fit panel" },
              { value: "375", label: "375", ariaLabel: "375 pixels" },
              { value: "768", label: "768", ariaLabel: "768 pixels" },
              { value: "1280", label: "1280", ariaLabel: "1280 pixels" },
            ]}
          />
        ) : (
          <>
            <span>Interactive preview</span>
            <select
              aria-label="Preview width"
              value={size}
              onChange={(event) => setSize(event.target.value)}
            >
              <option value="responsive">Fit panel</option>
              <option value="375">Mobile · 375px</option>
              <option value="768">Tablet · 768px</option>
              <option value="1280">Desktop · 1280px</option>
            </select>
          </>
        )}
        <Button
          leading={artifact ? <RotateCcw aria-hidden="true" /> : undefined}
          onClick={() => setRestart((value) => value + 1)}
          size="sm"
          variant="outline"
        >
          Restart
        </Button>
      </div>
      <div className="gyro-canvas-preview-stage">
        <CanvasSurface
          artifactKey={artifactKey ?? title}
          html={content}
          restart={restart}
          title={title}
          frameRef={frameRef}
          width={size === "responsive" ? "100%" : Number(size)}
        />
      </div>
    </div>
  );
}

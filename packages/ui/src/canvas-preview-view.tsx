import { useMemo, useState } from "react";
import { SegmentedControl } from "./primitives/controls";
import { Button } from "./primitives/button";
import { RotateCcw } from "./icons";
import { canvasPreviewDocument } from "./canvas-preview";

export function CanvasPreview({
  content,
  title,
  artifact = false,
  frameRef,
}: {
  content: string;
  title: string;
  artifact?: boolean;
  frameRef?: React.Ref<HTMLIFrameElement>;
}) {
  const [size, setSize] = useState("responsive");
  const [restart, setRestart] = useState(0);
  const document = useMemo(() => canvasPreviewDocument(content), [content]);
  // Development and Browser previews use Vite's isolated document. Packaged
  // macOS uses a dedicated protocol so the app's own CSP stays unchanged.
  const packaged = window.location.protocol === "tauri:";
  const src = packaged ? "gyro-canvas://localhost/" : "/canvas-runtime.html";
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
        <iframe
          ref={frameRef}
          key={content + restart}
          title={title + " preview"}
          src={src}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'"
          style={{ width: size === "responsive" ? "100%" : Number(size) }}
          onLoad={(event) =>
            event.currentTarget.contentWindow?.postMessage(
              { type: "gyro.canvas.render", document },
              "*",
            )
          }
        />
      </div>
    </div>
  );
}

import { useEffect, useRef } from "react";
import type { EditorBuffer, WorkspaceScopedSettings } from "@gyro-dev/ui";

type AutoSaveSettings = Pick<
  Required<WorkspaceScopedSettings>,
  "filesAutoSave" | "filesAutoSaveDelay"
>;

export function autoSavableBuffer(buffer: EditorBuffer | undefined) {
  return Boolean(
    buffer &&
    buffer.content !== buffer.savedContent &&
    !buffer.truncated &&
    buffer.status !== "conflict" &&
    buffer.status !== "error" &&
    buffer.status !== "saving" &&
    buffer.status !== "loading",
  );
}

export function useAutoSave(options: {
  settingsForPath(path: string): AutoSaveSettings | undefined;
  buffers: Record<string, EditorBuffer>;
  activePath?: string;
  save(path: string): Promise<unknown>;
}) {
  const { settingsForPath, buffers, activePath } = options;
  const latest = useRef(options);
  latest.current = options;
  const timers = useRef(
    new Map<string, { buffer: EditorBuffer; delay: number; id: number }>(),
  );
  const previousActive = useRef(activePath);

  useEffect(() => {
    // Editing one file must leave every other file's pending deadline intact.
    for (const [path, pending] of timers.current) {
      const settings = settingsForPath(path);
      if (
        buffers[path] !== pending.buffer ||
        settings?.filesAutoSave !== "afterDelay" ||
        settings.filesAutoSaveDelay !== pending.delay
      ) {
        window.clearTimeout(pending.id);
        timers.current.delete(path);
      }
    }
    for (const [path, buffer] of Object.entries(buffers)) {
      if (timers.current.has(path) || !autoSavableBuffer(buffer)) continue;
      const settings = settingsForPath(path);
      if (settings?.filesAutoSave !== "afterDelay") continue;
      const delay = settings.filesAutoSaveDelay;
      const id = window.setTimeout(() => {
        timers.current.delete(path);
        const current = latest.current;
        const live = current.settingsForPath(path);
        if (
          current.buffers[path] === buffer &&
          live?.filesAutoSave === "afterDelay" &&
          live.filesAutoSaveDelay === delay
        )
          void current.save(path).catch(() => undefined);
      }, delay);
      timers.current.set(path, { buffer, delay, id });
    }
  }, [buffers, settingsForPath]);

  useEffect(() => {
    const previous = previousActive.current;
    previousActive.current = activePath;
    const current = latest.current;
    if (
      previous &&
      previous !== activePath &&
      autoSavableBuffer(current.buffers[previous]) &&
      current.settingsForPath(previous)?.filesAutoSave === "onFocusChange"
    )
      void current.save(previous).catch(() => undefined);
  }, [activePath]);

  useEffect(() => {
    const onBlur = () => {
      const current = latest.current;
      for (const [path, buffer] of Object.entries(current.buffers)) {
        const mode =
          autoSavableBuffer(buffer) &&
          current.settingsForPath(path)?.filesAutoSave;
        if (mode && mode !== "off")
          void current.save(path).catch(() => undefined);
      }
    };
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("blur", onBlur);
      for (const pending of timers.current.values())
        window.clearTimeout(pending.id);
      timers.current.clear();
    };
  }, []);
}

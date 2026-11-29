import { useCallback, useRef, type MutableRefObject } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  workspaceRootForPath,
  type EditorBuffer,
  type WorkbenchAction,
  type WorkspaceFileContent,
  type WorkspaceScopedSettings,
} from "@gyro-dev/ui";
import type { WorkspaceFileWriteRequest } from "../app-state";
import { isTauriRuntime } from "../tauri-runtime";
import { hasEditRecovery, writeEditRecovery } from "./edit-recovery";
import { autoSavableBuffer } from "./use-auto-save";

interface EditorSaveOptions {
  roots: readonly string[];
  buffers: MutableRefObject<Record<string, EditorBuffer>>;
  settingsForPath(path: string): WorkspaceScopedSettings | undefined;
  formatBeforeSave(path: string, root: string): Promise<void>;
  dispatch(action: WorkbenchAction): void;
  notify(
    kind: "command-failed" | "tests-passed",
    title: string,
    detail: string,
  ): void;
  appendEvent(
    kind: string,
    message: string,
    payload: Record<string, unknown>,
  ): Promise<void>;
  selectedPath: MutableRefObject<string | undefined>;
  setFileContent(content: WorkspaceFileContent): void;
}

/** Auto-save, Save All and manual saves share one disk write at a time per file. */
function enqueueEditorSave(
  pending: Map<string, Promise<boolean>>,
  path: string,
  stillDirty: () => boolean,
  write: () => Promise<boolean>,
): Promise<boolean> {
  const previous = pending.get(path);
  // Read the buffer and its base hash when the write starts. Identical requests
  // share the previous success. A failed write requires a fresh save request.
  const result = previous
    ? previous.then((saved) => saved && (!stillDirty() || write()))
    : write();
  const settled = result.finally(() => {
    if (pending.get(path) === settled) pending.delete(path);
  });
  pending.set(path, settled);
  return settled;
}

export function useEditorSave(options: EditorSaveOptions) {
  const latest = useRef(options);
  latest.current = options;
  const pending = useRef(new Map<string, Promise<boolean>>());
  return useCallback((path: string, { quiet = false } = {}) => {
    const dirty = () => {
      const buffer = latest.current.buffers.current[path];
      return !!buffer && buffer.content !== buffer.savedContent;
    };
    const canAutoSave = () => {
      const settings = latest.current.settingsForPath(path);
      return (
        settings?.filesAutoSave &&
        settings.filesAutoSave !== "off" &&
        autoSavableBuffer(latest.current.buffers.current[path])
      );
    };
    return enqueueEditorSave(pending.current, path, dirty, async () => {
      const {
        roots,
        buffers,
        formatBeforeSave,
        dispatch,
        notify,
        appendEvent,
        selectedPath,
        setFileContent,
      } = latest.current;
      const root = workspaceRootForPath(roots, path);
      const initial = buffers.current[path];
      if (!initial || !root) {
        if (!quiet)
          notify("command-failed", "Save blocked", "Open a workspace first");
        return false;
      }
      if (initial.truncated) {
        if (!quiet)
          notify(
            "command-failed",
            "Save blocked",
            "Load the complete file before saving.",
          );
        return false;
      }
      if (quiet && !canAutoSave()) return true;
      await formatBeforeSave(path, root);
      const buffer = buffers.current[path];
      if (
        !buffer ||
        buffer.truncated ||
        workspaceRootForPath(latest.current.roots, path) !== root
      )
        return false;
      if (quiet && !canAutoSave()) return true;

      const native = isTauriRuntime();
      try {
        let expectedHash = buffer.contentHash;
        if (native && !expectedHash) {
          // Older recovered drafts can have a saved base but no hash receipt.
          const disk = await invoke<WorkspaceFileContent>(
            "read_workspace_file_full",
            {
              workspacePath: root,
              path,
            },
          );
          if (
            disk.truncated ||
            !disk.contentHash ||
            disk.content !== buffer.savedContent
          )
            throw new Error(
              "The file changed on disk. Reload or preserve your draft before saving.",
            );
          expectedHash = disk.contentHash;
        }
        const saved: WorkspaceFileContent = native
          ? await invoke<WorkspaceFileContent>("write_workspace_file", {
              request: {
                workspacePath: root,
                path,
                content: buffer.content,
                expectedHash,
              } satisfies WorkspaceFileWriteRequest,
            })
          : {
              path,
              content: buffer.content,
              contentHash: buffer.contentHash,
              sizeBytes: new TextEncoder().encode(buffer.content).length,
              truncated: false,
            };
        const live = buffers.current[path];
        if (live && live.contentHash === buffer.contentHash) {
          buffers.current = {
            ...buffers.current,
            [path]: {
              ...live,
              savedContent: saved.content,
              sizeBytes: saved.sizeBytes,
              error: undefined,
              contentHash: saved.contentHash,
              status: live.content === saved.content ? "saved" : "dirty",
            },
          };
          if (hasEditRecovery()) {
            try {
              writeEditRecovery(buffers.current);
            } catch (error) {
              notify(
                "command-failed",
                "Could not update edit recovery",
                String(error),
              );
            }
          }
          dispatch({
            type: "ide-mark-buffer-saved",
            path,
            content: saved.content,
            contentHash: saved.contentHash,
            sizeBytes: saved.sizeBytes,
          });
          if (selectedPath.current === path)
            setFileContent({ ...saved, content: live.content });
        }
        if (native && !quiet) notify("tests-passed", "File saved", path);
        void appendEvent("file-write-approved", `Saved ${path}`, {
          path,
          ...(native ? { contentHash: saved.contentHash } : { preview: true }),
        });
        return true;
      } catch (error) {
        const detail = String(error);
        if (buffers.current[path]?.contentHash === buffer.contentHash)
          dispatch({ type: "ide-mark-buffer-error", path, error: detail });
        notify("command-failed", "Save failed", detail);
        void appendEvent("file-write-rejected", `Save rejected for ${path}`, {
          path,
          error: detail,
        });
        return false;
      }
    });
  }, []);
}

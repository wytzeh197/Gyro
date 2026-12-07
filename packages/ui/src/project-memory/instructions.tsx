import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "../primitives/button";
import { FolderOpen, FolderSearch, Trash2 } from "../icons";
import type { ProjectInstructions, ProjectMemoryRuntime } from "./types";

/** Edit or delete the project's AGENTS.md, the instructions every agent reads. */
export function ProjectInstructionsEditor({
  runtime,
  rootId,
  run,
  saving,
}: {
  runtime: ProjectMemoryRuntime;
  rootId: string;
  run: (action: () => Promise<unknown>, message: string) => Promise<void>;
  saving: boolean;
}) {
  const [doc, setDoc] = useState<ProjectInstructions>();
  // undefined until the person types, so a reload never clobbers their draft.
  const [draft, setDraft] = useState<string>();
  const [deleting, setDeleting] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [found, setFound] = useState<{ path: string; bytes: number }[]>();
  const [loaded, setLoaded] = useState("");
  const [importError, setImportError] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  // Loading only fills the draft; nothing is written until Save.
  const fillDraft = (text: string, from: string) => {
    setDraft(text);
    setLoaded(`Loaded ${from}. Review it, then save.`);
    setImportError("");
  };
  const load = useCallback(async () => {
    try {
      setDoc(await runtime.instructions(rootId));
      setLoadError("");
    } catch (reason) {
      setLoadError(String(reason));
    }
  }, [runtime, rootId]);
  useEffect(() => {
    setDraft(undefined);
    setFound(undefined);
    setLoaded("");
    void load();
    return runtime.subscribe(() => void load());
  }, [runtime, load]);
  if (loadError)
    return (
      <div className="gyro-memory-error" role="alert">
        <p>{loadError}</p>
        <Button variant="outline" onClick={() => void load()}>
          Reload AGENTS.md
        </Button>
      </div>
    );
  if (!doc) return <p className="gyro-memory-hint">Loading AGENTS.md…</p>;
  const value = draft ?? doc.content;
  const changed = draft !== undefined && draft !== doc.content;
  const act = (action: () => Promise<unknown>, message: string) =>
    run(async () => {
      await action();
      setDraft(undefined);
      setDeleting(false);
      await load();
    }, message);
  return (
    <div className="gyro-memory-editor">
      <label>
        AGENTS.md
        <textarea
          value={value}
          rows={14}
          placeholder="Instructions every agent reads in this project, such as how to build, test and style code."
          onChange={(event) => setDraft(event.target.value)}
        />
      </label>
      <p className="gyro-memory-hint">
        {doc.exists
          ? "Claude Code and Codex read this file when they work in this project. Gyro's own API models read it only when you turn that on in Project memory settings."
          : "This project has no AGENTS.md yet. Saving creates it."}
      </p>
      <div className="gyro-memory-actions">
        <input
          ref={fileInput}
          hidden
          aria-label="Import instructions file"
          type="file"
          accept=".md,.mdc,.txt,text/markdown,text/plain"
          onChange={async (event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (!file) return;
            try {
              if (file.size > 2 * 1024 * 1024)
                throw new Error("Instruction files must be smaller than 2 MB.");
              fillDraft(await file.text(), file.name);
            } catch (reason) {
              setImportError(String(reason));
            }
          }}
        />
        <Button
          variant="outline"
          leading={<FolderOpen size={14} aria-hidden="true" />}
          onClick={() => fileInput.current?.click()}
        >
          Import file…
        </Button>
        <Button
          variant="outline"
          leading={<FolderSearch size={14} aria-hidden="true" />}
          onClick={() =>
            void runtime
              .scanInstructions(rootId)
              .then(setFound, (reason) => setImportError(String(reason)))
          }
        >
          Scan project
        </Button>
      </div>
      {found ? (
        found.length ? (
          <ul className="gyro-memory-found" aria-label="Instruction files found">
            {found.map((file) => (
              <li key={file.path}>
                <span>{file.path}</span>
                <Button
                  variant="outline"
                  onClick={() =>
                    void runtime
                      .instructionSource(rootId, file.path)
                      .then(
                        (source) => fillDraft(source.content, source.path),
                        (reason) => setImportError(String(reason)),
                      )
                  }
                >
                  Load into editor
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="gyro-memory-hint">
            No other agent instruction files found in this project.
          </p>
        )
      ) : null}
      {importError ? (
        <p className="gyro-memory-hint" role="alert">
          {importError}
        </p>
      ) : null}
      <p className="gyro-memory-hint" role="status" aria-live="polite">
        {changed ? loaded : ""}
      </p>
      <div className="gyro-memory-actions">
        <Button
          disabled={saving || !changed}
          onClick={() =>
            void act(
              () => runtime.saveInstructions(rootId, doc.hash, value),
              "AGENTS.md saved",
            )
          }
        >
          {doc.exists ? "Save AGENTS.md" : "Create AGENTS.md"}
        </Button>
        {changed ? (
          <Button variant="outline" onClick={() => setDraft(undefined)}>
            Discard changes
          </Button>
        ) : null}
        {doc.exists ? (
          <Button
            variant="outline"
            leading={<Trash2 size={14} aria-hidden="true" />}
            disabled={saving}
            onClick={() => setDeleting(true)}
          >
            Delete AGENTS.md
          </Button>
        ) : null}
      </div>
      {deleting && doc.hash ? (
        <div
          className="gyro-memory-confirm"
          role="group"
          aria-label="Delete AGENTS.md confirmation"
        >
          <p>
            Move AGENTS.md to the Trash? Agents stop reading it from the next
            chat. You can restore it from the Trash.
          </p>
          <div className="gyro-memory-actions">
            <Button
              variant="destructive"
              disabled={saving}
              onClick={() =>
                void act(
                  () => runtime.deleteInstructions(rootId, doc.hash!),
                  "AGENTS.md moved to the Trash",
                )
              }
            >
              Move to Trash
            </Button>
            <Button variant="outline" onClick={() => setDeleting(false)}>
              Keep AGENTS.md
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

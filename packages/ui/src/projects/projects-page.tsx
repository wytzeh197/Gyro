import { useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { confirmAction } from "../confirm-action";
import {
  ArrowLeft,
  ChevronRight,
  FileText,
  Image as ImageIcon,
  Layers,
  MoreHorizontal,
  Plus,
  X,
} from "../icons";
import { Button, Empty, Menu, Textarea } from "../primitives";
import { askTextValue } from "../text-prompt";
import { Folder } from "../workspace-folder-icons";
import {
  MAX_PROJECT_FILES,
  MAX_PROJECT_FOLDERS,
  MAX_PROJECT_INSTRUCTIONS_LENGTH,
  MAX_PROJECT_NAME_LENGTH,
  PROJECT_COLORS,
  defaultProjectColor,
  projectColorVar,
  projectFileKind,
  projectFileName,
  projectFolderForPath,
  projectPath,
  projectSessions,
  type GyroProject,
} from "./model";
import "./projects.css";

type ProjectSession = {
  id: string;
  title: string;
  workspacePath: string;
  updatedAt: string;
  workspaceIdentity?: { roots: Array<{ path: string }> };
};

export type ProjectsPageProps = {
  projects: GyroProject[];
  /** Folders already in the sidebar, offered when linking folders. */
  folders: Array<{ path: string; label: string }>;
  sessions: ProjectSession[];
  onSaveProject: (project: GyroProject) => void;
  onDeleteProject: (id: string) => void;
  pickFolders: () => Promise<string[]>;
  pickFiles: () => Promise<string[]>;
  onOpenSession: (sessionId: string) => void;
  /** The new-chat composer for this project's draft. */
  composer: (project: GyroProject) => ReactNode;
};

const RECENT_LIMIT = 12;

function shortDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function folderLabel(path: string) {
  return projectFileName(path);
}

function plural(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** Only the counts that say something: "0 files" is noise on a card. */
function cardCounts(chats: number, files: number) {
  const parts = [chats && plural(chats, "chat"), files && plural(files, "file")];
  return parts.filter(Boolean).join(" · ") || "No chats yet";
}

/** Every project surface reads its color from this one variable. */
function colorStyle(project: GyroProject) {
  return {
    "--gyro-project-color": projectColorVar(project.color),
  } as CSSProperties;
}

const FOLDER_CHIP_LIMIT = 3;

function FolderChips({ folders }: { folders: string[] }) {
  if (folders.length === 0)
    return <span className="gyro-project-chip is-empty">No folders yet</span>;
  return (
    <>
      {folders.slice(0, FOLDER_CHIP_LIMIT).map((folder) => (
        <span className="gyro-project-chip" key={folder} title={folder}>
          <Folder aria-hidden="true" size={12} />
          <span>{folderLabel(folder)}</span>
        </span>
      ))}
      {folders.length > FOLDER_CHIP_LIMIT ? (
        <span className="gyro-project-chip">
          +{folders.length - FOLDER_CHIP_LIMIT}
        </span>
      ) : null}
    </>
  );
}

export function ProjectsPage({
  projects,
  folders,
  sessions,
  onSaveProject,
  onDeleteProject,
  pickFolders,
  pickFiles,
  onOpenSession,
  composer,
}: ProjectsPageProps) {
  const [selectedId, setSelectedId] = useState<string>();
  const selected = projects.find((project) => project.id === selectedId);

  const createProject = async () => {
    const name = await askTextValue({
      title: "New project",
      message: "Group folders, instructions and files under one name.",
      confirmLabel: "Create",
      validate: (value) =>
        value.length > MAX_PROJECT_NAME_LENGTH
          ? `Use ${MAX_PROJECT_NAME_LENGTH} characters or fewer`
          : null,
    });
    if (!name) return;
    const now = new Date().toISOString();
    const id =
      globalThis.crypto?.randomUUID?.() ??
      `project-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const project: GyroProject = {
      id,
      name,
      instructions: "",
      color: defaultProjectColor(id),
      folders: [],
      files: [],
      sessionIds: [],
      createdAt: now,
      updatedAt: now,
    };
    onSaveProject(project);
    setSelectedId(project.id);
  };

  return (
    <div className="gyro-projects-page">
      {selected ? (
        <ProjectDetail
          key={selected.id}
          project={selected}
          folders={folders}
          sessions={sessions}
          onBack={() => setSelectedId(undefined)}
          onSave={(next) =>
            onSaveProject({ ...next, updatedAt: new Date().toISOString() })
          }
          onDelete={async () => {
            const confirmed = await confirmAction(
              `Delete the project "${selected.name}"? Its folders, files and chats stay where they are.`,
            );
            if (!confirmed) return;
            onDeleteProject(selected.id);
            setSelectedId(undefined);
          }}
          pickFolders={pickFolders}
          pickFiles={pickFiles}
          onOpenSession={onOpenSession}
          composer={composer}
        />
      ) : (
        <div className="gyro-projects-scroll">
          <div className="gyro-projects-column">
            <header className="gyro-projects-hero">
              <div>
                <h1 className="gyro-projects-hero-title">Projects</h1>
                {projects.length ? (
                  <p className="gyro-projects-hero-sub">
                    Folders, instructions and files that every chat in a
                    project shares.
                  </p>
                ) : null}
              </div>
              {projects.length ? (
                <Button
                  leading={<Plus aria-hidden="true" />}
                  onClick={() => void createProject()}
                  size="sm"
                  variant="outline"
                >
                  New project
                </Button>
              ) : null}
            </header>
            {projects.length === 0 ? (
              <Empty
                actions={
                  <Button
                    leading={<Plus aria-hidden="true" />}
                    onClick={() => void createProject()}
                    size="sm"
                  >
                    New project
                  </Button>
                }
                description="A project groups several folders with shared instructions and files, so every chat in it can work across all of them."
                icon={<Layers size={20} />}
                title="No projects yet"
              />
            ) : (
              <ul className="gyro-projects-grid">
                {[...projects]
                  .sort(
                    (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
                  )
                  .map((project) => {
                    const chats = projectSessions(project, sessions).length;
                    return (
                      <li key={project.id}>
                        <button
                          className="gyro-project-card"
                          onClick={() => setSelectedId(project.id)}
                          style={colorStyle(project)}
                          type="button"
                        >
                          <span className="gyro-project-card-head">
                            <span
                              className="gyro-project-mark"
                              aria-hidden="true"
                            >
                              <Layers size={15} />
                            </span>
                            <span className="gyro-project-card-name">
                              {project.name}
                            </span>
                          </span>
                          {project.instructions ? (
                            <span className="gyro-project-card-desc">
                              {project.instructions}
                            </span>
                          ) : null}
                          <span className="gyro-project-card-chips">
                            <FolderChips folders={project.folders} />
                          </span>
                          <span className="gyro-project-card-meta">
                            <span>{cardCounts(chats, project.files.length)}</span>
                            <time dateTime={project.updatedAt}>
                              {shortDate(project.updatedAt)}
                            </time>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                <li>
                  <button
                    className="gyro-project-card is-new"
                    onClick={() => void createProject()}
                    type="button"
                  >
                    <Plus aria-hidden="true" size={16} />
                    <span>New project</span>
                  </button>
                </li>
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function ProjectDetail({
  project,
  folders,
  sessions,
  onBack,
  onSave,
  onDelete,
  pickFolders,
  pickFiles,
  onOpenSession,
  composer,
}: {
  project: GyroProject;
  folders: ProjectsPageProps["folders"];
  sessions: ProjectSession[];
  onBack: () => void;
  onSave: (project: GyroProject) => void;
  onDelete: () => void;
  pickFolders: () => Promise<string[]>;
  pickFiles: () => Promise<string[]>;
  onOpenSession: (sessionId: string) => void;
  composer: ProjectsPageProps["composer"];
}) {
  const [editingInstructions, setEditingInstructions] = useState(false);
  const [instructionsDraft, setInstructionsDraft] = useState(
    project.instructions,
  );
  const [notice, setNotice] = useState<string>();
  const recents = useMemo(
    () => projectSessions(project, sessions).slice(0, RECENT_LIMIT),
    [project, sessions],
  );
  const unlinkedFolders = folders.filter(
    (folder) => !project.folders.includes(projectPath(folder.path)),
  );

  const addFolders = (paths: string[]) => {
    const next = [
      ...new Set([...project.folders, ...paths.map(projectPath)]),
    ].filter(Boolean);
    if (next.length > MAX_PROJECT_FOLDERS)
      setNotice(`A project can hold up to ${MAX_PROJECT_FOLDERS} folders.`);
    else setNotice(undefined);
    onSave({ ...project, folders: next.slice(0, MAX_PROJECT_FOLDERS) });
  };

  const addFiles = async () => {
    const paths = await pickFiles();
    if (!paths.length) return;
    const known = new Set(project.files.map((file) => file.path));
    const now = new Date().toISOString();
    const outside: string[] = [];
    const added = paths.flatMap((path) => {
      if (known.has(path)) return [];
      const kind = projectFileKind(path);
      // Only images are copied into a chat; other files are shared by path,
      // so they must sit inside one of the project's folders.
      if (kind === "file" && !projectFolderForPath(project, path)) {
        outside.push(projectFileName(path));
        return [];
      }
      known.add(path);
      return [{ path, name: projectFileName(path), kind, addedAt: now }];
    });
    const files = [...project.files, ...added];
    const messages = [];
    if (outside.length)
      messages.push(
        `${outside.join(", ")}: add a folder that contains ${outside.length === 1 ? "this file" : "these files"} first. Images can come from anywhere.`,
      );
    if (files.length > MAX_PROJECT_FILES)
      messages.push(`A project can hold up to ${MAX_PROJECT_FILES} files.`);
    setNotice(messages.join(" ") || undefined);
    if (added.length)
      onSave({ ...project, files: files.slice(0, MAX_PROJECT_FILES) });
  };

  const rename = async () => {
    const name = await askTextValue({
      title: "Rename project",
      initialValue: project.name,
      confirmLabel: "Rename",
      validate: (value) =>
        value.length > MAX_PROJECT_NAME_LENGTH
          ? `Use ${MAX_PROJECT_NAME_LENGTH} characters or fewer`
          : null,
    });
    if (name && name !== project.name) onSave({ ...project, name });
  };

  return (
    <div className="gyro-project-view" style={colorStyle(project)}>
      <header className="gyro-projects-bar">
        <Button
          leading={<ArrowLeft aria-hidden="true" />}
          onClick={onBack}
          size="sm"
          variant="ghost"
        >
          Projects
        </Button>
        <ChevronRight
          aria-hidden="true"
          className="gyro-projects-sep"
          size={14}
        />
        <span className="gyro-projects-crumb">
          <span className="gyro-project-dot" aria-hidden="true" />
          <span>{project.name}</span>
        </span>
        <Menu.Root>
          <Menu.Trigger
            aria-label="Project actions"
            className="gyro-projects-more"
          >
            <MoreHorizontal aria-hidden="true" size={16} />
          </Menu.Trigger>
          <Menu.Content aria-label="Project actions">
            <Menu.Item onClick={() => void rename()}>Rename project</Menu.Item>
            <Menu.Separator />
            <Menu.Item onClick={onDelete} tone="danger">
              Delete project
            </Menu.Item>
          </Menu.Content>
        </Menu.Root>
      </header>
      <div className="gyro-projects-scroll">
        <div className="gyro-project-detail">
          <section className="gyro-project-main">
            <header className="gyro-project-header">
              <span className="gyro-project-mark is-large" aria-hidden="true">
                <Layers size={20} />
              </span>
              <div>
                <h1>
                  <button
                    className="gyro-project-title"
                    onClick={() => void rename()}
                    title="Rename project"
                    type="button"
                  >
                    {project.name}
                  </button>
                </h1>
                <p>
                  {plural(project.folders.length, "folder")} ·{" "}
                  {plural(project.files.length, "file")} ·{" "}
                  {plural(projectSessions(project, sessions).length, "chat")}
                </p>
              </div>
            </header>
            <div className="gyro-project-composer">{composer(project)}</div>

            <h2 className="gyro-project-subtitle">Recent chats</h2>
            {recents.length === 0 ? (
              <p className="gyro-project-muted">
                Chats you start here show up here and in the sidebar.
              </p>
            ) : (
              <ul className="gyro-project-recents">
                {recents.map((session) => (
                  <li key={session.id}>
                    <button
                      onClick={() => onOpenSession(session.id)}
                      type="button"
                    >
                      <span>{session.title || "Untitled chat"}</span>
                      <time dateTime={session.updatedAt}>
                        {shortDate(session.updatedAt)}
                      </time>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <aside className="gyro-project-side" aria-label="Project settings">
            <section className="gyro-project-panel">
              <header>
                <h2>Instructions</h2>
                {editingInstructions ? null : (
                  <button
                    onClick={() => {
                      setInstructionsDraft(project.instructions);
                      setEditingInstructions(true);
                    }}
                    type="button"
                  >
                    {project.instructions ? "Edit" : "Add"}
                  </button>
                )}
              </header>
              {editingInstructions ? (
                <form
                  className="gyro-project-instructions-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    onSave({
                      ...project,
                      instructions: instructionsDraft.trim(),
                    });
                    setEditingInstructions(false);
                  }}
                >
                  <Textarea
                    aria-label="Project instructions"
                    autoFocus
                    maxLength={MAX_PROJECT_INSTRUCTIONS_LENGTH}
                    onChange={(event) =>
                      setInstructionsDraft(event.target.value)
                    }
                    placeholder="How should Gyro work in this project?"
                    rows={6}
                    value={instructionsDraft}
                  />
                  <div>
                    <Button
                      onClick={() => setEditingInstructions(false)}
                      size="sm"
                      type="button"
                      variant="ghost"
                    >
                      Cancel
                    </Button>
                    <Button size="sm" type="submit">
                      Save
                    </Button>
                  </div>
                </form>
              ) : project.instructions ? (
                <p className="gyro-project-instructions">
                  {project.instructions}
                </p>
              ) : (
                <p className="gyro-project-muted">
                  Shared with every new chat in this project.
                </p>
              )}
            </section>

            <section className="gyro-project-panel">
              <header>
                <h2>Folders</h2>
                <Menu.Root>
                  <Menu.Trigger
                    disabled={project.folders.length >= MAX_PROJECT_FOLDERS}
                  >
                    Add
                  </Menu.Trigger>
                  <Menu.Content aria-label="Add a folder">
                    {unlinkedFolders.map((folder) => (
                      <Menu.Item
                        icon={<Folder aria-hidden="true" size={14} />}
                        key={folder.path}
                        onClick={() => addFolders([folder.path])}
                      >
                        {folder.label}
                      </Menu.Item>
                    ))}
                    {unlinkedFolders.length ? <Menu.Separator /> : null}
                    <Menu.Item
                      onClick={() => {
                        void pickFolders().then((paths) => {
                          if (paths.length) addFolders(paths);
                        });
                      }}
                    >
                      Choose folder…
                    </Menu.Item>
                  </Menu.Content>
                </Menu.Root>
              </header>
              {project.folders.length === 0 ? (
                <p className="gyro-project-muted">
                  Link the folders this project works in.
                </p>
              ) : (
                <ul className="gyro-project-items">
                  {project.folders.map((folder) => (
                    <li key={folder} title={folder}>
                      <Folder aria-hidden="true" size={14} />
                      <span>{folderLabel(folder)}</span>
                      <button
                        aria-label={`Remove ${folderLabel(folder)} from ${project.name}`}
                        onClick={() =>
                          onSave({
                            ...project,
                            folders: project.folders.filter(
                              (item) => item !== folder,
                            ),
                          })
                        }
                        type="button"
                      >
                        <X size={13} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="gyro-project-panel">
              <header>
                <h2>Files</h2>
                <button
                  disabled={project.files.length >= MAX_PROJECT_FILES}
                  onClick={() => void addFiles()}
                  type="button"
                >
                  Add
                </button>
              </header>
              {project.files.length === 0 ? (
                <p className="gyro-project-muted">
                  Images and reference files attached to every new chat.
                </p>
              ) : (
                <ul className="gyro-project-items">
                  {project.files.map((file) => (
                    <li key={file.path} title={file.path}>
                      {file.kind === "image" ? (
                        <ImageIcon aria-hidden="true" size={14} />
                      ) : (
                        <FileText aria-hidden="true" size={14} />
                      )}
                      <span>{file.name}</span>
                      <button
                        aria-label={`Remove ${file.name} from ${project.name}`}
                        onClick={() =>
                          onSave({
                            ...project,
                            files: project.files.filter(
                              (item) => item.path !== file.path,
                            ),
                          })
                        }
                        type="button"
                      >
                        <X size={13} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <section className="gyro-project-panel">
              <header>
                <h2 id={`project-color-${project.id}`}>Color</h2>
              </header>
              <div
                aria-labelledby={`project-color-${project.id}`}
                className="gyro-project-swatches"
                role="radiogroup"
              >
                {PROJECT_COLORS.map((color) => (
                  <button
                    aria-checked={project.color === color}
                    aria-label={color}
                    className="gyro-project-swatch"
                    key={color}
                    onClick={() => onSave({ ...project, color })}
                    role="radio"
                    style={
                      {
                        "--gyro-project-color": projectColorVar(color),
                      } as CSSProperties
                    }
                    title={color[0]!.toUpperCase() + color.slice(1)}
                    type="button"
                  />
                ))}
              </div>
            </section>

            {notice ? (
              <p className="gyro-project-notice" role="status">
                {notice}
              </p>
            ) : null}
          </aside>
        </div>
      </div>
    </div>
  );
}

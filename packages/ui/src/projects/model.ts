/**
 * Projects group several sidebar folders with shared instructions and
 * context files. A project only references files; nothing is copied.
 */

export type GyroProjectFile = {
  path: string;
  name: string;
  kind: "image" | "file";
  addedAt: string;
};

export type GyroProject = {
  id: string;
  name: string;
  instructions: string;
  /** One of PROJECT_COLORS; shown as the project's mark in the sidebar. */
  color: GyroProjectColor;
  folders: string[];
  files: GyroProjectFile[];
  /** Chats started from this project; they get every project folder. */
  sessionIds: string[];
  createdAt: string;
  updatedAt: string;
};

/** Each name maps to a --gyro-project-<name> token, themed for light and dark. */
export const PROJECT_COLORS = [
  "gray",
  "red",
  "orange",
  "yellow",
  "mint",
  "teal",
  "blue",
  "purple",
] as const;
export type GyroProjectColor = (typeof PROJECT_COLORS)[number];

export function projectColorVar(color: GyroProjectColor): string {
  return `var(--gyro-project-${color})`;
}

/** A stable color for a new or older project, so neighbours differ. */
export function defaultProjectColor(id: string): GyroProjectColor {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return PROJECT_COLORS[1 + (hash % (PROJECT_COLORS.length - 1))] ?? "blue";
}

export const MAX_PROJECTS = 100;
export const MAX_PROJECT_FOLDERS = 20;
export const MAX_PROJECT_FILES = 50;
const MAX_PROJECT_SESSIONS = 1000;
export const MAX_PROJECT_NAME_LENGTH = 120;
/** Instructions travel as a text attachment, which allows up to 128 KB. */
export const MAX_PROJECT_INSTRUCTIONS_LENGTH = 20_000;
const MAX_PATH_LENGTH = 4096;

export function projectPath(path: string) {
  return path.trim().replaceAll("\\", "/").replace(/\/+$/, "");
}

export function projectFileKind(path: string): GyroProjectFile["kind"] {
  return /\.(?:png|jpe?g|webp)$/i.test(path.trim()) ? "image" : "file";
}

export function projectFileName(path: string) {
  const parts = projectPath(path).split("/").filter(Boolean);
  return parts[parts.length - 1] || path;
}

/** The draft key of a new chat typed for this project. */
export function projectDraftKey(projectId: string) {
  return `new:project:${projectId}`;
}

export function projectIdFromDraftKey(draftKey: string | undefined) {
  return draftKey?.startsWith("new:project:")
    ? draftKey.slice("new:project:".length)
    : undefined;
}

export function projectForSession(
  projects: readonly GyroProject[] | undefined,
  sessionId: string | undefined,
) {
  return sessionId
    ? projects?.find((project) => project.sessionIds.includes(sessionId))
    : undefined;
}

/**
 * The project a chat belongs to: the session's own project, or the project
 * whose new-chat draft is open. A folder draft belongs to no project, so a
 * new chat started there stays a folder chat.
 */
export function projectForChat(
  projects: readonly GyroProject[] | undefined,
  sessionId: string | undefined,
  draftKey: string | undefined,
) {
  const sessionProject = projectForSession(projects, sessionId);
  if (sessionProject) return sessionProject;
  const draftProjectId = projectIdFromDraftKey(draftKey);
  return draftProjectId
    ? projects?.find((project) => project.id === draftProjectId)
    : undefined;
}

/** A project chat's roots: its own folder first, then the other project folders. */
export function projectSessionRoots(project: GyroProject, primary: string) {
  const first = projectPath(primary);
  return [first, ...project.folders.filter((folder) => folder !== first)];
}

/** True when `path` is `folder` or sits inside it. */
export function isPathInFolder(path: string, folder: string) {
  const child = projectPath(path);
  const parent = projectPath(folder);
  return (
    parent.length > 0 && (child === parent || child.startsWith(`${parent}/`))
  );
}

/** The project folder that holds `path`, if any. */
export function projectFolderForPath(project: GyroProject, path: string) {
  return project.folders.find((folder) => isPathInFolder(path, folder));
}

/**
 * The project a chat started from `sourceSessionId` belongs to: the project
 * listing the source chat, or the project whose folder holds the new chat.
 * Chats started outside a project's own new-chat flow still land where the
 * user looks for them instead of only under a folder group.
 */
export function projectForStartedSession(
  projects: readonly GyroProject[] | undefined,
  sourceSessionId: string | undefined,
  workspacePath: string,
) {
  const list = projects ?? [];
  return (
    projectForSession(list, sourceSessionId) ??
    list.find((project) => projectFolderForPath(project, workspacePath))
  );
}

function validPath(value: unknown): value is string {
  return (
    typeof value === "string" &&
    projectPath(value).length > 0 &&
    value.length <= MAX_PATH_LENGTH
  );
}

function validTime(value: unknown, fallback: string) {
  return typeof value === "string" && !Number.isNaN(Date.parse(value))
    ? value
    : fallback;
}

/** Read stored projects defensively: drop broken entries and clamp sizes. */
export function normalizeProjects(value: unknown): GyroProject[] {
  if (!Array.isArray(value)) return [];
  const seenIds = new Set<string>();
  const projects: GyroProject[] = [];
  for (const raw of value) {
    if (projects.length >= MAX_PROJECTS) break;
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    if (typeof item.id !== "string" || !item.id || item.id.length > 100)
      continue;
    if (seenIds.has(item.id)) continue;
    const name =
      typeof item.name === "string"
        ? item.name.trim().slice(0, MAX_PROJECT_NAME_LENGTH)
        : "";
    if (!name) continue;
    seenIds.add(item.id);
    const now = new Date(0).toISOString();
    const createdAt = validTime(item.createdAt, now);
    const folders = [
      ...new Set(
        (Array.isArray(item.folders) ? item.folders : [])
          .filter(validPath)
          .map(projectPath),
      ),
    ].slice(0, MAX_PROJECT_FOLDERS);
    const seenFiles = new Set<string>();
    const files = (Array.isArray(item.files) ? item.files : [])
      .flatMap((file): GyroProjectFile[] => {
        if (!file || typeof file !== "object") return [];
        const entry = file as Record<string, unknown>;
        if (!validPath(entry.path)) return [];
        const path = entry.path.trim();
        if (seenFiles.has(path)) return [];
        seenFiles.add(path);
        return [
          {
            path,
            name:
              typeof entry.name === "string" && entry.name.trim()
                ? entry.name.trim().slice(0, 255)
                : projectFileName(path),
            kind: projectFileKind(path),
            addedAt: validTime(entry.addedAt, createdAt),
          },
        ];
      })
      .slice(0, MAX_PROJECT_FILES);
    projects.push({
      id: item.id,
      name,
      instructions:
        typeof item.instructions === "string"
          ? item.instructions.slice(0, MAX_PROJECT_INSTRUCTIONS_LENGTH)
          : "",
      color: (PROJECT_COLORS as readonly unknown[]).includes(item.color)
        ? (item.color as GyroProjectColor)
        : defaultProjectColor(item.id),
      folders,
      files,
      sessionIds: [
        ...new Set(
          (Array.isArray(item.sessionIds) ? item.sessionIds : []).filter(
            (id): id is string =>
              typeof id === "string" && id.length > 0 && id.length <= 100,
          ),
        ),
      ].slice(-MAX_PROJECT_SESSIONS),
      createdAt,
      updatedAt: validTime(item.updatedAt, createdAt),
    });
  }
  return projects;
}

/** Chats started from the project, newest first. */
export function projectSessions<T extends { id: string; updatedAt: string }>(
  project: GyroProject,
  sessions: readonly T[],
): T[] {
  const ids = new Set(project.sessionIds);
  return sessions
    .filter((session) => ids.has(session.id))
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

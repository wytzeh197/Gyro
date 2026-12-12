import assert from "node:assert/strict";
import {
  MAX_PROJECT_FOLDERS,
  PROJECT_COLORS,
  defaultProjectColor,
  isPathInFolder,
  normalizeProjects,
  projectDraftKey,
  projectForChat,
  projectFolderForPath,
  projectForSession,
  projectForStartedSession,
  projectIdFromDraftKey,
  projectSessionRoots,
  projectSessions,
} from "../packages/ui/src/projects/model.ts";

assert.equal(isPathInFolder("/a/b/c.png", "/a/b"), true);
assert.equal(isPathInFolder("/a/b", "/a/b/"), true);
assert.equal(isPathInFolder("/a/bc/d", "/a/b"), false, "sibling prefix is not inside");
assert.equal(isPathInFolder("/a/b", ""), false);

const projects = normalizeProjects([
  null,
  { id: "", name: "No id" },
  { id: "x", name: "   " },
  {
    id: "p1",
    name: "  Gyro  ",
    instructions: 42,
    folders: ["/repo/app/", "/repo/app", "", 7, ...Array.from({ length: 30 }, (_, i) => `/f${i}`)],
    files: [
      { path: "/repo/app/shot.PNG", name: "" },
      { path: "/repo/app/shot.PNG", name: "dupe" },
      { path: "/repo/app/notes.md", kind: "image", addedAt: "nope" },
      "bad",
    ],
    sessionIds: ["s1", "s1", "", 9, "x".repeat(101), "s2"],
    createdAt: "2026-12-01T00:00:00.000Z",
  },
  { id: "p1", name: "Duplicate id" },
]);
assert.equal(projects.length, 1);
const [project] = projects;
assert.equal(project.name, "Gyro");
assert.equal(project.instructions, "");
assert.equal(project.folders[0], "/repo/app");
assert.equal(project.folders.length, MAX_PROJECT_FOLDERS);
assert.deepEqual(
  project.files.map((file) => [file.name, file.kind, file.addedAt]),
  [
    ["shot.PNG", "image", "2026-12-01T00:00:00.000Z"],
    ["notes.md", "file", "2026-12-01T00:00:00.000Z"],
  ],
  "kinds come from the extension, not stored data",
);
assert.equal(project.updatedAt, project.createdAt);
assert.equal(projectFolderForPath(project, "/repo/app/src/x.ts"), "/repo/app");
assert.equal(projectFolderForPath(project, "/elsewhere/x.ts"), undefined);
assert.deepEqual(normalizeProjects("nope"), []);
assert.equal(project.color, defaultProjectColor("p1"), "missing color falls back to a stable default");
assert.notEqual(defaultProjectColor("p1"), "gray", "defaults are never gray");
assert.equal(normalizeProjects([{ id: "c", name: "C", color: "blue" }])[0].color, "blue");
assert.ok(PROJECT_COLORS.includes(normalizeProjects([{ id: "c", name: "C", color: "#f00" }])[0].color));

assert.deepEqual(project.sessionIds, ["s1", "s2"], "linked chats are deduped and validated");
assert.equal(projectForSession(projects, "s2")?.id, "p1");
assert.equal(projectForSession(projects, "nope"), undefined);
assert.equal(projectForSession(projects, undefined), undefined);

assert.equal(projectIdFromDraftKey(projectDraftKey("p1")), "p1");
assert.equal(projectIdFromDraftKey("new:/repo/app"), undefined);
assert.equal(projectIdFromDraftKey(undefined), undefined);

assert.equal(
  projectForChat(projects, "s2", undefined)?.id,
  "p1",
  "a chat linked to a project keeps it",
);
assert.equal(
  projectForChat(projects, undefined, projectDraftKey("p1"))?.id,
  "p1",
  "a new chat typed for a project belongs to it",
);
assert.equal(
  projectForChat(projects, undefined, "new:/repo/app"),
  undefined,
  "a folder draft stays a folder chat",
);
assert.equal(
  projectForChat(projects, "s2", projectDraftKey("p1"))?.id,
  "p1",
  "the open chat's project wins over a neighbouring draft",
);
assert.equal(
  projectForChat(undefined, undefined, projectDraftKey("p1")),
  undefined,
  "a removed project resolves to nothing",
);

assert.equal(
  projectForStartedSession(projects, "s2", "/elsewhere/x"),
  project,
  "a chat started from a project chat joins that project",
);
assert.equal(
  projectForStartedSession(projects, "nope", "/repo/app/src/y.ts")?.id,
  "p1",
  "a chat started from a folder chat joins the project holding that folder",
);
assert.equal(
  projectForStartedSession(projects, undefined, "/elsewhere/x"),
  undefined,
  "a chat outside every project folder stays unlinked",
);
assert.equal(projectForStartedSession(undefined, "s2", "/repo/app"), undefined);

const two = { ...project, folders: ["/repo/app", "/repo/site"] };
assert.deepEqual(projectSessionRoots(two, "/repo/app/"), ["/repo/app", "/repo/site"]);
assert.deepEqual(
  projectSessionRoots(two, "/repo/site"),
  ["/repo/site", "/repo/app"],
  "the chat's own folder stays first, no duplicates",
);

const sessions = projectSessions(project, [
  { id: "old", workspacePath: "/repo/app", updatedAt: "2026-12-01T00:00:00Z" },
  { id: "s1", workspacePath: "/other", updatedAt: "2026-12-04T00:00:00Z" },
  { id: "s2", workspacePath: "/repo/app", updatedAt: "2026-12-05T00:00:00Z" },
]);
assert.deepEqual(sessions.map((s) => s.id), ["s2", "s1"], "only linked chats, newest first");

console.log("projects model checks passed");

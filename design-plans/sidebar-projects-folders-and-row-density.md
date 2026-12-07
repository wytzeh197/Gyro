# Sidebar: projects vs folders, and two-line session rows

Status: needs a product decision before anyone builds it.
Written against: aeafcd16 (branch v0.2.2), `packages/ui/src/workspace-sidebar.tsx`.

## What is there now

### Projects vs folders
- `Projects` appears twice:
  - as a nav button that opens the Projects page (about line 3967);
  - as the heading of the project list (about line 4031).
- Under `Folders` (about line 4115), each open folder lists its sessions.
- A project's folder can show up in both lists, under the same name. On this machine, "Gyro" is both a project and a folder.
- The same session can only live in one place. A newcomer, though, sees two "Gyro" entries and can't tell which one to use.

### Row density
- Every session row gets a second line whenever it has a branch, a worktree mark or a CLI origin (`hasMetaLine`, about line 4666). The source says outright: "The meta line exists for a branch or workspace mark".
- In practice most rows say `main` plus a cut-off summary. That doubles the sidebar's height and tells you very little.

## Decisions needed

1. **Is a folder that belongs to a project still listed under Folders?**
   - Recommendation: no. Hide it there, and show only the project.
   - Fallback: keep it, but label it "in Gyro project".
2. **Should the list heading say "Projects" when the nav button above it already says "Projects"?**
   - Recommendation: keep the heading, and drop the nav button.
   - The Projects page stays reachable from each project's ⋯ menu, or from the heading itself.
3. **Should the second line show for the default branch?**
   - Recommendation: show it only when the branch is not the repository's default (main/master) or the session is isolated or from the CLI.
   - Rows on main become a single line. The summary stays available in the tooltip and the row's accessible name.

## Where the change would go

- (1) and (2): the `projects` / `projectGroups` render in `workspace-sidebar.tsx`. The data model stays as it is.
- (3): `hasMetaLine` in `SessionRow`. The default-branch name has to come from data the sidebar already has (the branch catalog), not a hard-coded "main".

## Checks once decided

- Expand and collapse every section with projects, folders, pinned items and recents.
- Check a nested row, a top-level row, an isolated row and a CLI row.
- `pnpm --filter @gyro-dev/ui typecheck` exits 0.

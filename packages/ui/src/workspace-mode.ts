import type { WorkbenchMode } from "./types";

/**
 * Product language for session workspace modes.
 *
 * Storage and APIs stay on `local` | `worktree`. UI surfaces use these labels
 * so isolation reads as “agent’s own workspace” rather than Git jargon.
 */
export function workspaceModeLabel(mode: WorkbenchMode = "local"): string {
  return mode === "worktree" ? "Agent workspace" : "This folder";
}

export function workspaceModeShortLabel(mode: WorkbenchMode = "local"): string {
  return mode === "worktree" ? "Isolated" : "Project";
}

export function workspaceModeDetail(
  mode: WorkbenchMode,
  options?: { hasWorkspace?: boolean; folderNames?: string[] },
): string {
  const names = options?.folderNames ?? [];
  if (mode === "worktree") {
    if (options?.hasWorkspace === false) return "Choose a Git repository first";
    return `Each run gets a private branch; your ${names.length > 1 ? "folders stay" : "folder stays"} untouched`;
  }
  return names.length ? `Edits apply in ${folderNameList(names)}` : "Edits apply in this folder";
}

/** `A`, `A and B`, `A, B and C`; past three, the first two and `+N`. */
function folderNameList(names: string[]): string {
  if (names.length > 3) return `${names.slice(0, 2).join(", ")} +${names.length - 2}`;
  return names.length > 1
    ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`
    : (names[0] ?? "");
}

export function workspaceModeToastTitle(mode: WorkbenchMode): string {
  return mode === "worktree" ? "Agent workspace" : "This folder";
}

export function workspaceModeToastDetail(mode: WorkbenchMode): string {
  return mode === "worktree"
    ? "New runs get a private branch. Your main project stays untouched."
    : "New runs use the current workspace branch.";
}

export function workspaceModePopoverLabel(mode: WorkbenchMode): string {
  // Match the composer chip labels so the menu reads as two clear modes.
  return mode === "worktree" ? "Agent workspace" : "This folder";
}

/** Technical term kept for tooltips and secondary detail only. */
export function workspaceModeTechnicalHint(mode: WorkbenchMode): string {
  return mode === "worktree"
    ? "Creates an isolated Git worktree under Gyro Application Support"
    : "Edits apply in the selected project checkout";
}

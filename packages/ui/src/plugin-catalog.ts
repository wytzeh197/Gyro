import type { IdeContribution } from "./types.ts";

export type PluginPreferences = {
  installed: string[];
  disabled: string[];
  pins: Record<string, string[]>;
};

export type PluginAction = {
  label: string;
  tab?: "browser" | "files" | "memory" | "review" | "terminal" | "canvas";
  view?: "explorer" | "search" | "source-control" | "run-test" | "ai";
};

export type Plugin = {
  id: string;
  name: string;
  description: string;
  access: string;
  actions: PluginAction[];
  installed: boolean;
  enabled: boolean;
  local?: IdeContribution;
};

const bundled: Omit<Plugin, "installed" | "enabled">[] = [
  {
    id: "browser",
    name: "Browser",
    description: "Preview a page alongside the conversation.",
    access: "Opens the Browser tab in this chat.",
    actions: [{ label: "Open browser", tab: "browser" }],
  },
  {
    id: "memory",
    name: "Project memory",
    description: "Inspect and edit the notes saved for this project.",
    access: "Opens the project's Memory tab.",
    actions: [{ label: "Open project memory", tab: "memory" }],
  },
  {
    id: "review",
    name: "Review",
    description: "Inspect changes from the current conversation.",
    access: "Opens the Review tab in this chat.",
    actions: [{ label: "Open review", tab: "review" }],
  },
  {
    id: "files",
    name: "Files",
    description: "Browse the project tree without leaving chat.",
    access: "Opens the Files tab in this chat.",
    actions: [{ label: "Open files", tab: "files" }],
  },
  {
    id: "terminal",
    name: "Terminal",
    description: "Work in a shell beside the chat.",
    access: "Opens the Terminal tab in this chat.",
    actions: [{ label: "Open terminal", tab: "terminal" }],
  },
  {
    id: "canvas",
    name: "Canvas",
    description: "View artifacts alongside the conversation.",
    access: "Opens the Canvas tab in this chat.",
    actions: [{ label: "Open canvas", tab: "canvas" }],
  },
  {
    id: "git",
    name: "Git",
    description: "Review working tree changes and commit history.",
    access: "Opens Source Control in the workspace.",
    actions: [{ label: "Open source control", view: "source-control" }],
  },
  {
    id: "run-test",
    name: "Run & Test",
    description: "Choose a workspace task or test to run.",
    access: "Opens Run & Test. You choose when to start a task.",
    actions: [{ label: "Open Run & Test", view: "run-test" }],
  },
];

const bundledIds = new Set(bundled.map((plugin) => plugin.id));
function isLocalId(id: string) {
  return (
    id.startsWith("local:") &&
    /^(?!gyro-core-ide$)[a-z0-9][a-z0-9._-]{1,99}$/i.test(id.slice(6))
  );
}
const maxPinned = 100;
const maxWorkspaces = 200;

function workspaceKey(key: string) {
  return key.startsWith("/") && key.length <= 4096 && !/[\x00-\x1f]/.test(key);
}

function ids(value: unknown, accept: (id: string) => boolean): string[] {
  const result = new Set<string>();
  if (Array.isArray(value)) {
    for (const id of value) {
      if (typeof id === "string" && accept(id)) result.add(id);
      if (result.size === maxPinned) break;
    }
  }
  return [...result];
}

export function normalizePlugins(raw?: unknown): PluginPreferences {
  const value = (raw ?? {}) as Partial<PluginPreferences>;
  const installed = ids(value.installed, (id) => bundledIds.has(id));
  const disabled = ids(value.disabled, (id) => installed.includes(id));
  const pins: PluginPreferences["pins"] = {};
  const scopes = value.pins;
  if (scopes && typeof scopes === "object" && !Array.isArray(scopes)) {
    const paths = Object.keys(scopes)
      .filter(workspaceKey)
      .slice(-maxWorkspaces);
    for (const path of ["*", ...paths]) {
      if (Array.isArray(scopes[path])) {
        pins[path] = ids(
          scopes[path],
          (id) => installed.includes(id) || isLocalId(id),
        );
      }
    }
  }
  return { installed, disabled, pins };
}

export function pluginPins(prefs: PluginPreferences, path?: string): string[] {
  // An explicit empty list means the user unpinned everything in this project.
  return (
    (path && workspaceKey(path) ? prefs.pins[path] : undefined) ??
    prefs.pins["*"] ??
    []
  );
}

export function setPluginPins(
  prefs: PluginPreferences,
  path: string | undefined,
  ids: string[],
): PluginPreferences {
  return normalizePlugins({
    ...prefs,
    pins: { ...prefs.pins, [path || "*"]: ids },
  });
}

export function updatePlugin(
  prefs: PluginPreferences,
  id: string,
  action: "install" | "enable" | "disable" | "remove",
): PluginPreferences {
  if (action === "remove") {
    const without = (items: string[]) => items.filter((item) => item !== id);
    return {
      installed: without(prefs.installed),
      disabled: without(prefs.disabled),
      pins: Object.fromEntries(
        Object.entries(prefs.pins).map(([key, pins]) => [key, without(pins)]),
      ),
    };
  }
  // Local plugins derive their lifecycle entirely from the contribution store.
  if (!bundledIds.has(id)) return prefs;
  const installed = new Set(prefs.installed);
  const disabled = new Set(prefs.disabled);
  if (action === "install") installed.add(id);
  if (!installed.has(id)) return prefs;
  if (action === "disable") disabled.add(id);
  else disabled.delete(id);
  return { ...prefs, installed: [...installed], disabled: [...disabled] };
}

const viewNames = {
  explorer: "Explorer",
  search: "Search",
  "source-control": "Source Control",
  "run-test": "Run & Test",
  ai: "AI",
};

function localActions(local: IdeContribution): PluginAction[] {
  // A command may point to a known view. Neither its ID nor its label is executable.
  const targets = new Set<keyof typeof viewNames>();
  const add = (view: string | undefined) => {
    if (typeof view === "string" && Object.hasOwn(viewNames, view))
      targets.add(view as keyof typeof viewNames);
  };
  if (local.permissions.includes("views")) local.views.forEach(add);
  if (local.permissions.includes("commands"))
    local.commands.forEach((command) => add(command.viewId));
  return [...targets].map((view) => ({
    label: `Open ${viewNames[view]}`,
    view,
  }));
}

export function pluginCatalog(
  prefs: PluginPreferences,
  contributions: readonly IdeContribution[],
): Plugin[] {
  const plugins: Plugin[] = bundled.map((plugin) => {
    const installed = prefs.installed.includes(plugin.id);
    return {
      ...plugin,
      installed,
      enabled: installed && !prefs.disabled.includes(plugin.id),
    };
  });
  const seen = new Set<string>();
  for (const local of contributions) {
    const id = `local:${local.id}`;
    if (local.source !== "local" || !isLocalId(id) || seen.has(id)) continue;
    seen.add(id);
    const actions = localActions(local);
    plugins.push({
      id,
      local,
      name: local.label,
      description: `${local.publisher} · ${local.version}`,
      access: actions.length
        ? actions.map(({ label }) => label).join(". ") + "."
        : "No supported composer actions.",
      actions,
      installed: true,
      enabled: local.enabled,
    });
  }
  return plugins;
}

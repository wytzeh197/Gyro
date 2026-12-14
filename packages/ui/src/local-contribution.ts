import type { IdeCommand, IdeContribution, IdeViewId } from "./types.ts";

export const coreIdeContributionId = "gyro-core-ide";

export function isIdeViewId(value: unknown): value is IdeViewId {
  return (
    value === "explorer" ||
    value === "search" ||
    value === "source-control" ||
    value === "run-test" ||
    value === "ai" ||
    value === "settings"
  );
}

const categories: IdeCommand["category"][] = [
  "file",
  "edit",
  "view",
  "source-control",
  "run",
  "ai",
];
const allowedPermissions: IdeContribution["permissions"] = [
  "commands",
  "views",
  "tasks",
  "debug",
  "languages",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseCommand(value: unknown): IdeCommand {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    !value.id.trim() ||
    typeof value.label !== "string" ||
    !value.label.trim() ||
    (value.viewId !== undefined && !isIdeViewId(value.viewId))
  ) {
    throw new Error("Contribution manifest contains an invalid command");
  }
  const category =
    value.category === undefined
      ? "view"
      : categories.find((candidate) => candidate === value.category);
  if (!category) {
    throw new Error("Unknown contribution command category");
  }
  return {
    id: value.id.trim().slice(0, 200),
    label: value.label.trim().slice(0, 200),
    category,
    viewId: value.viewId,
  };
}

/** Rebuild only declarative fields. A manifest cannot enable itself or claim core status. */
export function parsedLocalIdeContribution(
  value: unknown,
  manifestName?: string,
): IdeContribution {
  if (!isRecord(value)) {
    throw new Error("Contribution manifest must contain a JSON object");
  }
  const id = typeof value.id === "string" ? value.id.trim() : "";
  const label = typeof value.label === "string" ? value.label.trim() : "";
  if (!/^[a-z0-9][a-z0-9._-]{1,99}$/i.test(id) || !label) {
    throw new Error("Contribution manifest needs a valid id and label");
  }
  if (id.toLowerCase() === coreIdeContributionId) {
    throw new Error("That contribution id is reserved by Gyro");
  }
  const { views = [], permissions = [], commands = [] } = value;
  if (!Array.isArray(views) || !views.every(isIdeViewId)) {
    throw new Error("Contribution manifest contains invalid views");
  }
  if (
    !Array.isArray(permissions) ||
    !permissions.every((permission) => allowedPermissions.includes(permission))
  ) {
    throw new Error("Contribution manifest contains invalid permissions");
  }
  if (!Array.isArray(commands) || commands.length > 100) {
    throw new Error(
      "Contribution commands must be an array of up to 100 items",
    );
  }
  const parsedCommands = commands.map(parseCommand);
  if (
    new Set(parsedCommands.map((command) => command.id)).size !==
    parsedCommands.length
  ) {
    throw new Error("Contribution command ids must be unique");
  }
  return {
    id,
    label: label.slice(0, 200),
    version:
      typeof value.version === "string" ? value.version.slice(0, 50) : "0.0.0",
    publisher:
      typeof value.publisher === "string"
        ? value.publisher.slice(0, 100)
        : "Local",
    source: "local",
    enabled: false,
    permissions: [...new Set(permissions)],
    manifestName: manifestName?.slice(0, 255),
    views: [...new Set(views)],
    commands: parsedCommands,
  };
}

/** A corrupt entry should not prevent recovery of other plugins or editor buffers. */
export function readLocalContribution(
  value: unknown,
): IdeContribution | undefined {
  if (!isRecord(value) || value.source !== "local") return;
  try {
    return parsedLocalIdeContribution(
      value,
      typeof value.manifestName === "string" ? value.manifestName : undefined,
    );
  } catch {
    return undefined;
  }
}

export function restoreIdeContributions(
  stored: unknown,
  bundled: IdeContribution[],
): IdeContribution[] {
  if (!Array.isArray(stored)) return bundled;
  const result = new Map(bundled.map((item) => [item.id, item]));
  for (const entry of stored) {
    const local = readLocalContribution(entry);
    if (!local || result.has(local.id)) continue;
    result.set(local.id, { ...local, enabled: entry.enabled === true });
  }
  return [...result.values()];
}

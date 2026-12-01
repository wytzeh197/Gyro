import retirements from "./model-retirements.json" with { type: "json" };

export type ModelRetirementScope = "provider" | "codex-chatgpt";

export type ModelRetirementEntry = {
  providerId: string;
  modelIds: string[];
  scope?: ModelRetirementScope;
  /** UTC date (YYYY-MM-DD) when the model stops being offered. Immediate if omitted. */
  retiredAt?: string;
  replacement: string;
  source?: string;
};

let remoteRetirements: ModelRetirementEntry[] = [];

/** Replace the remote retirement overlay atomically (mirrors applyModelCatalog). */
export function setRemoteModelRetirements(entries: readonly ModelRetirementEntry[]): void {
  remoteRetirements = entries.map((entry) => ({
    ...entry,
    modelIds: [...entry.modelIds],
  }));
}

/** Strict calendar date validation for YYYY-MM-DD retirement dates. */
export function isValidIsoDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

function utcDateKey(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

export function isRetirementActive(
  entry: Pick<ModelRetirementEntry, "retiredAt">,
  now = Date.now(),
): boolean {
  if (!entry.retiredAt) return true;
  if (!isValidIsoDate(entry.retiredAt)) return false;
  return utcDateKey(now) >= entry.retiredAt;
}

function allRetirements(): readonly ModelRetirementEntry[] {
  const bundled = retirements.retirements as readonly ModelRetirementEntry[];
  return remoteRetirements.length > 0 ? [...remoteRetirements, ...bundled] : bundled;
}

function matchesRetirement(
  entry: ModelRetirementEntry,
  providerId: string,
  modelId: string,
  usesApiKey: boolean,
): boolean {
  const normalized = modelId.trim().toLowerCase();
  return (
    entry.providerId === providerId &&
    entry.modelIds.some((id) => id.trim().toLowerCase() === normalized) &&
    (entry.scope !== "codex-chatgpt" || !usesApiKey)
  );
}

/** Provider-scoped retirements; API-only availability is kept separate from Codex sign-in. */
export function retiredModelReplacement(
  providerId: string,
  modelId: string,
  usesApiKey = false,
  now = Date.now(),
): string | undefined {
  return allRetirements().find(
    (entry) =>
      matchesRetirement(entry, providerId, modelId, usesApiKey) &&
      isRetirementActive(entry, now),
  )?.replacement;
}

/** Scheduled future retirement for a still-available model, if one is published. */
export function upcomingModelRetirement(
  providerId: string,
  modelId: string,
  usesApiKey = false,
  now = Date.now(),
): { retiredAt: string; replacement: string } | undefined {
  const match = allRetirements().find(
    (entry) =>
      matchesRetirement(entry, providerId, modelId, usesApiKey) &&
      Boolean(entry.retiredAt) &&
      isValidIsoDate(entry.retiredAt!) &&
      !isRetirementActive(entry, now),
  );
  return match?.retiredAt
    ? { retiredAt: match.retiredAt, replacement: match.replacement }
    : undefined;
}

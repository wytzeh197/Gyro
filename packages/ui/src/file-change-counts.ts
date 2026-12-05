import type { SessionEvent } from "./types.ts";

/** Applied receipts carry measurements even when their approval UI is hidden. */
export function isAppliedFileMutationEvent(event: SessionEvent): boolean {
  const payload = event.payload as Record<string, unknown> | undefined;
  return (
    event.kind === "system-event" &&
    payload?.status === "applied" &&
    [
      "gyro.mutation.v1",
      "gyro.provider-approval.v1",
      COMMAND_EDITS_SCHEMA,
    ].includes(String(payload.schema))
  );
}

/** Files the turn's shell commands changed, measured by the runner. */
export const COMMAND_EDITS_SCHEMA = "gyro.command-edits.v1";

/**
 * Every file a command-edits receipt names. Binary and oversized files have no
 * line counts, and still changed, so they are listed without any.
 */
export function commandEditFiles(
  event: SessionEvent,
): Array<{ path: string } & FileChangeCounts> {
  const payload = event.payload as Record<string, unknown> | undefined;
  if (
    !isAppliedFileMutationEvent(event) ||
    payload?.schema !== COMMAND_EDITS_SCHEMA ||
    !Array.isArray(payload.fileChanges)
  ) {
    return [];
  }
  return payload.fileChanges.flatMap((entry) =>
    entry && typeof entry.path === "string" && entry.path.trim()
      ? [{ path: entry.path, ...measuredFileCounts(entry) }]
      : [],
  );
}

/** Exact counts recorded by successful, guarded mutations in this turn. */
export function appliedFileChangeCounts(events: readonly SessionEvent[]) {
  return sumFileChangeEntries(events, (event) => {
    const payload = event.payload as Record<string, unknown> | undefined;
    if (
      !isAppliedFileMutationEvent(event) ||
      !payload ||
      !Array.isArray(payload.fileChanges)
    ) {
      return undefined;
    }
    return payload;
  });
}

/**
 * Line counts for files this turn has proposed or already written.
 *
 * A pending proposal is measured against its own base, so every model shows
 * live per-file counts before approval. An applied receipt replaces that
 * proposal. A rejected or failed one stops counting.
 */
export function turnFileChangeCounts(events: readonly SessionEvent[]) {
  const totals = appliedFileChangeCounts(events);
  const turnMeasured = turnMeasuredFilePaths(events);
  const settled = settledMutationIds(events);
  const pending = sumFileChangeEntries(events, (event) => {
    if (event.kind !== "approval-requested") return undefined;
    const payload = event.payload as Record<string, unknown> | undefined;
    if (
      !payload ||
      payload.kind !== "mutation-approval" ||
      payload.status !== "pending" ||
      !Array.isArray(payload.fileChanges)
    ) {
      return undefined;
    }
    const proposalId = payload.proposalId;
    if (typeof proposalId === "string" && settled.has(proposalId)) {
      return undefined;
    }
    return payload;
  });
  for (const [path, counts] of pending) {
    // A path whose applied edits carry the turn's net already answers "how
    // much did this file change"; a pending share measured against the current
    // file would add a change that has not happened yet on top of it.
    if (turnMeasured.has(path)) continue;
    const previous = totals.get(path);
    totals.set(path, {
      additions: (previous?.additions ?? 0) + counts.additions,
      deletions: (previous?.deletions ?? 0) + counts.deletions,
    });
  }
  return totals;
}

/** Paths a receipt already reported the whole turn's net for. */
function turnMeasuredFilePaths(events: readonly SessionEvent[]) {
  const paths = new Set<string>();
  for (const event of events) {
    const payload = event.payload as Record<string, unknown> | undefined;
    if (!payload || !Array.isArray(payload.fileChanges)) continue;
    for (const entry of payload.fileChanges) {
      if (
        entry &&
        typeof entry === "object" &&
        typeof entry.path === "string" &&
        typeof entry.turnAdditions === "number" &&
        typeof entry.turnDeletions === "number"
      ) {
        paths.add(filePathKey(entry.path));
      }
    }
  }
  return paths;
}

function settledMutationIds(events: readonly SessionEvent[]) {
  const settled = new Set<string>();
  for (const event of events) {
    const payload = event.payload as Record<string, unknown> | undefined;
    const proposalId = payload?.proposalId;
    const status = payload?.status;
    if (typeof proposalId !== "string") continue;
    if (status === "applied" || status === "rejected" || status === "failed") {
      settled.add(proposalId);
    }
  }
  return settled;
}

/**
 * The key a file is counted under. Receipts spell the same path both ways; the
 * backend compares them without a leading `./` and with `/` separators, and so
 * must every map here, or one spelling's turn net would sit beside another's
 * per-edit sum.
 */
function filePathKey(path: string) {
  const normalized = path.trim().replace(/\\/g, "/");
  return normalized.startsWith("./") ? normalized.slice(2) : normalized;
}

function sumFileChangeEntries(
  events: readonly SessionEvent[],
  payloadFor: (
    event: SessionEvent,
  ) => Record<string, unknown> | undefined,
) {
  const totals = new Map<string, { additions: number; deletions: number }>();
  const seen = new Set<string>();
  /** Paths whose total a receipt already stated as the whole turn's net. */
  const netted = new Set<string>();
  for (const event of events) {
    const payload = payloadFor(event);
    if (!payload || !Array.isArray(payload.fileChanges)) continue;
    const mutationId = payload.proposalId ?? payload.approvalId ?? event.id;
    for (const entry of payload.fileChanges) {
      if (!entry || typeof entry !== "object" || typeof entry.path !== "string")
        continue;
      // Every map here is keyed by the file, not by how a receipt spelled it:
      // the backend strips a leading `./` and uses `/`, so a net written for
      // `src/a.ts` must supersede the per-edit sum written for `./src/a.ts`.
      const path = filePathKey(entry.path);
      const turnCounts = measuredFileCounts({
        additions:
          typeof entry.turnAdditions === "number"
            ? entry.turnAdditions
            : undefined,
        deletions:
          typeof entry.turnDeletions === "number"
            ? entry.turnDeletions
            : undefined,
      });
      if (turnCounts) {
        // The net is cumulative: it already counts every earlier edit of the
        // same file, so it replaces whatever the sums had reached by this point
        // in the turn. Anything measured after it — a later edit, or a command
        // the turn went on to run — is a separate change and adds on, which is
        // why the fold follows event order rather than applying every net last.
        totals.set(path, turnCounts);
        netted.add(path);
        continue;
      }
      // A later edit whose net the backend could not state — its base was
      // dropped by a restart, the ledger's ceiling, or another process — must
      // not be added to a net that already covers the content it started from:
      // its numbers are measured against what that net left behind, so the sum
      // reads high. The net stands as a lower bound, which is the honest side.
      // A command receipt is a separate change measured after that net, and it
      // still adds.
      if (netted.has(path) && payload.schema !== COMMAND_EDITS_SCHEMA) continue;
      const counts = measuredFileCounts(entry);
      if (!counts) continue;
      const key = JSON.stringify([event.sessionId, event.turnId, mutationId, path]);
      if (seen.has(key)) continue;
      seen.add(key);
      const previous = totals.get(path);
      totals.set(path, {
        additions: (previous?.additions ?? 0) + counts.additions,
        deletions: (previous?.deletions ?? 0) + counts.deletions,
      });
    }
  }
  return totals;
}

/** Missing measurements are unknown, never zero or live working-tree totals. */
export type FileChangeCounts = { additions?: number; deletions?: number };

export function measuredFileCounts(
  counts: FileChangeCounts,
): { additions: number; deletions: number } | undefined {
  const { additions, deletions } = counts;
  return typeof additions === "number" &&
    Number.isSafeInteger(additions) &&
    additions >= 0 &&
    typeof deletions === "number" &&
    Number.isSafeInteger(deletions) &&
    deletions >= 0
    ? { additions, deletions }
    : undefined;
}

/** A partial sum must not be presented as the complete turn's total. */
export function totalFileChangeCounts(files: readonly FileChangeCounts[]) {
  if (!files.length) return undefined;
  let additions = 0;
  let deletions = 0;
  for (const file of files) {
    const counts = measuredFileCounts(file);
    if (!counts) return undefined;
    additions += counts.additions;
    deletions += counts.deletions;
  }
  return measuredFileCounts({ additions, deletions });
}

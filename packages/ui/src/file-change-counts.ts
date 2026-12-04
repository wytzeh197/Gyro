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
    const previous = totals.get(path);
    totals.set(path, {
      additions: (previous?.additions ?? 0) + counts.additions,
      deletions: (previous?.deletions ?? 0) + counts.deletions,
    });
  }
  return totals;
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

function sumFileChangeEntries(
  events: readonly SessionEvent[],
  payloadFor: (
    event: SessionEvent,
  ) => Record<string, unknown> | undefined,
) {
  const totals = new Map<string, { additions: number; deletions: number }>();
  const seen = new Set<string>();
  for (const event of events) {
    const payload = payloadFor(event);
    if (!payload || !Array.isArray(payload.fileChanges)) continue;
    const mutationId = payload.proposalId ?? payload.approvalId ?? event.id;
    for (const entry of payload.fileChanges) {
      if (!entry || typeof entry !== "object" || typeof entry.path !== "string")
        continue;
      const counts = measuredFileCounts(entry);
      if (!counts) continue;
      const key = JSON.stringify([
        event.sessionId,
        event.turnId,
        mutationId,
        entry.path,
      ]);
      if (seen.has(key)) continue;
      seen.add(key);
      const previous = totals.get(entry.path);
      totals.set(entry.path, {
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

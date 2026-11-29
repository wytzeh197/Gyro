import type { StoredArtifact } from "./artifacts/types.ts";
import type { ChatArtifact } from "./types.ts";

export type CanvasArtifact = Extract<
  ChatArtifact,
  { kind: "canvas" | "table" | "diagram" }
> & {
  revision?: number;
  pinned?: boolean;
  source?: "model" | "user";
  stored?: boolean;
  updatedAt?: string;
};

/** Event history is the durable source; an id denotes one evolving artifact. */
export function latestCanvasArtifacts(
  artifacts: ChatArtifact[],
): CanvasArtifact[] {
  const latest = new Map<string, CanvasArtifact>();
  for (const artifact of artifacts) {
    if (
      artifact.kind !== "canvas" &&
      artifact.kind !== "table" &&
      artifact.kind !== "diagram"
    )
      continue;
    latest.delete(artifact.id);
    latest.set(artifact.id, artifact);
  }
  return [...latest.values()];
}

export function storedArtifactToCanvasArtifact(
  stored: StoredArtifact,
): CanvasArtifact | undefined {
  if (stored.deletedAt) return undefined;
  if (stored.kind === "canvas") {
    return {
      id: stored.artifactId,
      kind: "canvas",
      title: stored.title,
      status: stored.status,
      format: stored.format ?? "text",
      ...(stored.language ? { language: stored.language } : {}),
      content: stored.content,
      revision: stored.revision,
      pinned: stored.pinned,
      source: stored.source,
      stored: true,
      updatedAt: stored.updatedAt,
    };
  }
  if (stored.kind === "table") {
    try {
      const parsed = JSON.parse(stored.content) as {
        columns?: unknown;
        rows?: unknown;
      };
      if (!Array.isArray(parsed.columns)) return undefined;
      return {
        id: stored.artifactId,
        kind: "table",
        title: stored.title,
        status: stored.status,
        columns: parsed.columns.map((c) => String(c ?? "")),
        rows: Array.isArray(parsed.rows)
          ? parsed.rows.map((r) =>
              Array.isArray(r) ? r.map((c) => String(c ?? "")) : [],
            )
          : [],
        revision: stored.revision,
        pinned: stored.pinned,
        source: stored.source,
        stored: true,
        updatedAt: stored.updatedAt,
      };
    } catch {
      return undefined;
    }
  }
  if (stored.kind === "diagram") {
    try {
      const parsed = JSON.parse(stored.content) as {
        nodes?: unknown;
        edges?: unknown;
      };
      if (!Array.isArray(parsed.nodes)) return undefined;
      const nodes = parsed.nodes.flatMap((entry) => {
        if (!entry || typeof entry !== "object") return [];
        const rec = entry as Record<string, unknown>;
        const id = typeof rec.id === "string" ? rec.id : "";
        const label = typeof rec.label === "string" ? rec.label : "";
        return id && label ? [{ id, label }] : [];
      });
      const edges = Array.isArray(parsed.edges)
        ? parsed.edges.flatMap((entry) => {
            if (!entry || typeof entry !== "object") return [];
            const rec = entry as Record<string, unknown>;
            const from = typeof rec.from === "string" ? rec.from : "";
            const to = typeof rec.to === "string" ? rec.to : "";
            const label =
              typeof rec.label === "string" ? rec.label : undefined;
            return from && to ? [{ from, to, label }] : [];
          })
        : [];
      return {
        id: stored.artifactId,
        kind: "diagram",
        title: stored.title,
        status: stored.status,
        nodes,
        edges,
        revision: stored.revision,
        pinned: stored.pinned,
        source: stored.source,
        stored: true,
        updatedAt: stored.updatedAt,
      };
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * Combine durable SQLite artifacts for a chat with legacy event artifacts.
 * Soft-deleted ids in `storedAll` hide matching legacy event items too.
 */
export function mergeSessionCanvasArtifacts(
  storedAll: StoredArtifact[],
  eventArtifacts: ChatArtifact[],
): CanvasArtifact[] {
  const deletedIds = new Set(
    storedAll.filter((item) => Boolean(item.deletedAt)).map((item) => item.artifactId),
  );
  const merged = new Map<string, CanvasArtifact>();
  for (const item of latestCanvasArtifacts(eventArtifacts)) {
    if (deletedIds.has(item.id)) continue;
    merged.set(item.id, item);
  }
  for (const stored of storedAll) {
    if (stored.deletedAt) continue;
    const converted = storedArtifactToCanvasArtifact(stored);
    if (!converted) continue;
    merged.delete(converted.id);
    merged.set(converted.id, converted);
  }
  return [...merged.values()];
}

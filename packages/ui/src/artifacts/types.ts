import type { ChatArtifactKind, ChatArtifactStatus } from "../types";

export type ArtifactCanvasFormat =
  "html" | "markdown" | "code" | "text" | "design";

export type StoredArtifactSummary = {
  sessionId: string;
  sessionTitle?: string;
  artifactId: string;
  workspacePath: string;
  kind: Exclude<ChatArtifactKind, "completion">;
  format?: ArtifactCanvasFormat;
  language?: string;
  title: string;
  summary?: string;
  status: ChatArtifactStatus;
  revision: number;
  pinned: boolean;
  source: "model" | "user";
  contentBytes: number;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string;
};

export type StoredArtifact = StoredArtifactSummary & {
  content: string;
  createdByTurnId?: string;
  updatedByTurnId?: string;
};

export type ArtifactRevision = {
  sessionId: string;
  artifactId: string;
  revision: number;
  title: string;
  kind: Exclude<ChatArtifactKind, "completion">;
  format?: ArtifactCanvasFormat;
  language?: string;
  content: string;
  source: "model" | "user";
  changeNote?: string;
  turnId?: string;
  createdAt: string;
};

export type ArtifactListPage = {
  items: StoredArtifactSummary[];
  total: number;
  returned: number;
  offset: number;
  hasMore: boolean;
  nextOffset?: number | null;
};

export type ArtifactListParams = {
  sessionId?: string;
  workspacePath?: string;
  kind?: string;
  format?: string;
  query?: string;
  pinnedOnly?: boolean;
  includeDeleted?: boolean;
  onlyDeleted?: boolean;
  offset?: number;
  limit?: number;
};

export type ArtifactDetailResponse = {
  artifact: StoredArtifact;
  revisions: ArtifactRevision[];
};

export type ArtifactUpdatedEvent = {
  sessionId: string;
  workspacePath: string;
  artifactId: string;
  action: "created" | "updated" | "deleted" | "restored" | "purged";
  openPanel?: boolean;
};

export type ArtifactsRuntime = {
  list: (params?: ArtifactListParams) => Promise<ArtifactListPage>;
  listSession: (
    sessionId: string,
    includeDeleted?: boolean,
  ) => Promise<StoredArtifact[]>;
  get: (
    sessionId: string,
    artifactId: string,
    includeDeleted?: boolean,
  ) => Promise<ArtifactDetailResponse>;
  create: (input: {
    sessionId: string;
    workspacePath?: string;
    artifactId?: string;
    kind?: string;
    format?: ArtifactCanvasFormat;
    language?: string;
    title: string;
    summary?: string;
    content: string;
    changeNote?: string;
  }) => Promise<ArtifactDetailResponse>;
  update: (input: {
    sessionId: string;
    artifactId: string;
    title?: string;
    summary?: string | null;
    format?: ArtifactCanvasFormat;
    language?: string | null;
    pinned?: boolean;
    content?: string;
    expectedRevision?: number;
    changeNote?: string;
  }) => Promise<ArtifactDetailResponse>;
  restoreRevision: (
    sessionId: string,
    artifactId: string,
    revision: number,
  ) => Promise<ArtifactDetailResponse>;
  delete: (
    sessionId: string,
    artifactId: string,
    permanent?: boolean,
  ) => Promise<{ deleted: boolean; permanent: boolean; artifactId: string }>;
  restore: (
    sessionId: string,
    artifactId: string,
  ) => Promise<ArtifactDetailResponse>;
  exportToWorkspace: (input: {
    sessionId: string;
    artifactId: string;
    relativePath: string;
    workspacePath?: string;
    /** Rendered page for a design artifact; omitted for every other format. */
    content?: string;
  }) => Promise<{
    exported: boolean;
    path: string;
    relativePath: string;
    bytes: number;
  }>;
  subscribe: (listener: (event: ArtifactUpdatedEvent) => void) => () => void;
  /** Native picture of the visible canvas preview, in window coordinates. */
  capturePreview?: (box: {
    x: number;
    y: number;
    width: number;
    height: number;
    viewportWidth: number;
    viewportHeight: number;
  }) => Promise<{ path: string; width: number; height: number }>;
};

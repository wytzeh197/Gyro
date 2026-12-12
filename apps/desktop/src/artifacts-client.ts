import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type {
  ArtifactDetailResponse,
  ArtifactListPage,
  ArtifactUpdatedEvent,
  ArtifactsRuntime,
  StoredArtifact,
} from "@gyro-dev/ui";

const request = <T>(action: string, payload?: unknown) =>
  invoke<T>("artifacts_request", { action, payload });

export const artifactsClient: ArtifactsRuntime = {
  list: (params) => request<ArtifactListPage>("list", params ?? {}),
  listSession: async (sessionId, includeDeleted = false) => {
    const res = await request<{ items: StoredArtifact[] }>("list_session", {
      sessionId,
      includeDeleted,
    });
    return res.items ?? [];
  },
  get: (sessionId, artifactId, includeDeleted = true) =>
    request<ArtifactDetailResponse>("get", {
      sessionId,
      artifactId,
      includeDeleted,
    }),
  create: (input) => request<ArtifactDetailResponse>("create", input),
  update: (input) => request<ArtifactDetailResponse>("update", input),
  restoreRevision: (sessionId, artifactId, revision) =>
    request<ArtifactDetailResponse>("restore_revision", {
      sessionId,
      artifactId,
      revision,
    }),
  delete: (sessionId, artifactId, permanent = false) =>
    request<{ deleted: boolean; permanent: boolean; artifactId: string }>(
      "delete",
      { sessionId, artifactId, permanent },
    ),
  restore: (sessionId, artifactId) =>
    request<ArtifactDetailResponse>("restore", { sessionId, artifactId }),
  exportToWorkspace: (input) =>
    request<{
      exported: boolean;
      path: string;
      relativePath: string;
      bytes: number;
    }>("export_to_workspace", input),
  capturePreview: (rect) => invoke("canvas_preview_capture", { rect }),
  subscribe: (listener) => {
    let disposed = false;
    const subscription = listen<ArtifactUpdatedEvent>(
      "gyro-artifacts-updated",
      (event) => {
        if (!disposed && event.payload) {
          listener(event.payload);
        }
      },
    );
    return () => {
      disposed = true;
      void subscription.then((stop) => stop());
    };
  },
};

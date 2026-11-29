import { useEffect, useState } from "react";
import type { ArtifactsRuntime, StoredArtifact } from "./types";

export function useSessionArtifacts({
  runtime,
  sessionId,
  onModelOpenArtifact,
}: {
  runtime?: ArtifactsRuntime;
  sessionId?: string;
  onModelOpenArtifact?: (artifactId: string) => void;
}) {
  const [storedArtifacts, setStoredArtifacts] = useState<StoredArtifact[]>([]);

  useEffect(() => {
    if (!runtime || !sessionId) {
      setStoredArtifacts([]);
      return;
    }
    let cancelled = false;
    const refresh = () => {
      void runtime
        .listSession(sessionId, true)
        .then((items) => {
          if (!cancelled) setStoredArtifacts(items);
        })
        .catch(() => undefined);
    };
    refresh();
    const unsubscribe = runtime.subscribe((event) => {
      if (event.sessionId !== sessionId) return;
      refresh();
      if (event.openPanel && event.action !== "deleted" && event.action !== "purged") {
        onModelOpenArtifact?.(event.artifactId);
      }
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [onModelOpenArtifact, runtime, sessionId]);

  return storedArtifacts;
}

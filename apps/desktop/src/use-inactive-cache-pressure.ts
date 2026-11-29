import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import { invoke } from "@tauri-apps/api/core";
import { macSnapshot, subscribeMacResources } from "./mac-resources";

export function useInactiveCachePressure<T>(
  workspaceRoots: string[],
  setBranchCatalogs: Dispatch<SetStateAction<ReadonlyMap<string, T>>>,
  normalizeProjectPath: (path: string) => string,
) {
  const protectedRootsRef = useRef(workspaceRoots);
  protectedRootsRef.current = workspaceRoots;
  useEffect(() => {
    let previousPressure = 0;
    const trim = () => {
      const state = macSnapshot();
      const pressure = state?.pressure ?? 0;
      if (state?.stages.includes("memory") && pressure > previousPressure) {
        const roots = protectedRootsRef.current;
        void invoke("trim_inactive_git_status", { activeRoots: roots }).catch(
          () => {},
        );
        const protectedKeys = new Set(roots.map(normalizeProjectPath));
        setBranchCatalogs((current) => {
          const inactive = [...current.keys()].filter(
            (key) => !protectedKeys.has(key),
          );
          if (!inactive.length) return current;
          const next = new Map(current);
          const count =
            pressure === 2 ? inactive.length : Math.ceil(inactive.length / 2);
          for (const key of inactive.slice(0, count)) next.delete(key);
          return next;
        });
        window.dispatchEvent(new Event("gyro-trim-inactive-transcripts"));
      }
      previousPressure = pressure;
    };
    trim();
    return subscribeMacResources(trim);
  }, [setBranchCatalogs, normalizeProjectPath]);
}

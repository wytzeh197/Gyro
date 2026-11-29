import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "./tauri-runtime";
import {
  markJourney,
  rememberJourneyWorkspace,
} from "./journey-report";

type WarmReport = { ready: boolean; sessionCount: number };

type Notify = (
  kind: "command-failed",
  title: string,
  body: string,
) => void;

export function useJourneyShell({
  warmCommand,
  isShellOptimizing,
  setIsShellOptimizing,
  refreshConfig,
  refreshSessions,
  refreshAutomations,
  notify,
  openWorkspaceFolder,
}: {
  warmCommand: string;
  isShellOptimizing: boolean;
  setIsShellOptimizing: (optimizing: boolean) => void;
  refreshConfig: () => Promise<unknown>;
  refreshSessions: () => Promise<unknown>;
  refreshAutomations: () => Promise<unknown>;
  notify: Notify;
  openWorkspaceFolder: (path: string) => Promise<unknown>;
}) {
  const openedWorkspace = useRef(false);
  useEffect(() => {
    if (!isTauriRuntime()) {
      setIsShellOptimizing(false);
      void refreshConfig();
      void refreshSessions();
      void refreshAutomations();
      return;
    }
    let cancelled = false;
    void (async () => {
      let sessionCount = 0;
      try {
        const warm = await invoke<WarmReport>(warmCommand);
        sessionCount = warm.sessionCount;
        if (cancelled) return;
        await Promise.all([
          refreshConfig(),
          refreshSessions(),
          refreshAutomations(),
        ]);
      } catch (error) {
        console.error("Gyro shell warm-up failed", error);
        if (!cancelled && /credential|keychain/i.test(String(error))) {
          notify(
            "command-failed",
            "Credential migration did not finish",
            "Existing credentials were kept. Allow Keychain access and restart Gyro to retry securing them.",
          );
        }
        if (!cancelled) {
          await Promise.all([
            refreshConfig().catch(() => undefined),
            refreshSessions().catch(() => undefined),
            refreshAutomations().catch(() => undefined),
          ]);
        }
      } finally {
        if (!cancelled) {
          setIsShellOptimizing(false);
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              markJourney("composer-usable");
              if (sessionCount > 0) markJourney("chat-resumed");
              void invoke<string | null>("journey_report_mode")
                .then((mode) => {
                  if (mode !== "send-stop") return;
                  return invoke("journey_exercise_send_stop").then(() => {
                    markJourney("turn-settled");
                  });
                })
                .catch(() => undefined);
            });
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    warmCommand,
    setIsShellOptimizing,
    refreshConfig,
    refreshSessions,
    refreshAutomations,
    notify,
  ]);

  useEffect(() => {
    if (isShellOptimizing || openedWorkspace.current || !isTauriRuntime()) return;
    openedWorkspace.current = true;
    void invoke<string | null>("journey_report_workspace")
      .then((path) => {
        if (!path) return;
        rememberJourneyWorkspace(path);
        return openWorkspaceFolder(path);
      })
      .catch(() => undefined);
  }, [isShellOptimizing, openWorkspaceFolder]);
}

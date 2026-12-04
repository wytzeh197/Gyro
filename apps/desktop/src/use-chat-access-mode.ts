import { invoke } from "@tauri-apps/api/core";
import { useCallback, useRef, useState } from "react";
import type { ApprovalMode, GyroConfig, Session } from "@gyro-dev/ui";
import {
  applyChatAccessToConfig,
  configWithDefaultApprovalMode,
  isDefaultFullAccess,
  migrateDraftAccessOverride,
  resolveTurnChatAccess,
  withChatAccessOverride,
  type ChatAccessOverrideMap,
} from "./chat-access-mode";
import { isTauriRuntime } from "./tauri-runtime";

type ChatBinding = {
  provider: string;
  workspace: string;
  workspaceRevision: number;
};

type AskConfirmation = (request: {
  title: string;
  message: string;
  detail?: { label: string; value: string };
  confirmLabel: string;
  tone?: "default" | "danger" | "permission";
}) => Promise<boolean>;

type NotifyFn = (
  kind: "terminal" | "command-failed",
  title: string,
  detail: string,
) => void;

export function useChatAccessMode({
  configRef,
  persistConfig,
  askConfirmation,
  notify,
}: {
  configRef: { current: GyroConfig };
  persistConfig: (nextConfig: GyroConfig) => Promise<boolean | void>;
  askConfirmation: AskConfirmation;
  notify: NotifyFn;
}) {
  const [overrides, setOverrides] = useState<ChatAccessOverrideMap>({});
  const overridesRef = useRef(overrides);
  overridesRef.current = overrides;

  const updateOverrides = useCallback(
    (updater: (current: ChatAccessOverrideMap) => ChatAccessOverrideMap) => {
      setOverrides((current) => {
        const next = updater(current);
        overridesRef.current = next;
        return next;
      });
    },
    [],
  );

  const configWithChatAccess = useCallback(
    (config: GyroConfig, session?: Session, chatKey?: string) =>
      applyChatAccessToConfig(config, overrides, session, chatKey),
    [overrides],
  );

  const resolveTurnAccess = useCallback(
    (
      config: GyroConfig,
      session: Session | undefined,
      chatKey: string | undefined,
      overrideContext?: {
        requireCommandApproval?: boolean;
        requireFileEditApproval?: boolean;
        fullAccess?: boolean;
        retryTurnId?: string;
        queuedDelivery?: boolean;
      },
    ) =>
      resolveTurnChatAccess(
        config,
        overridesRef.current,
        session,
        chatKey,
        overrideContext,
      ),
    [],
  );

  const changeDefaultApprovalMode = useCallback(
    async (mode: ApprovalMode) => {
      if (mode === "direct" && !isDefaultFullAccess(configRef.current)) {
        const confirmed = await askConfirmation({
          title: "Set Full Access as default?",
          message:
            "New ordinary chats will start with unrestricted file, command, and network access without the usual approvals. Plan, Council, Goal, and unattended runs stay bounded.",
          confirmLabel: "Use Full Access by default",
          tone: "permission",
        });
        if (!confirmed) return false;
      }
      await persistConfig(
        configWithDefaultApprovalMode(configRef.current, mode),
      );
      return true;
    },
    [askConfirmation, configRef, persistConfig],
  );

  const setChatAccessMode = useCallback(
    async (
      mode: ApprovalMode,
      session: Session | undefined,
      chatKey: string,
      draftContext?: {
        providerId?: string;
        providerLabel?: string;
        workspacePath?: string;
      },
    ) => {
      const defaultIsFull = isDefaultFullAccess(configRef.current);
      if (!session) {
        if (mode === "direct") {
          if (defaultIsFull) {
            updateOverrides((current) =>
              withChatAccessOverride(current, chatKey, undefined),
            );
            return true;
          }
          const confirmed = await askConfirmation({
            title: "Enable Full Access for this chat?",
            message: `${draftContext?.providerLabel ?? "This provider"} can run commands, edit files outside the workspace, and use the network without the usual approvals. This applies to this chat until you quit Gyro.`,
            detail: draftContext?.workspacePath
              ? { label: "Workspace", value: draftContext.workspacePath }
              : undefined,
            confirmLabel: "Enable Full Access",
            tone: "permission",
          });
          if (!confirmed) return false;
          updateOverrides((current) =>
            withChatAccessOverride(current, chatKey, {
              mode: "direct",
              grant: {
                providerId: draftContext?.providerId,
                workspacePath: draftContext?.workspacePath,
              },
            }),
          );
          return true;
        }
        updateOverrides((current) =>
          withChatAccessOverride(current, chatKey, { mode }),
        );
        return true;
      }

      try {
        if (mode === "direct") {
          if (defaultIsFull) {
            if (isTauriRuntime()) {
              await invoke<boolean>("set_chat_access_mode", {
                sessionId: session.id,
                mode: "direct",
              });
            }
            updateOverrides((current) =>
              withChatAccessOverride(current, session.id, undefined),
            );
            return true;
          }
          if (!isTauriRuntime()) {
            updateOverrides((current) =>
              withChatAccessOverride(current, session.id, {
                mode: "direct",
                grant: {
                  providerId: session.providerId,
                  workspacePath: session.workspacePath,
                  workspaceRevision: session.workspaceIdentity?.revision,
                },
              }),
            );
            return true;
          }
          const { binding, providerLabel } = await invoke<{
            binding: ChatBinding;
            providerLabel: string;
          }>("get_chat_full_access_scope", { sessionId: session.id });
          const confirmed = await askConfirmation({
            title: "Enable Full Access for this chat?",
            message: `${providerLabel} can run commands, edit files outside the workspace, and use the network without the usual approvals. This applies to this chat until you quit Gyro.`,
            detail: { label: "Workspace", value: binding.workspace },
            confirmLabel: "Enable Full Access",
            tone: "permission",
          });
          if (!confirmed) return false;
          const granted = await invoke<boolean>("set_chat_access_mode", {
            sessionId: session.id,
            mode: "direct",
            confirmedBinding: binding,
          });
          updateOverrides((current) =>
            withChatAccessOverride(
              current,
              session.id,
              granted
                ? {
                    mode: "direct",
                    grant: {
                      providerId: session.providerId,
                      workspacePath: session.workspacePath,
                      workspaceRevision: session.workspaceIdentity?.revision,
                    },
                  }
                : undefined,
            ),
          );
          return granted;
        }

        if (isTauriRuntime()) {
          await invoke<boolean>("set_chat_access_mode", {
            sessionId: session.id,
            mode,
          });
        }
        updateOverrides((current) =>
          withChatAccessOverride(current, session.id, { mode }),
        );
        return true;
      } catch (error) {
        notify(
          "command-failed",
          "Permissions could not be changed",
          String(error),
        );
        return false;
      }
    },
    [askConfirmation, configRef, notify, updateOverrides],
  );

  const adoptDraftAccessKey = useCallback(
    (fromKey: string, toKey: string) => {
      if (fromKey === toKey) return;
      updateOverrides((current) => {
        const existing = current[fromKey];
        if (!existing) return current;
        const next = { ...current };
        delete next[fromKey];
        next[toKey] = existing;
        return next;
      });
    },
    [updateOverrides],
  );

  const adoptDraftAccessForSession = useCallback(
    async (draftKey: string, persistedSession: Session) => {
      const draftOverride = overridesRef.current[draftKey];
      if (!draftOverride) return;
      if (draftOverride.mode === "direct") {
        if (isDefaultFullAccess(configRef.current)) {
          updateOverrides((current) =>
            withChatAccessOverride(current, draftKey, undefined),
          );
          return;
        }
        if (!isTauriRuntime()) {
          updateOverrides((current) =>
            migrateDraftAccessOverride(current, draftKey, persistedSession.id, {
              providerId: persistedSession.providerId,
              workspacePath: persistedSession.workspacePath,
              workspaceRevision: persistedSession.workspaceIdentity?.revision,
            }),
          );
          return;
        }
        try {
          const { binding } = await invoke<{
            binding: ChatBinding;
            providerLabel: string;
          }>("get_chat_full_access_scope", { sessionId: persistedSession.id });
          const providerMatches =
            !draftOverride.grant?.providerId ||
            draftOverride.grant.providerId === binding.provider;
          const workspaceMatches =
            !draftOverride.grant?.workspacePath ||
            draftOverride.grant.workspacePath === persistedSession.workspacePath;
          if (!providerMatches || !workspaceMatches) {
            updateOverrides((current) =>
              withChatAccessOverride(current, draftKey, undefined),
            );
            return;
          }
          const granted = await invoke<boolean>("set_chat_access_mode", {
            sessionId: persistedSession.id,
            mode: "direct",
            confirmedBinding: binding,
          });
          updateOverrides((current) =>
            granted
              ? migrateDraftAccessOverride(
                  current,
                  draftKey,
                  persistedSession.id,
                  {
                    providerId: persistedSession.providerId,
                    workspacePath: persistedSession.workspacePath,
                    workspaceRevision:
                      persistedSession.workspaceIdentity?.revision,
                  },
                )
              : withChatAccessOverride(current, draftKey, undefined),
          );
        } catch {
          updateOverrides((current) =>
            withChatAccessOverride(current, draftKey, undefined),
          );
        }
        return;
      }
      if (isTauriRuntime()) {
        try {
          await invoke<boolean>("set_chat_access_mode", {
            sessionId: persistedSession.id,
            mode: draftOverride.mode,
          });
        } catch {
          // Non-fatal: keep frontend override cleared if backend rejected it.
          updateOverrides((current) =>
            withChatAccessOverride(current, draftKey, undefined),
          );
          return;
        }
      }
      updateOverrides((current) =>
        migrateDraftAccessOverride(current, draftKey, persistedSession.id),
      );
    },
    [configRef, updateOverrides],
  );

  return {
    configWithChatAccess,
    resolveTurnAccess,
    changeDefaultApprovalMode,
    setChatAccessMode,
    adoptDraftAccessKey,
    adoptDraftAccessForSession,
  };
}

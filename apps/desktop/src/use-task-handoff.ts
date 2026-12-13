import { useCallback, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  getProviderModel,
  providersForConfig,
  type ChatMode,
  type ChatTaskModelChoice,
  type ChatTaskOrigin,
  type ChatTaskStart,
  type ChatTaskStatus,
  type ChatTaskSuggestion,
  type ChatTaskSuggestionHandlers,
  type GyroConfig,
  type ProviderId,
  type ReasoningEffort,
  type Session,
} from "@gyro-dev/ui";
import type { SessionModelSelection } from "./use-session-model-save";
import { isTauriRuntime } from "./tauri-runtime";

/**
 * Suggested tasks a reply offers (GYRO_TASKS) start in a chat of their own.
 * Which cards were started or dismissed, and which chat each started task
 * opened, lives in this window's storage: it is a convenience on top of the
 * transcript, which stays the record of what was said.
 */
const STORAGE_KEY = "gyro.task-handoff.v1";
/** Enough of the suggesting reply to orient the new chat, not to replay it. */
const SUMMARY_CHARS = 900;

type StoredOrigin = {
  sourceSessionId: string;
  sourceTitle: string;
  withSummary: boolean;
};
type Stored = {
  tasks: Record<string, ChatTaskStatus>;
  origins: Record<string, StoredOrigin>;
};

function readStored(): Stored {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    return {
      tasks: saved?.tasks && typeof saved.tasks === "object" ? saved.tasks : {},
      origins:
        saved?.origins && typeof saved.origins === "object" ? saved.origins : {},
    };
  } catch {
    return { tasks: {}, origins: {} };
  }
}

function writeStored(stored: Stored) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
  } catch {
    // Storage can be unavailable; the cards then simply reappear next launch.
  }
}

/** The task prompt, then a short note from the reply that suggested it. */
export function taskPromptWithContext(
  prompt: string,
  sourceTitle: string,
  reply: string,
) {
  // Plain sentences: list bullets, headings and emphasis marks only add noise
  // once the reply is folded onto one line.
  const note = reply
    .split("\n")
    .map((line) =>
      line
        .trim()
        .replace(/^(?:[#>*-]+|\d+[.)])\s+/, "")
        .replace(/\*\*|__|`/g, ""),
    )
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  const summary =
    note.length > SUMMARY_CHARS
      ? `${note.slice(0, SUMMARY_CHARS - 1).trimEnd()}…`
      : note;
  return summary
    ? `${prompt}\n\n---\nContext from the chat “${sourceTitle}”: ${summary}`
    : prompt;
}

type TaskSend = (
  message: string,
  context: {
    sessionId: string;
    sessionModel: SessionModelSelection;
    workspacePath: string;
    /** A new chat starts normal; continuing here keeps the chat's own mode. */
    mode?: ChatMode;
    preserveDraft: boolean;
    consumeDraftMode: boolean;
  },
) => Promise<boolean | void>;

/** The model and effort the card picked, resolved against this config. */
function sessionModelFor(
  config: GyroConfig,
  start: ChatTaskModelChoice,
): SessionModelSelection {
  const provider = providersForConfig(config).find(
    (item) => item.id === start.providerId,
  );
  const model = provider ? getProviderModel(provider, start.modelId) : undefined;
  return {
    providerId: start.providerId as ProviderId,
    providerLabel: provider?.displayName,
    modelId: start.modelId,
    modelLabel: model?.displayName ?? start.modelId,
    reasoningEffort: start.reasoningEffort as ReasoningEffort | undefined,
  };
}

export function useTaskHandoff({
  config,
  sessions,
  send,
  refreshSessions,
  selectSession,
  onStartedSession,
  notify,
}: {
  config: GyroConfig;
  sessions: Session[];
  send: TaskSend;
  refreshSessions: () => Promise<unknown>;
  selectSession: (sessionId: string) => void;
  /** Put a chat the task started where the source chat is listed. */
  onStartedSession?: (
    sessionId: string,
    sourceSessionId: string,
    workspacePath: string,
  ) => void;
  notify: (kind: "command-failed", title: string, detail: string) => void;
}) {
  const [stored, setStored] = useState(readStored);
  const update = useCallback((change: (current: Stored) => Stored) => {
    setStored((current) => {
      const next = change(current);
      writeStored(next);
      return next;
    });
  }, []);

  const startTask = useCallback(
    async (
      source: { id: string; title: string; workspacePath: string },
      request: {
        task: ChatTaskSuggestion;
        start: ChatTaskStart;
        reply: string;
      },
    ): Promise<string | undefined> => {
      const { task, start, reply } = request;
      if (!isTauriRuntime()) {
        notify(
          "command-failed",
          "Task not started",
          "Suggested tasks start new chats in the desktop app.",
        );
        return;
      }
      const sessionModel = sessionModelFor(config, start);
      try {
        const session = await invoke<Session>("create_desktop_session", {
          ...sessionModel,
          title: task.title,
          workspacePath: source.workspacePath,
        });
        update((current) => ({
          tasks: {
            ...current.tasks,
            [task.id]: {
              status: "started",
              sessionId: session.id,
              chatTitle: task.title,
              chat: "new",
            },
          },
          origins: {
            ...current.origins,
            [session.id]: {
              sourceSessionId: source.id,
              sourceTitle: source.title,
              withSummary: start.includeContext,
            },
          },
        }));
        await refreshSessions();
        onStartedSession?.(session.id, source.id, source.workspacePath);
        const sent = await send(
          start.includeContext
            ? taskPromptWithContext(start.prompt, source.title, reply)
            : start.prompt,
          {
            sessionId: session.id,
            sessionModel,
            workspacePath: source.workspacePath,
            mode: "normal",
            preserveDraft: true,
            consumeDraftMode: false,
          },
        );
        if (sent === false) {
          notify(
            "command-failed",
            "Task chat created, not started",
            `Open “${task.title}” and send the prompt when the provider is ready.`,
          );
        }
        return session.id;
      } catch (error) {
        notify("command-failed", "Task not started", String(error));
        return undefined;
      }
    },
    [config, notify, onStartedSession, refreshSessions, send, update],
  );

  const continueHere = useCallback(
    async (
      session: Session,
      request: { task: ChatTaskSuggestion; start: ChatTaskStart },
    ) => {
      const { task, start } = request;
      const prompt = start.prompt.trim();
      if (!prompt) return;
      if (!isTauriRuntime()) {
        notify(
          "command-failed",
          "Task not started",
          "Suggested tasks run in the desktop app.",
        );
        return;
      }
      try {
        const sent = await send(prompt, {
          sessionId: session.id,
          sessionModel: sessionModelFor(config, start),
          workspacePath: session.workspacePath,
          preserveDraft: true,
          consumeDraftMode: false,
        });
        if (sent === false) {
          notify(
            "command-failed",
            "Task not sent",
            "This chat is busy or its model is unavailable. Send the task here once it is idle.",
          );
          return;
        }
        update((current) => ({
          ...current,
          tasks: {
            ...current.tasks,
            [task.id]: {
              status: "started",
              chat: "current",
              sessionId: session.id,
              chatTitle: session.title,
            },
          },
        }));
      } catch (error) {
        notify("command-failed", "Task not started", String(error));
      }
    },
    [config, notify, send, update],
  );

  const dismissTask = useCallback(
    (task: ChatTaskSuggestion) =>
      update((current) => ({
        ...current,
        tasks: { ...current.tasks, [task.id]: { status: "dismissed" } },
      })),
    [update],
  );

  const chatProps = (
    session?: Session,
  ): {
    taskSuggestions?: ChatTaskSuggestionHandlers;
    taskOrigin?: ChatTaskOrigin;
  } => {
    if (!session) return {};
    const origin = stored.origins[session.id];
    const source = origin
      ? sessions.find((item) => item.id === origin.sourceSessionId)
      : undefined;
    return {
      taskSuggestions: {
        statusFor: (taskId) => {
          const status = stored.tasks[taskId];
          const opened = status?.sessionId
            ? sessions.find((item) => item.id === status.sessionId)
            : undefined;
          return status && opened
            ? { ...status, chatTitle: opened.title }
            : status;
        },
        onStart: (request) =>
          void startTask(
            {
              id: session.id,
              title: session.title,
              workspacePath: session.workspacePath,
            },
            {
              task: request.task,
              start: request.start,
              reply: request.event.message,
            },
          ),
        onContinueHere: ({ task, start }) =>
          void continueHere(session, { task, start }),
        onDismiss: dismissTask,
        onOpenStarted: (task) => {
          const sessionId = stored.tasks[task.id]?.sessionId;
          if (sessionId && sessions.some((item) => item.id === sessionId)) {
            selectSession(sessionId);
          } else {
            notify(
              "command-failed",
              "Chat not found",
              "The chat this task started was deleted.",
            );
          }
        },
      },
      taskOrigin: origin
        ? {
            sourceTitle: source?.title ?? origin.sourceTitle,
            withSummary: origin.withSummary,
            onOpenSource: source
              ? () => selectSession(origin.sourceSessionId)
              : undefined,
          }
        : undefined,
    };
  };

  return { chatProps };
}

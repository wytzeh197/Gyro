// Temporary before/after harness for the chat copy changes. Sample data only; no IPC.
import { createRoot } from "react-dom/client";
import {
  ChatSurface,
  providersForConfig,
  type GyroConfig,
  type SessionEvent,
} from "@gyro-dev/ui";
import "@gyro-dev/ui/styles.css";

const query = new URLSearchParams(location.search);
document.documentElement.dataset.theme =
  query.get("theme") === "light" ? "light" : "dark";
const empty: GyroConfig = {
  commandProfiles: [],
  modelProviders: [],
  telemetryEnabled: false,
  requireCommandApproval: false,
  requireFileEditApproval: false,
};
const config: GyroConfig = {
  ...empty,
  selectedProviderId: "openai",
  modelProviders: providersForConfig(empty).map((provider) => ({
    ...provider,
    enabled: provider.id === "openai",
    authStatus: provider.id === "openai" ? "connected" : provider.authStatus,
  })),
};
const stamp = new Date(Date.now() - 42_000).toISOString();
const event = (
  id: string,
  kind: SessionEvent["kind"],
  message: string,
  payload = {},
  turnId: string | undefined = "turn",
): SessionEvent => ({
  id,
  sessionId: "main",
  turnId,
  kind,
  message,
  payload,
  createdAt: stamp,
});
const call = (
  callId: string,
  capabilityId: string,
  status: string,
  summary: string,
  resource?: { id: string; kind: string; label: string },
  turnId?: string,
) =>
  event(callId, "system-event", summary, {
    schema: "gyro.capability.v1",
    kind: "capability-call",
    callId,
    capabilityId,
    providerId: "openai",
    policyRevision: 1,
    status,
    summary,
    resource,
  }, turnId);
const events: SessionEvent[] = [
  // Calls that arrive outside a turn render as capability activity cards.
  call("l1", "workspace-read", "completed", "Opened CHANGELOG.md for review", {
    id: "ide",
    kind: "ide",
    label: "CHANGELOG.md",
  }, ""),
  call("l2", "workspace-git-status", "completed", "3 files changed on v0.2.2", undefined, ""),
  event("user", "user-message", "Tidy up the release notes for v0.2.2 and open the changelog."),
  call("c1", "workspace-read", "completed", "Read CHANGELOG.md", {
    id: "ws",
    kind: "workspace",
    label: "CHANGELOG.md",
  }),
  call("c2", "workspace-search", "completed", "Searched for \"v0.2.2\""),
  call("c3", "workspace-git-log", "completed", "Listed the last 20 commits"),
  call("c4", "workspace-diff", "completed", "Compared v0.2.1 with HEAD"),
  event("reply", "assistant-message", "The release notes are drafted in CHANGELOG.md. Publishing them needs your approval.", {
    kind: "provider-response",
    status: "done",
  }),
  event("done", "system-event", "Completed", { kind: "provider-status", status: "done", durationMs: 42000 }),
];

createRoot(document.getElementById("root")!).render(
  <div
    style={{
      height: "100dvh",
      display: "flex",
      flexDirection: "column",
      background: "var(--gyro-app)",
    }}
  >
    <ChatSurface
      config={config}
      events={events}
      paneKey="main"
      sessionTitle="Release notes"
      workspacePath="/fixture/Gyro"
      sessionModel={{ providerId: "openai", modelId: "gpt-6-astra", reasoningEffort: "high" }}
      sessionGoal={{
        text: "Ship the v0.2.2 release notes",
        status: "active",
        createdAt: stamp,
        updatedAt: new Date().toISOString(),
        run: {
          id: "fixture",
          status: "waiting-approval",
          startedAt: stamp,
          reason: "Publishing the release needs your approval.",
        },
      }}
      isGoalModeActive
      onGoalAction={() => undefined}
      onSend={() => undefined}
      shellReady
    />
  </div>,
);

import { pendingSubagentApprovals } from "./subagents.ts";
import {
  isChatQuestionDismissed,
  latestChatQuestions,
} from "./chat-questions.ts";
import type { Session, SessionEvent } from "./types";

function payloadOf(event: SessionEvent): Record<string, unknown> {
  return event.payload &&
    typeof event.payload === "object" &&
    !Array.isArray(event.payload)
    ? (event.payload as Record<string, unknown>)
    : {};
}

function turnId(event: SessionEvent) {
  const payloadTurnId = payloadOf(event).turnId;
  return (
    event.turnId ??
    (typeof payloadTurnId === "string" ? payloadTurnId : undefined)
  );
}

function latestNativeTurnEvents(events: SessionEvent[]) {
  const start = events.findLastIndex((event) => event?.kind === "user-message");
  if (start < 0 || payloadOf(events[start]!).historical === true) return [];
  const currentTurnId = turnId(events[start]!) ?? events[start]!.id;
  const currentTurn: SessionEvent[] = [];
  for (let index = start; index < events.length; index++) {
    const event = events[index];
    if (!event || payloadOf(event).historical === true) continue;
    const owner = turnId(event);
    if (!owner || owner === currentTurnId) currentTurn.push(event);
  }
  return currentTurn;
}

/** Provider requests expire with the run that was interrupted. File proposals stay reviewable. */
export function reconcileInterruptedProviderApprovals(events: SessionEvent[]) {
  const interruptedTurns = new Set<string>();
  for (const event of events) {
    const payload = payloadOf(event);
    const turn = turnId(event);
    if (
      turn &&
      event.kind === "system-event" &&
      payload.kind === "provider-status" &&
      payload.status === "failed" &&
      payload.recoveryKind === "interrupted" &&
      payload.historical !== true
    ) {
      interruptedTurns.add(`${event.sessionId}:${turn}`);
    }
  }
  if (!interruptedTurns.size) return events;
  return events.map((event) => {
    if (event.kind !== "approval-requested") return event;
    const payload = payloadOf(event);
    if (
      !interruptedTurns.has(`${event.sessionId}:${turnId(event)}`) ||
      payload.historical === true ||
      (payload.kind !== "provider-tool-approval" && payload.kind !== "capability-approval") ||
      !["pending", "waiting", "requested"].includes(String(payload.status ?? "pending"))
    ) {
      return event;
    }
    return {
      ...event,
      payload: {
        ...payload,
        status: "cancelled",
        error: "This turn ended before the approval was decided.",
      },
    };
  });
}

/** Navigation reflects the latest turn's reconciled approvals, never imported history. */
export function pendingSessionApprovals(events: SessionEvent[]) {
  const turn = latestNativeTurnEvents(events);
  if (!turn.some((event) => event.kind === "approval-requested")) return [];
  return pendingSubagentApprovals(reconcileInterruptedProviderApprovals(turn));
}

export function sessionApprovalCounts(
  sessions: Session[],
  eventsBySessionId: Record<string, SessionEvent[]>,
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const session of sessions) {
    const count = new Set(
      pendingSessionApprovals(eventsBySessionId[session.id] ?? []).map(
        (event) => {
          const payload = payloadOf(event);
          return payload?.proposalId
            ? `proposal:${payload.proposalId}`
            : payload?.approvalId
              ? `approval:${payload.approvalId}`
              : event.id;
        },
      ),
    ).size;
    if (count) counts[session.id] = count;
  }
  return counts;
}

/** Match the question popup, including waiting until a reply finishes streaming. */
export function pendingSessionQuestions(events: SessionEvent[]) {
  return latestChatQuestions(latestNativeTurnEvents(events));
}

export function sessionQuestionCounts(
  sessions: Session[],
  eventsBySessionId: Record<string, SessionEvent[]>,
  sendingSessionIds: string[] = [],
  resolvedQuestionIdsBySessionId: Record<string, string> = {},
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const session of sessions) {
    if (sendingSessionIds.includes(session.id)) continue;
    const request = pendingSessionQuestions(
      eventsBySessionId[session.id] ?? [],
    );
    // A skipped question no longer waits on the user, so it shows no badge.
    if (
      request &&
      request.id !== resolvedQuestionIdsBySessionId[session.id] &&
      !isChatQuestionDismissed(session.id, request.id)
    ) {
      counts[session.id] = request.questions.length;
    }
  }
  return counts;
}

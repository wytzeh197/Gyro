import type { ProviderChatStreamEvent, SessionEvent } from "@gyro-dev/ui";

export const MAX_CHAT_RESPONSE_CHARS = 64_000;
export const CHAT_RESPONSE_TRUNCATION_SUFFIX = "...";
/** Bounded refresh/optimistic transport; never a limit on display history. */
export const MAX_CHAT_EVENT_RENDER_COUNT = 400;
/** Legacy explicit buffer cap; display history is never pruned to this size. */
export const MAX_CHAT_EVENT_HOLD_COUNT = 2_500;
/**
 * How many out-of-order events a turn may hold before the missing sequence is
 * treated as lost. The previous bound of 64 worked for dense token streams but
 * left tool-sparse turns frozen for a long time when a single IPC frame dropped
 * — the rail stopped while the backend kept working. A smaller bound recovers
 * mid-turn without waiting for the terminal event.
 */
const MAX_PENDING_STREAM_EVENTS_PER_TURN = 8;
const MAX_STREAM_TURN_ORDER_STATES = 256;
export const PROVIDER_STREAM_GAP_WAIT_MS = 500;

type ProviderStreamSequence = {
  nextSequence: number;
  pending: Map<number, ProviderChatStreamEvent>;
  terminal: boolean;
  pendingSince?: number;
};

export type ProviderStreamOrderState = Map<string, ProviderStreamSequence>;

export function orderProviderChatStreamEvent(
  state: ProviderStreamOrderState,
  event: ProviderChatStreamEvent,
  receivedAt = performance.now(),
) {
  if (!Number.isSafeInteger(event.sequence) || event.sequence < 0) {
    return [event];
  }
  const key = `${event.sessionId}:${event.turnId ?? "turn"}`;
  let sequence = state.get(key);
  if (sequence?.terminal && event.phase === "started" && event.sequence === 0) {
    state.delete(key);
    sequence = undefined;
  }
  if (!sequence) {
    if (state.size >= MAX_STREAM_TURN_ORDER_STATES) {
      // Completed history must not evict the ordering state of a still-live
      // background turn, which would let duplicate late frames paint again.
      const oldestKey = Array.from(state).find(([, turn]) => turn.terminal)?.[0]
        ?? state.keys().next().value;
      if (oldestKey) {
        state.delete(oldestKey);
      }
    }
    sequence = {
      nextSequence: event.phase === "started" ? 0 : event.sequence,
      pending: new Map(),
      terminal: false,
    };
    state.set(key, sequence);
  }
  if (sequence.terminal) {
    return [];
  }
  if (event.sequence < sequence.nextSequence) {
    return [];
  }
  if (!sequence.pending.has(event.sequence)) {
    sequence.pending.set(event.sequence, event);
  }
  const receivedTerminalEvent =
    event.phase === "completed" ||
    event.phase === "failed" ||
    event.phase === "cancelled";
  const recoverFromTerminalGap =
    receivedTerminalEvent && event.sequence > sequence.nextSequence;
  if (
    sequence.pending.size > MAX_PENDING_STREAM_EVENTS_PER_TURN &&
    !recoverFromTerminalGap
  ) {
    // Keep a permanently missing sequence from growing this buffer without
    // bound during a long-running provider turn.
    sequence.nextSequence = Math.min(...sequence.pending.keys());
  }

  return drainProviderStreamSequence(sequence, recoverFromTerminalGap, receivedAt);
}

function drainProviderStreamSequence(
  sequence: ProviderStreamSequence,
  recoverFromTerminalGap: boolean,
  now: number,
) {
  const ordered: ProviderChatStreamEvent[] = [];
  if (recoverFromTerminalGap) {
    // A terminal event is the last chance to drain a turn. If an IPC message
    // was lost, preserve every event that did arrive and advance past gaps
    // instead of leaving the UI permanently stuck in a running state.
    const availableSequences = Array.from(sequence.pending.keys()).sort(
      (first, second) => first - second,
    );
    for (const availableSequence of availableSequences) {
      const next = sequence.pending.get(availableSequence);
      sequence.pending.delete(availableSequence);
      sequence.nextSequence = availableSequence + 1;
      if (next) {
        ordered.push(next);
        if (isTerminalStreamEvent(next)) break;
      }
    }
  } else {
    while (sequence.pending.has(sequence.nextSequence)) {
      const next = sequence.pending.get(sequence.nextSequence);
      sequence.pending.delete(sequence.nextSequence);
      sequence.nextSequence += 1;
      if (next) {
        ordered.push(next);
        if (isTerminalStreamEvent(next)) break;
      }
    }
  }
  if (ordered.some(isTerminalStreamEvent)) {
    sequence.pending.clear();
    sequence.terminal = true;
  }
  sequence.pendingSince = sequence.pending.size
    ? sequence.pendingSince ?? now
    : undefined;
  return ordered;
}

function isTerminalStreamEvent(event: ProviderChatStreamEvent) {
  return event.phase === "completed" || event.phase === "failed" || event.phase === "cancelled";
}

export function nextProviderStreamGapDeadline(state: ProviderStreamOrderState) {
  let deadline: number | undefined;
  for (const sequence of state.values()) {
    if (sequence.pendingSince === undefined) continue;
    const candidate = sequence.pendingSince + PROVIDER_STREAM_GAP_WAIT_MS;
    deadline = deadline === undefined ? candidate : Math.min(deadline, candidate);
  }
  return deadline;
}

/** A sparse turn must recover even if no ninth frame or terminal event arrives.
 * The grace period permits ordinary IPC reordering; it cannot recover a frame
 * that was lost, so final transcript reconciliation stays authoritative. */
export function flushExpiredProviderStreamGaps(
  state: ProviderStreamOrderState,
  now = performance.now(),
) {
  const ordered: ProviderChatStreamEvent[] = [];
  for (const sequence of state.values()) {
    if (sequence.pendingSince !== undefined && now - sequence.pendingSince >= PROVIDER_STREAM_GAP_WAIT_MS) {
      ordered.push(...drainProviderStreamSequence(sequence, true, now));
    }
  }
  return ordered;
}

type SessionEventsSetter = (
  value: SessionEvent[] | ((current: SessionEvent[]) => SessionEvent[]),
) => void;

type StreamDeltaEvent = {
  streamEvent: ProviderChatStreamEvent;
  textDelta: string;
  turnId: string;
};

type PendingStreamDeltaEvent = {
  chunks: string[];
  streamEvent: ProviderChatStreamEvent;
  turnId: string;
};

/** Display history is complete unless an explicit transient-buffer cap is supplied. */
export function limitSessionEventsForUi(
  events: SessionEvent[],
  maxEvents: number = Number.POSITIVE_INFINITY,
) {
  if (events.length <= maxEvents) {
    return events;
  }
  const sessionCreated = events.find(
    (event) => event.kind === "session-created",
  );
  const recentEvents = events.slice(Math.max(0, events.length - maxEvents));
  if (
    sessionCreated &&
    !recentEvents.some((event) => event.id === sessionCreated.id)
  ) {
    return [sessionCreated, ...recentEvents.slice(1)];
  }
  return recentEvents;
}

export function limitOptimisticSessionEvents(events: SessionEvent[]) {
  return limitSessionEventsForUi(events, MAX_CHAT_EVENT_RENDER_COUNT);
}

export function mergePersistedAndOptimisticEvents(
  persistedEvents: SessionEvent[],
  optimisticEvents?: SessionEvent[],
  maxEvents: number = Number.POSITIVE_INFINITY,
) {
  // Terminal recovery replaces only the interrupted stream snapshot. Matching
  // its original position (including timestamp) leaves a new retry on the same
  // turn visible even though each attempt restarts its timeline counter.
  const recoveredPositions = new Set(
    persistedEvents
      .filter((event) => recordFromUnknown(event.payload)?.partialResponse === true)
      .map(recoveryPositionKey)
      .filter((key): key is string => key !== undefined),
  );
  const isRecoveredStream = (event: SessionEvent) => {
    const payload = recordFromUnknown(event.payload);
    return (
      (payload?.kind === "provider-stream" ||
        (isProviderActivityEvent(event) && payload?.activityKind === "commentary" &&
          payload.partialResponse !== true)) &&
      recoveredPositions.has(recoveryPositionKey(event) ?? "")
    );
  };
  if (recoveredPositions.size > 0) {
    optimisticEvents = optimisticEvents?.filter((event) => !isRecoveredStream(event));
    // Page merging can already include the live copy in its first argument,
    // even after the optimistic buffer has been cleared.
    persistedEvents = persistedEvents.filter((event) => !isRecoveredStream(event));
  }
  if (!optimisticEvents || optimisticEvents.length === 0) {
    return persistedEvents;
  }
  const segmentedActivityTurnIds = new Set(
    optimisticEvents
      .filter((event) => {
        const payload = recordFromUnknown(event.payload);
        return (
          isProviderActivityEvent(event) &&
          payload?.activityKind === "commentary" &&
          typeof payload.activityId === "string" &&
          payload.activityId.includes("::continuation::") &&
          Boolean(event.turnId)
        );
      })
      .map((event) => `${event.sessionId}:${event.turnId}`),
  );
  const merged = limitSessionEventsForUi(persistedEvents, maxEvents).filter(
    (event) =>
      !(
        event.turnId &&
        segmentedActivityTurnIds.has(`${event.sessionId}:${event.turnId}`) &&
        isProviderActivityEvent(event)
      ),
  );
  const seenEventIds = new Set<string>();
  const userTurnIds = new Set<string>();
  const userMessages = new Set<string>();
  const providerStatusTurnIds = new Set<string>();
  const assistantTurnIds = new Set<string>();
  const providerActivityKeys = new Set<string>();
  for (const event of merged) {
    const scopedId = `${event.sessionId}:${event.id}`;
    const scopedTurn = `${event.sessionId}:${event.turnId}`;
    const scopedMessage = `${event.sessionId}:${event.message}`;
    seenEventIds.add(scopedId);
    if (event.kind === "user-message") {
      if (event.turnId) {
        userTurnIds.add(scopedTurn);
      }
      if (!event.turnId) {
        userMessages.add(scopedMessage);
      }
    } else if (isProviderStatusEvent(event) && event.turnId) {
      providerStatusTurnIds.add(scopedTurn);
    } else if (event.kind === "assistant-message" && event.turnId) {
      assistantTurnIds.add(scopedTurn);
    } else if (isProviderActivityEvent(event)) {
      providerActivityKeys.add(providerActivityKey(event));
    }
  }
  for (const event of optimisticEvents) {
    const scopedId = `${event.sessionId}:${event.id}`;
    const scopedTurn = `${event.sessionId}:${event.turnId}`;
    const scopedMessage = `${event.sessionId}:${event.message}`;
    const hasSameId = seenEventIds.has(scopedId);
    const hasSameTurnUser =
      event.kind === "user-message" &&
      (event.turnId
        ? userTurnIds.has(scopedTurn)
        : userMessages.has(scopedMessage));
    const hasSameTurnProviderStatus =
      isProviderStatusEvent(event) &&
      Boolean(event.turnId && providerStatusTurnIds.has(scopedTurn));
    const hasSameTurnAssistant =
      event.kind === "assistant-message" &&
      Boolean(event.turnId && assistantTurnIds.has(scopedTurn));
    const hasSameProviderActivity =
      isProviderActivityEvent(event) &&
      providerActivityKeys.has(providerActivityKey(event));
    if (hasSameId) {
      const transientPreview = recordFromUnknown(event.payload)?.editorPreview;
      if (transientPreview) {
        const index = merged.findIndex(
          (stored) => stored.sessionId === event.sessionId && stored.id === event.id,
        );
        const persisted = merged[index];
        if (persisted) {
          merged[index] = {
            ...persisted,
            payload: {
              ...recordFromUnknown(persisted.payload),
              editorPreview: transientPreview,
            },
          };
        }
      }
    }
    if (
      !hasSameId &&
      !hasSameTurnUser &&
      !hasSameTurnProviderStatus &&
      !hasSameTurnAssistant &&
      !hasSameProviderActivity
    ) {
      merged.push(event);
      seenEventIds.add(scopedId);
      if (event.kind === "user-message") {
        if (event.turnId) {
          userTurnIds.add(scopedTurn);
        }
        if (!event.turnId) {
          userMessages.add(scopedMessage);
        }
      } else if (isProviderStatusEvent(event) && event.turnId) {
        providerStatusTurnIds.add(scopedTurn);
      } else if (event.kind === "assistant-message" && event.turnId) {
        assistantTurnIds.add(scopedTurn);
      } else if (isProviderActivityEvent(event)) {
        providerActivityKeys.add(providerActivityKey(event));
      }
    }
  }
  const timelineIndex = buildTimelineIndex(optimisticEvents);
  const timeline = [...merged, ...optimisticEvents];
  return limitSessionEventsForUi(
    merged.map((event) => {
      const optimistic = findTimelineMatch(timelineIndex, event);
      return optimistic
        ? preserveFirstSeenTimelineMetadata(optimistic, event, timeline)
        : event;
    }),
    maxEvents,
  );
}

function recoveryPositionKey(event: SessionEvent) {
  const payload = recordFromUnknown(event.payload);
  const order = canonicalTimelineOrder(payload?.timelineOrder);
  const createdAt = payload?.timelineCreatedAt;
  return event.turnId && order !== undefined && typeof createdAt === "string" && createdAt
    ? `${event.sessionId}:${event.turnId}:${order}:${createdAt}`
    : undefined;
}

type TimelineMatch = { event: SessionEvent; index: number };

type TimelineIndex = {
  byId: Map<string, TimelineMatch>;
  assistantByTurn: Map<string, TimelineMatch>;
  activityByKey: Map<string, TimelineMatch>;
};

/// Index optimistic events by each rule `sameTimelineEvent` matches on.
///
/// It replaces a linear scan run once per persisted event, with payload parsing
/// inside the comparison — quadratic in the render window, on the path every
/// session open takes. A full window against a full set of optimistic events
/// was on the order of a hundred thousand comparisons to place a handful of
/// matches.
///
/// Each map keeps the earliest candidate and the lookup takes the earliest
/// across all three, so the match is still the one `find` would have returned.
export function buildTimelineIndex(events: SessionEvent[]): TimelineIndex {
  const byId = new Map<string, TimelineMatch>();
  const assistantByTurn = new Map<string, TimelineMatch>();
  const activityByKey = new Map<string, TimelineMatch>();
  events.forEach((event, index) => {
    const match = { event, index };
    const scopedId = `${event.sessionId}:${event.id}`;
    const scopedTurn = `${event.sessionId}:${event.turnId}`;
    if (!byId.has(scopedId)) {
      byId.set(scopedId, match);
    }
    // `sameTimelineEvent` requires the candidate's own turn id before it will
    // match on anything but the event id.
    if (!event.turnId) {
      return;
    }
    if (event.kind === "assistant-message") {
      if (!assistantByTurn.has(scopedTurn)) {
        assistantByTurn.set(scopedTurn, match);
      }
    } else if (isProviderActivityEvent(event)) {
      const key = providerActivityKey(event);
      if (!activityByKey.has(key)) {
        activityByKey.set(key, match);
      }
    }
  });
  return { byId, assistantByTurn, activityByKey };
}

export function findTimelineMatch(index: TimelineIndex, event: SessionEvent) {
  let earliest = index.byId.get(`${event.sessionId}:${event.id}`);
  if (event.turnId) {
    const keyed =
      event.kind === "assistant-message"
        ? index.assistantByTurn.get(`${event.sessionId}:${event.turnId}`)
        : isProviderActivityEvent(event)
          ? index.activityByKey.get(providerActivityKey(event))
          : undefined;
    if (keyed && (!earliest || keyed.index < earliest.index)) {
      earliest = keyed;
    }
  }
  return earliest?.event;
}

/**
 * Capability events arrive outside the provider stream. Give new calls an
 * explicit position after the text/activity already observed, so moving a
 * growing assistant event cannot change which sequence they inherit.
 */
export function mergeLiveCapabilityEvent(
  events: SessionEvent[],
  incoming: SessionEvent,
) {
  const existing = events.find(
    (event) =>
      event.sessionId === incoming.sessionId && event.id === incoming.id,
  );
  if (existing) {
    return mergeProviderResponseEvents(events, [incoming]);
  }
  const incomingPayload = recordFromUnknown(incoming.payload);
  const firstCall =
    typeof incomingPayload?.callId === "string"
      ? events.find(
          (event) =>
            event.sessionId === incoming.sessionId &&
            event.turnId === incoming.turnId &&
            recordFromUnknown(event.payload)?.callId === incomingPayload.callId,
        )
      : undefined;
  // The broker stamps the same durable clock as the provider stream. Status
  // records for one call keep that call's first position.
  if (canonicalTimelineOrder(incomingPayload?.timelineOrder) !== undefined) {
    return [...events, firstCall
      ? preserveFirstSeenTimelineMetadata(firstCall, incoming, events)
      : { ...incoming, createdAt: typeof incomingPayload?.timelineCreatedAt === "string"
          ? incomingPayload.timelineCreatedAt : incoming.createdAt }];
  }
  const firstSequence = recordFromUnknown(firstCall?.payload)?.timelineSequence;
  if (typeof firstSequence === "number" && Number.isFinite(firstSequence)) {
    return [
      ...events,
      {
        ...incoming,
        payload: { ...incomingPayload, timelineSequence: firstSequence },
      },
    ];
  }
  let sequence = 0;
  for (const event of events) {
    if (
      event.sessionId !== incoming.sessionId ||
      event.turnId !== incoming.turnId
    ) {
      continue;
    }
    const payload = recordFromUnknown(event.payload);
    const segments = Array.isArray(payload?.segments) ? payload.segments : [];
    for (const value of [
      payload?.timelineSequence,
      payload?.providerSequence,
      ...segments.map((segment) => recordFromUnknown(segment)?.sequence),
    ]) {
      if (typeof value === "number" && Number.isFinite(value)) {
        sequence = Math.max(sequence, value);
      }
    }
  }
  // Provider frames use integers. Calls between frames share a half step and
  // retain arrival order; never advance into the next provider frame.
  const timelineSequence = Math.floor(sequence) + 0.5;
  return [
    ...events,
    {
      ...incoming,
      payload: { ...recordFromUnknown(incoming.payload), timelineSequence },
    },
  ];
}

export function resetStreamingAssistantForRetry(
  events: SessionEvent[],
  turnId: string,
) {
  return events.filter((event) => {
    if (event.turnId !== turnId) {
      return true;
    }
    const payload = recordFromUnknown(event.payload);
    if (event.kind === "assistant-message") {
      return payload?.streaming !== true;
    }
    // Native providers may reuse item ids on a retry. Retire their live
    // commentary so the new attempt receives its own timestamp and text.
    return !(isProviderActivityEvent(event) && payload?.activityKind === "commentary" &&
      payload.partialResponse !== true && typeof payload.providerSequence === "number");
  });
}

/** Keep a reply already delivered to this window when an older disk read returns
 * after it. The next fresh read will contain the saved event as well. */
export function preserveDeliveredResponses(
  refreshedEvents: SessionEvent[],
  currentEvents: SessionEvent[],
) {
  const visibleTurns = new Set(
    refreshedEvents
      .filter((event) => event.turnId)
      .map((event) => `${event.sessionId}:${event.turnId}`),
  );
  const delivered = currentEvents.filter((event) => {
    const payload = recordFromUnknown(event.payload);
    return (
      event.kind === "assistant-message" &&
      payload?.kind === "provider-response" &&
      // Imported messages are already durable, separate source records. They
      // must not enter the live-response merge that folds one reply per turn.
      payload?.historical !== true &&
      visibleTurns.has(`${event.sessionId}:${event.turnId}`)
    );
  });
  return delivered.length
    ? mergeProviderResponseEvents(refreshedEvents, delivered)
    : refreshedEvents;
}

export function mergeProviderResponseEvents(
  currentEvents: SessionEvent[],
  responseEvents: SessionEvent[],
) {
  const completedAssistantMessages = new Set(
    responseEvents
      .filter((event) => event.kind === "assistant-message")
      .map((event) =>
        JSON.stringify([event.sessionId, event.turnId, event.message.trim()]),
      ),
  );
  let merged = currentEvents.filter((event) => {
    if (!isProviderActivityEvent(event)) {
      return true;
    }
    const payload = recordFromUnknown(event.payload);
    return !(
      payload?.activityKind === "commentary" &&
      completedAssistantMessages.has(
        JSON.stringify([event.sessionId, event.turnId, event.message.trim()]),
      )
    );
  });
  for (const responseEvent of responseEvents) {
    if (isProviderActivityEvent(responseEvent)) {
      const responsePayload = recordFromUnknown(responseEvent.payload);
      const responseActivityId = responsePayload?.activityId;
      const responseLabel = responsePayload?.label;
      if (
        responsePayload?.activityKind === "commentary" &&
        typeof responseActivityId === "string" &&
        typeof responseLabel === "string"
      ) {
        const commentarySegments = merged.filter((event) => {
          const payload = recordFromUnknown(event.payload);
          return (
            event.sessionId === responseEvent.sessionId &&
            event.turnId === responseEvent.turnId &&
            isProviderActivityEvent(event) &&
            payload?.activityKind === "commentary" &&
            typeof payload.activityId === "string" &&
            (payload.activityId === responseActivityId ||
              payload.activityId.startsWith(
                `${responseActivityId}::continuation::`,
              ))
          );
        });
        const segmentedLabel = commentarySegments
          .map((event) => {
            const payload = recordFromUnknown(event.payload);
            return typeof payload?.label === "string"
              ? payload.label
              : event.message;
          })
          .join("");
        if (commentarySegments.length > 1 && segmentedLabel === responseLabel) {
          continue;
        }
      }
    }
    const findMatchingEvent = (event: SessionEvent) => {
      if (event.sessionId !== responseEvent.sessionId) {
        return false;
      }
      if (event.id === responseEvent.id) {
        return true;
      }
      if (!event.turnId || event.turnId !== responseEvent.turnId) {
        return false;
      }
      if (isProviderStatusEvent(responseEvent)) {
        return isProviderStatusEvent(event);
      }
      if (responseEvent.kind === "assistant-message") {
        return event.kind === "assistant-message";
      }
      if (isProviderActivityEvent(responseEvent)) {
        return (
          isProviderActivityEvent(event) &&
          providerActivityKey(event) === providerActivityKey(responseEvent)
        );
      }
      return false;
    };
    const existingIndex = isProviderStatusEvent(responseEvent)
      ? merged.findLastIndex(findMatchingEvent)
      : merged.findIndex(findMatchingEvent);
    if (existingIndex >= 0) {
      const existing = merged[existingIndex];
      if (!existing) {
        continue;
      }
      if (existing === responseEvent) {
        continue;
      }
      const next = merged.slice();
      next[existingIndex] =
        isProviderStatusEvent(existing) && isProviderStatusEvent(responseEvent)
          ? mergeProviderStatusAttemptTiming(existing, responseEvent)
          : preserveFirstSeenTimelineMetadata(existing, responseEvent, merged);
      merged = next;
      continue;
    }
    merged = [...merged, responseEvent];
  }
  return merged;
}

function mergeProviderStatusAttemptTiming(
  current: SessionEvent,
  response: SessionEvent,
) {
  const currentPayload = recordFromUnknown(current.payload) ?? {};
  const responsePayload = recordFromUnknown(response.payload) ?? {};
  const startedAt =
    typeof responsePayload.startedAt === "string"
      ? responsePayload.startedAt
      : typeof currentPayload.startedAt === "string"
        ? currentPayload.startedAt
        : current.createdAt;
  const completedAt =
    typeof responsePayload.completedAt === "string"
      ? responsePayload.completedAt
      : response.createdAt;
  const startedAtMs = Date.parse(startedAt);
  const completedAtMs = Date.parse(completedAt);
  const durationMs =
    typeof responsePayload.durationMs === "number"
      ? responsePayload.durationMs
      : typeof currentPayload.durationMs === "number"
        ? currentPayload.durationMs
        : Number.isFinite(startedAtMs) && Number.isFinite(completedAtMs)
          ? Math.max(0, completedAtMs - startedAtMs)
          : undefined;
  return {
    ...response,
    payload: {
      ...responsePayload,
      completedAt,
      durationMs,
      startedAt,
    },
  };
}

export function isProviderStatusEvent(event: SessionEvent) {
  const payload = recordFromUnknown(event.payload);
  return event.kind === "system-event" && payload?.kind === "provider-status";
}

export function isProviderActivityEvent(event: SessionEvent) {
  const payload = recordFromUnknown(event.payload);
  return event.kind === "system-event" && payload?.kind === "provider-activity";
}

function providerActivityKey(event: SessionEvent) {
  const payload = recordFromUnknown(event.payload);
  return `${event.sessionId}:${event.turnId ?? "turn"}:${String(payload?.activityId ?? payload?.label ?? event.id)}`;
}

/// The match rule `buildTimelineIndex` encodes.
///
/// Kept as the readable statement of the rule, and exported so the index can be
/// checked against it directly rather than against a description of it.
export function sameTimelineEvent(first: SessionEvent, second: SessionEvent) {
  if (first.sessionId !== second.sessionId) {
    return false;
  }
  if (first.id === second.id) {
    return true;
  }
  if (!first.turnId || first.turnId !== second.turnId) {
    return false;
  }
  if (
    first.kind === "assistant-message" &&
    second.kind === "assistant-message"
  ) {
    return true;
  }
  return (
    isProviderActivityEvent(first) &&
    isProviderActivityEvent(second) &&
    providerActivityKey(first) === providerActivityKey(second)
  );
}

function preserveFirstSeenTimelineMetadata(
  firstSeen: SessionEvent,
  updated: SessionEvent,
  timeline: SessionEvent[],
): SessionEvent {
  const firstPayload = recordFromUnknown(firstSeen.payload) ?? {};
  const updatedPayload = { ...recordFromUnknown(updated.payload) };
  // A stale durable page or delayed start frame cannot reopen an operation
  // that already finished. New invocations have their own activity identity.
  if (
    firstSeen.sessionId === updated.sessionId &&
    firstSeen.turnId === updated.turnId &&
    firstPayload.kind === "provider-activity" &&
    updatedPayload.kind === "provider-activity" &&
    (firstSeen.id === updated.id ||
      (typeof firstPayload.activityId === "string" &&
        firstPayload.activityId === updatedPayload.activityId)) &&
    ["done", "completed", "failed", "cancelled", "denied", "stopped"].includes(String(firstPayload.status)) &&
    ["running", "queued", "requested", "waiting"].includes(String(updatedPayload.status))
  ) {
    updatedPayload.status = firstPayload.status;
  }
  // Status-only frames and durable snapshots can omit counts already measured
  // for this operation. Carry them only within the same chat, turn and file.
  const fileKinds = ["file", "create", "edit", "delete", "move"];
  const firstPath = firstPayload.path ?? firstPayload.detail;
  const updatedPath = updatedPayload.path ?? updatedPayload.detail;
  if (
    firstSeen.sessionId === updated.sessionId &&
    firstSeen.turnId === updated.turnId &&
    (firstSeen.id === updated.id ||
      (typeof firstPayload.activityId === "string" &&
        firstPayload.activityId === updatedPayload.activityId)) &&
    firstPayload.kind === "provider-activity" &&
    updatedPayload.kind === "provider-activity" &&
    fileKinds.includes(String(firstPayload.activityKind)) &&
    fileKinds.includes(String(updatedPayload.activityKind)) &&
    typeof firstPath === "string" &&
    firstPath.length > 0 &&
    firstPath === updatedPath
  ) {
    for (const key of ["additions", "deletions"] as const) {
      const previous = firstPayload[key];
      if (
        updatedPayload[key] == null &&
        typeof previous === "number" &&
        Number.isSafeInteger(previous) &&
        previous >= 0
      ) {
        updatedPayload[key] = previous;
      }
    }
  }
  const firstOrder = canonicalTimelineOrder(firstPayload.timelineOrder);
  const updatedOrder = canonicalTimelineOrder(updatedPayload.timelineOrder);
  if (updatedOrder !== undefined) {
    const closing = updated.kind === "assistant-message" && updatedPayload.kind === "provider-response";
    const useFirst = !closing && firstOrder !== undefined && firstOrder < updatedOrder;
    return {
      ...updated,
      createdAt: useFirst ? firstSeen.createdAt
        : typeof updatedPayload.timelineCreatedAt === "string"
          ? updatedPayload.timelineCreatedAt : updated.createdAt,
      payload: {
        ...updatedPayload,
        timelineOrder: useFirst ? firstOrder : updatedOrder,
        ...(useFirst && typeof firstPayload.timelineCreatedAt === "string"
          ? { timelineCreatedAt: firstPayload.timelineCreatedAt } : {}),
      },
    };
  }
  // A durable final reply can replace a title, partial stream, or preamble.
  // Its text is different, so neither the old offsets nor its early position
  // describe this answer. Live and durable sequences also use different
  // counters: place the replacement after this turn's observed work.
  if (
    updated.kind === "assistant-message" &&
    updatedPayload.kind === "provider-response" &&
    (firstSeen.message !== updated.message ||
      (!Array.isArray(updatedPayload.segments) &&
        (!Array.isArray(firstPayload.segments) ||
          firstPayload.segments.length < 2)))
  ) {
    let lastSequence = 0;
    for (const event of timeline) {
      if (
        event.sessionId !== updated.sessionId ||
        event.turnId !== updated.turnId ||
        event.kind === "assistant-message"
      ) {
        continue;
      }
      const payload = recordFromUnknown(event.payload);
      for (const sequence of [
        payload?.timelineSequence,
        payload?.providerSequence,
      ]) {
        if (typeof sequence === "number" && Number.isSafeInteger(sequence)) {
          lastSequence = Math.max(lastSequence, sequence);
        }
      }
    }
    return {
      ...updated,
      payload: {
        ...updatedPayload,
        timelineSequence: Math.max(
          lastSequence + 1,
          typeof updatedPayload.timelineSequence === "number"
            ? updatedPayload.timelineSequence
            : 0,
        ),
      },
    };
  }
  const timelineSequence =
    typeof firstPayload.timelineSequence === "number"
      ? firstPayload.timelineSequence
      : typeof firstPayload.providerSequence === "number"
        ? firstPayload.providerSequence
        : undefined;
  // Only the stream saw where each block of a turn's text began. The durable
  // response is that same text concatenated, so the marks stay valid and the
  // preambles keep their place instead of collapsing back into the answer.
  const segments =
    updated.kind === "assistant-message" &&
    !Array.isArray(updatedPayload.segments) &&
    Array.isArray(firstPayload.segments)
      ? firstPayload.segments
      : undefined;
  return {
    ...updated,
    createdAt: firstSeen.createdAt,
    payload: {
      ...updatedPayload,
      ...(timelineSequence === undefined ? {} : { timelineSequence }),
      ...(firstOrder === undefined ? {} : {
        timelineOrder: firstOrder,
        timelineCreatedAt: firstPayload.timelineCreatedAt ?? firstSeen.createdAt,
      }),
      ...(segments === undefined ? {} : { segments }),
    },
  };
}

/**
 * When a turn settles (completed / failed / cancelled), close any optimistic
 * activities still marked running. Providers often never send a final status
 * frame for in-flight tools; without this the rail keeps breathing after the
 * turn is done for every runner that streams activities.
 */
export function settleOpenProviderActivitiesForTurn(
  optimisticEventsRef: { current: Map<string, SessionEvent[]> },
  setEvents: SessionEventsSetter,
  sessionId: string,
  turnId: string,
) {
  const updateEvents = (items: SessionEvent[]) => {
    let changed = false;
    const next = items.map((event) => {
      if (event.sessionId !== sessionId || event.turnId !== turnId) {
        return event;
      }
      if (!isProviderActivityEvent(event)) {
        return event;
      }
      const payload = recordFromUnknown(event.payload);
      const status = payload?.status;
      if (status !== "running" && status !== "queued") {
        return event;
      }
      changed = true;
      return {
        ...event,
        payload: {
          ...payload,
          status: "done",
        },
      };
    });
    return changed ? next : items;
  };

  const currentOptimistic = optimisticEventsRef.current.get(sessionId);
  if (currentOptimistic) {
    const nextOptimistic = updateEvents(currentOptimistic);
    if (nextOptimistic !== currentOptimistic) {
      optimisticEventsRef.current.set(
        sessionId,
        limitOptimisticSessionEvents(nextOptimistic),
      );
    }
  }
  setEvents((current) => {
    if (!current.some((event) => event.sessionId === sessionId)) {
      return current;
    }
    return updateEvents(current);
  });
}

export function applyProviderChatStreamActivity(
  optimisticEventsRef: { current: Map<string, SessionEvent[]> },
  setEvents: SessionEventsSetter,
  streamEvent: ProviderChatStreamEvent,
) {
  const turnId = streamEvent.turnId ?? undefined;
  const label = streamEvent.activityLabel?.trim();
  if (!streamEvent.sessionId || !turnId || !label) {
    return;
  }
  const activityId = streamEvent.activityId ?? streamEvent.eventId;
  const eventId = `${streamEvent.sessionId}-activity-${turnId}-${activityId}`;
  const updateEvents = (items: SessionEvent[]) => {
    const createEvent = (
      id: string,
      nextActivityId: string,
      nextLabel: string,
    ): SessionEvent => ({
      id,
      sessionId: streamEvent.sessionId,
      turnId,
      createdAt: streamEvent.timelineCreatedAt ?? new Date().toISOString(),
      kind: "system-event",
      message: nextLabel,
      payload: {
        kind: "provider-activity",
        activityId: nextActivityId,
        activityKind: streamEvent.activityKind ?? "tool",
        label: nextLabel,
        detail: streamEvent.activityDetail,
        note: streamEvent.activityNote,
        additions: streamEvent.additions,
        deletions: streamEvent.deletions,
        status: streamEvent.activityStatus ?? "done",
        providerId: streamEvent.providerId,
        modelId: streamEvent.modelId,
        providerSequence: streamEvent.sequence,
        // activitySequence is an index into the durable activity list, not the
        // stream clock. Mixing it with text/compaction frame sequences puts
        // later work before compaction. Updates retain this first-seen position.
        timelineSequence: streamEvent.sequence,
        ...streamTimelineMetadata(streamEvent),
        ...(streamEvent.timelineSegments ? { timelineSegments: streamEvent.timelineSegments } : {}),
        turnId,
      },
    });
    const nextEvent = createEvent(eventId, activityId, label);
    // Same reasoning as the assistant upsert: a live activity is at the end of
    // the timeline, so scanning from the front walks the whole window to reach
    // it on every frame the provider sends.
    const existingIndex = items.findLastIndex((event) => event.id === eventId);
    if (existingIndex < 0) {
      return [...items, nextEvent];
    }
    if (streamEvent.activityKind === "commentary" && !streamEvent.timelineSegments?.length) {
      const continuationPrefix = `${eventId}-continuation-`;
      let previousText = "";
      let lastSegmentIndex = existingIndex;
      for (let index = 0; index < items.length; index += 1) {
        const event = items[index];
        if (
          !event ||
          (event.id !== eventId && !event.id.startsWith(continuationPrefix))
        ) {
          continue;
        }
        const payload = recordFromUnknown(event.payload);
        previousText +=
          typeof payload?.label === "string" ? payload.label : event.message;
        lastSegmentIndex = index;
      }
      const suffix = label.startsWith(previousText)
        ? label.slice(previousText.length)
        : "";
      const hasInterveningActivity = hasActivityAfter(
        items,
        lastSegmentIndex,
        turnId,
      );
      if (suffix && hasInterveningActivity) {
        const continuationId = `${eventId}-continuation-${streamEvent.sequence}`;
        if (items.some((event) => event.id === continuationId)) {
          return items;
        }
        return [
          ...items,
          createEvent(
            continuationId,
            `${activityId}::continuation::${streamEvent.sequence}`,
            suffix,
          ),
        ];
      }
      // A cumulative snapshot after a split still includes the earlier
      // segments. Grow only the latest segment; replacing the root would
      // duplicate the continuation and move new words ahead of intervening work.
      if (
        lastSegmentIndex !== existingIndex &&
        label.startsWith(previousText)
      ) {
        const existing = items[lastSegmentIndex]!;
        const payload = recordFromUnknown(existing.payload) ?? {};
        const segmentLabel =
          (typeof payload.label === "string"
            ? payload.label
            : existing.message) + suffix;
        const next = items.slice();
        next[lastSegmentIndex] = preserveFirstSeenTimelineMetadata(
          existing,
          createEvent(existing.id, String(payload.activityId), segmentLabel),
          items,
        );
        return next;
      }
    }
    const next = items.slice();
    const existing = items[existingIndex];
    next[existingIndex] = existing
      ? preserveFirstSeenTimelineMetadata(existing, nextEvent, items)
      : nextEvent;
    return next;
  };
  optimisticEventsRef.current.set(
    streamEvent.sessionId,
    limitOptimisticSessionEvents(
      updateEvents(
        optimisticEventsRef.current.get(streamEvent.sessionId) ?? [],
      ),
    ),
  );
  setEvents((current) => {
    if (!current.some((event) => event.sessionId === streamEvent.sessionId)) {
      return current;
    }
    // Leave windowing to the app store so expanded history (load-earlier)
    // is not snapped back to the default open cap on every activity update.
    return updateEvents(current);
  });
}

export function applyProviderChatStreamDeltas(
  optimisticEventsRef: { current: Map<string, SessionEvent[]> },
  setEvents: SessionEventsSetter,
  streamEvents: ProviderChatStreamEvent[],
) {
  const coalescedDeltaEvents = new Map<string, PendingStreamDeltaEvent>();
  for (const streamEvent of streamEvents) {
    const turnId = streamEvent.turnId ?? undefined;
    const textDelta = streamEvent.textDelta ?? "";
    if (
      streamEvent.phase !== "delta" ||
      !streamEvent.sessionId ||
      !turnId ||
      textDelta === ""
    ) {
      continue;
    }
    const key = `${streamEvent.sessionId}:${turnId}:${streamEvent.timelineOrder ?? "legacy"}`;
    const existing = coalescedDeltaEvents.get(key);
    if (existing) {
      existing.chunks.push(textDelta);
      // Keep the first delta's position when several tokens share a flush.
      continue;
    }
    coalescedDeltaEvents.set(key, {
      chunks: [textDelta],
      streamEvent,
      turnId,
    });
  }
  const deltaEvents: StreamDeltaEvent[] = Array.from(
    coalescedDeltaEvents.values(),
    ({ chunks, streamEvent, turnId }) => ({
      streamEvent,
      textDelta: chunks.join(""),
      turnId,
    }),
  );
  if (deltaEvents.length === 0) {
    return;
  }
  const updatedSessionIds = new Set<string>();
  for (const { streamEvent, textDelta, turnId } of deltaEvents) {
    updatedSessionIds.add(streamEvent.sessionId);
    optimisticEventsRef.current.set(
      streamEvent.sessionId,
      limitOptimisticSessionEvents(
        upsertStreamingAssistantEvent(
          optimisticEventsRef.current.get(streamEvent.sessionId) ?? [],
          streamEvent,
          turnId,
          textDelta,
        ),
      ),
    );
  }
  setEvents((current) => {
    if (!current.some((event) => updatedSessionIds.has(event.sessionId))) {
      return current;
    }
    let next = current;
    for (const { streamEvent, textDelta, turnId } of deltaEvents) {
      next = upsertStreamingAssistantEvent(
        next,
        streamEvent,
        turnId,
        textDelta,
      );
    }
    // Windowing is applied by the app session store (default open cap or the
    // larger hold cap after load-earlier), not here.
    return next;
  });
}

export function upsertStreamingAssistantEvent(
  events: SessionEvent[],
  streamEvent: ProviderChatStreamEvent,
  turnId: string,
  textDelta: string,
) {
  const eventId = `${streamEvent.sessionId}-assistant-${turnId}`;
  // Searched from the end: this runs on every flush of a live stream, and the
  // event being appended to is the turn in progress — the last assistant
  // message in the timeline, not the first.
  const existingIndex = events.findLastIndex(
    (event) =>
      event.kind === "assistant-message" &&
      event.turnId === turnId &&
      event.id === eventId,
  );
  if (existingIndex >= 0) {
    const existing = events[existingIndex];
    if (!existing) {
      return events;
    }
    const existingPayload = recordFromUnknown(existing.payload) ?? {};
    // Text that resumes after a tool ran is a new block, not a continuation of
    // the sentence before it. Marking where it starts lets the timeline show
    // the preamble beside the work it introduced and keep the closing block as
    // the answer, instead of gluing an entire turn into one bubble.
    const segments = assistantMessageSegments(existingPayload);
    const lastOrder = canonicalTimelineOrder(recordFromUnknown(segments.at(-1))?.timelineOrder);
    const incomingOrder = canonicalTimelineOrder(streamEvent.timelineOrder);
    const startsBlock =
      existing.message.length > 0 &&
      (incomingOrder !== undefined && lastOrder !== undefined
        ? incomingOrder !== lastOrder
        : (endsStreamedTextBlock(existing.message) ||
            /^\r?\n[ \t]*\r?\n/.test(textDelta)) &&
          hasActivityAfter(events, existingIndex, turnId));
    // Mirror the Rust stream separator: a text block that resumes after tools
    // must not glue onto the previous sentence when the provider omits a
    // leading newline (`edits.` + `Now the…` → `edits.Now the…`).
    const blockDelta = startsBlock
      ? separateStreamedTextBlock(existing.message, textDelta)
      : textDelta;
    const message = appendChatResponseDelta(existing.message, blockDelta);
    // A message already at the response cap stops taking text. Letting the
    // block mark through anyway recorded a segment at an offset the message
    // never reached: the timeline sliced a block out of text that was never
    // appended, and every later delta was measured against that empty seam.
    // The block exists only once its text landed.
    const blockOpened = startsBlock && message !== existing.message;
    const next: SessionEvent = {
      ...existing,
      message,
      payload: {
        ...existingPayload,
        kind: "provider-stream",
        providerId: streamEvent.providerId,
        modelId: streamEvent.modelId,
        streaming: true,
        segments: blockOpened
          ? [
              ...segments,
              {
                start: existing.message.length,
                sequence: streamEvent.sequence,
                timelineOrder: streamEvent.timelineOrder ?? undefined,
                createdAt: streamEvent.timelineCreatedAt ?? new Date().toISOString(),
              },
            ]
          : segments,
      },
    };
    if (!blockOpened) {
      const nextEvents = events.slice();
      nextEvents[existingIndex] = next;
      return nextEvents;
    }
    // Move it behind the activity it now trails so the next delta is measured
    // against this block rather than reopening the one before it.
    return [
      ...events.slice(0, existingIndex),
      ...events.slice(existingIndex + 1),
      next,
    ];
  }
  return [
    ...events,
    {
      id: eventId,
      sessionId: streamEvent.sessionId,
      turnId,
      createdAt: streamEvent.timelineCreatedAt ?? new Date().toISOString(),
      kind: "assistant-message" as const,
      message: truncateChatResponse(textDelta),
      payload: {
        kind: "provider-stream",
        providerId: streamEvent.providerId,
        modelId: streamEvent.modelId,
        streaming: true,
        timelineSequence: streamEvent.sequence,
        ...streamTimelineMetadata(streamEvent),
        segments: [
          {
            start: 0,
            sequence: streamEvent.sequence,
            timelineOrder: streamEvent.timelineOrder ?? undefined,
            createdAt: streamEvent.timelineCreatedAt ?? new Date().toISOString(),
          },
        ],
      },
    },
  ];
}

/// Whether the turn ran a tool after the event at `index`.
///
/// Written as a loop rather than `slice(index + 1).some(...)` because both this
/// and its callers sit on the streaming path: the slice copied the tail of the
/// timeline on every delta of every turn, purely to ask a yes/no question about
/// it. At a 400-event render window and a flush every 80ms that is a few
/// thousand discarded array slots per second of streaming.
function hasActivityAfter(
  events: SessionEvent[],
  index: number,
  turnId: string,
) {
  for (let cursor = index + 1; cursor < events.length; cursor += 1) {
    const event = events[cursor];
    if (
      event &&
      event.turnId === turnId &&
      (isProviderActivityEvent(event) ||
        recordFromUnknown(event.payload)?.kind === "capability-call")
    ) {
      return true;
    }
  }
  return false;
}

function canonicalTimelineOrder(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value : undefined;
}

function streamTimelineMetadata(event: ProviderChatStreamEvent) {
  const timelineOrder = canonicalTimelineOrder(event.timelineOrder);
  return timelineOrder === undefined ? {} : {
    timelineOrder,
    ...(event.timelineCreatedAt ? { timelineCreatedAt: event.timelineCreatedAt } : {}),
  };
}

function assistantMessageSegments(payload: Record<string, unknown>) {
  const segments = payload.segments;
  return Array.isArray(segments) ? segments : [];
}

export function appendChatResponseDelta(message: string, textDelta: string) {
  if (
    message.endsWith(CHAT_RESPONSE_TRUNCATION_SUFFIX) &&
    message.length >= MAX_CHAT_RESPONSE_CHARS
  ) {
    return message;
  }
  return truncateChatResponse(`${message}${textDelta}`);
}

/**
 * Where a new text block is allowed to open.
 *
 * A block used to open on the sole question of whether a tool had run since the
 * last delta. But an activity frame can land between two deltas of the same
 * word, and then that test says yes in the middle of "pad|ding": the separator
 * went into the durable message and a segment mark was recorded at the seam, so
 * the rail drew half a sentence and the answer body opened on the other half.
 *
 * A boundary is a break the provider already emitted, a fenced block just
 * closed, or sentence-ending punctuation — trailing quotes, brackets and
 * markdown emphasis included, since providers close those after the period.
 * Anything else is mid-thought, and the delta continues the block it is in.
 */
const TEXT_BLOCK_END = /(?:[.!?:]["\u2019\u201d')\]]*[*_]{0,2}|```|\n)[ \t]*$/;

export function endsStreamedTextBlock(value: string) {
  return value.length > 0 && TEXT_BLOCK_END.test(value);
}

/** Paragraph-separate a new text block when the provider omitted a leading break. */
export function separateStreamedTextBlock(existing: string, delta: string) {
  if (!existing || !delta) return delta;
  const existingEndsBreak = /\s$/.test(existing);
  const deltaStartsBreak = /^\s/.test(delta);
  if (existingEndsBreak || deltaStartsBreak) return delta;
  return `\n\n${delta}`;
}

/**
 * Cut at the shared response cap without leaving a broken glyph behind.
 *
 * `slice` counts UTF-16 units, so a cut that lands between the halves of a
 * surrogate pair emits a lone high surrogate and the rail draws a replacement
 * glyph where the answer was cut. Backing off one unit keeps the final
 * character whole; the suffix already says the text was cut.
 */
export function truncateChatResponse(value: string) {
  if (value.length <= MAX_CHAT_RESPONSE_CHARS) {
    return value;
  }
  const boundary = value.charCodeAt(MAX_CHAT_RESPONSE_CHARS - 1);
  const end =
    boundary >= 0xd800 && boundary <= 0xdbff
      ? MAX_CHAT_RESPONSE_CHARS - 1
      : MAX_CHAT_RESPONSE_CHARS;
  return `${value.slice(0, end)}${CHAT_RESPONSE_TRUNCATION_SUFFIX}`;
}

function recordFromUnknown(
  value: unknown,
): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, unknown>;
}

/** Both histories reference the same immutable provider measurement. */
export function applyProviderChatStreamContextUsage(
  optimisticEventsRef: { current: Map<string, SessionEvent[]> },
  setEvents: SessionEventsSetter,
  streamEvent: ProviderChatStreamEvent,
) {
  const turnId = streamEvent.turnId;
  if (!turnId || !streamEvent.contextUsage) return;
  const id = `${streamEvent.sessionId}-context-${turnId}`;
  const checkpoint: SessionEvent = {
    id,
    sessionId: streamEvent.sessionId,
    turnId,
    createdAt: new Date().toISOString(),
    kind: "system-event",
    message: "",
    payload: {
      kind: "provider-context-usage",
      providerId: streamEvent.providerId,
      modelId: streamEvent.modelId,
      contextUsage: streamEvent.contextUsage,
      contextWindowSource: streamEvent.contextWindowSource,
    },
  };
  const update = (items: SessionEvent[]) => [
    ...items.filter((event) => event.id !== id),
    checkpoint,
  ];
  optimisticEventsRef.current.set(
    streamEvent.sessionId,
    limitOptimisticSessionEvents(
      update(optimisticEventsRef.current.get(streamEvent.sessionId) ?? []),
    ),
  );
  setEvents((current) => limitSessionEventsForUi(update(current)));
}

/**
 * Keep the turn's running cost as one replaceable row.
 *
 * Same single-row shape as the context checkpoint above: each frame supersedes
 * the last rather than appending, so a turn that ran twenty tool rounds leaves
 * one number behind instead of twenty.
 */
export function applyProviderChatStreamTurnTokens(
  optimisticEventsRef: { current: Map<string, SessionEvent[]> },
  setEvents: SessionEventsSetter,
  streamEvent: ProviderChatStreamEvent,
) {
  const turnId = streamEvent.turnId;
  if (!turnId || !streamEvent.turnTokens) return;
  const id = `${streamEvent.sessionId}-turn-tokens-${turnId}`;
  const update = (items: SessionEvent[]): SessionEvent[] => [
    ...items.filter((event) => event.id !== id),
    {
      id,
      sessionId: streamEvent.sessionId,
      turnId,
      createdAt: new Date().toISOString(),
      kind: "system-event",
      message: "",
      payload: {
        kind: "provider-turn-tokens",
        streaming: true,
        providerId: streamEvent.providerId,
        modelId: streamEvent.modelId,
        turnTokens: streamEvent.turnTokens,
      },
    },
  ];
  optimisticEventsRef.current.set(
    streamEvent.sessionId,
    limitOptimisticSessionEvents(
      update(optimisticEventsRef.current.get(streamEvent.sessionId) ?? []),
    ),
  );
  setEvents((current) => limitSessionEventsForUi(update(current)));
}

/** Apply UI-only provider stream frames that must render without batching text. */
export function applyProviderChatStreamPresentation(
  optimisticEventsRef: { current: Map<string, SessionEvent[]> },
  setEvents: SessionEventsSetter,
  streamEvent: ProviderChatStreamEvent,
) {
  if (streamEvent.phase === "activity") {
    applyProviderChatStreamActivity(
      optimisticEventsRef,
      setEvents,
      streamEvent,
    );
    return;
  }
  if (streamEvent.phase === "turn-tokens") {
    applyProviderChatStreamTurnTokens(
      optimisticEventsRef,
      setEvents,
      streamEvent,
    );
    return;
  }
  if (streamEvent.phase === "context-usage") {
    applyProviderChatStreamContextUsage(
      optimisticEventsRef,
      setEvents,
      streamEvent,
    );
  }
}

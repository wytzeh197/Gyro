import {
  assistantMessageBlockStarts,
  isOrphanAssistantFragment,
  peelAssistantPreambleBlocks,
  stripHiddenControlMarkers,
  structuredCommentaryBlocks,
} from "./chat-commentary.ts";
import type { ProviderId, SessionEvent } from "./types.ts";
import { isProviderId } from "./provider-catalog.ts";
import { isRetiredProviderId } from "./retired-providers.ts";
import { groupWorkflowEvents } from "./code-mode.ts";

export type InterleavedChatTimelineItem =
  | { kind: "event"; event: SessionEvent }
  | { kind: "file-summary"; id: string; events: SessionEvent[] }
  | {
      kind: "activity-group";
      id: string;
      activityKind: "command" | "read" | "search" | "tool";
      events: SessionEvent[];
    };

export function isModelSwitchEvent(event: SessionEvent) {
  const payload = event.payload;
  return (
    event.kind === "system-event" &&
    payload !== null &&
    typeof payload === "object" &&
    !Array.isArray(payload) &&
    (payload as Record<string, unknown>).kind === "model-switch"
  );
}

const MODEL_LOGO_FAMILIES: ReadonlyArray<readonly [RegExp, ProviderId]> = [
  [
    /(?:^|\/)(?:gpt[- .]|chatgpt[- .]|o\d(?:[- .]|$)|codex(?:[- .]|$))/i,
    "openai",
  ],
  [/(?:^|\/)claude(?:[- .]|$)/i, "anthropic"],
  [/(?:^|\/)grok(?:[- .]|$)/i, "xai"],
  [/(?:^|\/)gemini(?:[- .]|$)/i, "gemini"],
  [/(?:^|\/)kimi(?:[- .]|$)/i, "kimi"],
  [/(?:^|\/)deepseek(?:[- .]|$)/i, "deepseek"],
  [
    /(?:^|\/)(?:mistral|magistral|devstral|codestral|ministral|mixtral)(?:[- .]|$)/i,
    "mistral",
  ],
];

/** Prefer the model's own mark when it runs through a gateway or local runtime. */
export function modelSwitchLogoProvider(
  providerId: unknown,
  modelId: unknown,
): ProviderId | undefined {
  if (typeof modelId === "string") {
    const family = MODEL_LOGO_FAMILIES.find(([pattern]) => pattern.test(modelId));
    if (family) return family[1];
  }
  // Retired providers remain valid identities in older saved transcripts.
  return isRetiredProviderId(providerId) || isProviderId(providerId)
    ? providerId
    : undefined;
}

/** Place durable model changes at their timestamp, between chat turns. */
export function interleaveModelSwitches<T extends { startedAt: string }>(
  turns: T[],
  markers: SessionEvent[],
) {
  const items: Array<
    | { kind: "turn"; turn: T; turnIndex: number }
    | { kind: "model-switch"; event: SessionEvent }
  > = [];
  const orderedMarkers = [...markers].sort(
    (first, second) =>
      Date.parse(first.createdAt) - Date.parse(second.createdAt),
  );
  let markerIndex = 0;
  for (const [turnIndex, turn] of turns.entries()) {
    while (
      markerIndex < orderedMarkers.length &&
      Date.parse(orderedMarkers[markerIndex]!.createdAt) <=
        Date.parse(turn.startedAt)
    ) {
      items.push({ kind: "model-switch", event: orderedMarkers[markerIndex]! });
      markerIndex += 1;
    }
    items.push({ kind: "turn", turn, turnIndex });
  }
  for (; markerIndex < orderedMarkers.length; markerIndex += 1) {
    items.push({ kind: "model-switch", event: orderedMarkers[markerIndex]! });
  }
  return items;
}

/**
 * Provider frames and broker calls share a durable first-observation order.
 * Legacy provider sequence numbers belong to a different clock: never compare
 * them with the shared order. Unmarked events stay behind their preceding
 * event, and neither clock nor inheritance crosses a chat/turn boundary.
 */
export function orderedChatTimelineEvents(events: SessionEvent[]) {
  const turns = new Map<
    string,
    { index: number; canonical: boolean; inherited?: number }
  >();
  for (const event of events) {
    const key = timelineTurnKey(event);
    const turn = turns.get(key) ?? { index: turns.size, canonical: false };
    turn.canonical ||=
      canonicalTimelineOrder(eventPayload(event)?.timelineOrder) !== undefined;
    turns.set(key, turn);
  }
  return events
    .map((event, index) => {
      const turn = turns.get(timelineTurnKey(event))!;
      const sequence = turn.canonical
        ? canonicalTimelineOrder(eventPayload(event)?.timelineOrder)
        : timelineSequence(event);
      if (sequence !== undefined) turn.inherited = sequence;
      return {
        event,
        index,
        turn: turn.index,
        sequence: sequence ?? turn.inherited,
      };
    })
    .sort((first, second) => {
      if (first.turn !== second.turn) return first.turn - second.turn;
      if (first.sequence === second.sequence) return first.index - second.index;
      if (first.sequence === undefined) return -1;
      if (second.sequence === undefined) return 1;
      return first.sequence - second.sequence;
    })
    .map((item) => item.event);
}

function timelineTurnKey(event: SessionEvent) {
  return JSON.stringify([event.sessionId, event.turnId ?? ""]);
}

function canonicalTimelineOrder(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}

export type ChatTurnTimelineSections = {
  /** Narration and activity, in the order they happened. */
  work: Exclude<InterleavedChatTimelineItem, { kind: "file-summary" }>[];
  /** The closing assistant message — the only one that is an answer. */
  response?: SessionEvent;
  files: Extract<InterleavedChatTimelineItem, { kind: "file-summary" }>[];
};

export type AssistantMessageSegment = {
  start: number;
  sequence?: number;
  timelineOrder?: number;
  createdAt?: string;
  /**
   * The tool this block followed, or `null` when it was spoken before any tool.
   * Saved replies number tools differently from a live stream, so placing a
   * block by the tool itself keeps it right in both.
   */
  afterActivityId?: string | null;
  /**
   * The turn worked on after this block, recorded when that work started.
   * Wording cannot say it: a narration block reads like an answer until the
   * tools it announced have run.
   */
  closedBy?: "activity";
};

const ASSISTANT_SEGMENT_ID_SEPARATOR = "#segment-";

/** A final provider reply can legitimately be a single letter, digit or symbol. */
export function isDurableAssistantResponse(event: SessionEvent): boolean {
  return (
    event.kind === "assistant-message" &&
    eventPayload(event)?.kind === "provider-response"
  );
}

/** Some providers finish with a rich artifact and no accompanying prose. */
export function hasResponseArtifact(event: SessionEvent | undefined): boolean {
  if (!event || !isDurableAssistantResponse(event)) return false;
  const artifacts = eventPayload(event)?.artifacts;
  return Array.isArray(artifacts) && artifacts.some(item =>
    item && ["artifact", "canvas", "diagram", "table"].includes(item.kind),
  );
}

/**
 * A provider streams every text block of a turn into one assistant event, so
 * the preamble it spoke before running tools and the answer it ended with share
 * a single bubble. The stream layer records where each block started; this
 * reads those marks back so each block can take its own place on the timeline.
 *
 * When marks are missing (no tools between blocks, or a persisted reply that
 * never recorded them), fall back to the unmistakable glued-stream boundary so
 * a finished turn still splits "I'll check…" from "Gyro is…" instead of
 * meshing both into the final answer.
 */
function assistantMessageSegments(
  event: SessionEvent,
): AssistantMessageSegment[] | undefined {
  const raw = eventPayload(event)?.segments;
  if (Array.isArray(raw) && raw.length >= 2) {
    const segments: AssistantMessageSegment[] = [];
    for (const entry of raw) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        // Fall through to glue recovery rather than keeping a half-parsed mark
        // list that would slice at the wrong characters.
        break;
      }
      const { start, sequence, timelineOrder, createdAt, afterActivityId, closedBy } =
        entry as Record<string, unknown>;
      const previous = segments.at(-1);
      if (
        typeof start !== "number" ||
        !Number.isSafeInteger(start) ||
        start < 0 ||
        start > event.message.length ||
        (previous !== undefined && start <= previous.start)
      ) {
        break;
      }
      segments.push({
        start,
        timelineOrder: canonicalTimelineOrder(timelineOrder),
        sequence:
          typeof sequence === "number" && Number.isSafeInteger(sequence)
            ? sequence
            : undefined,
        createdAt: typeof createdAt === "string" ? createdAt : undefined,
        afterActivityId:
          typeof afterActivityId === "string" || afterActivityId === null
            ? afterActivityId
            : undefined,
        closedBy: closedBy === "activity" ? "activity" : undefined,
      });
    }
    if (segments.length === raw.length && segments[0]?.start === 0) {
      return segments;
    }
  }
  return recoveredAssistantMessageSegments(event.message);
}

/**
 * Recover block starts when the stream left no marks: glued joins
 * (`edits.Now…`) and blank-line paragraphs (plan line vs answer).
 */
function recoveredAssistantMessageSegments(
  message: string,
): AssistantMessageSegment[] | undefined {
  const starts = assistantMessageBlockStarts(message);
  if (starts.length < 2) {
    return undefined;
  }
  return starts.map((start) => ({ start }));
}

/**
 * Splits multi-block assistant messages into one event per block so the blocks
 * can interleave with the tools that ran between them.
 */
export function expandAssistantMessageSegments(events: SessionEvent[]) {
  const activitySequences = providerActivitySequencesByTurn(events);
  return events.flatMap((event) => {
    if (event.kind !== "assistant-message") {
      const payload = eventPayload(event);
      if (
        payload?.kind === "provider-activity" &&
        payload.activityKind === "commentary" &&
        Array.isArray(payload.timelineSegments) &&
        payload.timelineSegments.length > 1
      ) {
        const label =
          typeof payload.label === "string" ? payload.label : event.message;
        const segments = assistantMessageSegments({
          ...event,
          message: label,
          payload: { segments: payload.timelineSegments },
        });
        if (segments?.every((segment) => segment.timelineOrder !== undefined)) {
          return segments
            .map((segment, index) => {
              const text = label
                .slice(segment.start, segments[index + 1]?.start)
                .trim();
              return {
                ...event,
                id: `${event.id}${ASSISTANT_SEGMENT_ID_SEPARATOR}${index}`,
                createdAt: segment.createdAt ?? event.createdAt,
                message: text,
                payload: {
                  ...payload,
                  label: text,
                  timelineSegments: undefined,
                  activityId: `${payload.activityId ?? event.id}${ASSISTANT_SEGMENT_ID_SEPARATOR}${index}`,
                  timelineOrder: segment.timelineOrder,
                },
              };
            })
            .filter((segment) => segment.message);
        }
      }
      return [event];
    }
    const segments = assistantMessageSegments(event);
    if (!segments) {
      const message = stripHiddenControlMarkers(event.message);
      const trimmed = message.trim();
      if (
        (!trimmed && !hasResponseArtifact(event)) ||
        (!isDurableAssistantResponse(event) &&
          isOrphanAssistantFragment(trimmed))
      ) {
        return [];
      }
      return [message === event.message ? event : { ...event, message }];
    }
    const payload = eventPayload(event) ?? {};
    return segments
      .map((segment, index) => {
        const end = segments[index + 1]?.start ?? event.message.length;
        const { segments: _segments, ...rest } = payload;
        return {
          ...event,
          id: `${event.id}${ASSISTANT_SEGMENT_ID_SEPARATOR}${index}`,
          createdAt: segment.createdAt ?? event.createdAt,
          message: stripHiddenControlMarkers(
            event.message.slice(segment.start, end),
          ),
          payload: (() => {
            const closedBy =
              segment.closedBy === undefined
                ? {}
                : { closedBy: segment.closedBy };
            if (segment.timelineOrder !== undefined) {
              return {
                ...rest,
                ...closedBy,
                timelineOrder: segment.timelineOrder,
              };
            }
            const placed = placeSegment(
              segment,
              activitySequences.get(timelineTurnKey(event)),
            );
            return placed === undefined
              ? { ...rest, ...closedBy }
              : { ...rest, ...closedBy, timelineSequence: placed };
          })(),
        };
      })
      .filter((segment) => {
        const trimmed = segment.message.trim();
        return (
          trimmed.length > 0 &&
          (isDurableAssistantResponse(segment) ||
            !isOrphanAssistantFragment(trimmed))
        );
      });
  });
}

function isNarrationEvent(
  item: InterleavedChatTimelineItem,
): item is Extract<InterleavedChatTimelineItem, { kind: "event" }> {
  return item.kind === "event" && item.event.kind === "assistant-message";
}

/**
 * Splits a turn into the work that happened and the answer it ended with.
 *
 * Assistant messages emitted mid-run are preambles to the tools that follow
 * them, so they stay in the work stream at the position they were spoken;
 * pulling every one of them out left the transcript reading out of order.
 *
 * A closing message only reads as an answer once it is the last thing in the
 * turn. While a run is still going the opening line is a preamble to work that
 * has not started yet, so it stays above the divider until some work precedes
 * it — otherwise the first thing a run showed was an "answer" below the line.
 */
export function chatTurnTimelineSections(
  events: SessionEvent[],
  options?: { isRunning?: boolean },
): ChatTurnTimelineSections {
  const items = interleavedChatTimelineItems(events);
  const sequenced: InterleavedChatTimelineItem[] = items.filter(
    (item) => item.kind !== "file-summary",
  );

  // Skip trailing file summaries already removed; walk back over trailing
  // narration to form the answer (and peel plan lines when work preceded it).
  let end = sequenced.length;
  const trailing: Extract<InterleavedChatTimelineItem, { kind: "event" }>[] =
    [];
  while (end > 0) {
    const item = sequenced[end - 1]!;
    if (!isNarrationEvent(item) || isBlankMessage(item)) {
      break;
    }
    trailing.unshift(item);
    end -= 1;
  }

  const before = sequenced.slice(0, end);
  const followsWork = before.some((item) => !isNarrationEvent(item));
  const closesTurn = trailing.length > 0;
  let responseEvent: SessionEvent | undefined;
  const preambleIds = new Set<string>();

  if (closesTurn && (followsWork || !options?.isRunning)) {
    const blocks = trailing.map((item) => item.event.message.trim());
    // Peel plan/status lines even on pure Q&A when the stream glued a preamble
    // to the answer (`I'll check….Gyro is…`). Real multi-paragraph answers
    // that do not match preamble patterns stay whole.
    const peeled = peelAssistantPreambleBlocks(blocks);
    for (let index = 0; index < peeled.preambles.length; index += 1) {
      preambleIds.add(trailing[index]!.event.id);
    }
    const answerItems = trailing.slice(peeled.preambles.length);
    if (answerItems.length === 1) {
      const only = answerItems[0]!.event;
      const parts = structuredCommentaryBlocks(only.message);
      if (parts.length > 1) {
        const inner = peelAssistantPreambleBlocks(parts);
        responseEvent = {
          ...only,
          message: inner.answer.join("\n\n"),
        };
      } else {
        responseEvent = only;
      }
    } else if (answerItems.length > 1) {
      const first = answerItems[0]!.event;
      responseEvent = {
        ...first,
        message: answerItems
          .map((item) => item.event.message.trim())
          .filter(Boolean)
          .join("\n\n"),
      };
    } else {
      responseEvent = trailing.at(-1)?.event;
    }
  }

  const responseSourceIds = new Set(
    responseEvent
      ? trailing
          .filter((item) => !preambleIds.has(item.event.id))
          .map((item) => item.event.id)
      : [],
  );

  const work = items.filter(
    (
      item,
    ): item is Exclude<InterleavedChatTimelineItem, { kind: "file-summary" }> =>
      item.kind !== "file-summary" &&
      !(isNarrationEvent(item) && isBlankMessage(item)) &&
      !(item.kind === "event" && responseSourceIds.has(item.event.id)),
  );
  const files = items.filter(
    (
      item,
    ): item is Extract<InterleavedChatTimelineItem, { kind: "file-summary" }> =>
      item.kind === "file-summary",
  );
  return { work, response: responseEvent, files };
}

function isBlankMessage(item: InterleavedChatTimelineItem) {
  return item.kind === "event" && item.event.message.trim().length === 0;
}

export function interleavedChatTimelineItems(events: SessionEvent[]) {
  const items: InterleavedChatTimelineItem[] = [];
  const fileEvents: SessionEvent[] = [];
  for (const event of groupWorkflowEvents(orderedChatTimelineEvents(
    expandAssistantMessageSegments(events),
  ))) {
    const activityKind = providerActivityKind(event);
    if (activityKind === "file") {
      fileEvents.push(event);
      continue;
    }
    const groupedKind =
      activityKind === "command" ||
      activityKind === "read" ||
      activityKind === "search" ||
      activityKind === "tool"
        ? activityKind
        : undefined;
    const previous = items.at(-1);
    if (
      groupedKind &&
      previous?.kind === "activity-group" &&
      previous.activityKind === groupedKind
    ) {
      previous.events.push(event);
    } else if (groupedKind) {
      items.push({
        kind: "activity-group",
        id: `activity-group-${event.id}`,
        activityKind: groupedKind,
        events: [event],
      });
    } else {
      items.push({ kind: "event", event });
    }
  }
  const firstFileEvent = fileEvents[0];
  if (firstFileEvent) {
    items.push({
      kind: "file-summary",
      id: `file-summary-${firstFileEvent.id}`,
      events: fileEvents,
    });
  }
  return items;
}

/**
 * A segment's place among its turn's tools. Half steps sit a block just after
 * the tool it followed (or just before the first) whatever order the events
 * arrived in, so a tie with a tool never depends on array position.
 */
function placeSegment(
  segment: AssistantMessageSegment,
  turnActivities: Map<string, number> | undefined,
) {
  if (turnActivities && typeof segment.afterActivityId === "string") {
    const after = turnActivities.get(segment.afterActivityId);
    if (after !== undefined) return after + 0.5;
  }
  if (
    turnActivities &&
    turnActivities.size > 0 &&
    segment.afterActivityId === null
  ) {
    return Math.min(...turnActivities.values()) - 0.5;
  }
  return segment.sequence;
}

function providerActivitySequencesByTurn(events: SessionEvent[]) {
  const byTurn = new Map<string, Map<string, number>>();
  for (const event of events) {
    const payload = eventPayload(event);
    if (
      event.kind !== "system-event" ||
      payload?.kind !== "provider-activity"
    ) {
      continue;
    }
    const activityId = payload.activityId;
    const sequence = timelineSequence(event);
    if (typeof activityId !== "string" || sequence === undefined) continue;
    const turn = timelineTurnKey(event);
    let activities = byTurn.get(turn);
    if (!activities) {
      activities = new Map();
      byTurn.set(turn, activities);
    }
    if (!activities.has(activityId)) activities.set(activityId, sequence);
  }
  return byTurn;
}

function timelineSequence(event: SessionEvent) {
  const payload = eventPayload(event);
  const sequence = payload?.timelineSequence;
  // Finite rather than integer: placed segments use half steps.
  if (typeof sequence === "number" && Number.isFinite(sequence)) {
    return sequence;
  }
  const providerSequence = payload?.providerSequence;
  return typeof providerSequence === "number" &&
    Number.isSafeInteger(providerSequence)
    ? providerSequence
    : undefined;
}

function providerActivityKind(event: SessionEvent) {
  const payload = eventPayload(event);
  return event.kind === "system-event" && payload?.kind === "provider-activity"
    ? payload.activityKind
    : undefined;
}

function eventPayload(event: SessionEvent) {
  return event.payload &&
    typeof event.payload === "object" &&
    !Array.isArray(event.payload)
    ? (event.payload as Record<string, unknown>)
    : undefined;
}

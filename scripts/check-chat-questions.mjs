import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sessionQuestionCounts } from "../packages/ui/src/session-approvals.ts";
import {
  formatChatAnswers,
  isChatQuestionDismissed,
  setChatQuestionDismissed,
  subscribeChatQuestionDismissals,
  isCommitQuestionDecision,
  latestChatQuestions,
  parseChatAnswers,
  parseChatQuestions,
  questionsFromPayload,
} from "../packages/ui/src/chat-questions.ts";

const sample =
  "Which GitHub actions break most often for you? - PRs, checks, and merges - Push, pull, and sync - Sign-in or repository access";
assert.deepEqual(parseChatQuestions(sample), [
  {
    title: "Which GitHub actions break most often for you?",
    options: [
      "PRs, checks, and merges",
      "Push, pull, and sync",
      "Sign-in or repository access",
    ],
  },
]);
assert.equal(
  parseChatQuestions(
    "Which theme?\n- Light\n- Dark\n\nWhich layout?\n1. Wide\n2. Compact",
  ).length,
  2,
);
assert.deepEqual(
  parseChatQuestions(
    "Here are the changes:\n- Fixed search\n- Added navigation",
  ),
  [],
);
assert.deepEqual(
  parseChatQuestions("```text\nWhich theme?\n- Light\n- Dark\n```"),
  [],
);
const question = { id: "q", kind: "assistant-message", message: sample };
assert.equal(latestChatQuestions([question])?.id, "q");
assert.equal(
  latestChatQuestions([question, { kind: "user-message", message: "Push" }]),
  undefined,
);
assert.equal(
  latestChatQuestions([
    question,
    { kind: "assistant-message", message: "Done." },
  ]),
  undefined,
);
assert.equal(
  latestChatQuestions([
    question,
    { kind: "system-event", message: "Completed" },
  ])?.id,
  "q",
);

// Prose questions keep their pick when the model tags it.
assert.deepEqual(
  parseChatQuestions("Which theme?\n- Light (Recommended)\n- Dark"),
  [{ title: "Which theme?", options: ["Light", "Dark"], recommended: 0 }],
);

// Structured questions from the hidden GYRO_QUESTIONS line.
const payload = {
  questions: [
    {
      question: "Which release?",
      options: [
        { label: "Stable", detail: "First public release", recommended: true },
        { label: "Alpha" },
      ],
    },
    { question: "Only one option", options: [{ label: "Lonely" }] },
    { options: [{ label: "A" }, { label: "B" }] },
  ],
};
assert.deepEqual(questionsFromPayload(payload), [
  {
    title: "Which release?",
    options: ["Stable", "Alpha"],
    details: ["First public release", undefined],
    recommended: 0,
  },
]);
assert.deepEqual(questionsFromPayload({ questions: "nope" }), []);
assert.deepEqual(questionsFromPayload(undefined), []);
const structured = {
  id: "s",
  kind: "assistant-message",
  message: "A few decisions first.",
  payload: { questions: payload },
};
assert.equal(
  latestChatQuestions([structured])?.questions[0]?.title,
  "Which release?",
);
// A marker-only reply still asks, even with no visible text.
assert.equal(latestChatQuestions([{ ...structured, message: "" }])?.id, "s");

// The actual commit suggestion example must travel through the existing card
// and back into the same chat without losing the user's selected action.
const commitGuidance = readFileSync(
  new URL(
    "../apps/desktop/src-tauri/src/commit_suggestion.rs",
    import.meta.url,
  ),
  "utf8",
);
const commitPayload = JSON.parse(
  commitGuidance.match(/^GYRO_QUESTIONS: (.+)$/m)[1],
);
const commitReply = {
  ...structured,
  id: "commit-question",
  message: "Fixed search; checks passed.",
  payload: { questions: commitPayload },
};
const commitQuestion = latestChatQuestions([commitReply]).questions[0];
assert.equal(commitQuestion.title, "Should I commit these changes?");
assert.deepEqual(commitQuestion.options, [
  "Commit changes",
  "Review first",
  "Not now",
]);
assert.equal(commitQuestion.recommended, undefined);
for (const answer of [...commitQuestion.options, undefined]) {
  const message = formatChatAnswers([
    { question: commitQuestion.title, answer },
  ]);
  assert.deepEqual(parseChatAnswers(message).answers, [
    { question: commitQuestion.title, answer },
  ]);
  assert.equal(
    latestChatQuestions([commitReply, { kind: "user-message", message }]),
    undefined,
    "answering or skipping clears the commit question",
  );
}

// The same ask drawn as a decision artifact still opens the question dock
// and leaves any other decision artifact alone.
const commitArtifact = {
  id: "commit-artifact",
  kind: "assistant-message",
  message: "Fixed the zoom hunks.",
  payload: {
    artifacts: [
      {
        id: "commit",
        kind: "decision",
        title: "Should I commit these changes?",
        options: [
          { id: "commit", label: "Commit changes (local only)" },
          { id: "review", label: "Review first" },
          { id: "later", label: "Not now" },
        ],
      },
      {
        id: "keep",
        kind: "decision",
        title: "Which database?",
        options: [
          { id: "a", label: "A" },
          { id: "b", label: "B" },
        ],
      },
    ],
  },
};
assert.equal(isCommitQuestionDecision(commitArtifact.payload.artifacts[0]), true);
assert.equal(isCommitQuestionDecision(commitArtifact.payload.artifacts[1]), false);
assert.deepEqual(
  latestChatQuestions([commitArtifact]).questions[0],
  questionsFromPayload(commitPayload)[0],
);
assert.equal(
  latestChatQuestions([
    commitArtifact,
    { kind: "user-message", message: "Not now" },
  ]),
  undefined,
);
const otherDecision = {
  id: "other-decision",
  kind: "assistant-message",
  message: "Two stored options.",
  payload: {
    artifacts: [commitArtifact.payload.artifacts[1]],
  },
};
assert.equal(latestChatQuestions([otherDecision]), undefined);

// Answers travel as one message and fold back into the transcript row.
const answered = formatChatAnswers(
  [
    { question: "Which release?", answer: "Stable" },
    { question: "Which layout?" },
  ],
  "Keep the launch small.",
);
assert.deepEqual(parseChatAnswers(answered), {
  answers: [
    { question: "Which release?", answer: "Stable" },
    { question: "Which layout?", answer: undefined },
  ],
  note: "Keep the launch small.",
});
assert.equal(parseChatAnswers("Which release? Stable"), undefined);
console.log("Chat question detection checks passed.");

// A skipped request survives remounts/reloads without suppressing a new request.
const storedDismissals = new Map();
const storageEvents = new Map();
globalThis.window = {
  localStorage: {
    getItem: (key) => storedDismissals.get(key) ?? null,
    setItem: (key, value) => storedDismissals.set(key, value),
    removeItem: (key) => storedDismissals.delete(key),
  },
  addEventListener: (name, listener) => storageEvents.set(name, listener),
  removeEventListener: (name) => storageEvents.delete(name),
};
let dismissalUpdates = 0;
const unsubscribeDismissals = subscribeChatQuestionDismissals(() => dismissalUpdates++);
setChatQuestionDismissed("chat-a", "request-1", true);
assert.equal(isChatQuestionDismissed("chat-a", "request-1"), true);
assert.equal(isChatQuestionDismissed("chat-b", "request-1"), false);
assert.equal(isChatQuestionDismissed("chat-a", "request-2"), false);
assert.equal(dismissalUpdates, 1);
const reloadedQuestions = await import("../packages/ui/src/chat-questions.ts?dismissal-reload");
assert.equal(reloadedQuestions.isChatQuestionDismissed("chat-a", "request-1"), true, "fresh module restores persisted Skip");
setChatQuestionDismissed("chat-a", "request-1", false);
assert.equal(isChatQuestionDismissed("chat-a", "request-1"), false, "explicit reveal clears dismissal");
setChatQuestionDismissed("chat-a", "request-1", true);
const [storedKey] = storedDismissals.keys();
storedDismissals.delete(storedKey);
storageEvents.get("storage")({ key: storedKey });
assert.equal(isChatQuestionDismissed("chat-a", "request-1"), false, "another window can explicitly reopen");
window.localStorage.setItem = () => { throw Error("storage blocked"); };
setChatQuestionDismissed("chat-a", "blocked-storage", true);
assert.equal(isChatQuestionDismissed("chat-a", "blocked-storage"), true, "storage failure still retains Skip during this run");
unsubscribeDismissals();
delete globalThis.window;
console.log("Question dismissal checks passed: persistence, request/session isolation, explicit reveal, synchronization, and storage fallback.");

const sidebarSessions = [
  { id: "question-chat" },
  { id: "other-chat" },
  { id: "imported-chat", importSource: { sourceKind: "codex" } },
];
const sidebarUser = {
  id: "question-user",
  kind: "user-message",
  turnId: "question-turn",
  message: "Help me choose a release.",
  payload: {},
};
const sidebarQuestion = { ...structured, turnId: "question-turn" };
const sidebarEvents = [sidebarUser, sidebarQuestion];
assert.deepEqual(
  sessionQuestionCounts(sidebarSessions, {
    "question-chat": sidebarEvents,
    "other-chat": [sidebarUser],
    "imported-chat": sidebarEvents.map((event) => ({
      ...event,
      payload: { ...event.payload, historical: true },
    })),
  }),
  { "question-chat": 1 },
  "questions stay session scoped and imported history cannot signal live input",
);
assert.deepEqual(
  sessionQuestionCounts(sidebarSessions, { "question-chat": sidebarEvents }, [
    "question-chat",
  ]),
  {},
  "a streaming reply cannot prematurely signal that it needs an answer",
);
assert.deepEqual(
  sessionQuestionCounts(sidebarSessions, {
    "question-chat": [
      ...sidebarEvents,
      {
        ...sidebarUser,
        id: "answer-user",
        turnId: "answer-turn",
        message: answered,
      },
    ],
  }),
  {},
  "sending answers clears the question marker",
);
assert.deepEqual(
  sessionQuestionCounts(sidebarSessions, {
    "question-chat": [
      sidebarUser,
      { ...sidebarUser, id: "next-user", turnId: "next-turn" },
      sidebarQuestion,
    ],
  }),
  {},
  "a delayed question from an old turn cannot mark a new turn",
);
assert.deepEqual(
  sessionQuestionCounts(sidebarSessions, {
    "question-chat": [
      sidebarUser,
      { ...sidebarQuestion, message: "Done.", payload: {} },
    ],
  }),
  {},
  "an ordinary reply cannot create a question pill",
);
assert.deepEqual(
  sessionQuestionCounts(sidebarSessions, { "imported-chat": sidebarEvents }),
  { "imported-chat": 1 },
  "new native questions in an imported chat remain actionable",
);
assert.deepEqual(
  sessionQuestionCounts(sidebarSessions, {
    "question-chat": [null, ...sidebarEvents, undefined],
  }),
  { "question-chat": 1 },
  "an absent context receipt cannot crash sidebar attention rendering",
);
assert.deepEqual(
  sessionQuestionCounts(sidebarSessions, {
    "question-chat": [
      sidebarUser,
      {
        ...sidebarQuestion,
        payload: {},
        message:
          "Which theme?\n- Light\n- Dark\n\nWhich layout?\n- Wide\n- Compact",
      },
    ],
  }),
  { "question-chat": 2 },
  "prose questions use the same parser and retain their question count",
);
// Resolving a popup clears attention immediately, before the answer's user
// event arrives. Resolution belongs to one request in one session.
const resolved = { "question-chat": sidebarQuestion.id };
assert.deepEqual(
  sessionQuestionCounts(
    sidebarSessions,
    { "question-chat": sidebarEvents },
    [],
    resolved,
  ),
  {},
  "skipping clears Needs input while the answer is still being dispatched",
);
assert.deepEqual(
  sessionQuestionCounts(
    sidebarSessions,
    {
      "question-chat": [
        sidebarUser,
        { ...sidebarQuestion, id: "next-question" },
      ],
      "other-chat": sidebarEvents,
    },
    [],
    resolved,
  ),
  { "question-chat": 1, "other-chat": 1 },
  "a resolved question cannot hide a later request or another chat's question",
);
console.log(
  "Sidebar question checks passed: session scope, streaming, answers, skips, stale turns, and imported history.",
);

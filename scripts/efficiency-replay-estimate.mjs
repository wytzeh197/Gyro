// Offline upper bounds for batch-reads and compact-tool-catalog from recorded DeepSeek turns.
// Reads the Gyro database read-only and the session JSONL logs; writes nothing.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const root = join(homedir(), "Library/Application Support/Gyro");
const provider = process.argv[2] ?? "deepseek";
const rows = JSON.parse(
  execFileSync(
    "sqlite3",
    [
      "-readonly",
      "-json",
      `file:${join(root, "gyro.sqlite3")}?mode=ro`,
      `select u.session_id s, u.turn_id t, u.input_tokens i, u.cached_input_tokens c, u.output_tokens o, m.attribution_json a
       from usage_ledger u join efficiency_call_metadata m on m.usage_id = u.id where u.provider_id = '${provider.replace(/'/g, "")}'`,
    ],
    { maxBuffer: 1 << 28 },
  ).toString() || "[]",
);

const READS = new Set([
  "workspace-read",
  "workspace-read-range",
  "workspace-search",
  "workspace-list",
  "workspace-context",
]);
const INLINE = new Set([
  ...READS,
  "workspace-edit",
  "workspace-propose-edit",
  "terminal-open",
  "terminal-read",
  "terminal-wait",
  "web-fetch",
  "web-search",
  "tool-catalog",
]);
const GAP_MS = 50;

// Groups one turn's requested calls into provider requests by timestamp gap.
export function requestGroups(calls) {
  const sorted = [...calls].sort((a, b) => a.at - b.at);
  const groups = [];
  for (const call of sorted) {
    const last = groups.at(-1);
    if (last && call.at - last.at <= GAP_MS)
      (last.ids.push(call.id), (last.at = call.at));
    else groups.push({ at: call.at, ids: [call.id] });
  }
  return groups;
}

// Fewest requests if every run of consecutive read-only requests became one.
export function mergedCount(groups) {
  let count = 0;
  let inRun = false;
  for (const g of groups) {
    const readOnly = g.ids.every((id) => READS.has(id));
    if (!(readOnly && inRun)) count++;
    inRun = readOnly;
  }
  return count;
}

const sessionCalls = new Map();
function callsFor(session) {
  if (sessionCalls.has(session)) return sessionCalls.get(session);
  const file = join(root, "sessions", `${session}.jsonl`);
  const byTurn = new Map();
  if (existsSync(file)) {
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!line.includes('"capability-call"') || !line.includes('"requested"'))
        continue;
      const e = JSON.parse(line);
      const p = e.payload;
      if (p?.kind !== "capability-call" || p.status !== "requested") continue;
      const list = byTurn.get(e.turnId) ?? [];
      list.push({
        id: p.capabilityId,
        at: Date.parse(p.timelineCreatedAt ?? e.createdAt),
      });
      byTurn.set(e.turnId, list);
    }
  }
  sessionCalls.set(session, byTurn);
  return byTurn;
}

const sum = {
  input: 0,
  cached: 0,
  bytes: 0,
  schema: 0,
  started: 0,
  groups: 0,
  merged: 0,
  calls: 0,
  outside: 0,
  turns: 0,
  matched: 0,
};
const turnsSeen = new Set();
for (const r of rows) {
  const a = JSON.parse(r.a);
  const bytes = [
    "instructions",
    "toolSchemas",
    "sourceExcerpts",
    "toolResults",
    "taskState",
    "history",
    "otherText",
  ]
    .map((k) => a[k] ?? 0)
    .reduce((x, y) => x + y, 0);
  sum.input += r.i;
  sum.cached += r.c;
  sum.bytes += bytes;
  sum.schema += a.toolSchemas ?? 0;
  sum.started += a.generationAttempts?.started ?? 0;
  if (turnsSeen.has(r.t)) continue;
  turnsSeen.add(r.t);
  sum.turns++;
  const calls = callsFor(r.s).get(r.t) ?? [];
  if (!calls.length) continue;
  sum.matched++;
  const groups = requestGroups(calls);
  sum.groups += groups.length;
  sum.merged += mergedCount(groups);
  if (process.env.DEBUG)
    console.log(
      r.t.slice(0, 8),
      a.generationAttempts?.started,
      groups.length,
      calls.length,
    );
  sum.calls += calls.length;
  sum.outside += calls.filter((c) => !INLINE.has(c.id)).length;
}

const pct = (x) => `${(100 * x).toFixed(1)}%`;
const saved = sum.groups - sum.merged;
console.log(
  `provider ${provider}: ${rows.length} usage rows, ${sum.turns} turns, ${sum.matched} with call logs`,
);
console.log(
  `input tokens ${sum.input}, cached share ${pct(sum.cached / sum.input)}`,
);
console.log(
  `requests started ${sum.started}; tool-call requests rebuilt ${sum.groups}; after merging read runs ${sum.merged}`,
);
const total = sum.groups + sum.matched; // plus one closing answer request per turn
console.log(
  `batch-reads ceiling: ${saved} fewer of ~${total} requests = ${pct(saved / total)}`,
);
console.log(
  `tool schema share of sent bytes: ${pct(sum.schema / sum.bytes)} (compact-catalog ceiling if schemas went to zero)`,
);
console.log(
  `calls to tools outside the inline set: ${sum.outside}/${sum.calls} = ${pct(sum.outside / sum.calls)} (each needs a catalog lookup)`,
);

// Self-check for the two helpers.
const g = requestGroups([
  { id: "workspace-read", at: 0 },
  { id: "workspace-search", at: 10 },
  { id: "workspace-read", at: 1000 },
  { id: "workspace-edit", at: 2000 },
  { id: "workspace-read", at: 3000 },
]);
if (g.length !== 4 || mergedCount(g) !== 3)
  throw new Error("replay helpers broken");

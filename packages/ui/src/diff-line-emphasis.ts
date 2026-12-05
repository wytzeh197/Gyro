import type { DiffPreviewLine } from "./file-review.ts";

export type TextRange = { start: number; end: number };

// Non-ASCII counts as a word character, which also keeps surrogate pairs whole.
const WORD = /[\w$\u0080-\uffff]/;

/** The part of each line that differs, or nothing when the lines barely match. */
export function changedRanges(
  before: string,
  after: string,
): { before: TextRange; after: TextRange } | undefined {
  if (before === after) return;
  const shortest = Math.min(before.length, after.length);
  let start = 0;
  while (start < shortest && before[start] === after[start]) start += 1;
  let tail = 0;
  while (
    tail < shortest - start &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  )
    tail += 1;
  // Grow to whole words: half a highlighted identifier is harder to read.
  const splits = (text: string, index: number) =>
    index > 0 &&
    index < text.length &&
    WORD.test(text[index - 1]!) &&
    WORD.test(text[index]!);
  while (start > 0 && (splits(before, start) || splits(after, start)))
    start -= 1;
  while (
    tail > 0 &&
    (splits(before, before.length - tail) || splits(after, after.length - tail))
  )
    tail -= 1;
  const shared = (
    before.slice(0, start) + before.slice(before.length - tail)
  ).replace(/\s/g, "").length;
  const longest = Math.max(
    before.replace(/\s/g, "").length,
    after.replace(/\s/g, "").length,
  );
  if (!longest || shared / longest < 0.3) return;
  return {
    before: { start, end: before.length - tail },
    after: { start, end: after.length - tail },
  };
}

/** Pair equal runs of removed and added lines and mark what changed in each. */
export function lineEmphasis(
  lines: readonly DiffPreviewLine[],
): Map<number, TextRange> {
  const ranges = new Map<number, TextRange>();
  let index = 0;
  while (index < lines.length) {
    const removed = index;
    while (lines[index]?.kind === "removed") index += 1;
    const added = index;
    while (lines[index]?.kind === "added") index += 1;
    const count = added - removed;
    if (count && index - added === count) {
      for (let offset = 0; offset < count; offset += 1) {
        const before = lines[removed + offset]!.text.slice(1);
        const after = lines[added + offset]!.text.slice(1);
        // A pathological single-line file is not worth scanning on paint.
        if (before.length > 2_000 || after.length > 2_000) continue;
        const changed = changedRanges(before, after);
        if (!changed) continue;
        ranges.set(removed + offset, changed.before);
        ranges.set(added + offset, changed.after);
      }
    }
    if (index === removed) index += 1;
  }
  return ranges;
}

/** "@@ -6072,5 +6072,5 @@ fn name(" as the reader would say it. */
export function hunkLabel(header: string): { lines: string; context: string } {
  const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/.exec(
    header,
  );
  if (!match)
    return { lines: "Changes", context: header.replace(/^@@\s*/, "") };
  const deletedOnly = match[4] === "0";
  const start = Number(deletedOnly ? match[1] : match[3]);
  const count = Number((deletedOnly ? match[2] : match[4]) ?? 1);
  return {
    lines:
      (deletedOnly ? "Removed " : "") +
      (count > 1
        ? `${deletedOnly ? "lines" : "Lines"} ${start}–${start + count - 1}`
        : `${deletedOnly ? "line" : "Line"} ${start}`),
    context: match[5]!.trim(),
  };
}

import { useEffect, useMemo, useState } from "react";
import type { DiffPreviewLine } from "./file-review.ts";
import type { CodeToken } from "./theme/highlight-code";

const extensionLanguages: Record<string, string> = {
  cjs: "js",
  mjs: "js",
  cts: "ts",
  mts: "ts",
  htm: "html",
  jsonc: "json",
};

/** The highlighter's language for a diff, from its path or its file header. */
export function diffLanguage(diff: string, path?: string) {
  const target =
    path ?? /^\+\+\+ (?:b\/)?(.+?)\t?$/m.exec(diff.slice(0, 4_096))?.[1];
  const extension = /\.([^./\\]+)$/.exec(target ?? "")?.[1]?.toLowerCase();
  if (!extension || extension === "diff" || extension === "patch") return;
  return extensionLanguages[extension] ?? extension;
}

/**
 * Syntax tokens for each line of a hunk. Both sides are read as their own
 * text, so a removed line never changes how the added one is parsed.
 */
export function useDiffHighlight(
  lines: readonly DiffPreviewLine[],
  language?: string,
): (CodeToken[] | undefined)[] | undefined {
  const sides = useMemo(() => {
    const before: number[] = [];
    const after: number[] = [];
    lines.forEach((line, index) => {
      if (line.text.startsWith("\\")) return;
      if (line.kind !== "added") before.push(index);
      if (line.kind !== "removed") after.push(index);
    });
    const text = (indexes: number[]) =>
      indexes.map((index) => lines[index]!.text.slice(1)).join("\n");
    return [
      { indexes: before, code: text(before) },
      // Written last, so context lines take the new side's reading.
      { indexes: after, code: text(after) },
    ];
  }, [lines]);
  const [highlighted, setHighlighted] = useState<{
    sides: typeof sides;
    language: string;
    tokens: (CodeToken[] | undefined)[];
  }>();
  useEffect(() => {
    if (!language || sides.some((side) => side.code.length > 16_384)) return;
    let cancelled = false;
    void import("./theme/highlight-code")
      .then(({ highlightCode }) =>
        Promise.all(sides.map((side) => highlightCode(side.code, language))),
      )
      .then((results) => {
        if (cancelled || results.some((result) => !result)) return;
        const tokens: (CodeToken[] | undefined)[] = [];
        results.forEach((result, side) =>
          sides[side]!.indexes.forEach((line, index) => {
            tokens[line] = result![index];
          }),
        );
        setHighlighted({ sides, language, tokens });
      })
      .catch(() => {
        // Plain text remains readable when a grammar or the engine cannot load.
      });
    return () => {
      cancelled = true;
    };
  }, [sides, language]);
  return highlighted?.sides === sides && highlighted.language === language
    ? highlighted.tokens
    : undefined;
}

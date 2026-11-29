import type { WorkspaceSearchQuery } from "./types";

function splitWorkspaceGlobText(value: string) {
  const patterns: string[] = [];
  let current = "";
  let braceDepth = 0;
  let bracketDepth = 0;

  const commit = () => {
    const pattern = current.trim();
    if (pattern) patterns.push(pattern);
    current = "";
  };

  for (const character of value) {
    if (character === "{") braceDepth += 1;
    if (character === "}") braceDepth = Math.max(0, braceDepth - 1);
    if (character === "[") bracketDepth += 1;
    if (character === "]") bracketDepth = Math.max(0, bracketDepth - 1);
    if (
      (character === "," || character === "\n") &&
      braceDepth === 0 &&
      bracketDepth === 0
    ) {
      commit();
      continue;
    }
    current += character;
  }
  commit();
  return patterns;
}

export function workspaceSearchGlobs(includeText: string, excludeText: string) {
  const include = splitWorkspaceGlobText(includeText);
  const exclude = splitWorkspaceGlobText(excludeText).map(
    (pattern) => `!${pattern.replace(/^!+/, "")}`,
  );
  return [...new Set([...include, ...exclude])];
}

export function workspaceSearchGlobText(
  globs: readonly string[] | undefined,
  kind: "include" | "exclude",
) {
  return (globs ?? [])
    .filter((glob) =>
      kind === "exclude" ? glob.startsWith("!") : !glob.startsWith("!"),
    )
    .map((glob) => (kind === "exclude" ? glob.replace(/^!+/, "") : glob))
    .join(", ");
}

/** Match flags carried by a Search view query. */
export type WorkspaceSearchFlags = Pick<
  WorkspaceSearchQuery,
  "matchCase" | "wholeWord" | "useRegex"
>;

export function workspaceSearchFlags(
  query: WorkspaceSearchFlags | undefined,
): Required<WorkspaceSearchFlags> {
  return {
    matchCase: query?.matchCase === true,
    wholeWord: query?.wholeWord === true,
    useRegex: query?.useRegex === true,
  };
}

/** Identity of results in the Search panel, independent of pagination and object identity. */
export function workspaceSearchKey(
  query: WorkspaceSearchQuery | undefined,
): string {
  const flags = workspaceSearchFlags(query);
  return JSON.stringify([
    query?.query ?? "",
    query?.globs ?? [],
    flags.matchCase,
    flags.wholeWord,
    flags.useRegex,
  ]);
}

/**
 * The fields `search_workspace` reads for the Search view toggles. Match Case
 * is off by default, as in VS Code, so the view sends `caseSensitive: false`.
 */
export function workspaceSearchRequestFlags(query: WorkspaceSearchFlags) {
  const flags = workspaceSearchFlags(query);
  return {
    caseSensitive: flags.matchCase,
    wholeWord: flags.wholeWord,
    regex: flags.useRegex,
  };
}

const WORD_CHARACTER = "[\\p{Alphabetic}\\p{M}\\p{Nd}\\p{Pc}\\p{Join_Control}]";

/**
 * JavaScript matcher for browser previews. The desktop applies replacements
 * with ripgrep, which also handles the workspace search regex dialect.
 */
export function workspaceSearchMatcher(
  query: WorkspaceSearchQuery,
): RegExp | undefined {
  if (!query.query) return undefined;
  const flags = workspaceSearchFlags(query);
  const body = flags.useRegex
    ? query.query
    : query.query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const source = flags.wholeWord
    ? `(?<!${WORD_CHARACTER})(?:${body})(?!${WORD_CHARACTER})`
    : body;
  try {
    return new RegExp(source, flags.matchCase ? "gu" : "giu");
  } catch {
    return undefined;
  }
}

/**
 * Replace every match in `content`. Literal searches insert `replacement` as
 * typed; regex searches expand `$1` and `$&` like VS Code.
 */
export function replaceWorkspaceSearchMatches(
  content: string,
  query: WorkspaceSearchQuery,
  replacement: string,
): { content: string; occurrences: number } | undefined {
  const matcher = workspaceSearchMatcher(query);
  if (!matcher) return undefined;
  let occurrences = 0;
  if (!query.useRegex) {
    const next = content.replace(matcher, () => {
      occurrences++;
      return replacement;
    });
    return { content: next, occurrences };
  }
  // Ripgrep searches one line at a time. Keep the original line endings and
  // never manufacture an extra match on the empty tail after a final newline.
  const next = content.replace(/[^\n]*(?:\n|$)/g, (record) => {
    if (!record) return record;
    const ending = record.endsWith("\r\n")
      ? "\r\n"
      : record.endsWith("\n")
        ? "\n"
        : "";
    const line = record.slice(0, record.length - ending.length);
    let count = 0;
    for (const _match of line.matchAll(matcher)) count++;
    if (!count) return record;
    occurrences += count;
    return line.replace(matcher, replacement) + ending;
  });
  return { content: next, occurrences };
}

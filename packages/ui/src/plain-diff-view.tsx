import { ArrowUpRight, RefreshCw, WrapText } from "./icons";
import { Fragment, useMemo, useState, type ReactNode } from "react";
import { syntaxColors } from "./chat-code-block";
import { hunkLabel, lineEmphasis, type TextRange } from "./diff-line-emphasis";
import { diffHunks, type DiffHunk } from "./file-review.ts";
import type { CodeToken } from "./theme/highlight-code";
import { diffLanguage, useDiffHighlight } from "./use-diff-highlight";

const HUNKS_PER_PAGE = 8;

/**
 * A bounded unified-diff reader for files the rich editor cannot render.
 * Hunks stay paginated so a 30k-line file with a handful of edits remains
 * inspectable instead of painting a blank Monaco pane.
 */
export function PlainDiffView({
  actions,
  diff,
  lead,
  notice,
  path,
  renderHunkAction,
  onRetry,
  onOpenFile,
}: {
  /** Controls a host would otherwise stack in a row of its own. */
  actions?: ReactNode;
  diff: string;
  /** Names the comparison ahead of the section count, e.g. "Recorded turn". */
  lead?: ReactNode;
  notice?: string;
  /** Picks the syntax colours when the diff carries no file header. */
  path?: string;
  renderHunkAction?: (index: number) => ReactNode;
  onRetry?: () => void;
  onOpenFile?: () => void;
}) {
  const hunks = useMemo(() => diffHunks(diff), [diff]);
  const language = useMemo(() => diffLanguage(diff, path), [diff, path]);
  const [page, setPage] = useState(0);
  const [wrapLines, setWrapLines] = useState(true);
  const pageCount = Math.max(1, Math.ceil(hunks.length / HUNKS_PER_PAGE));
  const safePage = Math.min(page, pageCount - 1);
  const visible = hunks.slice(
    safePage * HUNKS_PER_PAGE,
    safePage * HUNKS_PER_PAGE + HUNKS_PER_PAGE,
  );

  if (!hunks.length) {
    const hasPatch = Boolean(diff.trim());
    return (
      <div className="gyro-plain-diff is-empty" role="status">
        {lead ? <span className="gyro-plain-diff-summary">{lead}</span> : null}
        <strong>
          {hasPatch
            ? "No line-by-line preview for this change"
            : "No text changes in this comparison"}
        </strong>
        {notice ? <span>{notice}</span> : null}
        {actions}
        <PlainDiffActions onOpenFile={onOpenFile} onRetry={onRetry} />
      </div>
    );
  }

  return (
    <div className={`gyro-plain-diff${wrapLines ? " is-wrapped" : ""}`}>
      {notice ? (
        <div className="gyro-plain-diff-notice" role="status">
          {notice}
        </div>
      ) : null}
      <div className="gyro-plain-diff-toolbar">
        <span className="gyro-plain-diff-summary">
          {lead ? (
            <>
              <strong>{lead}</strong>
              {" · "}
            </>
          ) : null}
          {hunks.length} section{hunks.length === 1 ? "" : "s"}
          {pageCount > 1 ? ` · ${safePage + 1} of ${pageCount}` : ""}
        </span>
        {actions}
        <span className="gyro-plain-diff-tools">
          <button
            aria-label="Wrap lines"
            aria-pressed={wrapLines}
            className="gyro-review-wrap-toggle"
            onClick={() => setWrapLines((value) => !value)}
            title={wrapLines ? "Wrapping long lines" : "Wrap long lines"}
            type="button"
          >
            <WrapText aria-hidden="true" size={14} />
          </button>
          {onRetry ? (
            <button
              aria-label="Refresh diff"
              onClick={onRetry}
              title="Refresh diff"
              type="button"
            >
              <RefreshCw aria-hidden="true" size={14} />
            </button>
          ) : null}
          {onOpenFile ? (
            <button
              aria-label="Open file"
              onClick={onOpenFile}
              title="Open file"
              type="button"
            >
              <ArrowUpRight aria-hidden="true" size={14} />
            </button>
          ) : null}
        </span>
        {pageCount > 1 ? (
          <span className="gyro-plain-diff-pager">
            <button
              disabled={safePage === 0}
              onClick={() => setPage((current) => Math.max(0, current - 1))}
              type="button"
            >
              Previous hunks
            </button>
            <button
              disabled={safePage >= pageCount - 1}
              onClick={() =>
                setPage((current) => Math.min(pageCount - 1, current + 1))
              }
              type="button"
            >
              Next hunks
            </button>
          </span>
        ) : null}
      </div>
      <div className="gyro-plain-diff-hunks">
        {visible.map((hunk, index) => (
          <PlainDiffHunk
            hunk={hunk}
            language={language}
            action={renderHunkAction?.(safePage * HUNKS_PER_PAGE + index)}
            key={`${hunk.header}:${index}`}
          />
        ))}
      </div>
    </div>
  );
}

/** One line of code, with its syntax colours and the words that changed. */
function DiffCode({
  text,
  tokens,
  emphasis,
}: {
  text: string;
  tokens?: CodeToken[];
  emphasis?: TextRange;
}) {
  const parts =
    tokens && tokens.map((token) => token.content).join("") === text
      ? tokens
      : [{ content: text } as CodeToken];
  let offset = 0;
  return (
    <>
      {parts.map((token, index) => {
        const from = offset;
        offset += token.content.length;
        const start = Math.max(0, (emphasis?.start ?? 0) - from);
        const end = Math.min(token.content.length, (emphasis?.end ?? 0) - from);
        const content =
          start < end ? (
            <>
              {token.content.slice(0, start)}
              <span className="gyro-diff-word">
                {token.content.slice(start, end)}
              </span>
              {token.content.slice(end)}
            </>
          ) : (
            token.content
          );
        return token.role ? (
          <span key={index} style={{ color: syntaxColors[token.role] }}>
            {content}
          </span>
        ) : (
          <Fragment key={index}>{content}</Fragment>
        );
      })}
    </>
  );
}

function PlainDiffHunk({
  hunk,
  language,
  action,
}: {
  hunk: DiffHunk;
  language?: string;
  action?: ReactNode;
}) {
  const tokens = useDiffHighlight(hunk.lines, language);
  const emphasis = useMemo(() => lineEmphasis(hunk.lines), [hunk.lines]);
  const label = hunkLabel(hunk.header);
  const range = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(hunk.header);
  let oldLine = range ? Number(range[1]) : undefined;
  let newLine = range ? Number(range[2]) : undefined;
  return (
    <section className="gyro-plain-diff-hunk">
      <header title={hunk.header}>
        <span className="gyro-plain-diff-hunk-label">
          <strong>{label.lines}</strong>
          {label.context ? <code>{label.context}</code> : null}
        </span>
        {action}
      </header>
      {hunk.lines.map((line, index) => {
        const marker = line.text.startsWith("\\");
        const before = !marker && line.kind !== "added" ? oldLine : undefined;
        const after = !marker && line.kind !== "removed" ? newLine : undefined;
        if (before !== undefined) oldLine = before + 1;
        if (after !== undefined) newLine = after + 1;
        return (
          <div className={`gyro-diff-line is-${line.kind}`} key={index}>
            <span
              className="gyro-review-line-number"
              aria-label={
                before === undefined ? undefined : `Old line ${before}`
              }
            >
              {before}
            </span>
            <span
              className="gyro-review-line-number"
              aria-label={after === undefined ? undefined : `New line ${after}`}
            >
              {after}
            </span>
            <span className="gyro-diff-line-marker" aria-label={line.kind}>
              {line.kind === "added"
                ? "+"
                : line.kind === "removed"
                  ? "−"
                  : " "}
            </span>
            <code>
              {marker ? (
                line.text
              ) : line.text.length > 1 ? (
                <DiffCode
                  text={line.text.slice(1)}
                  tokens={tokens?.[index]}
                  emphasis={emphasis.get(index)}
                />
              ) : (
                " "
              )}
            </code>
          </div>
        );
      })}
    </section>
  );
}

function PlainDiffActions({
  onOpenFile,
  onRetry,
}: {
  onOpenFile?: () => void;
  onRetry?: () => void;
}) {
  if (!onOpenFile && !onRetry) return null;
  return (
    <div className="gyro-plain-diff-actions">
      {onRetry ? (
        <button onClick={onRetry} type="button">
          Refresh diff
        </button>
      ) : null}
      {onOpenFile ? (
        <button onClick={onOpenFile} type="button">
          Open file
        </button>
      ) : null}
    </div>
  );
}

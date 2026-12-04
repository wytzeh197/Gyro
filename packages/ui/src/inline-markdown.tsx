import { Fragment, type ReactNode } from "react";
import { chatInlineTokenPattern, parseChatEmphasis } from "./chat-file-links";

type InlineMarks<T> = {
  text: (value: string) => T;
  code: (value: string) => T;
  emphasis: (tag: "strong" | "em", children: T[]) => T;
};

/**
 * Walk emphasis and code with the same tokens chat replies use. Links stay as
 * written here, but the marks inside their label still count.
 */
function walkInlineMarkdown<T>(source: string, marks: InlineMarks<T>): T[] {
  // `split` puts tokens at odd indexes and the plain text between them at even.
  return source.split(chatInlineTokenPattern).flatMap((part, index) => {
    if (!part) return [];
    if (index % 2 === 0) return [marks.text(part)];
    if (part.startsWith("`")) return [marks.code(part.slice(1, -1))];
    const emphasis = parseChatEmphasis(part);
    if (emphasis) {
      return [
        marks.emphasis(
          emphasis.tag,
          walkInlineMarkdown(emphasis.content, marks),
        ),
      ];
    }
    const labelStart = part.indexOf("[") + 1;
    const labelEnd = part.indexOf("](");
    return [
      marks.text(part.slice(0, labelStart)),
      ...walkInlineMarkdown(part.slice(labelStart, labelEnd), marks),
      marks.text(part.slice(labelEnd)),
    ];
  });
}

/** Emphasis and code only, for short text such as options and artifact prose. */
export function InlineMarkdown({ text }: { text: string }) {
  const nodes = walkInlineMarkdown<ReactNode>(text, {
    text: (value) => value,
    code: (value) => <code>{value}</code>,
    emphasis: (Tag, children) => <Tag>{withKeys(children)}</Tag>,
  });
  return <>{withKeys(nodes)}</>;
}

const withKeys = (nodes: ReactNode[]) =>
  nodes.map((node, index) => <Fragment key={index}>{node}</Fragment>);

/** The same text with the marks `InlineMarkdown` would render removed. */
export function inlineMarkdownText(text: string): string {
  return walkInlineMarkdown<string>(text, {
    text: (value) => value,
    code: (value) => value,
    emphasis: (_tag, children) => children.join(""),
  }).join("");
}

import type { ReactNode } from "react";

export type InlineLinkRenderer = (label: string, target: string) => ReactNode;

export type ChatFileKind = "image" | "video" | "audio" | "pdf" | "file";
export type ChatFileLink = {
  target: string;
  name: string;
  kind: ChatFileKind;
  local: boolean;
};

const codeSpan = "`[^`]+`";
const linkSpan =
  "!?\\[[^\\]]*\\]\\((?:<[^>]+>|(?:[^()\\n]|\\([^()\\n]*\\))+)\\)";
/**
 * Emphasis holds code spans whole, so a `*` or `_` inside code never closes it.
 * It never swallows a markdown image: those also feed the row under a reply.
 */
const emphasisText = (excluded: string) =>
  `(?:${codeSpan}|\`(?![^\`]+\`)|(?!!\\[)[^\`${excluded}])`;
/**
 * Italic needs an opening edge and prose against its markers, so arithmetic,
 * globs (`*.ts, src/*`) and snake_case stay literal text. Only inside bold may
 * it touch `**`; elsewhere that is bold text still streaming in.
 */
const italicSpan = (marker: string, inBold = false) =>
  `(?<=^|[\\s("'“‘\\[—–${inBold ? "*" : ""}])${marker}(?![\\s./,;:)*_])` +
  `${emphasisText(`${marker}\\n`)}+(?<![\\s/(])${marker}` +
  (inBold ? "(?!\\w)" : "(?![\\w*])");
const boldSpan = `\\*\\*(?:${emphasisText("*")}|${italicSpan("\\*", true)})+\\*\\*`;
const italicPattern = `${italicSpan("\\*")}|${italicSpan("_")}`;

/** One capture group, so `split` keeps each token between the plain text. */
export const chatInlineTokenPattern = new RegExp(
  `(${codeSpan}|${boldSpan}|${italicPattern}|${linkSpan})`,
  "g",
);

const boldToken = new RegExp(`^${boldSpan}$`);
const italicToken = new RegExp(`^(?:${italicPattern})$`);

/** The markdown inside a bold or italic token, to be rendered in turn. */
export function parseChatEmphasis(
  token: string,
): { tag: "strong" | "em"; content: string } | undefined {
  if (boldToken.test(token))
    return { tag: "strong", content: token.slice(2, -2) };
  if (italicToken.test(token))
    return { tag: "em", content: token.slice(1, -1) };
  return undefined;
}

/**
 * A web URL the model wrote without markdown brackets. Models often end a
 * reply with a bare `https://…`, which would otherwise stay grey text the user
 * has to copy; splitting on this pattern lets every reply URL become a link.
 */
export const chatBareUrlPattern = /(https?:\/\/[^\s<>"'`]+)/g;

/**
 * Trim what a sentence glued onto a URL: closing punctuation, and a closing
 * bracket that the URL itself never opened. `(see https://gyro.dev).` keeps the
 * full stop out of the href while `https://x.dev/a_(b)` keeps its own pair.
 */
export function trimBareUrlToken(token: string) {
  let url = token;
  for (;;) {
    const last = url.slice(-1);
    if (last && /[.,;:!?]/.test(last)) {
      url = url.slice(0, -1);
      continue;
    }
    if (
      (last === ")" && countChar(url, "(") < countChar(url, ")")) ||
      (last === "]" && countChar(url, "[") < countChar(url, "]")) ||
      (last === "}" && countChar(url, "{") < countChar(url, "}"))
    ) {
      url = url.slice(0, -1);
      continue;
    }
    break;
  }
  return url;
}

function countChar(value: string, char: string) {
  let total = 0;
  for (const current of value) if (current === char) total += 1;
  return total;
}

/**
 * A bare token as a safe href: only http(s) with a host, so `javascript:` and
 * `data:` can never reach an anchor even when they follow "https" in prose.
 */
export function bareChatUrl(token: string) {
  const trimmed = trimBareUrlToken(token);
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    if (!url.hostname) return undefined;
    return trimmed;
  } catch {
    return undefined;
  }
}


export function parseChatMarkdownLink(value: string) {
  const match = value.match(/^(!?)\[([^\]]*)\]\(([\s\S]+)\)$/);
  if (!match) return undefined;
  const raw = match[3]!.trim();
  const target = raw.startsWith("<")
    ? raw.slice(1, raw.indexOf(">"))
    : raw.replace(/\s+["'][^"']*["']$/, "");
  return { image: match[1] === "!", label: match[2]!, target };
}

export function chatFileKind(name: string, mimeType = ""): ChatFileKind {
  if (
    mimeType.startsWith("image/") ||
    /\.(png|jpe?g|webp|gif|avif|svg|heic)$/i.test(name)
  )
    return "image";
  if (mimeType.startsWith("video/") || /\.(mp4|mov|m4v|webm|ogv)$/i.test(name))
    return "video";
  if (
    mimeType.startsWith("audio/") ||
    /\.(mp3|wav|m4a|ogg|flac|aac)$/i.test(name)
  )
    return "audio";
  if (mimeType === "application/pdf" || /\.pdf$/i.test(name)) return "pdf";
  return "file";
}

const citedImageExtension = /\.(png|jpe?g|webp)$/i;

/**
 * A path a model cited that can be resolved into a chat image.
 * Web URLs and GIF stay on their existing paths. `..` cannot be a segment.
 */
export function isCitedImageTarget(value: string): boolean {
  const target = value.trim();
  if (!target || target.length > 4096 || /[\u0000-\u001f]/.test(target)) {
    return false;
  }
  const lower = target.toLowerCase();
  if (
    lower.startsWith("http://") ||
    lower.startsWith("https://") ||
    lower.startsWith("data:") ||
    lower.startsWith("javascript:")
  ) {
    return false;
  }
  let path = target;
  if (lower.startsWith("file:")) {
    try {
      const url = new URL(target);
      if (
        url.protocol !== "file:" ||
        (url.hostname && url.hostname !== "localhost")
      ) {
        return false;
      }
      path = decodeURIComponent(url.pathname);
    } catch {
      return false;
    }
  } else if (/^[a-z][a-z0-9+.-]*:/i.test(target)) {
    return false;
  }
  if (path.split(/[/\\]/).some((part) => part === "..")) return false;
  const name = path.split(/[/\\]/).pop() ?? "";
  return citedImageExtension.test(name);
}

/** Image targets already shown as markdown, so a repeated backtick is dropped. */
export function markdownImageTargets(message: string): Set<string> {
  const targets = new Set<string>();
  for (const part of message.split(chatInlineTokenPattern)) {
    const link = parseChatMarkdownLink(part);
    if (link?.image && isCitedImageTarget(link.target)) {
      targets.add(link.target.trim());
    }
  }
  return targets;
}

/** Only explicit local paths and web URLs can become file cards. */
export function linkedChatFile(
  label: string,
  rawTarget: string,
  image = false,
): ChatFileLink | undefined {
  let target = rawTarget.trim();
  let path = target;
  let local = target.startsWith("/") && !target.startsWith("//");
  if (/[\u0000-\u001f]/.test(target)) return undefined;
  if (!local) {
    try {
      const url = new URL(target);
      if (
        url.protocol === "file:" &&
        (!url.hostname || url.hostname === "localhost")
      ) {
        path = decodeURIComponent(url.pathname);
        target = path;
        local = true;
      } else if (url.protocol === "https:" || url.protocol === "http:") {
        path = decodeURIComponent(url.pathname);
        target = url.href;
      } else return undefined;
    } catch {
      return undefined;
    }
  }
  // Markdown escapes spaces in paths (`Application%20Support`); the file on
  // disk has the decoded name.
  if (local && /%[0-9a-f]{2}/i.test(target)) {
    try {
      const decoded = decodeURIComponent(target);
      if (/[\u0000-\u001f]/.test(decoded)) return undefined;
      target = decoded;
    } catch {
      // A literal `%` that is not an escape stays as written.
    }
  }
  if (local) target = target.replace(/:\d+(?::\d+)?$/, "");
  const filename = (local ? target : path).split("/").pop() || "File";
  const name = label.trim() || filename;
  const detectedKind = chatFileKind(filename === "File" ? name : filename);
  const kind = image && detectedKind === "file" ? "image" : detectedKind;
  // Ordinary web-page links keep their familiar inline treatment.
  if (
    !local &&
    !image &&
    kind === "file" &&
    !/\.(pdf|docx?|xlsx?|pptx?|csv|tsv|txt|md|json|zip|tar|gz|7z|rar|rtf|epub|html?|ya?ml|py|tsx?|jsx?|rs|css)$/i.test(
      filename,
    ) &&
    !/\.(pdf|docx?|xlsx?|pptx?|csv|zip)$/i.test(name)
  )
    return undefined;
  return {
    target,
    name,
    kind: kind === "file" ? chatFileKind(name) : kind,
    local,
  };
}
